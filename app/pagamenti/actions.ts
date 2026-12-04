"use server";

import { authorizeServerAction, requireServerActionUser } from "@/lib/server-action-auth";
import { supplierPaymentError, supplierPaymentOperation } from "@/lib/supplier-payment-operation";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

function refreshPayments(supplier: number) {
  revalidatePath(`/pagamenti/${supplier}`);
  revalidatePath("/pagamenti");
  revalidatePath("/prenotazioni");
}

function paymentInput(formData: FormData) {
  return {
    supplier_id: Number(formData.get("supplier_id")),
    payment_date: String(formData.get("payment_date") || "").trim(),
    payment_method: String(formData.get("payment_method") || "").trim(),
    notes: String(formData.get("notes") || "").trim(),
  };
}

type BulkResult = { paid: number[]; failures: { id: number; reason: string }[] };
const uncertainPayment = "Esito non verificato. Verifica il salvataggio precedente.";

export async function addSupplierPayment(formData: FormData) {
  const user = await requireServerActionUser();
  const input = paymentInput(formData);
  const scope = String(formData.get("business_unit_id") || "").trim();
  const amount = Number(formData.get("amount"));
  const unit = scope ? Number(scope) : null;
  if (!Number.isSafeInteger(input.supplier_id) || input.supplier_id <= 0 ||
    !input.payment_date || !input.payment_method || !Number.isFinite(amount) || amount <= 0 ||
    (unit !== null && (!Number.isSafeInteger(unit) || unit <= 0))) {
    return { error: "Compila tutti i campi obbligatori del pagamento.", rejected: true };
  }
  const operation = supplierPaymentOperation(formData, user.id, "payment");
  const { data, error } = await operation.write<{ saved: boolean }>({
    ...input, business_unit_id: unit, amount,
  });
  if (!data?.saved) {
    const message = supplierPaymentError(error);
    return { error: message ?? uncertainPayment, rejected: Boolean(message) };
  }
  refreshPayments(input.supplier_id);
  redirect(`/pagamenti/${input.supplier_id}`);
}

export async function bulkMarkSupplierPaymentsPaid(formData: FormData) {
  const authorization = await authorizeServerAction();
  const fail = (reason: string, rejected = true) => ({
    paid: [] as number[], failures: [{ id: 0, reason }], confirmed: false, rejected,
  });
  if ("error" in authorization) return { ...fail(authorization.error), code: authorization.code };
  const input = paymentInput(formData);
  let selected: Record<string, number>;
  try {
    selected = JSON.parse(String(formData.get("selected_payments") || "{}"));
    if (!selected || Array.isArray(selected) || Object.entries(selected).some(
      ([id, amount]) => !/^[1-9]\d*$/.test(id) || !Number.isFinite(amount) || amount <= 0,
    )) return fail("Selezione non valida.");
  } catch {
    return fail("Selezione non valida.");
  }
  if (!Number.isSafeInteger(input.supplier_id) || input.supplier_id <= 0 ||
    !input.payment_date || !input.payment_method || Object.keys(selected).length === 0) {
    return fail("Seleziona almeno un movimento e completa i dati.");
  }
  const operation = supplierPaymentOperation(formData, authorization.user.id, "bulk");
  const { data, error } = await operation.write<BulkResult>({ ...input, selected });
  if (!data) {
    const message = supplierPaymentError(error);
    return fail(message ?? uncertainPayment, Boolean(message));
  }
  refreshPayments(input.supplier_id);
  return { ...data, confirmed: true, rejected: false };
}
