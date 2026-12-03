"use client";

import { useRef, type ReactNode } from "react";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { beginSupplierPaymentIntent } from "@/lib/supplier-payment-intent";
import { addSupplierPayment } from "./actions";

export default function SupplierPaymentForm({ children }: { children: ReactNode }) {
  const submitting = useRef(false);
  const saved = useRef(false);
  async function submit(formData: FormData) {
    if (submitting.current || saved.current) return;
    submitting.current = true;
    let complete: (() => void) | undefined;
    try {
      complete = await beginSupplierPaymentIntent(formData, "supplier-payment");
      await addSupplierPayment(formData);
    } catch (error) {
      if (isRedirectError(error)) {
        saved.current = true;
        complete?.();
      }
      throw error;
    } finally {
      submitting.current = false;
    }
  }
  return <form className="space-y-4" action={submit}>{children}</form>;
}
