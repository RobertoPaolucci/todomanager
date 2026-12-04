"use server";

import { authorizeServerAction } from "@/lib/server-action-auth";
import { readSupplierPaymentReceipt, validSupplierPaymentOperationId } from "@/lib/supplier-payment-operation";

type PaymentReceipt = {
  id?: number;
  saved?: boolean;
  paid?: number[];
  failures?: { id: number; reason: string }[];
};

type RecoveryResult = Omit<PaymentReceipt, "id"> & {
  bookingId?: number;
  missing?: boolean;
  error?: string;
};

export async function recoverSupplierPayment(id: string): Promise<RecoveryResult> {
  const authorization = await authorizeServerAction();
  if ("error" in authorization) return authorization;
  if (typeof id !== "string" || !validSupplierPaymentOperationId(id)) {
    return { error: "Identificativo operazione non valido." };
  }
  const { data, error } = await readSupplierPaymentReceipt(id, authorization.user.id);
  if (error) return { error: "Impossibile verificare il salvataggio. Riprova tra poco." };
  const result = data?.result as PaymentReceipt | null | undefined;
  if (result?.id) return { bookingId: result.id };
  if (result?.saved) return { saved: true };
  if (result?.paid && result.failures) return { paid: result.paid, failures: result.failures };
  return { missing: true };
}
