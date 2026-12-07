"use server";

import { revalidatePath } from "next/cache";
import { authorizeServerAction } from "@/lib/server-action-auth";
import { supabaseServer } from "@/lib/supabase-server";

export async function createManualBookingNotification(bookingId: number) {
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0) {
    return { error: "Prenotazione non valida." };
  }

  const authorization = await authorizeServerAction();
  if ("error" in authorization) return authorization;

  try {
    const { data, error } = await supabaseServer.rpc("create_manual_booking_dashboard_notification", {
      booking_id_to_notify: bookingId,
      actor_id: authorization.user.id,
    });
    if (error) return { error: "Impossibile creare la notifica. Riprova tra poco." };
    if (data !== true) return { error: "Prenotazione non trovata." };

    revalidatePath("/");
    return { success: true };
  } catch {
    return { error: "Impossibile creare la notifica. Riprova tra poco." };
  }
}

export async function acknowledgeManualBookingNotification(bookingId: number, eventVersion: string) {
  if (!Number.isSafeInteger(bookingId) || bookingId <= 0 ||
      typeof eventVersion !== "string" || !/^v1:[0-9a-f]{32}$/.test(eventVersion)) {
    return { error: "Avviso non valido. Ricarica la Dashboard." };
  }

  const authorization = await authorizeServerAction();
  if ("error" in authorization) return authorization;

  try {
    const { data, error } = await supabaseServer.rpc("acknowledge_manual_booking_dashboard_notification", {
      alert_id: bookingId,
      expected_version: eventVersion,
      actor_id: authorization.user.id,
    });
    if (error || data !== true) return { error: "Presa visione non salvata. Ricarica la Dashboard e riprova." };

    revalidatePath("/");
    return { success: true };
  } catch {
    return { error: "Impossibile confermare la lettura. Riprova tra poco." };
  }
}
