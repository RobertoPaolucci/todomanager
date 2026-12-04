"use client";

import { useRef, useState, type ReactNode } from "react";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { beginSupplierPaymentIntent, supplierPaymentIntentChanged } from "@/lib/supplier-payment-intent";
import SupplierPaymentRecovery from "@/components/SupplierPaymentRecovery";
import { addSupplierPayment } from "./actions";

export default function SupplierPaymentForm({ children, supplierId }: { children: ReactNode; supplierId: number }) {
  const submitting = useRef(false);
  const saved = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const scope = `supplier-payment:${supplierId}`;
  async function submit(formData: FormData) {
    if (submitting.current || saved.current) return;
    submitting.current = true;
    setBusy(true);
    setMessage("");
    let complete: ((rejected?: boolean) => void) | undefined;
    try {
      complete = await beginSupplierPaymentIntent(formData, scope);
      const result = await addSupplierPayment(formData);
      if (result.rejected) complete(true);
      setMessage(result.error);
    } catch (error) {
      if (isRedirectError(error)) {
        saved.current = true;
        complete?.();
        window.location.assign(`/pagamenti/${supplierId}`);
        return;
      }
      setMessage(error instanceof Error && error.message === supplierPaymentIntentChanged
        ? error.message : "Esito non verificato. Verifica il salvataggio precedente.");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return <form method="post" className="space-y-4" onSubmit={(event) => {
    event.preventDefault();
    void submit(new FormData(event.currentTarget));
  }}>
    <SupplierPaymentRecovery scope={scope} disabled={busy} onRecovered={() => {
      saved.current = true;
      setBusy(true);
      setMessage("");
    }} />
    {message && <p role="alert" className="text-sm text-red-700">{message}</p>}
    <fieldset disabled={busy} className="space-y-4">{children}</fieldset>
  </form>;
}
