export type BookingSaveCode = "VALIDATION" | "AUTH_REQUIRED" | "FORBIDDEN" |
  "AUTH_UNAVAILABLE" | "SERVICE_UNAVAILABLE" | "SAVE_FAILED" | "SAVE_UNCERTAIN" | "SAVED_WITH_WARNING";

export type BookingSaveFailure = {
  code: BookingSaveCode;
  error: string;
  outcome: "not_saved" | "uncertain" | "saved";
  correlationId: string;
  bookingId?: number;
};

export const uncertainSaveMessage = "Non è possibile confermare l'esito del salvataggio. La prenotazione potrebbe essere già stata salvata. Verifica lo stato in Prenotazioni prima di ripetere l'operazione. Nessun reinvio automatico è stato effettuato.";

/** A diagnostic label only: never an authorization or idempotency key. */
export function bookingSaveCorrelationId(value: unknown): string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
    ? value.toLowerCase() : crypto.randomUUID();
}

/** Exact destinations used by booking callers; queries keep list/import filters. */
export function safeBookingReturnTo(value: unknown): string {
  const fallback = "/prenotazioni";
  if (typeof value !== "string") return fallback;
  const target = value.trim();
  // Reject ambiguous URL parsing, encoded paths, control characters and fragments.
  if (!target.startsWith("/") || target.startsWith("//") || /[\\\u0000-\u0020\u007f#]/.test(target)) return fallback;
  const path = target.split("?")[0];
  if (!["/prenotazioni", "/prenotazioni/nuova", "/import/google-calendar"].includes(path)
    && !/^\/pagamenti\/[1-9]\d*$/.test(path)) return fallback;
  try {
    const url = new URL(target, "https://internal.invalid");
    if (url.origin !== "https://internal.invalid" || url.pathname !== path) return fallback;
    if (/[\\\u0000-\u001f\u007f]/.test(decodeURIComponent(url.search))) return fallback;
    return path + url.search;
  } catch {
    return fallback;
  }
}
