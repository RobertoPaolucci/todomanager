"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { useRouter } from "next/navigation";
import { recoverSupplierPayment } from "@/app/pagamenti/recovery";
import { clearSupplierPaymentIntent, pendingSupplierPaymentIntent } from "@/lib/supplier-payment-intent";

function subscribe(callback: () => void) {
  window.addEventListener("supplier-payment-intent", callback);
  return () => window.removeEventListener("supplier-payment-intent", callback);
}

export default function SupplierPaymentRecovery({ scope, disabled, onRecovered }: {
  scope: string;
  disabled?: boolean;
  onRecovered?: () => void;
}) {
  const router = useRouter();
  const pending = useSyncExternalStore(subscribe, () => pendingSupplierPaymentIntent(scope), () => null);
  const [checking, startTransition] = useTransition();
  const [checked, setChecked] = useState<{
    scope: string;
    pending: string;
    result: Awaited<ReturnType<typeof recoverSupplierPayment>>;
  } | null>(null);
  const result = checked?.scope === scope && (!pending || checked.pending === pending) ? checked.result : null;

  function recover() {
    if (!pending) return;
    startTransition(async () => {
      try {
        const receipt = await recoverSupplierPayment(pending.split(":")[0]);
        setChecked({ scope, pending, result: receipt });
        if (!receipt.error && !receipt.missing) {
          clearSupplierPaymentIntent(scope, pending);
          onRecovered?.();
          if (!receipt.bookingId) router.refresh();
        }
      } catch {
        setChecked({ scope, pending, result: { error: "Impossibile verificare il salvataggio. Riprova tra poco." } });
      }
    });
  }

  if (!pending && !result) return null;
  return (
    <div className="space-y-2 rounded-xl border border-zinc-200 p-3 text-sm md:col-span-2">
      {pending && <button type="button" onClick={recover} disabled={disabled || checking}
        className="font-semibold underline disabled:opacity-50">
        {checking ? "Verifica in corso…" : "Verifica l’esito del salvataggio precedente"}
      </button>}
      <div aria-live="polite">
        {result?.error && <p>{result.error}</p>}
        {result?.bookingId && <p>Prenotazione salvata. <a className="underline" href={`/prenotazioni/${result.bookingId}/modifica`}>Apri la prenotazione</a></p>}
        {result?.saved && <p>Pagamento registrato.</p>}
        {result?.paid && <p>Movimenti aggiornati: {result.paid.length}.</p>}
        {result?.failures?.map(({ id, reason }) => <p key={id}>#{id} · {reason}</p>)}
        {pending && result?.missing && (
          <div className="space-y-2">
            <p>Ricevuta ancora assente. Il salvataggio potrebbe essere in corso. Controlla lo stato prima di iniziare un’altra operazione.</p>
            <button type="button" disabled={disabled || checking} className="underline" onClick={() => {
              if (!window.confirm("Hai verificato che il salvataggio precedente non è stato registrato?")) return;
              clearSupplierPaymentIntent(scope, pending);
              setChecked(null);
            }}>Ho verificato, sblocca un nuovo salvataggio</button>
          </div>
        )}
      </div>
    </div>
  );
}
