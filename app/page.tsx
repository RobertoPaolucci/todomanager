export const dynamic = "force-dynamic";

import Link from "next/link";
import AppShell from "@/components/AppShell";
import SectionCard from "@/components/SectionCard";
import NotificationCenter from "@/components/NotificationCenter";
import CognanelloAvailabilityNotifications from "@/components/CognanelloAvailabilityNotifications";
import { buildDashboardAgenda } from "@/lib/dashboard-agenda";
import { getDashboardStats, summarizeChannels } from "@/lib/dashboard";
import { supabaseServer } from "@/lib/supabase-server";
import { getBookingHistoryIdentity } from "@/lib/bokun-booking-identity";
import GoogleCalendarAlertReadButton from "@/components/GoogleCalendarAlertReadButton";

function formatEuro(value: number) {
  return new Intl.NumberFormat("it-IT", {
    style: "currency",
    currency: "EUR",
    maximumFractionDigits: 2,
  }).format(value);
}

function formatDate(value: string | null) {
  if (!value) return "-";

  const [year, month, day] = String(value).split("-").map(Number);
  const d = new Date(year, (month || 1) - 1, day || 1);

  return new Intl.DateTimeFormat("it-IT", {
    day: "2-digit",
    month: "2-digit",
  }).format(d);
}

