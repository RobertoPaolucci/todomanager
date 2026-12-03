import { matchesWebhookSecret, webhookDiagnostic } from "@/lib/webhook-security";
import { extractAirbnbBookingData, inspectBookingLink, preserveAirbnbStagingLink, preserveViatorStagingLink, resolveGoogleBokunLink } from "@/lib/google-calendar-booking-link.mjs";
import { NextRequest, NextResponse } from "next/server";
import { revalidatePath } from "next/cache";
import { createClient } from "@supabase/supabase-js";
import { isTuscanEscapeBlockRow, TUSCAN_ESCAPE_STAGING_DEFAULTS } from "@/lib/google-calendar-tuscan-escape";
import { normalizeGoogleCalendarObservation } from "@/lib/google-calendar-observation.mjs";
import { syncGoogleCalendarObservation } from "@/lib/google-calendar-canonical-sync.mjs";
import { reconcileTuscanBooking } from "@/lib/google-calendar-tuscan-reconciliation.mjs";
import { effectiveFmdqInvoiceRates } from "@/lib/booking-pricing";

export const dynamic = "force-dynamic";

type ChannelRow = {
  id: number;
  name: string;
  type: string | null;
};

type ParsedStart = {
  isValid: boolean;
  isAllDay: boolean;
  bookingDate: string;
  bookingTime: string;
};

type WebhookPayload = {
  secret?: string;
  event_id?: string;
  id?: string;
  uid?: string;
  status?: string;
  title?: string;
  summary?: string;
  description?: string;
  notes?: string;
  start?: any;
  start_date?: string;
  startDate?: string;
  start_datetime?: string;
  startDateTime?: string;
  end?: any;
  updated?: string;
  htmlLink?: string;
  calendar_id?: string;
  calendarId?: string;
  all_day?: boolean;
  allDay?: boolean;
};

const EXPERIENCE_IDS = {
  COOKING_CLASS: 5,
  PRANZO: 7,
  CAVALLO: 8,
  CENA: 10,
  QUAD_3_ORE: 11,
  QUAD_1_ORA: 14,
  E_BIKE: 15,
  TAGLIERE: 16,
};

function getSupabaseAdmin() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Mancano NEXT_PUBLIC_SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY."
    );
  }

  return createClient(supabaseUrl, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

function normalize(value?: string | null) {
  return String(value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanSpaces(value?: string | null) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function sanitizeForReference(value: string) {
  return String(value)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, "")
    .slice(0, 48);
}

function parseBoolean(value: unknown) {
  if (typeof value === "boolean") return value;
  const text = normalize(String(value ?? ""));
  return text === "true" || text === "1" || text === "yes";
}

function getEventId(payload: WebhookPayload) {
  return cleanSpaces(payload.event_id || payload.id || payload.uid || "");
}

function getTitle(payload: WebhookPayload) {
  return cleanSpaces(payload.title || payload.summary || "");
}

function getStatus(payload: WebhookPayload) {
  return normalize(payload.status || "");
}

function getStartValue(payload: WebhookPayload) {
  if (typeof payload.start_datetime === "string") return payload.start_datetime;
  if (typeof payload.startDateTime === "string") return payload.startDateTime;
  if (typeof payload.start === "string") return payload.start;

  if (payload.start && typeof payload.start === "object") {
    if (typeof payload.start.dateTime === "string") return payload.start.dateTime;
    if (typeof payload.start.datetime === "string") return payload.start.datetime;
    if (typeof payload.start.date === "string") return payload.start.date;
  }

  if (typeof payload.start_date === "string") return payload.start_date;
  if (typeof payload.startDate === "string") return payload.startDate;

  return "";
}

function parseDateToIso(value?: string | null) {
  const raw = cleanSpaces(value);
  if (!raw) return null;

  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;

  return date.toISOString();
}

function getGoogleCalendarUpdatedAt(payload: WebhookPayload) {
  return parseDateToIso(payload.updated);
}

function getGoogleCalendarHtmlLink(payload: WebhookPayload) {
  return cleanSpaces(payload.htmlLink || "");
}

function getRomeDateTimeFromDate(date: Date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const get = (type: string) =>
    parts.find((part) => part.type === type)?.value ?? "";

  let hour = get("hour");
  if (hour === "24") hour = "00";

  return {
    bookingDate: `${get("year")}-${get("month")}-${get("day")}`,
    bookingTime: `${hour}:${get("minute")}`,
  };
}

function parseStart(payload: WebhookPayload): ParsedStart {
  const raw = cleanSpaces(getStartValue(payload));
  const explicitAllDay =
    parseBoolean(payload.all_day) || parseBoolean(payload.allDay);

  if (!raw) {
    return {
      isValid: false,
      isAllDay: false,
      bookingDate: "",
      bookingTime: "",
    };
  }

  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw);
  const hasTime = raw.includes("T");

  if (explicitAllDay || isDateOnly || !hasTime) {
    return {
      isValid: true,
      isAllDay: true,
      bookingDate: raw.slice(0, 10),
      bookingTime: "",
    };
  }

  const hasExplicitTimezone = /(?:z|[+-]\d{2}:?\d{2})$/i.test(raw);

  if (hasExplicitTimezone) {
    const date = new Date(raw);

    if (Number.isNaN(date.getTime())) {
      return {
        isValid: false,
        isAllDay: false,
        bookingDate: "",
        bookingTime: "",
      };
    }

    const romeDateTime = getRomeDateTimeFromDate(date);

    return {
      isValid: true,
      isAllDay: false,
      bookingDate: romeDateTime.bookingDate,
      bookingTime: romeDateTime.bookingTime,
    };
  }

  const localMatch = raw.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})/);

  if (!localMatch) {
    return {
      isValid: false,
      isAllDay: false,
      bookingDate: "",
      bookingTime: "",
    };
  }

  return {
    isValid: true,
    isAllDay: false,
    bookingDate: localMatch[1],
    bookingTime: `${localMatch[2]}:${localMatch[3]}`,
  };
}

