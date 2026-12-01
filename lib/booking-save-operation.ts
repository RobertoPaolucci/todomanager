import "server-only";
import { redirect } from "next/navigation";
import { authorizeServerAction } from "@/lib/server-action-auth";
import { bookingSaveCorrelationId, uncertainSaveMessage, type BookingSaveCode, type BookingSaveFailure } from "@/lib/booking-save-result";

type Stage = "start" | "authentication" | "validation" | "database_write" |
  "write_confirmed" | "post_write" | "revalidation" | "redirect";
type Result = { error: string } | BookingSaveFailure | { redirectTo: string };

// Only explicit PostgreSQL rejections prove that the booking statement failed.
// Network/HTTP errors, empty bodies and unknown gateway errors prove nothing.
function confirmedRejection(error: unknown) {
  if (!error || typeof error !== "object" || !("code" in error)) return false;
  return typeof error.code === "string" && /^(22|23|42)[0-9A-Z]{3}$/.test(error.code);
}

export class BookingSaveOperation {
  private stage: Stage = "start";
  private outcome: BookingSaveFailure["outcome"] = "not_saved";
  private bookingId?: number;
  private postWriteFailed = false;

  constructor(readonly correlationId: string, private readonly operation: "create" | "update") {
    this.mark("start");
  }

  private log(event: "stage" | "error" | "uncertain", code?: BookingSaveCode) {
    // Explicit allowlist. Never serialize errors, payloads, user IDs or URLs.
    try {
      console.info(JSON.stringify({ event: `booking_save.${event}`, operation: this.operation,
        correlationId: this.correlationId, stage: this.stage, outcome: this.outcome,
        ...(code ? { code } : {}) }));
    } catch { /* Logging must never change the result of a write. */ }
  }

  mark(stage: Stage) {
    this.stage = stage;
    if (stage === "database_write") this.outcome = "uncertain";
    this.log("stage");
  }

  confirmed(id: number) {
    this.bookingId = id;
    this.outcome = "saved";
    this.mark("write_confirmed");
  }

  /** Called only for a confirmed unique violation before reference allocation retries. */
  referenceConflict() {
    this.outcome = "not_saved";
    this.log("error", "SAVE_FAILED");
    this.mark("validation");
  }

  failure(code: BookingSaveCode, error: string): BookingSaveFailure {
    this.log(code === "SAVE_UNCERTAIN" ? "uncertain" : "error", code);
    return { code, error, outcome: this.outcome, correlationId: this.correlationId,
      ...(this.bookingId ? { bookingId: this.bookingId } : {}) };
  }

  readFailure(): BookingSaveFailure {
    return this.failure("SERVICE_UNAVAILABLE", "Impossibile verificare i dati necessari al salvataggio. La prenotazione non è stata salvata. Riprova tra poco.");
  }

  writeFailure(error: unknown): BookingSaveFailure {
    if (!confirmedRejection(error)) return this.failure("SAVE_UNCERTAIN", uncertainSaveMessage);
    this.outcome = "not_saved";
    return this.failure("SAVE_FAILED", "Il database ha rifiutato il salvataggio. La prenotazione non è stata salvata. Verifica i dati o comunica il codice operazione all'assistenza.");
  }

  conflict(message: string): BookingSaveFailure {
    this.outcome = "not_saved";
    return this.failure("SAVE_FAILED", message);
  }

  postWriteFailure = () => {
    this.postWriteFailed = true;
    this.log("error", "SAVED_WITH_WARNING");
  };

  savedWarning(): BookingSaveFailure {
    return this.failure("SAVED_WITH_WARNING", "La prenotazione è stata salvata, ma non è stato possibile completare tutte le operazioni successive. Non ripetere il salvataggio: verifica la prenotazione e gli eventuali pagamenti, comunicando il codice operazione all'assistenza.");
  }

  exception(): BookingSaveFailure {
    if (this.outcome === "saved") return this.savedWarning();
    if (this.outcome === "uncertain") return this.failure("SAVE_UNCERTAIN", uncertainSaveMessage);
    if (this.stage === "authentication") return this.failure("AUTH_UNAVAILABLE", "Verifica della sessione temporaneamente non disponibile. Riprova tra poco.");
    return this.readFailure();
  }

  hasPostWriteFailure() { return this.postWriteFailed; }
}

export async function runBookingSave(
  formData: FormData,
  operation: "create" | "update",
  work: (save: BookingSaveOperation) => Promise<Result>,
): Promise<BookingSaveFailure> {
  const save = new BookingSaveOperation(bookingSaveCorrelationId(formData.get("save_correlation_id")), operation);
  let result: Result;
  try {
    save.mark("authentication");
    const authorization = await authorizeServerAction();
    if ("error" in authorization) return save.failure(authorization.code, authorization.error);
    save.mark("validation");
    result = await work(save);
  } catch {
    return save.exception();
  }
  if ("error" in result) {
    return "code" in result ? result : save.failure("VALIDATION", result.error);
  }
  if (save.hasPostWriteFailure()) return save.savedWarning();
  // Next.js redirect is control flow and must stay outside the error catch.
  save.mark("redirect");
  redirect(result.redirectTo);
}