function formatDateFull(value: string | null) {
  if (!value) return "-";

  const [year, month, day] = String(value).split("-").map(Number);
  const d = new Date(year, (month || 1) - 1, day || 1);

  return new Intl.DateTimeFormat("it-IT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

function formatDateTimeRome(value: string | null) {
  if (!value) return "-";

  const d = new Date(value);

  if (Number.isNaN(d.getTime())) return "-";

  return new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

function formatHistoryPeriod(startDate: string | null) {
  if (!startDate) return "Periodo: tutto lo storico disponibile · data iniziale non disponibile";

  const [year, month, day] = startDate.split("-").map(Number);
  const formatted = new Intl.DateTimeFormat("it-IT", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(year, month - 1, day));

  return `Periodo: dal ${formatted} · tutto lo storico disponibile`;
}

function formatTime(value: string | null) {
  if (!value) return "-";
  return String(value).slice(0, 5);
}

function formatExperienceDateTime(row: {
  booking_date: string | null;
  booking_time: string | null;
}) {
  const date = formatDateFull(row.booking_date);
  const time = formatTime(row.booking_time);

  if (date === "-" && time === "-") return "-";
  if (time === "-") return date;

  return `${date} ore ${time}`;
}

function getMonthName(monthIndex: number) {
  const date = new Date(2024, monthIndex, 1);
  return new Intl.DateTimeFormat("it-IT", { month: "long" }).format(date);
}

function getShortMonthName(monthIndex: number) {
  const date = new Date(2024, monthIndex, 1);
  return new Intl.DateTimeFormat("it-IT", { month: "short" }).format(date);
}

function formatPercent(value: number | null) {
  if (value === null || !Number.isFinite(value)) return "-";

  return new Intl.NumberFormat("it-IT", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: "exceptZero",
  }).format(value) + "%";
}

function toLocalDateString(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(
    2,
    "0"
  )}`;
}

function annualPresenceChangeLabel(
  presence2025: number,
  presence2026: number,
  month: number,
  currentYear: number,
  currentMonth: number
) {
  if (currentYear < 2026 || (currentYear === 2026 && month > currentMonth)) {
    return null;
  }
  if (presence2025 === 0) return "n/d";

  const percent = Math.round(((presence2026 - presence2025) / presence2025) * 100);
  return `${percent > 0 ? "+" : ""}${percent === 0 ? 0 : percent}%`;
}

function googleImportStatusLabel(status: string | null) {
  switch (status) {
    case "pending":
      return "Nuova";
    case "rolled_back":
      return "Da reimportare";
    case "needs_review":
      return "Da verificare";
    case "possible_duplicate":
      return "Possibile doppione";
    case "gcal_cancelled":
      return "Cancellata da Google Calendar";
    default:
      return status || "Da controllare";
  }
}

function googleImportStatusClass(status: string | null) {
  switch (status) {
    case "pending":
    case "rolled_back":
      return "bg-amber-100 text-amber-900";
    case "needs_review":
    case "possible_duplicate":
    case "gcal_cancelled":
      return "bg-red-100 text-red-800";
    default:
      return "bg-zinc-100 text-zinc-700";
  }
}

function googleImportPeopleLabel(row: {
  adults: number | null;
  children: number | null;
  infants: number | null;
  booking_source?: string | null;
  notes?: string | null;
  original_title?: string | null;
}) {
  let adults = Number(row.adults || 0);
  let children = Number(row.children || 0);
  let infants = Number(row.infants || 0);
  let nonPayingAdults = 0;

  const sourceText = [
    row.booking_source,
    row.notes,
    row.original_title,
  ]
    .filter(Boolean)
    .join(" ");

  const isItalyOnABudget =
    /italy\s+on\s+a\s+budget/i.test(sourceText) ||
    /italy\s+budget\s+tour/i.test(sourceText);

  if (isItalyOnABudget) {
    const guideMatch = sourceText.match(
      /\+\s*(?:(\d+)\s*)?(?:guida|guide|driver|autista)\b/i
    );

    if (guideMatch) {
      nonPayingAdults = Math.max(1, Number(guideMatch[1] || 1));
    }
  }

  const tuscanTitle = String(row.notes || row.original_title || "").trim();
  const tuscanMatch = tuscanTitle.match(
    /^\s*(\d+)\s+pranzo\s+tuscan\s+escape\b/i
  );

  if (tuscanMatch) {
    const totalPresent = Math.max(0, Number(tuscanMatch[1] || 0));
    adults = Math.max(totalPresent - 1, 0);
    children = 0;
    infants = 0;
    nonPayingAdults = 1;
  }

  const total = adults + children + infants + nonPayingAdults;
  const parts = [`${total} pax`];

  if (adults > 0) parts.push(`${adults} adulti`);
  if (children > 0) parts.push(`${children} bambini`);
  if (infants > 0) parts.push(`${infants} infanti`);
  if (nonPayingAdults > 0) {
    parts.push(
      nonPayingAdults === 1
        ? "1 guida"
        : `${nonPayingAdults} guide`
    );
  }

  return parts.join(" · ");
}

function googleImportCustomerLabel(row: GoogleCalendarImportRow) {
  const sourceText = [row.booking_source, row.notes, row.original_title]
    .filter(Boolean)
    .join(" ");

  if (/italy\s+on\s+a\s+budget/i.test(sourceText) || /italy\s+budget\s+tour/i.test(sourceText)) {
    return "Italy";
  }

  if (/^\s*\d+\s+pranzo\s+tuscan\s+escape\b/i.test(String(row.notes || row.original_title || ""))) {
    return "Tuscan";
  }

  return row.customer_name || "";
}

type PageProps = {
  searchParams: Promise<{ m?: string; y?: string; allGcal?: string }>;
};

type GoogleCalendarImportRow = {
  id: number;
  booking_reference: string | null;
  booking_date: string | null;
  booking_time: string | null;
  customer_name: string | null;
  adults: number | null;
  children: number | null;
  infants: number | null;
  experience_id: number | null;
  channel_id: number | null;
  booking_source: string | null;
  import_status: string | null;
  original_title: string | null;
  notes: string | null;
  import_origin: string | null;
  gcal_updated_at: string | null;
  gcal_html_link: string | null;
  cancellation_review_required: boolean;
  dashboard_event_version?: string;
};


type DashboardBookingForMatch = {
  id: number;
  booking_reference: string | null;
  booking_date: string | null;
  booking_time: string | null;
  experience_id: number | null;
  channel_id: number | null;
  customer_name: string | null;
  is_cancelled: boolean | null;
};

type DashboardBooking = DashboardBookingForMatch & {
  bokun_booking_reference: string | null;
  business_unit_id: number | null;
  booking_source: string | null;
  channels: { name: string | null } | null;
  customer_payment_status: string | null;
  total_people: number | null;
  experience_name: string | null;
  total_to_you: number | string | null;
  total_supplier_cost: number | string | null;
};

function normalizeTextForMatch(value: string | null | undefined) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

type BusinessUnitTotals = {
  entrate: number;
  spese: number;
  totale: number;
  prenotazioni: number;
};

function emptyBusinessUnitTotals(): BusinessUnitTotals {
  return {
    entrate: 0,
    spese: 0,
    totale: 0,
    prenotazioni: 0,
  };
}

function getBookingAmounts(row: DashboardBooking) {
  const entrate = Number(row.total_to_you || 0);
  const spese = Number(row.total_supplier_cost || 0);

  return {
    entrate,
    spese,
    totale: entrate - spese,
  };
}

function addAmounts(target: BusinessUnitTotals, amounts: ReturnType<typeof getBookingAmounts>) {
  target.entrate += amounts.entrate;
  target.spese += amounts.spese;
  target.totale += amounts.totale;
  target.prenotazioni += 1;
}

function getYearMonthFromBookingDate(value: string | null | undefined) {
  if (!value) return null;

  const [year, month] = String(value).split("-").map(Number);

  if (!year || !month) return null;

  return { year, month };
}

function getBusinessUnitKey(
  booking: DashboardBooking,
  businessUnitNameById: Map<number, string>
) {
  const businessUnitName = businessUnitNameById.get(
    Number(booking.business_unit_id)
  );

  const normalized = normalizeTextForMatch(businessUnitName);

  if (normalized.includes("TOD")) return "todointheworld";

  if (
    normalized.includes("FMDQ") ||
    normalized.includes("FATTORIA") ||
    normalized.includes("MADONNA") ||
    normalized.includes("QUERCE")
  ) {
    return "fmdq";
  }

  return "altro";
}

function extractTodoReferenceCodes(value: string | null | undefined) {
  const text = normalizeTextForMatch(value);
  const matches = text.match(/\bT\d{5,}\b/g) ?? [];
  return Array.from(new Set(matches));
}

function googleSearchText(row: GoogleCalendarImportRow) {
  return [
    row.notes,
    row.original_title,
    row.customer_name,
    row.booking_reference,
  ]
    .filter(Boolean)
    .join(" ");
}

function buildReferenceCodeMap(bookings: DashboardBookingForMatch[]) {
  const map = new Map<string, DashboardBookingForMatch[]>();

  for (const booking of bookings) {
    const codes = extractTodoReferenceCodes(booking.booking_reference);

    for (const code of codes) {
      const current = map.get(code) ?? [];
      current.push(booking);
      map.set(code, current);
    }
  }

  return map;
}

function hasReferenceMatchFromGoogleTitle(
  row: GoogleCalendarImportRow,
  referenceCodeMap: Map<string, DashboardBookingForMatch[]>
) {
  const codes = extractTodoReferenceCodes(googleSearchText(row));

  for (const code of codes) {
    const candidates = referenceCodeMap.get(code) ?? [];
    const activeCandidates = candidates.filter(
      (booking) => booking.is_cancelled !== true
    );

    if (activeCandidates.length > 0) {
      return true;
    }
  }

  return false;
}

const DASHBOARD_NAME_STOP_WORDS = new Set([
  "ADULTO",
  "ADULTI",
  "BAMBINO",
  "BAMBINI",
  "BAMBINA",
  "NEONATO",
  "NEONATI",
  "INFANTE",
  "INFANTI",
  "PRANZO",
  "CENA",
  "TOUR",
  "CON",
  "ORE",
  "ALLE",
  "DA",
  "PER",
  "E",
  "IL",
  "LA",
  "LO",
  "GLI",
  "LE",
  "DI",
  "DEL",
  "DELLA",
  "DEI",
  "FATTORIA",
  "MADONNA",
  "QUERCE",
  "GOOGLE",
  "CALENDAR",
  "GCAL",
  "TOD",
]);

function nameTokens(value: string | null | undefined) {
  return normalizeTextForMatch(value)
    .split(" ")
    .filter((token) => {
      if (token.length < 3) return false;
      if (DASHBOARD_NAME_STOP_WORDS.has(token)) return false;
      if (/^\d+$/.test(token)) return false;
      if (/^T\d+$/i.test(token)) return false;
      if (/^GCAL$/i.test(token)) return false;
      return true;
    });
}

function hasUniqueNameMatchFromGoogleTitle(
  row: GoogleCalendarImportRow,
  bookings: DashboardBookingForMatch[]
) {
  const googleTokens = new Set(nameTokens(googleSearchText(row)));

  if (googleTokens.size === 0) return false;

  const candidates = bookings.filter((booking) => {
    if (booking.is_cancelled === true) return false;
    if (booking.booking_date !== row.booking_date) return false;

    const customerTokens = nameTokens(booking.customer_name);

    if (customerTokens.length === 0) return false;

    const matchedNameTokens = customerTokens.filter((token) =>
      googleTokens.has(token)
    );

    const hasStrongNameMatch =
      matchedNameTokens.length >= 2 ||
      (customerTokens.length === 1 && matchedNameTokens.length === 1);

    if (!hasStrongNameMatch) return false;

    const sameExperience =
      row.experience_id !== null && booking.experience_id === row.experience_id;

    const sameChannel =
      row.channel_id !== null && booking.channel_id === row.channel_id;

    return sameExperience || sameChannel;
  });

  return candidates.length === 1;
}

function isGoogleCalendarRowAlreadyManaged(
  row: GoogleCalendarImportRow,
  bookings: DashboardBookingForMatch[],
  referenceCodeMap: Map<string, DashboardBookingForMatch[]>
) {
  if (row.cancellation_review_required) return false;
  if (row.import_status === "gcal_cancelled") {
    return false;
  }

  return (
    hasReferenceMatchFromGoogleTitle(row, referenceCodeMap) ||
    hasUniqueNameMatchFromGoogleTitle(row, bookings)
  );
}


async function loadAllDashboardBookings(includeChannels = true) {
  const pageSize = 1000;
  const rows: DashboardBooking[] = [];

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabaseServer
      .from("bookings")
      .select(includeChannels ? `
        id, booking_date, booking_time, booking_reference, bokun_booking_reference,
        business_unit_id, is_cancelled, channel_id, booking_source, channels(name),
        customer_name, customer_payment_status, total_people, experience_id,
        experience_name, total_to_you, total_supplier_cost
      ` : "*")
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1)
      .returns<DashboardBooking[]>();

    if (error) {
      // A failed join must not hide the rest of the dashboard.
      if (includeChannels) return loadAllDashboardBookings(false);
      return { data: rows, error, includeChannels };
    }

    const page = data || [];
    if (includeChannels) rows.push(...page);
    else rows.push(...page.map((row) => ({ ...row, channels: null })));

    if (page.length < pageSize) {
      break;
    }
  }

  return { data: rows, error: null, includeChannels };
}

async function loadCanonicalAnnualPresence() {
  const pageSize = 1000;
  const rows: { id: number; event_date: string | null; effective_total_guests: number | null }[] = [];

  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabaseServer
      .from("google_calendar_operational_events")
      .select("id, event_date, effective_total_guests")
      .gte("event_date", "2025-01-01")
      .lt("event_date", "2027-01-01")
      .neq("gcal_event_status", "cancelled")
      .not("event_classification", "in", "(operational_block,test)")
      .order("id", { ascending: true })
      .range(from, from + pageSize - 1);

    if (error) return { data: [], error };
    const page = data || [];
    rows.push(...page);
    if (page.length < pageSize) break;
  }

  return { data: rows, error: null };
}

export default async function Home({ searchParams }: PageProps) {
  const params = await searchParams;
  const today = new Date();

  const selectedMonth = params.m ? Number(params.m) : today.getMonth() + 1;
  const selectedYear = params.y ? Number(params.y) : today.getFullYear();
  const showAllGoogleCalendarImports = params.allGcal === "1";

  const prevMonth = selectedMonth === 1 ? 12 : selectedMonth - 1;
  const prevYear = selectedMonth === 1 ? selectedYear - 1 : selectedYear;

  const nextMonth = selectedMonth === 12 ? 1 : selectedMonth + 1;
  const nextYear = selectedMonth === 12 ? selectedYear + 1 : selectedYear;

  const nomeMese = getMonthName(selectedMonth - 1);
  const lastDayOfMonth = new Date(selectedYear, selectedMonth, 0).getDate();

  const todayStr = today.toISOString().split("T")[0];

  const googleImportStatusesToShow = [
    "pending",
    "rolled_back",
    "needs_review",
    "possible_duplicate",
    "gcal_cancelled",
  ];

  function loadGoogleCalendarImports(withReadReceipts: boolean) {
    let query = supabaseServer
      .from(withReadReceipts ? "google_calendar_dashboard_alerts" : "google_calendar_import_review")
      .select("id, booking_reference, booking_date, booking_time, customer_name, adults, children, infants, experience_id, channel_id, booking_source, import_status, original_title, notes, import_origin, gcal_updated_at, gcal_html_link, cancellation_review_required" +
        (withReadReceipts ? ", dashboard_event_version" : ""));
    if (withReadReceipts) query = query.eq("dashboard_acknowledged", false);
    return query
      .eq("cancellation_reconciled", false)
      .eq("import_origin", "make")
      .or(`and(import_status.in.(${googleImportStatusesToShow.join(",")}),booking_date.gte.${todayStr}),cancellation_review_required.eq.true`)
      .order("id", { ascending: false })
      .limit(200).returns<GoogleCalendarImportRow[]>();
  }

  async function loadAlerts() {
    const result = await loadGoogleCalendarImports(true);
    if (!result.error) return { ...result, readReceiptsUnavailable: false };
    // Keep alerts visible on installations without read receipts.
    const fallback = await loadGoogleCalendarImports(false);
    return { ...fallback, readReceiptsUnavailable: true };
  }

  const [
    { data: bookings, error, includeChannels },
    { data: canonicalPresenceData, error: canonicalPresenceError },
    { data: businessUnitsData, error: businessUnitsError },
    { data: googleCalendarImportData, error: googleCalendarImportError, readReceiptsUnavailable },
  ] = await Promise.all([
    loadAllDashboardBookings(),
    loadCanonicalAnnualPresence(),
    supabaseServer.from("business_units").select("id, name").order("id", { ascending: true }),
    loadAlerts(),
  ]);

  if (error) console.error({ event: "dashboard_bookings_read_failed" });
  if (canonicalPresenceError) console.error({ event: "dashboard_calendar_presence_read_failed" });
  if (businessUnitsError) console.error({ event: "dashboard_business_units_read_failed" });
  if (googleCalendarImportError) console.error({ event: "dashboard_calendar_staging_read_failed" });

  const businessUnitNameById = new Map<number, string>();

  for (const unit of businessUnitsData || []) {
    businessUnitNameById.set(Number(unit.id), String(unit.name || ""));
  }

  const allBookings = bookings || [];

  const latestBookingByKey = new Map<string, DashboardBooking>();

  for (const booking of allBookings) {
    const reference = String(booking.booking_reference || "")
      .trim()
      .toUpperCase();

    const key = booking.bokun_booking_reference
      ? getBookingHistoryIdentity(booking)
      : reference ? `ref:${reference}` : `id:${booking.id}`;
    const current = latestBookingByKey.get(key);

    if (!current || Number(booking.id) > Number(current.id)) {
      latestBookingByKey.set(key, booking);
    }
  }

  const activeBookings = Array.from(latestBookingByKey.values());

  const monthlyPresence2025 = Array.from({ length: 12 }, () => 0);
  const monthlyBookings2025 = Array.from({ length: 12 }, () => 0);
  const monthlyPresence2026 = Array.from({ length: 12 }, () => 0);
  const monthlyBookings2026 = Array.from({ length: 12 }, () => 0);

  for (const row of canonicalPresenceData || []) {
    const yearMonth = getYearMonthFromBookingDate(row.event_date);
    if (!yearMonth || yearMonth.month < 1 || yearMonth.month > 12) continue;
    const presences = yearMonth.year === 2025 ? monthlyPresence2025
      : yearMonth.year === 2026 ? monthlyPresence2026 : null;
    const events = yearMonth.year === 2025 ? monthlyBookings2025
      : yearMonth.year === 2026 ? monthlyBookings2026 : null;
    if (!presences || !events) continue;
    events[yearMonth.month - 1] += 1;
    if (row.effective_total_guests !== null) {
      presences[yearMonth.month - 1] += Number(row.effective_total_guests);
    }
  }
  const selectedComparisonIndex = selectedMonth - 1;
  const selectedPresence2025 =
    monthlyPresence2025[selectedComparisonIndex] || 0;
  const selectedPresence2026 =
    monthlyPresence2026[selectedComparisonIndex] || 0;
  const selectedBookings2025 =
    monthlyBookings2025[selectedComparisonIndex] || 0;
  const selectedBookings2026 =
    monthlyBookings2026[selectedComparisonIndex] || 0;

  const selectedPresenceDifference =
    selectedPresence2026 - selectedPresence2025;
  const selectedBookingsDifference =
    selectedBookings2026 - selectedBookings2025;

  const selectedPresencePercent =
    selectedPresence2025 > 0
      ? (selectedPresenceDifference / selectedPresence2025) * 100
      : null;

  const selectedBookingsPercent =
    selectedBookings2025 > 0
      ? (selectedBookingsDifference / selectedBookings2025) * 100
      : null;

  const todayRomeParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(today)
    .split("-")
    .map(Number);

  const currentRomeYear = todayRomeParts[0];
  const currentRomeMonth = todayRomeParts[1];
  const currentRomeDay = todayRomeParts[2];

  const channelStats = includeChannels && !error
    ? summarizeChannels(activeBookings.filter((booking) => !booking.is_cancelled))
    : await getDashboardStats().catch(() => {
        console.error({ event: "dashboard_channel_history_read_failed" });
        return null;
      });
  const bookingsByChannel = channelStats?.bookingsByChannel ?? [];
  const maxChannelCount = Math.max(...bookingsByChannel.map((c) => c.count), 1);

  const selectedMonthIsCurrent =
    selectedYear === currentRomeYear && selectedMonth === currentRomeMonth;

  const comparisonCutoffDay = selectedMonthIsCurrent
    ? currentRomeDay
    : new Date(selectedYear, selectedMonth, 0).getDate();

  const comparisonCutoff2025 = toLocalDateString(
    2025,
    selectedMonth,
    Math.min(
      comparisonCutoffDay,
      new Date(2025, selectedMonth, 0).getDate()
    )
  );

  const comparisonCutoff2026 = toLocalDateString(
    2026,
    selectedMonth,
    Math.min(
      comparisonCutoffDay,
      new Date(2026, selectedMonth, 0).getDate()
    )
  );

  let monthToDatePresence2025 = 0;
  let monthToDateBookings2025 = 0;
  let monthToDatePresence2026 = 0;
  let monthToDateBookings2026 = 0;

  for (const row of canonicalPresenceData || []) {
    if (!row.event_date) continue;

    const yearMonth = getYearMonthFromBookingDate(row.event_date);

    if (
      yearMonth?.year === 2025 &&
      yearMonth.month === selectedMonth &&
      row.event_date <= comparisonCutoff2025
    ) {
      if (row.effective_total_guests !== null) {
        monthToDatePresence2025 += Number(row.effective_total_guests);
      }
      monthToDateBookings2025 += 1;
    }
  }

  for (const row of canonicalPresenceData || []) {
    if (!row.event_date) continue;

    const yearMonth = getYearMonthFromBookingDate(row.event_date);

    if (
      yearMonth?.year === 2026 &&
      yearMonth.month === selectedMonth &&
      row.event_date <= comparisonCutoff2026
    ) {
      if (row.effective_total_guests !== null) {
        monthToDatePresence2026 += Number(row.effective_total_guests);
      }
      monthToDateBookings2026 += 1;
    }
  }

  const monthToDatePresenceDifference =
    monthToDatePresence2026 - monthToDatePresence2025;
  const monthToDateBookingsDifference =
    monthToDateBookings2026 - monthToDateBookings2025;

  const monthToDatePresencePercent =
    monthToDatePresence2025 > 0
      ? (monthToDatePresenceDifference / monthToDatePresence2025) * 100
      : null;

  const monthToDateBookingsPercent =
    monthToDateBookings2025 > 0
      ? (monthToDateBookingsDifference / monthToDateBookings2025) * 100
      : null;

  const annualPresence2025 = monthlyPresence2025.reduce(
    (sum, value) => sum + value,
    0
  );
  const annualPresence2026 = monthlyPresence2026.reduce(
    (sum, value) => sum + value,
    0
  );
  const annualPresencePercent = annualPresence2025 === 0
    ? null
    : Math.round(((annualPresence2026 - annualPresence2025) / annualPresence2025) * 100);
  const annualPresencePercentLabel = annualPresencePercent === null
    ? "n/d"
    : `${annualPresencePercent > 0 ? "+" : ""}${annualPresencePercent === 0 ? 0 : annualPresencePercent}%`;

  const comparisonChartData = Array.from({ length: 12 }, (_, index) => ({
    label: getShortMonthName(index),
    month: index + 1,
    presence2025: monthlyPresence2025[index],
    presence2026: monthlyPresence2026[index],
  }));

  const comparisonMaxPresence = Math.max(
    ...comparisonChartData.flatMap((row) => [
      row.presence2025,
      row.presence2026,
    ]),
    1
  );

  const bookingsForGoogleCalendarMatch = activeBookings;

  const bookingsByDateForGoogleCalendarMatch = new Map<
    string,
    DashboardBookingForMatch[]
  >();

  for (const booking of bookingsForGoogleCalendarMatch) {
    if (!booking.booking_date) continue;

    const current =
      bookingsByDateForGoogleCalendarMatch.get(booking.booking_date) ?? [];

    current.push(booking);
    bookingsByDateForGoogleCalendarMatch.set(booking.booking_date, current);
  }

  const googleCalendarImportsRaw =
    ((googleCalendarImportData || []) as GoogleCalendarImportRow[]).map(row =>
      row.cancellation_review_required ? { ...row, import_status: "needs_review" } : row);

  const googleCalendarImports = googleCalendarImportsRaw
    .filter((row) => {
      if (!row.booking_date) return true;

      const bookingsForDate =
        bookingsByDateForGoogleCalendarMatch.get(row.booking_date) ?? [];
      const referenceCodeMap = buildReferenceCodeMap(bookingsForDate);

      return !isGoogleCalendarRowAlreadyManaged(
        row,
        bookingsForDate,
        referenceCodeMap
      );
    })
    .sort((a, b) => {
      const dateA = `${a.booking_date || "0000-00-00"}T${
        a.booking_time || "00:00:00"
      }`;
      const dateB = `${b.booking_date || "0000-00-00"}T${
        b.booking_time || "00:00:00"
      }`;

      const dateComparison = dateB.localeCompare(dateA);

      if (dateComparison !== 0) return dateComparison;

      return Number(b.id) - Number(a.id);
    });

  const urgentGoogleCalendarImports = googleCalendarImports.filter(
    (row) =>
      row.import_status === "needs_review" ||
      row.import_status === "possible_duplicate" ||
      row.import_status === "gcal_cancelled"
  );


  let meseEntrate = 0;
  let meseSpese = 0;
  let meseTotale = 0;

  const meseTodointheworld = emptyBusinessUnitTotals();
  const meseFmdq = emptyBusinessUnitTotals();
  const meseAltro = emptyBusinessUnitTotals();
  const meseReale = { total: 0, todointheworld: 0, fmdq: 0 };
  const todayRomeStr = toLocalDateString(
    currentRomeYear,
    currentRomeMonth,
    currentRomeDay
  );

  const agendaDays = buildDashboardAgenda(activeBookings, today);

  const expPaxCounts: Record<string, number> = {};
  let experienceStartDate: string | null = null;

  activeBookings.forEach((b) => {
    if (b.is_cancelled) return;

    const expName = b.experience_name || "Sconosciuta";
    const numPeople = Number(b.total_people || 0);
    expPaxCounts[expName] = (expPaxCounts[expName] || 0) + numPeople;

    if (b.booking_date && (!experienceStartDate || b.booking_date < experienceStartDate)) {
      experienceStartDate = b.booking_date;
    }

    if (b.booking_date) {
      const bookingYearMonth = getYearMonthFromBookingDate(b.booking_date);
      const amounts = getBookingAmounts(b);

      if (
        bookingYearMonth?.month === selectedMonth &&
        bookingYearMonth?.year === selectedYear
      ) {
        meseEntrate += amounts.entrate;
        meseSpese += amounts.spese;
        meseTotale += amounts.totale;

        const businessUnitKey = getBusinessUnitKey(b, businessUnitNameById);

        if (b.booking_date <= todayRomeStr) {
          meseReale.total += amounts.entrate;
          if (businessUnitKey === "todointheworld") {
            meseReale.todointheworld += amounts.entrate;
          } else if (businessUnitKey === "fmdq") {
            meseReale.fmdq += amounts.entrate;
          }
        }

        if (businessUnitKey === "todointheworld") {
          addAmounts(meseTodointheworld, amounts);
        } else if (businessUnitKey === "fmdq") {
          addAmounts(meseFmdq, amounts);
        } else {
          addAmounts(meseAltro, amounts);
        }
      }
    }
  });

  const marginePercentuale = meseTodointheworld.entrate === 0
    ? 0
    : ((meseTodointheworld.entrate - meseTodointheworld.spese) /
        meseTodointheworld.entrate) * 100;

  const bookingsByExperience = Object.entries(expPaxCounts)
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);

  const maxExpPax = Math.max(...bookingsByExperience.map((e) => e.count), 1);

  const chartData = Array.from({ length: 12 }, (_, i) => {
    const total = emptyBusinessUnitTotals();
    const todointheworld = emptyBusinessUnitTotals();
    const fmdq = emptyBusinessUnitTotals();

    for (const b of activeBookings) {
      if (!b.booking_date || b.is_cancelled) continue;

      const bookingYearMonth = getYearMonthFromBookingDate(b.booking_date);

      if (bookingYearMonth?.year !== selectedYear || bookingYearMonth.month !== i + 1) {
        continue;
      }

      const amounts = getBookingAmounts(b);
      addAmounts(total, amounts);

      const businessUnitKey = getBusinessUnitKey(b, businessUnitNameById);

      if (businessUnitKey === "todointheworld") {
        addAmounts(todointheworld, amounts);
      } else if (businessUnitKey === "fmdq") {
        addAmounts(fmdq, amounts);
      }
    }

    return {
      label: getShortMonthName(i),
      index: i + 1,
      total: total.entrate,
      todointheworld: todointheworld.entrate,
      fmdq: fmdq.entrate,
    };
  });

  const maxAbsChartValue = Math.max(
    ...chartData.flatMap((d) => [
      Math.abs(d.total),
      Math.abs(d.todointheworld),
      Math.abs(d.fmdq),
    ]),
    1
  );

  const selectedMonthChartData = chartData[selectedMonth - 1];

  const visibleGoogleCalendarImports = showAllGoogleCalendarImports
    ? googleCalendarImports
    : googleCalendarImports.slice(0, 8);

  const showAllGoogleCalendarHref = `/?m=${selectedMonth}&y=${selectedYear}&allGcal=1#google-calendar-imports`;
  const showFirstGoogleCalendarHref = `/?m=${selectedMonth}&y=${selectedYear}#google-calendar-imports`;

  return (
    <AppShell
      title="Dashboard"
      subtitle="Panoramica economica e operativa del gestionale"
    >
      <div className="grid items-start gap-4 lg:grid-cols-[1fr_360px] lg:gap-6">
        <div className="contents md:block md:space-y-6">
          <div className="order-3 mx-auto flex w-full max-w-md items-center justify-between rounded-2xl border border-zinc-200 bg-white p-2 shadow-sm md:order-none">
            <Link prefetch={false}
              href={`/?m=${prevMonth}&y=${prevYear}`}
              className="flex h-11 w-11 items-center justify-center rounded-xl transition hover:bg-zinc-100"
              aria-label="Mese precedente"
            >
              ←
            </Link>

            <div className="min-w-0 flex-1 px-2 text-center">
              <h2 className="truncate text-lg font-bold capitalize text-zinc-900">
                {nomeMese} {selectedYear}
              </h2>
              <p className="text-[11px] text-zinc-500 sm:text-xs">
                01/{String(selectedMonth).padStart(2, "0")}/{selectedYear} a{" "}
                {lastDayOfMonth}/{String(selectedMonth).padStart(2, "0")}/
                {selectedYear}
              </p>
            </div>

            <Link prefetch={false}
              href={`/?m=${nextMonth}&y=${nextYear}`}
              className="flex h-11 w-11 items-center justify-center rounded-xl transition hover:bg-zinc-100"
              aria-label="Mese successivo"
            >
              →
            </Link>
          </div>

          <div className="order-3 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-md md:order-none">
            <div className="bg-blue-600 px-4 py-3 text-center text-sm font-semibold text-white sm:text-base">
              Bilancio mensile
            </div>

            <div className="space-y-4 p-4 sm:p-6">
              <div className="flex items-center justify-between border-b border-zinc-100 pb-4">
                <span className="text-xl font-bold text-zinc-900 sm:text-2xl">
                  Totale
                </span>
                <span
                  className={`text-xl font-bold sm:text-2xl ${
                    meseTotale >= 0 ? "text-green-600" : "text-red-600"
                  }`}
                >
                  {formatEuro(meseTotale)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-base font-medium text-zinc-800 sm:text-lg">
                  Entrate
                </span>
                <span className="text-lg font-medium text-green-600 sm:text-xl">
                  {formatEuro(meseEntrate)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3">
                <span className="text-base font-medium text-zinc-800 sm:text-lg">
                  Spese
                </span>
                <span className="text-lg font-medium text-red-600 sm:text-xl">
                  -{formatEuro(meseSpese)}
                </span>
              </div>

              <div className="grid gap-3 border-t border-dashed border-zinc-200 pt-4">
                <div className="rounded-2xl border border-emerald-100 bg-emerald-50 p-3">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-emerald-800">
                    Todointheworld
                  </div>
                  <div
                    className={`mt-1 text-lg font-black ${
                      meseTodointheworld.totale >= 0
                        ? "text-emerald-700"
                        : "text-red-600"
                    }`}
                  >
                    {formatEuro(meseTodointheworld.totale)}
                  </div>
                  <div className="mt-1 text-[11px] text-emerald-900/80">
                    Entrate {formatEuro(meseTodointheworld.entrate)} · Spese {formatEuro(meseTodointheworld.spese)} · Margine {new Intl.NumberFormat("it-IT", {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 1,
                    }).format(marginePercentuale)}%
                  </div>
                </div>
              </div>

              {meseAltro.prenotazioni > 0 ? (
                <div className="rounded-xl border border-red-100 bg-red-50 px-3 py-2 text-[11px] font-semibold text-red-800">
                  Attenzione: {meseAltro.prenotazioni} prenotazioni del mese non hanno una contabilità riconosciuta. Sono comprese nel Totale, ma non in Todointheworld/FMDQ.
                </div>
              ) : null}

              <div className="mt-4 border-t border-dashed border-zinc-200 pt-5">
                <h3 className="mb-3 text-sm font-black text-zinc-900">
                  Entrate annuali previste – {selectedYear}
                </h3>
                <div className="mb-3 flex flex-wrap items-center gap-3 text-[11px] font-semibold text-zinc-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-sm bg-blue-600" />
                    Totale
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-sm bg-emerald-500" />
                    Todointheworld
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="h-3 w-3 rounded-sm bg-amber-500" />
                    FMDQ
                  </span>
                </div>

                <div className="flex h-28 items-stretch justify-between gap-1 sm:h-32">
                  {chartData.map((d, idx) => {
                    const isCurrentMonth = d.index === selectedMonth;
                    const bars = [
                      {
                        key: "total",
                        label: "Totale",
                        value: d.total,
                        className: "bg-blue-600",
                      },
                      {
                        key: "todointheworld",
                        label: "Todointheworld",
                        value: d.todointheworld,
                        className: "bg-emerald-500",
                      },
                      {
                        key: "fmdq",
                        label: "FMDQ",
                        value: d.fmdq,
                        className: "bg-amber-500",
                      },
                    ];

                    return (
                      <div
                        key={idx}
                        className="flex flex-1 flex-col justify-center"
                        title={`${d.label} · Totale ${formatEuro(d.total)} · Todointheworld ${formatEuro(d.todointheworld)} · FMDQ ${formatEuro(d.fmdq)}`}
                      >
                        <div className="flex flex-1 items-end gap-0.5">
                          {bars.map((bar) => {
                            const heightPct =
                              (Math.abs(bar.value) / maxAbsChartValue) * 100;

                            return bar.value > 0 ? (
                              <div
                                key={bar.key}
                                aria-label={`${bar.label} ${d.label}: ${formatEuro(bar.value)}`}
                                className={`w-full rounded-t-sm transition-all ${bar.className}`}
                                style={{ height: `${heightPct}%` }}
                              />
                            ) : (
                              <div key={bar.key} className="w-full" />
                            );
                          })}
                        </div>

                        <div className="my-0.5 h-px w-full bg-zinc-300" />

                        <div className="flex h-6 items-start gap-0.5">
                          {bars.map((bar) => {
                            const heightPct =
                              (Math.abs(bar.value) / maxAbsChartValue) * 100;

                            return bar.value < 0 ? (
                              <div
                                key={bar.key}
                                aria-label={`${bar.label} ${d.label}: ${formatEuro(bar.value)}`}
                                className={`w-full rounded-b-sm transition-all ${bar.className}`}
                                style={{ height: `${Math.min(heightPct, 100)}%` }}
                              />
                            ) : (
                              <div key={bar.key} className="w-full" />
                            );
                          })}
                        </div>

                        <div
                          className={`mt-1 text-center text-[9px] uppercase ${
                            isCurrentMonth
                              ? "font-bold text-blue-600"
                              : "text-zinc-500"
                          }`}
                        >
                          {d.label}
                        </div>
                      </div>
                    );
                  })}
                </div>

                <div className="mt-3 space-y-1 rounded-xl bg-zinc-50 px-3 py-2 text-[11px] text-zinc-500">
                  <div>
                    Reale fino a oggi: {" "}
                    <span className="font-bold text-zinc-800">
                      Totale {formatEuro(meseReale.total)}
                    </span>
                    {" · "}
                    <span className="font-bold text-emerald-700">
                      Todointheworld {formatEuro(meseReale.todointheworld)}
                    </span>
                    {" · "}
                    <span className="font-bold text-amber-700">
                      FMDQ {formatEuro(meseReale.fmdq)}
                    </span>
                  </div>
                  <div>
                    Previsto mese intero: {" "}
                    <span className="font-bold text-zinc-800">
                      Totale {formatEuro(selectedMonthChartData?.total || 0)}
                    </span>
                    {" · "}
                    <span className="font-bold text-emerald-700">
                      Todointheworld {formatEuro(selectedMonthChartData?.todointheworld || 0)}
                    </span>
                    {" · "}
                    <span className="font-bold text-amber-700">
                      FMDQ {formatEuro(selectedMonthChartData?.fmdq || 0)}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="order-3 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-md md:order-none">
            <div className="bg-zinc-800 px-4 py-3 text-center text-sm font-semibold text-white sm:text-base">
              Presenze 2025 vs 2026
            </div>

            <div className="space-y-5 p-4 sm:p-6">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-slate-100 p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-700">
                    {nomeMese} 2025 · mese intero
                  </div>
                  <div className="mt-1 text-3xl font-black text-slate-900">
                    {selectedPresence2025}
                  </div>
                  <div className="mt-1 text-xs text-slate-700">
                    {selectedBookings2025} prenotazioni
                  </div>
                </div>

                <div className="rounded-2xl border border-orange-200 bg-orange-50 p-4">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-orange-800">
                    {nomeMese} 2026 · mese intero
                  </div>
                  <div className="mt-1 text-3xl font-black text-orange-700">
                    {selectedPresence2026}
                  </div>
                  <div className="mt-1 text-xs text-orange-900/80">
                    {selectedBookings2026} prenotazioni
                  </div>
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div
                  className={`rounded-2xl border p-4 ${
                    selectedPresenceDifference >= 0
                      ? "border-emerald-100 bg-emerald-50"
                      : "border-red-100 bg-red-50"
                  }`}
                >
                  <div className="text-[11px] font-bold uppercase tracking-wide text-zinc-600">
                    Differenza presenze
                  </div>
                  <div
                    className={`mt-1 text-2xl font-black ${
                      selectedPresenceDifference >= 0
                        ? "text-emerald-700"
                        : "text-red-700"
                    }`}
                  >
                    {selectedPresenceDifference >= 0 ? "+" : ""}
                    {selectedPresenceDifference}
                  </div>
                  <div className="mt-1 text-xs font-semibold text-zinc-600">
                    {formatPercent(selectedPresencePercent)}
                  </div>
                </div>

                <div
                  className={`rounded-2xl border p-4 ${
                    selectedBookingsDifference >= 0
                      ? "border-emerald-100 bg-emerald-50"
                      : "border-red-100 bg-red-50"
                  }`}
                >
                  <div className="text-[11px] font-bold uppercase tracking-wide text-zinc-600">
                    Differenza prenotazioni
                  </div>
                  <div
                    className={`mt-1 text-2xl font-black ${
                      selectedBookingsDifference >= 0
                        ? "text-emerald-700"
                        : "text-red-700"
                    }`}
                  >
                    {selectedBookingsDifference >= 0 ? "+" : ""}
                    {selectedBookingsDifference}
                  </div>
                  <div className="mt-1 text-xs font-semibold text-zinc-600">
                    {formatPercent(selectedBookingsPercent)}
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-zinc-200 bg-zinc-50 p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="text-sm font-black text-zinc-900">
                      Mese alla data di visualizzazione
                    </div>
                    <div className="mt-1 text-xs text-zinc-500">
                      Dal 1° al {comparisonCutoffDay} {nomeMese}, confronto allo stesso giorno
                    </div>
                  </div>

                  <div className="rounded-full bg-white px-3 py-1 text-[11px] font-bold text-zinc-700 ring-1 ring-zinc-200">
                    fino al {String(comparisonCutoffDay).padStart(2, "0")}/
                    {String(selectedMonth).padStart(2, "0")}
                  </div>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl border border-slate-200 bg-white p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-slate-600">
                      2025 alla stessa data
                    </div>
                    <div className="mt-1 text-xl font-black text-slate-900">
                      {monthToDatePresence2025} presenze
                    </div>
                    <div className="mt-1 text-xs text-slate-600">
                      {monthToDateBookings2025} prenotazioni
                    </div>
                  </div>

                  <div className="rounded-xl border border-orange-200 bg-white p-3">
                    <div className="text-[10px] font-bold uppercase tracking-wide text-orange-700">
                      2026 alla stessa data
                    </div>
                    <div className="mt-1 text-xl font-black text-orange-700">
                      {monthToDatePresence2026} presenze
                    </div>
                    <div className="mt-1 text-xs text-orange-700">
                      {monthToDateBookings2026} prenotazioni
                    </div>
                  </div>
                </div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  <div
                    className={`rounded-xl px-3 py-3 ${
                      monthToDatePresenceDifference >= 0
                        ? "bg-emerald-50 text-emerald-800"
                        : "bg-red-50 text-red-800"
                    }`}
                  >
                    <div className="text-[10px] font-bold uppercase tracking-wide">
                      Differenza presenze
                    </div>
                    <div className="mt-1 text-lg font-black">
                      {monthToDatePresenceDifference >= 0 ? "+" : ""}
                      {monthToDatePresenceDifference} ·{" "}
                      {formatPercent(monthToDatePresencePercent)}
                    </div>
                  </div>

                  <div
                    className={`rounded-xl px-3 py-3 ${
                      monthToDateBookingsDifference >= 0
                        ? "bg-emerald-50 text-emerald-800"
                        : "bg-red-50 text-red-800"
                    }`}
                  >
                    <div className="text-[10px] font-bold uppercase tracking-wide">
                      Differenza prenotazioni
                    </div>
                    <div className="mt-1 text-lg font-black">
                      {monthToDateBookingsDifference >= 0 ? "+" : ""}
                      {monthToDateBookingsDifference} ·{" "}
                      {formatPercent(monthToDateBookingsPercent)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="border-t border-dashed border-zinc-200 pt-5">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-black text-zinc-900">
                      Grafico annuale delle presenze
                    </div>
                    <div className="mt-1 text-xs text-zinc-500">
                      Confronto mensile delle presenze Google Calendar 2025 e 2026
                    </div>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] font-semibold text-zinc-600">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3 w-3 rounded-sm bg-slate-500" />
                      2025
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3 w-3 rounded-sm bg-orange-500" />
                      2026
                    </span>
                  </div>
                </div>

                <div className="overflow-x-auto">
                <div className="flex h-56 min-w-[660px] items-end justify-between gap-1 border-b border-zinc-200 px-1 pt-6 sm:h-64 sm:gap-2">
                  {comparisonChartData.map((row) => {
                    const height2025 =
                      (row.presence2025 / comparisonMaxPresence) * 100;
                    const height2026 =
                      (row.presence2026 / comparisonMaxPresence) * 100;
                    const isSelected = row.month === selectedMonth;
                    const changeLabel = annualPresenceChangeLabel(
                      row.presence2025,
                      row.presence2026,
                      row.month,
                      currentRomeYear,
                      currentRomeMonth
                    );

                    return (
                      <div
                        key={row.month}
                        className="flex h-full min-w-0 flex-1 flex-col justify-end"
                        title={`${row.label} · 2025: ${row.presence2025} presenze · 2026: ${row.presence2026} presenze`}
                      >
                        <div className="relative flex min-h-0 flex-1 items-end justify-center gap-0.5 sm:gap-1">
                          {changeLabel !== null ? (
                            <span
                              className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] font-bold leading-4 text-zinc-700"
                              style={{ bottom: `calc(${Math.max(height2025, height2026)}% + 6px)` }}
                              aria-label={`${row.label}: variazione presenze 2026 rispetto al 2025 ${changeLabel}`}
                            >
                              {changeLabel}
                            </span>
                          ) : null}
                          <div
                            className="w-1/2 rounded-t bg-slate-500 transition-all"
                            style={{
                              height: `${height2025}%`,
                              minHeight: row.presence2025 > 0 ? "3px" : "0",
                            }}
                          />
                          <div
                            className="w-1/2 rounded-t bg-orange-500 transition-all"
                            style={{
                              height: `${height2026}%`,
                              minHeight: row.presence2026 > 0 ? "3px" : "0",
                            }}
                          />
                        </div>

                        <div
                          className={`mt-2 truncate text-center text-[9px] uppercase sm:text-[10px] ${
                            isSelected
                              ? "font-black text-orange-700"
                              : "text-zinc-500"
                          }`}
                        >
                          {row.label}
                        </div>
                      </div>
                    );
                  })}
                </div>
                </div>

                <div className="mt-4 grid gap-3 sm:grid-cols-2">
                  <div className="rounded-xl bg-slate-100 px-3 py-3 text-sm text-slate-900">
                    Totale 2025:{" "}
                    <span className="font-black">{annualPresence2025}</span>{" "}
                    presenze
                  </div>

                  <div className="rounded-xl bg-orange-50 px-3 py-3 text-sm text-orange-900">
                    Totale 2026:{" "}
                    <span className="font-black">{annualPresence2026}</span>{" "}
                    presenze{" "}
                    <span
                      className="inline-block whitespace-nowrap text-xs font-bold"
                      aria-label={`Variazione totale 2026 rispetto al 2025: ${annualPresencePercentLabel}`}
                    >
                      ({annualPresencePercentLabel})
                    </span>
                  </div>
                </div>

                {canonicalPresenceError ? (
                  <div className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-semibold text-red-800">
                    Lo storico Google Calendar non è stato caricato:{" "}
                    {canonicalPresenceError.message}
                  </div>
                ) : null}
              </div>
            </div>
          </div>

          <div className="order-3 md:order-none">
          <SectionCard title="Esperienze più vendute (Pax Totali, Storico)">
            <p className="-mt-2 mb-4 text-sm text-zinc-500">
              {formatHistoryPeriod(experienceStartDate)}
            </p>
            <div className="space-y-4 pt-1">
              {bookingsByExperience.map((item) => (
                <div key={item.name} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate pr-2 font-medium text-zinc-800">
                      {item.name}
                    </span>
                    <span className="shrink-0 font-bold text-zinc-900">
                      {item.count} Pax
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-100">
                    <div
                      className="h-full rounded-full bg-emerald-600"
                      style={{ width: `${(item.count / maxExpPax) * 100}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </SectionCard>
          </div>

          <div className="order-3 md:order-none">
          <SectionCard title="Prenotazioni per canale (Storico)">
            <p className="-mt-2 mb-4 text-sm text-zinc-500" role={channelStats ? undefined : "alert"}>
              {channelStats
                ? formatHistoryPeriod(channelStats.channelStartDate)
                : "Impossibile caricare lo storico delle prenotazioni per canale."}
            </p>
            <div className="space-y-4 pt-1">
              {bookingsByChannel.map((item) => (
                <div key={item.key} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <span className="truncate font-medium text-zinc-800">
                      {item.channel}
                    </span>
                    <span className="shrink-0 font-bold text-zinc-900">
                      {item.count}
                    </span>
                  </div>
                  <div className="h-2.5 w-full overflow-hidden rounded-full bg-zinc-100">
                    <div
                      className="h-full rounded-full bg-zinc-800"
                      style={{
                        width: `${(item.count / maxChannelCount) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </SectionCard>
          </div>
        </div>

        <div className="contents md:block md:space-y-6">
          <div id="google-calendar-imports" className="order-1 md:order-none">
          <SectionCard title="📥 Nuove da Google Calendar">
            <div className="space-y-3">
              {readReceiptsUnavailable && (
                <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-800">
                  Presa visione temporaneamente non disponibile. Gli avvisi restano visibili.
                </p>
              )}
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-black text-amber-900">
                      {googleCalendarImports.length} da controllare
                    </div>
                    <div className="mt-1 text-xs text-amber-800">
                      {urgentGoogleCalendarImports.length > 0
                        ? `${urgentGoogleCalendarImports.length} richiedono attenzione`
                        : "Solo nuove righe arrivate da Make"}
                    </div>
                  </div>

                  <Link prefetch={false}
                    href="/import/google-calendar?excludeHorseback=1"
                    className="shrink-0 rounded-xl bg-amber-600 px-3 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-amber-700"
                  >
                    Apri
                  </Link>
                </div>
              </div>

              {googleCalendarImports.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-zinc-200 bg-zinc-50 p-5 text-center text-sm text-zinc-500">
                  Nessuna nuova prenotazione Google Calendar arrivata da Make.
                </div>
              ) : (
                <div className="space-y-2">
                  {visibleGoogleCalendarImports.map((row) => {
                    const title = row.notes || row.original_title || "Senza titolo";
                    const importDateHref = row.booking_date
                      ? `/import/google-calendar?date=${row.booking_date}&excludeHorseback=1`
                      : "/import/google-calendar?excludeHorseback=1";

                    return (
                      <div
                        key={row.id}
                        className={`rounded-xl border px-2.5 py-2 ${
                          row.import_status === "needs_review" ||
                          row.import_status === "possible_duplicate" ||
                          row.import_status === "gcal_cancelled"
                            ? "border-red-200 bg-red-50"
                            : "border-zinc-200 bg-white"
                        }`}
                      >
                        <div className="text-sm font-bold leading-tight text-zinc-900">
                          <span
                            className={`mr-2 inline-flex rounded-full px-2 py-0.5 align-middle text-[9px] font-bold ${googleImportStatusClass(
                              row.import_status
                            )}`}
                          >
                            {googleImportStatusLabel(row.import_status)}
                          </span>
                          <span className="align-middle">{title}</span>
                        </div>

                        <div className="mt-1.5 text-xs font-bold leading-tight text-zinc-900">
                          Esperienza: {formatExperienceDateTime(row)}
                        </div>

                        <div className="mt-0.5 text-[11px] leading-tight text-zinc-500">
                          Evento GCal: {formatDateTimeRome(row.gcal_updated_at)}
                        </div>

                        <div className="mt-1.5 text-[11px] leading-tight text-zinc-500">
                          {googleImportPeopleLabel(row)}
                          {row.booking_source ? ` · ${row.booking_source}` : ""}
                          {googleImportCustomerLabel(row)
                            ? ` · ${googleImportCustomerLabel(row)}`
                            : ""}
                        </div>

                        <div className="mt-2 flex flex-wrap items-start gap-2">
                          <Link prefetch={false}
                            href={importDateHref}
                            className="inline-flex rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-zinc-800 shadow-sm transition hover:bg-zinc-100"
                          >
                            Apri import del giorno
                          </Link>
                          {!readReceiptsUnavailable && row.dashboard_event_version && (
                            <GoogleCalendarAlertReadButton alertId={row.id} eventVersion={row.dashboard_event_version} />
                          )}
                        </div>
                      </div>
                    );
                  })}

                  {googleCalendarImports.length > 8 ? (
                    <Link prefetch={false}
                      href={
                        showAllGoogleCalendarImports
                          ? showFirstGoogleCalendarHref
                          : showAllGoogleCalendarHref
                      }
                      className="block rounded-2xl border border-zinc-200 bg-zinc-50 p-3 text-center text-xs font-bold text-zinc-700 transition hover:bg-zinc-100"
                    >
                      {showAllGoogleCalendarImports
                        ? "Mostra solo le prime 8"
                        : `Vedi tutte le altre ${googleCalendarImports.length - 8}`}
                    </Link>
                  ) : null}
                </div>
              )}
            </div>
          </SectionCard>
          </div>

          <div className="order-2 md:order-none">
            <NotificationCenter />
          </div>

          <div className="order-4 md:order-none">
            <CognanelloAvailabilityNotifications />
          </div>

          <div className="order-4 md:order-none">
          <SectionCard title="Agenda (Prossimi 3 giorni)">
            <div className="space-y-5">
              {agendaDays.map((day) => (
                <div key={day.date} className="min-w-0 space-y-3">
                  <h3 className="border-b border-zinc-200 pb-1 text-xs font-black uppercase tracking-wide text-zinc-900">
                    {day.label} &mdash; {formatDate(day.date)}
                  </h3>
                  {day.experiences.length === 0 && (
                    <p className="text-xs text-zinc-500">Nessun arrivo in programma.</p>
                  )}
                  {day.experiences.map((experience) => (
                    <div key={experience.key} className="min-w-0 space-y-2">
                      <h4 className="break-words text-xs font-bold text-zinc-700">{experience.name}</h4>
                      <div className="space-y-3 md:hidden">
                        {experience.bookings.map((booking) => {
                          return (
                            <div
                              key={booking.id}
                              className="rounded-2xl border border-zinc-100 bg-zinc-50/70 p-3"
                            >
                              <div className="flex items-start justify-between gap-3">
                                <div>
                                  <div className="mt-0.5 text-xs text-zinc-500">
                                    {booking.booking_time
                                      ? booking.booking_time.slice(0, 5)
                                      : "-"}
                                  </div>
                                </div>

                                <Link prefetch={false}
                                  href={`/prenotazioni/${booking.id}/modifica`}
                                  className={`rounded-lg px-2.5 py-1 text-[10px] font-bold uppercase ${
                                    booking.customer_payment_status === "paid"
                                      ? "bg-green-100 text-green-700"
                                      : "bg-red-100 text-red-700"
                                  }`}
                                >
                                  {booking.customer_payment_status === "paid"
                                    ? "Pagato"
                                    : "Incassa"}
                                </Link>
                              </div>

                              <div className="mt-3 space-y-1">
                                <Link prefetch={false}
                                  href={`/prenotazioni?highlight=${booking.id}`}
                                  className="block text-sm font-bold text-zinc-900"
                                >
                                  {booking.customer_name || "Cliente senza nome"}
                                </Link>
                              </div>

                              <div className="mt-3 flex flex-wrap items-center gap-2">
                                <span className="rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-zinc-700 ring-1 ring-zinc-200">
                                  {booking.total_people || 0} pax
                                </span>

                                {booking.booking_source ? (
                                  <span className="rounded-lg border border-slate-200 bg-slate-100 px-2 py-1 text-[10px] font-bold uppercase tracking-tight text-slate-900">
                                    {booking.booking_source}
                                  </span>
                                ) : null}
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <div className="hidden overflow-hidden md:block">
                        <table className="w-full table-fixed text-left text-sm">
                          <colgroup>
                            <col className="w-[50px]" />
                            <col className="w-[30px]" />
                            <col className="w-auto" />
                            <col className="w-[60px]" />
                          </colgroup>
                          <thead className="border-b border-zinc-200 text-[10px] font-bold uppercase text-zinc-500">
                            <tr>
                              <th className="py-2">Ora</th>
                              <th className="py-2 text-center">Pax</th>
                              <th className="py-2">Cliente</th>
                              <th className="py-2 text-right">Stato</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-100">
                            {experience.bookings.map((booking) => {
                              return (
                                <tr
                                  key={booking.id}
                                  className="group transition-colors hover:bg-zinc-50"
                                >
                                  <td className="py-3 pr-1 align-top">
                                    <div className="mt-0.5 text-[10px] text-zinc-500">
                                      {booking.booking_time
                                        ? booking.booking_time.slice(0, 5)
                                        : "-"}
                                    </div>
                                  </td>

                                  <td className="py-3 pr-1 text-center align-top">
                                    <div className="text-xs font-bold text-zinc-700">
                                      {booking.total_people}
                                    </div>
                                  </td>

                                  <td className="py-3 pr-2 align-top">
                                    <div className="flex min-w-0 flex-col">
                                      <Link prefetch={false}
                                        href={`/prenotazioni?highlight=${booking.id}`}
                                        className="truncate text-[13px] font-bold text-zinc-900 hover:underline"
                                      >
                                        {booking.customer_name}
                                      </Link>
                                      <div className="mt-0.5 flex flex-wrap items-center gap-x-1.5 gap-y-1">
                                        {booking.booking_source && (
                                          <span className="inline-block shrink-0 rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[8px] font-bold uppercase tracking-tight text-slate-900">
                                            {booking.booking_source}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  </td>

                                  <td className="py-3 text-right align-top">
                                    <Link prefetch={false}
                                      href={`/prenotazioni/${booking.id}/modifica`}
                                      className={`inline-block rounded-lg px-2 py-1 text-[9px] font-bold uppercase transition hover:scale-105 ${
                                        booking.customer_payment_status === "paid"
                                          ? "bg-green-100 text-green-700"
                                          : "bg-red-100 text-red-700"
                                      }`}
                                    >
                                      {booking.customer_payment_status === "paid"
                                        ? "Pagato"
                                        : "Incassa"}
                                    </Link>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </SectionCard>
          </div>
        </div>
      </div>
    </AppShell>
  );
}
