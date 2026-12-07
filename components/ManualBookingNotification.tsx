import ManualBookingNotificationButton from "@/components/ManualBookingNotificationButton";
import { authorizeServerAction } from "@/lib/server-action-auth";
import { supabaseServer } from "@/lib/supabase-server";

export default async function ManualBookingNotification({ bookingId }: { bookingId: number }) {
  const authorization = await authorizeServerAction();
  if ("error" in authorization) return null;

  const { data } = await supabaseServer
    .from("manual_booking_dashboard_notifications")
    .select("booking_id")
    .eq("booking_id", bookingId)
    .maybeSingle();

  return <ManualBookingNotificationButton key={bookingId} bookingId={bookingId} alreadyCreated={!!data} />;
}