function parsePeople(title: string) {
  const text = cleanSpaces(title);

  // Regola Tuscan Escape:
  // "9 Pranzo tuscan escape" significa 8 clienti paganti + 1 guida.
  const tuscanEscapeMatch = text.match(
    /^\s*(\d+)\s+pranzo\s+tuscan\s+escape\b/i
  );

  if (tuscanEscapeMatch) {
    const totalPresent = Math.max(0, Number(tuscanEscapeMatch[1] || 0));

    return {
      adults: Math.max(totalPresent - 1, 0),
      children: 0,
      infants: 0,
    };
  }

  const match = text.match(
    /^\s*(\d+)(?:\s*\+\s*(\d+)(?:\s*(bambin[aoie]*|child|children|neonat[oi]?|infant[is]?|guida|guide|driver|autista))?)?/i
  );

  if (!match) return null;

  const adults = Math.max(0, Number(match[1] || 0));
  const plusNumber = Math.max(0, Number(match[2] || 0));
  const plusLabel = normalize(match[3] || "");

  let children = 0;
  let infants = 0;

  if (plusNumber > 0) {
    if (plusLabel.includes("neonat") || plusLabel.includes("infant")) {
      infants = plusNumber;
    } else if (
      plusLabel.includes("guida") ||
      plusLabel.includes("guide") ||
      plusLabel.includes("driver") ||
      plusLabel.includes("autista")
    ) {
      children = 0;
    } else {
      children = plusNumber;
    }
  }

  return {
    adults,
    children,
    infants,
  };
}

