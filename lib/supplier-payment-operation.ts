import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { supabaseServer } from "@/lib/supabase-server";

type OperationKind = "create" | "update" | "payment" | "bulk";

export function validSupplierPaymentOperationId(id: string) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
}

export function readSupplierPaymentReceipt(id: string, actor: string) {
  return supabaseServer.from("supplier_payment_operations")
    .select("fingerprint, result").eq("id", id).eq("actor_id", actor).maybeSingle();
}

export function supplierPaymentOperation(formData: FormData, actor: string, kind: OperationKind) {
  const submittedKey = formData.get("supplier_operation_id");
  const id = submittedKey === null ? randomUUID() : String(submittedKey);
  if (!validSupplierPaymentOperationId(id)) {
    throw new Error("Identificativo operazione non valido.");
  }
  const fields = [...formData.entries()]
    .filter(([name]) => name !== "supplier_operation_id" && name !== "save_correlation_id" && !name.startsWith("$ACTION_"))
    .sort(([a], [b]) => a.localeCompare(b));
  const fingerprint = createHash("sha256").update(JSON.stringify([kind, fields])).digest("hex");

  return {
    async previous<T>() {
      if (submittedKey === null) return null;
      try {
        const { data, error } = await readSupplierPaymentReceipt(id, actor);
        if (error) return { unavailable: true as const };
        if (data && data.fingerprint !== fingerprint) return { conflict: true as const };
        return data ? { result: data.result as T } : null;
      } catch {
        return { unavailable: true as const };
      }
    },
    async write<T>(input: Record<string, unknown>) {
      const { data, error } = await supabaseServer.rpc("save_supplier_payment_operation", {
        p_id: id, p_actor: actor, p_fingerprint: fingerprint, p_kind: kind, p_input: input,
      });
      return { data: data as T | null, error };
    },
  };
}

export function supplierPaymentError(error: { message?: string } | null) {
  switch (error?.message) {
    case "booking_changed": return "La prenotazione è cambiata durante il salvataggio, anche nel prezzo concordato. Ricaricala prima di riprovare.";
    case "booking_scope_changed":
    case "invalid_payment_scope": return "Verifica il fornitore e la business unit della prenotazione.";
    case "legacy_payment_requires_review": return "Verifica l’importo storico pagato prima di modificare il costo o il pagamento.";
    case "payment_scope_requires_review": return "Verifica il saldo fornitore prima di cambiare l’attribuzione contabile.";
    case "payment_operation_conflict": return "Questo identificativo appartiene a un salvataggio diverso.";
    case "select_payable_business_unit": return "Seleziona una business unit con saldi aperti da registrare.";
    case "payment_residual_changed": return "Il residuo è cambiato. Ricarica i movimenti e conferma di nuovo.";
    case "payment_exceeds_residual": return "L’importo supera il residuo registrabile della business unit.";
    case "invalid_payment_amount": return "Inserisci un importo valido con al massimo due decimali.";
    default: return null;
  }
}
