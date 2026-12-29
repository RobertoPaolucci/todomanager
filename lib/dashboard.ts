import { getBookingHistoryIdentity } from "@/lib/bokun-booking-identity";
import { supabaseServer } from "@/lib/supabase-server";
import type { QueryData } from "@supabase/supabase-js";

export async function getDashboardStats() {
  const query = supabaseServer
    .from("bookings")
    .select(`
      id,
      booking_date,
      booking_reference,
      bokun_booking_reference,
      business_unit_id,
      is_cancelled,
      channel_id,
      booking_source,
      channels(name),
      total_customer,
      total_to_you,
      total_supplier_cost,
      margin_total
    `)
    .order("id", { ascending: true });

  const pageSize = 1000;
  const safeBookings: QueryData<typeof query> = [];

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await query.range(from, from + pageSize - 1);

    if (error) {
      throw new Error("Errore caricamento storico prenotazioni per canale");
    }

    const page = data || [];
    safeBookings.push(...page);
    if (page.length < pageSize) break;
  }

  const latestBookingByKey = new Map<string, (typeof safeBookings)[number]>();

  for (const booking of safeBookings) {
    const reference = String(booking.booking_reference || "").trim().toUpperCase();
    const key = booking.bokun_booking_reference
      ? getBookingHistoryIdentity(booking)
      : reference ? `ref:${reference}` : `id:${booking.id}`;
    const current = latestBookingByKey.get(key);

    if (!current || Number(booking.id) > Number(current.id)) {
      latestBookingByKey.set(key, booking);
    }
  }

  const activeBookings = Array.from(latestBookingByKey.values()).filter(
    (booking) => !booking.is_cancelled
  );
  const totals = safeBookings.reduce(
    (acc, booking) => {
      acc.totalCustomer += Number(booking.total_customer || 0);
      acc.totalToYou += Number(booking.total_to_you || 0);
      acc.totalSupplier += Number(booking.total_supplier_cost || 0);
      acc.totalMargin += Number(booking.margin_total || 0);
      return acc;
    },
    {
      totalCustomer: 0,
      totalToYou: 0,
      totalSupplier: 0,
      totalMargin: 0,
    }
  );

  return { totals, ...summarizeChannels(activeBookings) };
}

type ChannelBooking = {
  booking_date: string | null;
  booking_source: string | null;
  channel_id: number | null;
  channels: { name: string | null } | { name: string | null }[] | null;
};

// Callers supply the latest non-cancelled version of each booking.
export function summarizeChannels(activeBookings: readonly ChannelBooking[]) {
  const channelStartDate = activeBookings.reduce<string | null>(
    (earliest, booking) =>
      booking.booking_date && (!earliest || booking.booking_date < earliest)
        ? booking.booking_date
        : earliest,
    null
  );

  const bookingsByChannelMap = new Map<string, { key: string; channel: string; count: number }>();

  for (const booking of activeBookings) {
    const channelId = Number(booking.channel_id);
    const source = (booking.booking_source || "").trim().replace(/\s+/g, " ");
    const hasChannelId = Number.isSafeInteger(channelId) && channelId > 0;
    const key = hasChannelId ? `id:${channelId}` : `name:${source.toLowerCase()}`;
    const channel = Array.isArray(booking.channels) ? booking.channels[0] : booking.channels;
    const stats = bookingsByChannelMap.get(key) ?? {
      key,
      channel: channel?.name || source || "Sconosciuto",
      count: 0,
    };
    stats.count += 1;
    bookingsByChannelMap.set(key, stats);
  }

  const bookingsByChannel = Array.from(bookingsByChannelMap.values())
    .sort((a, b) => b.count - a.count);

  return { bookingsByChannel, channelStartDate };
}