function extractNonPayingAdults(title: string) {
  const text = cleanSpaces(title);

  if (/^\s*\d+\s+pranzo\s+tuscan\s+escape\b/i.test(text)) {
    return 1;
  }

  const match = text.match(
    /\+\s*(?:(\d+)\s*)?(?:guida|guide|driver|autista)\b/i
  );

  if (!match) return 0;

  const parsed = Number(match[1] || 1);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function detectExperienceId(title: string) {
  const text = normalize(title);

  if (text.includes("cooking class") || text.includes("cooking")) {
    return EXPERIENCE_IDS.COOKING_CLASS;
  }

  if (text.includes("cena")) return EXPERIENCE_IDS.CENA;

  if (
    text.includes("cavallo") ||
    text.includes("cavalli") ||
    text.includes("horse")
  ) {
    return EXPERIENCE_IDS.CAVALLO;
  }

  if (text.includes("quad")) {
    if (
      text.includes("1 ora") ||
      text.includes("1h") ||
      text.includes("1 h") ||
      text.includes("quad 1")
    ) {
      return EXPERIENCE_IDS.QUAD_1_ORA;
    }

    return EXPERIENCE_IDS.QUAD_3_ORE;
  }

  if (
    text.includes("e-bike") ||
    text.includes("ebike") ||
    text.includes("e bike") ||
    text.includes("bike")
  ) {
    return EXPERIENCE_IDS.E_BIKE;
  }

  if (
    text.includes("tagliere") ||
    text.includes("bruschette") ||
    text.includes("italy on a budget") ||
    text.includes("italy budget tour")
  ) {
    return EXPERIENCE_IDS.TAGLIERE;
  }

  if (
    text.includes("pranzo") ||
    text.includes("curioseety") ||
    text.includes("viator") ||
    text.includes("airbnb")
  ) {
    return EXPERIENCE_IDS.PRANZO;
  }

  if (/^\s*\d+/.test(text)) return EXPERIENCE_IDS.PRANZO;

  return null;
}

function detectChannelLabel(title: string) {
  const text = normalize(title);

  if (text.includes("curioseety")) return "Curioseety";

  if (
    text.includes("italy on a budget") ||
    text.includes("italy budget tour") ||
    text.includes("italy on a budget tours")
  ) {
    return "Italy on a Budget Tours";
  }

  if (text.includes("tuscan escape")) return "Tuscan Escape";
  if (text.includes("sireontours")) return "Sireontours";
  if (text.includes("moscadella")) return "La Moscadella";
  if (text.includes("villa poggiano")) return "Villa Poggiano";
  if (text.includes("cesarine")) return "Cesarine";
  if (text.includes("anastasiya")) return "Anastasiya";
  if (text.includes("evolution travel")) return "Evolution Travel";
  if (text.includes("san bartolomeo")) return "San Bartolomeo";
  if (text.includes("umbriaction")) return "Umbriaction";
  if (text.includes("b-italian") || text.includes("b italian")) return "B-Italian";
  if (text.includes("michelangelo tour")) return "Michelangelo Tour";
  if (text.includes("paloma my luxury drive")) return "Paloma My Luxury Drive";

  if (/\btod[-\s]?[a-z0-9]*/i.test(title) || text.includes("todointheworld")) {
    return "ToDoInTheWorld";
  }

  if (text.includes("viator") || /\bvia-[a-z0-9]+/i.test(title)) {
    return "Viator";
  }

  if (text.includes("airbnb")) return "Airbnb";
  if (text.includes("freedome")) return "Freedome";

  if (
    text.includes("getyourguide") ||
    text.includes("get your guide") ||
    text.includes("gyg")
  ) {
    return "GetYourGuide";
  }

  if (
    text.includes("fmdq") ||
    text.includes("fattoria madonna della querce")
  ) {
    return "Fattoria Madonna della Querce";
  }

  return "Fattoria Madonna della Querce";
}

function normalizeChannelKey(value: string) {
  return normalize(value).replace(/[^a-z0-9]/g, "");
}

function channelMatchesLabel(channel: ChannelRow, label: string) {
  const channelKey = normalizeChannelKey(channel.name);
  const labelKey = normalizeChannelKey(label);

  if (channelKey === labelKey) return true;

  if (labelKey === "todointheworld") {
    return (
      channelKey.includes("todointheworld") ||
      channelKey.includes("todo") ||
      channelKey.includes("tod")
    );
  }

  if (labelKey === "fattoriamadonnadellaquerce") {
    return (
      channelKey.includes("fattoriamadonnadellaquerce") || channelKey === "fmdq"
    );
  }

  if (labelKey === "getyourguide") {
    return channelKey.includes("getyourguide") || channelKey === "gyg";
  }

  if (labelKey === "lamoscadella") {
    return channelKey.includes("moscadella");
  }

  if (labelKey === "italyonabudgettours") {
    return channelKey.includes("italyonabudget");
  }

  return channelKey.includes(labelKey) || labelKey.includes(channelKey);
}

function extractCurioseetyCustomer(title: string) {
  const match = title.match(/curioseety\s+(.+)$/i);
  if (!match) return null;

  return (
    cleanSpaces(match[1])
      .replace(/\s+(viator|airbnb|tod[-\s]?[a-z0-9]+|via-[a-z0-9]+).*$/i, "")
      .trim() || null
  );
}

function extractAnastasiyaPranzoCustomer(title: string) {
  const text = cleanSpaces(title);

  if (!/anastasiya/i.test(text)) return null;
  if (!/pranzo/i.test(text)) return null;
  if (/quad|cooking|cena|cavall|e-bike|ebike|tagliere|bruschette/i.test(text)) {
    return null;
  }

  return (
    text
      .replace(/^\s*\d+(?:\s*\+\s*\d+\s*\w*)?\s+/i, "")
      .replace(/\bpranzo\b/i, "")
      .replace(/\banastasiya\b/i, "")
      .trim() || null
  );
}

function extractGenericCustomerName(title: string) {
  const text = cleanSpaces(title);

  // Cerchiamo un punto di aggancio affidabile:
  // - riferimento prenotazione conosciuto
  // - riferimento breve tipo T141231047
  // - numero di telefono internazionale
  //
  // Il nome cliente viene preso da ciò che segue l'ULTIMO aggancio trovato.
  // Esempi:
  // "4 tagliere GYG2Q9FHYWV9 Ismail Alzaeim" -> "Ismail Alzaeim"
  // "2 pranzo cavallo T141231047 Paul Messiter" -> "Paul Messiter"
  // "4+3 bambini +49 15168805671 Antje" -> "Antje"

  const anchorPatterns = [
    /\bTOD[-\s]?[A-Z0-9]+\b/gi,
    /\bVIA-[A-Z0-9]+\b/gi,
    /\bBR-[A-Z0-9]+\b/gi,
    /\bGYG[A-Z0-9]+\b/gi,
    /\bT\d{6,}\b/gi,
    /(?:\+\d{1,3}|00\d{1,3})(?:[\s().-]*\d){6,15}/g,
  ];

  let lastAnchorEnd = -1;

  for (const pattern of anchorPatterns) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index ?? -1;
      if (start < 0) continue;

      const end = start + String(match[0] || "").length;
      if (end > lastAnchorEnd) {
        lastAnchorEnd = end;
      }
    }
  }

  if (lastAnchorEnd < 0) return null;

  const candidate = cleanSpaces(text.slice(lastAnchorEnd))
    .replace(/^[,;:|/\\\-–—]+/, "")
    .trim();

  if (!candidate) return null;

  // Evita di salvare come nome un altro codice o solo numeri/simboli.
  if (!/[A-Za-zÀ-ÖØ-öø-ÿ]/.test(candidate)) return null;

  return candidate.slice(0, 120);
}

