"use client";

import { useState, useTransition } from "react";
import { createManualBookingNotification } from "@/app/manual-booking-notification-actions";

export default function ManualBookingNotificationButton({ bookingId, alreadyCreated }: {
  bookingId: number;
  alreadyCreated: boolean;
}) {
  const [created, setCreated] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const done = alreadyCreated || created;

  function createNotification() {
    setError(undefined);
    startTransition(async () => {
      try {
        const result = await createManualBookingNotification(bookingId);
        if (result.error) setError(result.error);
        else setCreated(true);
      } catch {
        setError("Impossibile creare la notifica. Riprova tra poco.");
      }
    });
  }

  return (
    <div className="flex flex-col">
      <button
        type="button"
        disabled={pending || done}
        onClick={createNotification}
        className="inline-flex min-h-12 items-center justify-center gap-2 rounded-xl border border-green-300 bg-white px-5 py-3 text-sm font-bold text-green-700 shadow-sm transition enabled:hover:bg-green-100 disabled:opacity-70"
      >
        {!done && (
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
            <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
          </svg>
        )}
        <span aria-live="polite">
          {done ? "✓ Notifica creata" : pending ? "Creazione in corso…" : "Crea notifica"}
        </span>
      </button>
      {error && <p role="alert" className="mt-1 text-xs font-semibold text-red-800">{error}</p>}
    </div>
  );
}
