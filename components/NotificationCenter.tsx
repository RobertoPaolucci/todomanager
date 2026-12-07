import { supabaseServer } from "@/lib/supabase-server";
import { authorizeServerAction } from "@/lib/server-action-auth";
import NotificationCenterList, { type BookingNotification } from "@/components/NotificationCenterList";

async function getManualAlerts(): Promise<BookingNotification[]> {
  // Booking access is shared by verified operators across both business units.
  const authorization = await authorizeServerAction();
  if ("error" in authorization) return [];

  const { data } = await supabaseServer
    .from("manual_booking_dashboard_alerts")
    .select("id, customer_name, experience_name, notes, booking_date, total_people, booking_source, is_cancelled, dashboard_event_version, dashboard_manual, booking_time, booking_reference")
    .eq("dashboard_acknowledged", false)
    .order("id", { ascending: false });
  return data || [];
}

export default async function NotificationCenter() {
  const fields = "id, customer_name, experience_name, notes, booking_date, total_people, booking_source, is_cancelled";
  const [result, manualAlerts] = await Promise.all([
    supabaseServer.from("booking_dashboard_alerts")
      .select(`${fields}, dashboard_event_version, dashboard_acknowledged`)
      .not("notes", "is", null)
      .order("id", { ascending: false }),
    getManualAlerts(),
  ]);
  let bookings: BookingNotification[] | null = result.data;
  let error = result.error;

  let loadError: string | null = null;
  if (error) {
    // Missing migration or receipt read failure: keep existing alerts visible.
    loadError = "Presa visione temporaneamente non disponibile. Gli avvisi restano visibili.";
    const fallback = await supabaseServer.from("bookings").select(fields)
      .not("notes", "is", null).order("id", { ascending: false });
    bookings = fallback.data;
    error = fallback.error;
  }
  if (error) {
    loadError = "Impossibile caricare gli avvisi. Ricarica la Dashboard e riprova.";
  }

  const alerts =
    bookings?.filter((b) => {
      const notes = b.notes || "";
      // Hide stale alerts without changing the stored notes.
      if (notes.includes("🔴") && b.is_cancelled !== true) return false;
      if (notes.includes("🟢") && b.is_cancelled !== false) return false;
      if (b.dashboard_event_version && b.dashboard_acknowledged) return false;
      return notes.includes("🔴") || notes.includes("🟡") || notes.includes("🟢");
    }) || [];

  const allAlerts = [...alerts, ...manualAlerts].sort((a, b) => b.id - a.id);
  return <NotificationCenterList initialAlerts={allAlerts} loadError={loadError} />;
}