function extractCustomerName(title: string, channelLabel: string) {
  const channelKey = normalizeChannelKey(channelLabel);

  if (channelKey === "curioseety") {
    const customerName = extractCurioseetyCustomer(title);
    if (customerName) return customerName;
  }

  if (channelKey === "anastasiya") {
    const customerName = extractAnastasiyaPranzoCustomer(title);
    if (customerName) return customerName;
  }

  if (channelKey === "airbnb") {
    const customerName = extractAirbnbBookingData(title).customerName;
    if (customerName) return customerName;
  }

  if (channelKey === "italyonabudgettours") {
    return "Italy";
  }

  if (channelKey === "tuscanescape") {
    return "Tuscan";
  }

  return extractGenericCustomerName(title);
}

function extractBookingReference(title: string, gcalUid: string) {
  const airbnbData = extractAirbnbBookingData(title);

  if (airbnbData.bookingReference) {
    return airbnbData.bookingReference;
  }

  const patterns = [
    /\bTOD[-\s]?[A-Z0-9]+\b/i,
    /\bVIA-[A-Z0-9]+\b/i,
    /\bBR-[A-Z0-9]+\b/i,
    /\bGYG[A-Z0-9]+\b/i,
  ];

  for (const pattern of patterns) {
    const match = title.match(pattern);
    if (match?.[0]) {
      return match[0].replace(/\s+/g, "-").toUpperCase();
    }
  }

  return `GCAL-${sanitizeForReference(gcalUid)}`;
}

async function findChannelId(params: {
  channels: ChannelRow[];
  label: string;
}) {
  const directMatch = params.channels.find((channel) =>
    channelMatchesLabel(channel, params.label)
  );

  if (directMatch) return directMatch.id;

  const fallback = params.channels.find((channel) =>
    channelMatchesLabel(channel, "Fattoria Madonna della Querce")
  );

  return fallback?.id ?? null;
}

async function getExistingStagingRowByGcalUid(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  gcalUid: string
) {
  const { data, error } = await supabase
    .from("google_calendar_import_staging")
    .select("*")
    .eq("gcal_uid", gcalUid)
    .maybeSingle();

  if (error) throw new Error("Verifica identità evento Google Calendar non disponibile");
  return data;
}

async function getExistingStagingRowByBookingReference(
  supabase: ReturnType<typeof getSupabaseAdmin>,
  bookingReference: string
) {
  const { data, error } = await supabase
    .from("google_calendar_import_staging")
    .select("*")
    .eq("booking_reference", bookingReference)
    .maybeSingle();

  if (error) throw new Error("Verifica riferimento staging Google Calendar non disponibile");
  return data;
}

function isIncomingUpdateOlder(
  existingUpdatedAt?: string | null,
  incomingUpdatedAt?: string | null
) {
  const existingIso = parseDateToIso(existingUpdatedAt);
  const incomingIso = parseDateToIso(incomingUpdatedAt);

  if (!existingIso || !incomingIso) return false;

  return new Date(incomingIso).getTime() < new Date(existingIso).getTime();
}

function normalizeComparableTime(value: string | null | undefined) {
  return String(value ?? "").slice(0, 5);
}

function hasRelevantBookingChanges(
  existing: any,
  incoming: {
    bookingDate: string;
    bookingTime: string | null;
    bookingReference: string;
    adults: number;
    children: number;
    infants: number;
    experienceId: number | null;
    channelId: number | null;
  }
) {
  return (
    cleanSpaces(existing?.booking_date || "") !==
      cleanSpaces(incoming.bookingDate || "") ||
    normalizeComparableTime(existing?.booking_time) !==
      normalizeComparableTime(incoming.bookingTime) ||
    cleanSpaces(existing?.booking_reference || "").toUpperCase() !==
      cleanSpaces(incoming.bookingReference || "").toUpperCase() ||
    Number(existing?.adults ?? 0) !== Number(incoming.adults ?? 0) ||
    Number(existing?.children ?? 0) !== Number(incoming.children ?? 0) ||
    Number(existing?.infants ?? 0) !== Number(incoming.infants ?? 0) ||
    Number(existing?.experience_id ?? 0) !== Number(incoming.experienceId ?? 0) ||
    Number(existing?.channel_id ?? 0) !== Number(incoming.channelId ?? 0)
  );
}

function nextStatusForExisting(existing?: any) {
  const existingStatus = existing?.import_status;

  if (!existingStatus) return "pending";

  if (existingStatus === "imported") {
    return "needs_review";
  }

  if (existingStatus === "ignored") return "ignored";
  if (existingStatus === "needs_review") return "needs_review";
  if (existingStatus === "already_exists") return "already_exists";

  if (existingStatus === "gcal_cancelled") {
    return existing?.imported_booking_id ? "needs_review" : "pending";
  }

  return "pending";
}

function buildCancellationNotes(title: string, existing: any) {
  const sourceTitle = cleanSpaces(
    title || existing?.original_title || existing?.notes || ""
  ).replace(/^🔴\s*Evento cancellato da Google Calendar\s*/i, "");

  return sourceTitle
    ? `🔴 Evento cancellato da Google Calendar\n${sourceTitle}`
    : "🔴 Evento cancellato da Google Calendar";
}

async function getChannels(supabase: ReturnType<typeof getSupabaseAdmin>) {
  const { data, error } = await supabase
    .from("channels")
    .select("id, name, type")
    .order("id", { ascending: true });

  if (error) {
    throw new Error(error.message);
  }

  return (data ?? []) as ChannelRow[];
}

async function markGoogleCalendarEventCancelled(params: {
  supabase: ReturnType<typeof getSupabaseAdmin>;
  gcalUid: string;
  title: string;
  existing: any;
  start: ParsedStart;
  gcalUpdatedAt: string | null;
  gcalHtmlLink: string;
}) {
  if (!params.existing?.id) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      action: "skipped_untracked_cancellation",
      reason:
        "Cancellazione ignorata perché l'evento non era già presente nello staging con lo stesso gcal_uid.",
      gcal_uid: params.gcalUid,
      gcal_updated_at: params.gcalUpdatedAt,
    });
  }

  if (
    isIncomingUpdateOlder(
      params.existing.gcal_updated_at,
      params.gcalUpdatedAt
    )
  ) {
    return NextResponse.json({
      ok: true,
      skipped: true,
      action: "skipped_stale_cancellation",
      reason:
        "Cancellazione ignorata perché più vecchia dell'ultimo aggiornamento già registrato.",
      gcal_uid: params.gcalUid,
      gcal_updated_at: params.gcalUpdatedAt,
    });
  }

  const hasValidExperienceDate =
    params.start.isValid && !params.start.isAllDay && params.start.bookingDate;

  const finalBookingDate = hasValidExperienceDate
    ? params.start.bookingDate
    : cleanSpaces(params.existing.booking_date || "");

  const finalBookingTime = hasValidExperienceDate
    ? params.start.bookingTime || null
    : params.existing.booking_time || null;

  const finalTitle =
    cleanSpaces(params.title) ||
    cleanSpaces(params.existing.original_title) ||
    "Evento cancellato da Google Calendar";

  const { error } = await params.supabase
    .from("google_calendar_import_staging")
    .update({
      gcal_uid: params.gcalUid,
      import_status: "gcal_cancelled",
      import_origin: "make",
      booking_date: finalBookingDate || params.existing.booking_date,
      booking_time: finalBookingTime,
      notes: buildCancellationNotes(finalTitle, params.existing),
      original_title: finalTitle,
      gcal_updated_at:
        params.gcalUpdatedAt ?? params.existing.gcal_updated_at ?? null,
      gcal_html_link:
        params.gcalHtmlLink || params.existing.gcal_html_link || "",
    })
    .eq("id", params.existing.id);

  if (error) {
    return NextResponse.json(
      { ok: false, error: "Salvataggio cancellazione non riuscito." },
      { status: 500 }
    );
  }

  revalidatePath("/import/google-calendar");
  revalidatePath("/prenotazioni");
  revalidatePath("/");

  return NextResponse.json({
    ok: true,
    action: "marked_gcal_cancelled",
    import_status: "gcal_cancelled",
    import_origin: "make",
    gcal_uid: params.gcalUid,
    booking_date: finalBookingDate || params.existing.booking_date,
    booking_time: finalBookingTime,
    imported_booking_id: params.existing.imported_booking_id ?? null,
  });
}

export async function POST(request: NextRequest) {
  let stage = "authentication";
  function json(body: unknown, init?: ResponseInit, code?: string) {
    webhookDiagnostic("google-calendar", stage, init?.status ?? 200, { code: code ?? null });
    return NextResponse.json(body, init);
  }

  const expectedSecret = process.env.GOOGLE_CALENDAR_WEBHOOK_SECRET;
  if (!expectedSecret?.trim()) {
    return json({ ok: false, error: "Webhook non configurato." }, { status: 500 }, "webhook_not_configured");
  }

  const headerSecret =
    request.headers.get("x-webhook-secret") || request.headers.get("x-google-calendar-secret");
  const unauthorized = () => json(
    { ok: false, error: "Secret non valido." }, { status: 401 }, "unauthorized",
  );
  if (headerSecret && !matchesWebhookSecret(headerSecret, expectedSecret)) return unauthorized();

  try {
    stage = "payload";
    const payload = (await request.json()) as WebhookPayload;
    if (!headerSecret && !matchesWebhookSecret(payload?.secret, expectedSecret)) {
      stage = "authentication";
      return unauthorized();
    }
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return json({ ok: false, error: "Payload non valido." }, { status: 400 }, "invalid_payload");
    }

    const gcalUid = getEventId(payload);
    const title = getTitle(payload);
    const isTuscanEscapeBlock = isTuscanEscapeBlockRow({
      original_title: title,
      notes: payload.notes || payload.description,
    });
    const status = getStatus(payload);
    const start = parseStart(payload);
    const gcalUpdatedAt = getGoogleCalendarUpdatedAt(payload);
    const gcalHtmlLink = getGoogleCalendarHtmlLink(payload);

    if (!gcalUid) {
      return json(
        { ok: false, error: "event_id mancante." },
        { status: 400 }
      );
    }

    const cancelled = status === "cancelled" || status === "canceled";
    webhookDiagnostic("google-calendar", "received", 200, { cancelled });
    stage = "database_client";
    const supabase = getSupabaseAdmin();
    let bookingCanonical: { previous: Record<string, unknown>; current: Record<string, unknown> } | null = null;
    // Canonical identity comes only from authenticated Google fields, never from
    // the staging booking-reference fallback. Canonical errors must not stop staging.
    try {
      const receivedAt = new Date().toISOString();
      const googleObservation = normalizeGoogleCalendarObservation(payload, {
        receivedAt,
        sourceVerified: true,
      });
      const canonical = await syncGoogleCalendarObservation(supabase, {
        gcal_uid: googleObservation.googleEventId,
        uid_semantics: "event_id",
        original_title: title || undefined,
        event_date: start.isValid ? start.bookingDate : undefined,
        event_time: start.isValid && !start.isAllDay ? start.bookingTime : undefined,
        google_observation: googleObservation,
      });
      if ("booking_sync" in canonical && canonical.booking_sync) bookingCanonical = canonical.booking_sync;
      // These codes come from the canonical planner, never from event text.
      if (canonical.review_reasons.length) {
        webhookDiagnostic("google-calendar", "canonical_review", 200, {
          action: canonical.action, review_codes: canonical.review_reasons,
        });
      }
    } catch (error) {
      if (error instanceof Error && error.message === "cancellation_reconciliation_unavailable") {
        stage = "cancellation_reconciliation";
        return json({ ok: false, error: "Revisione cancellazione non disponibile; riprovare." }, { status: 503 }, "cancellation_reconciliation_unavailable");
      }
      webhookDiagnostic("google-calendar", "canonical_sync", 500, { code: "canonical_sync_failed", staging_continues: true });
    }
    stage = "staging_lookup";
    const existingByGcalUid = await getExistingStagingRowByGcalUid(
      supabase,
      gcalUid
    );

    if (cancelled) {
      stage = "cancellation_staging";
      const response = await markGoogleCalendarEventCancelled({
        supabase,
        gcalUid,
        title,
        existing: existingByGcalUid,
        start,
        gcalUpdatedAt,
        gcalHtmlLink,
      });
      webhookDiagnostic("google-calendar", stage, response.status);
      return response;
    }

    if (
      existingByGcalUid?.id &&
      isIncomingUpdateOlder(existingByGcalUid.gcal_updated_at, gcalUpdatedAt)
    ) {
      return json({
        ok: true,
        skipped: true,
        action: "skipped_stale_update",
        reason:
          "Aggiornamento ignorato perché più vecchio dell'ultimo evento già registrato.",
        gcal_uid: gcalUid,
        gcal_updated_at: gcalUpdatedAt,
      });
    }

    if (!title && !isTuscanEscapeBlock) {
      return json(
        { ok: true, skipped: true, reason: "Titolo vuoto." },
        { status: 200 }
      );
    }

    if (!start.isValid) {
      return json(
        { ok: true, skipped: true, reason: "Data evento non valida." },
        { status: 200 }
      );
    }

    if (start.isAllDay) {
      return json(
        { ok: true, skipped: true, reason: "Evento tutto il giorno ignorato." },
        { status: 200 }
      );
    }

    // Tuscan Escape puo essere un blocco provvisorio senza partecipanti.
    const people = isTuscanEscapeBlock
      ? { adults: 1, children: 0, infants: 0 }
      : parsePeople(title);

    if (!people) {
      return json(
        { ok: true, skipped: true, reason: "Evento senza numero partecipanti." },
        { status: 200 }
      );
    }

    const experienceId = isTuscanEscapeBlock
      ? TUSCAN_ESCAPE_STAGING_DEFAULTS.experience_id
      : detectExperienceId(title);

    if (!experienceId && !isTuscanEscapeBlock) {
      return json(
        { ok: true, skipped: true, reason: "Esperienza non riconosciuta." },
        { status: 200 }
      );
    }

    const channels = isTuscanEscapeBlock ? [] : await getChannels(supabase);
    const channelLabel = isTuscanEscapeBlock
      ? "Tuscan Escape"
      : detectChannelLabel(title);
    const channelId = isTuscanEscapeBlock
      ? TUSCAN_ESCAPE_STAGING_DEFAULTS.channel_id
      : await findChannelId({ channels, label: channelLabel });

    if (!channelId && !isTuscanEscapeBlock) {
      return json(
        {
          ok: true,
          skipped: true,
          reason: `Canale non trovato per label ${channelLabel}.`,
        },
        { status: 200 }
      );
    }

    const customerName = isTuscanEscapeBlock
      ? "Tuscan Escape"
      : extractCustomerName(title, channelLabel);
    const bookingReference = extractBookingReference(title, gcalUid);
    const nonPayingAdults = isTuscanEscapeBlock ? 0 : extractNonPayingAdults(title);

    const existingByBookingReference = existingByGcalUid?.id
      ? null
      : await getExistingStagingRowByBookingReference(
          supabase,
          bookingReference
        );

    // A reference collision across Google events must not overwrite the old
    // observation or inherit its booking. Keep both events for manual review.
    const referenceCollision = existingByBookingReference && existingByBookingReference.gcal_uid !== gcalUid;
    const existing = existingByGcalUid || (referenceCollision ? null : existingByBookingReference);

    if (
      existing?.id &&
      isIncomingUpdateOlder(existing.gcal_updated_at, gcalUpdatedAt)
    ) {
      return json({
        ok: true,
        skipped: true,
        action: "skipped_stale_update",
        reason:
          "Aggiornamento ignorato perché più vecchio dell'ultimo evento già registrato.",
        gcal_uid: gcalUid,
        gcal_updated_at: gcalUpdatedAt,
      });
    }

    let importStatus = nextStatusForExisting(existing);
    // Recupera i blocchi falliti prima del mapping, senza riaprire prenotazioni collegate.
    if (isTuscanEscapeBlock && existing?.import_status === "needs_review" &&
      !existing.imported_booking_id) {
      importStatus = "pending";
    }

    // Se l'evento era già collegato a una prenotazione Todo Manager e Google
    // cambia data, ora, partecipanti, esperienza, canale o riferimento,
    // non deve restare "Già presente": va portato a "Da verificare".
    if (
      existing?.id &&
      existing.import_status === "already_exists" &&
      existing.imported_booking_id &&
      hasRelevantBookingChanges(existing, {
        bookingDate: start.bookingDate,
        bookingTime: start.bookingTime,
        bookingReference,
        adults: people.adults,
        children: people.children,
        infants: people.infants,
        experienceId,
        channelId,
      })
    ) {
      importStatus = "needs_review";
    }

    if (existing?.imported_booking_id && channelId === 7 && !isTuscanEscapeBlock) importStatus = "needs_review";

    let rowPayload = {
      gcal_uid: gcalUid,
      booking_date: start.bookingDate,
      booking_time: start.bookingTime,
      booking_reference: bookingReference,
      customer_name: customerName,
      adults: people.adults,
      children: people.children,
      infants: people.infants,
      experience_id: experienceId,
      channel_id: channelId,
      booking_source: channelLabel,
      notes: title,
      original_title: title,
      import_status: importStatus,
      imported_booking_id: existing?.imported_booking_id ?? null,
      import_origin: "make",
      gcal_updated_at:
        gcalUpdatedAt ?? existing?.gcal_updated_at ?? null,
      gcal_html_link: gcalHtmlLink,
    };

    let linkInspection = null;
    if (existing?.imported_booking_id && channelId !== 7) {
      const { data: linkedBooking, error: linkError } = await supabase.from("bookings")
        .select("*").eq("id", existing.imported_booking_id).maybeSingle();
      rowPayload = preserveAirbnbStagingLink(rowPayload, linkError ? null : linkedBooking, existing, bookingCanonical?.current);
      rowPayload = preserveViatorStagingLink(rowPayload, linkError ? null : linkedBooking, existing);
      importStatus = rowPayload.import_status;
      linkInspection = inspectBookingLink(rowPayload, linkError ? null : linkedBooking, existing);
      if (!linkInspection.compatible) rowPayload.import_status = importStatus = "needs_review";
    }
    if (referenceCollision) {
      webhookDiagnostic("google-calendar", "booking_link", 200, { code: "staging_reference_collision" });
      rowPayload.import_status = importStatus = "needs_review";
    }

    stage = "booking_link";
    const bokunLink = await resolveGoogleBokunLink(supabase, rowPayload, 1, existing);
    if (bokunLink.applicable) {
      rowPayload.import_status = importStatus = referenceCollision ? "needs_review" : bokunLink.import_status;
      rowPayload.imported_booking_id = bokunLink.imported_booking_id;
    }

    stage = existing?.id ? "staging_update" : "staging_upsert";
    if (existing?.id) {
      let stagingUpdate = supabase
        .from("google_calendar_import_staging")
        .update(rowPayload)
        .eq("id", existing.id);
      if (existing.imported_booking_id && ["Airbnb", "Viator", "Fattoria Madonna della Querce"].includes(existing.booking_source)) {
        // A webhook read before a manual reconciliation must not overwrite it
        // after waiting for the transaction's row/table locks.
        for (const [field, value] of Object.entries(existing)) {
          stagingUpdate = value === null ? stagingUpdate.is(field, null) : stagingUpdate.eq(field, value);
        }
      }
      const { data: updatedStaging, error: updateError } = await stagingUpdate.select("id");

      if (updateError) {
        return json(
          { ok: false, error: "Aggiornamento staging non riuscito." },
          { status: 500 }
        );
      }
      if (existing.imported_booking_id && ["Airbnb", "Viator", "Fattoria Madonna della Querce"].includes(existing.booking_source) && updatedStaging?.length !== 1) {
        return json({ ok: false, error: "Staging modificato durante la verifica; rileggere prima di riprovare." }, { status: 409 });
      }
    } else {
      const { error: upsertError } = await supabase
        .from("google_calendar_import_staging")
        .upsert(rowPayload, {
          onConflict: "gcal_uid",
        });

      if (upsertError) {
        return json(
          { ok: false, error: "Salvataggio staging non riuscito." },
          { status: 500 }
        );
      }
    }

    let bookingReconciliation: { action: string; review_reasons?: string[] } | null = null;
    if (existing?.imported_booking_id && channelId === 7 && !isTuscanEscapeBlock) {
      stage = "booking_reconciliation";
      const reconciliation = await reconcileTuscanBooking(supabase, {
        previous: existing, incoming: rowPayload, canonical: bookingCanonical,
        rateForAttendance: (attendance: { effective_total_guests: number; excluded_staff: number; attendance_quality: string }) =>
          effectiveFmdqInvoiceRates({ price: null, directFmdq: true, isGroupPricing: false,
            adult: 38, child: 16, channelId: 7, payingClients: attendance.effective_total_guests,
            guideEvidence: attendance }).adult,
      });
      bookingReconciliation = { action: reconciliation.action,
        review_reasons: "review_reasons" in reconciliation ? reconciliation.review_reasons : [] };
      webhookDiagnostic("google-calendar", stage, 200, {
        action: bookingReconciliation.action, review_codes: bookingReconciliation.review_reasons ?? [],
      });
      // The RPC atomically marks staging imported on success. Otherwise the
      // existing link remains available for review; never insert a second booking.
      if (["updated", "unchanged"].includes(bookingReconciliation.action)) importStatus = "imported";
      if (bookingReconciliation.action === "updated") {
        revalidatePath("/calendario-fattoria");
        revalidatePath("/fatturazione-fmdq");
      }
    }

    revalidatePath("/import/google-calendar");
    revalidatePath("/prenotazioni");
    revalidatePath("/");

    stage = existing?.id ? "updated_staging" : "upserted_staging";
    return json({
      ok: true,
      action: existing?.id ? "updated_staging" : "upserted_staging",
      import_status: importStatus,
      import_origin: "make",
      booking_date: start.bookingDate,
      booking_time: start.bookingTime,
      title,
      experience_id: experienceId,
      channel_id: rowPayload.channel_id,
      channel: rowPayload.booking_source,
      customer_name: rowPayload.customer_name,
      booking_reference: rowPayload.booking_reference,
      non_paying_adults: nonPayingAdults,
      booking_reconciliation: bookingReconciliation,
      booking_link_review: linkInspection,
      reference_collision: Boolean(referenceCollision),
      gcal_updated_at: gcalUpdatedAt,
      gcal_html_link: gcalHtmlLink,
    });
  } catch (error) {
    if (stage === "payload" && error instanceof SyntaxError) {
      return json({ ok: false, error: "JSON non valido." }, { status: 400 }, "invalid_json");
    }
    return json({ ok: false, error: "Errore interno webhook." }, { status: 500 }, "processing_failed");
  }
}
