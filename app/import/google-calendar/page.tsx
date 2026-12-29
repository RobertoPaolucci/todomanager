import { inspectBookingLink } from "@/lib/google-calendar-booking-link.mjs";
export const dynamic = "force-dynamic";

import type { ReactNode } from "react";
import Link from "next/link";
import AppShell from "@/components/AppShell";
import SectionCard from "@/components/SectionCard";
import { supabaseServer } from "@/lib/supabase-server";
import {
  canRetryTuscanEscapeImport,
  isTuscanEscapeBlockRow,
  TUSCAN_ESCAPE_EXPERIENCE,
  TUSCAN_ESCAPE_NAME,
  TUSCAN_ESCAPE_STAGING_DEFAULTS,
} from "@/lib/google-calendar-tuscan-escape";
import { cancelBooking } from "@/app/prenotazioni/actions";
import {
  importSelectedGoogleCalendarRows,
  ignoreSelectedGoogleCalendarRows,
  resetSelectedGoogleCalendarRows,
  restoreBookingFromImport,
  deleteBookingFromImport,
} from "./actions";

type PageProps = {
  searchParams: Promise<{
    date?: string | string[];
    excludeHorseback?: string | string[];
  }>;
};

type StagingRow = {
  id: number;
  booking_date: string | null;
  booking_time: string | null;
  booking_reference: string;
  customer_name: string | null;
  adults: number;
  children: number;
  infants: number | null;
  experience_id: number | null;
  channel_id: number | null;
  booking_source: string | null;
  notes: string | null;
  gcal_uid: string;
  original_title: string | null;
  import_status: string;
  imported_booking_id: number | null;
  gcal_updated_at: string | null;
  gcal_html_link: string | null;
  cancellation_reconciled: boolean;
  cancellation_review_required: boolean;
  cancellation_history: { state: string; actor: string; reason: string; recorded_at: string }[];
  observed_google_status: string | null;
  google_observation_verified: boolean | null;
};

type BookingRow = {
  id: number;
  booking_date: string;
  booking_reference: string | null;
  booking_time: string | null;
  experience_id: number | null;
  channel_id: number | null;
  adults: number | null;
  children: number | null;
  infants: number | null;
  customer_name: string;
  experience_name: string;
  booking_source: string;
  notes: string | null;
  business_unit_id: number | null;
  is_cancelled: boolean | null;
};

type ExperienceRow = {
  id: number;
  name: string;
};

type ChannelRow = {
  id: number;
  name: string;
};

type ComputedStagingRow = StagingRow & {
  computedStatus: string;
  matchedBooking?: BookingRow;
  matchReason?: string;
};

type ComparisonRow = {
  id: string;
  googleRow?: ComputedStagingRow;
  todoBooking?: BookingRow;
};

function getParam(value?: string | string[]) {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function isEnabledParam(value?: string | string[]) {
  const normalized = getParam(value).trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function todayRome() {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Europe/Rome",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatDateIt(value?: string | null) {
  if (!value) return "—";

  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, (month || 1) - 1, day || 1);

  return new Intl.DateTimeFormat("it-IT", {
    weekday: "long",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

function formatDateShortIt(value?: string | null) {
  if (!value) return "—";

  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, (month || 1) - 1, day || 1);

  return new Intl.DateTimeFormat("it-IT", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

function formatDateTimeIt(value?: string | null) {
  if (!value) return "—";

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) return "—";

  return new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function normalizeTime(value: string | null | undefined) {
  if (!value) return "";
  return String(value).slice(0, 5);
}

function peopleLabel(row: {
  adults: number | null;
  children: number | null;
  infants: number | null;
}) {
  const adults = Number(row.adults ?? 0);
  const children = Number(row.children ?? 0);
  const infants = Number(row.infants ?? 0);

  const parts = [`${adults} adulti`];

  if (children > 0) parts.push(`${children} bambini`);
  if (infants > 0) parts.push(`${infants} neonati`);

  return parts.join(" + ");
}

function totalPeopleNumber(row: {
  adults: number | null;
  children: number | null;
  infants: number | null;
}) {
  return (
    Number(row.adults ?? 0) +
    Number(row.children ?? 0) +
    Number(row.infants ?? 0)
  );
}

function statusLabel(status: string) {
  switch (status) {
    case "pending":
    case "rolled_back":
      return "Nuova";
    case "already_exists":
      return "Già presente";
    case "possible_duplicate":
      return "Possibile doppione";
    case "probable_match":
      return "Probabile corrispondenza";
    case "imported":
      return "Importata";
    case "ignored":
      return "Ignorata";
    case "needs_review":
      return "Da verificare";
    case "gcal_cancelled":
      return "Cancellata da Google Calendar";
    case "cancellation_reconciled":
      return "Cancellazione riconciliata";
    default:
      return status;
  }
}

function statusClass(status: string) {
  switch (status) {
    case "pending":
    case "rolled_back":
      return "bg-amber-100 text-amber-900 ring-amber-200";
    case "already_exists":
      return "bg-blue-100 text-blue-900 ring-blue-200";
    case "possible_duplicate":
    case "probable_match":
    case "needs_review":
      return "bg-amber-100 text-amber-900 ring-amber-200";
    case "gcal_cancelled":
      return "bg-red-100 text-red-900 ring-red-200";
    case "imported":
      return "bg-green-100 text-green-900 ring-green-200";
    case "ignored":
      return "bg-zinc-200 text-zinc-700 ring-zinc-300";
    default:
      return "bg-zinc-100 text-zinc-700 ring-zinc-200";
  }
}

function rowToneClass(status?: string, todoOnly = false) {
  if (todoOnly) return "border-blue-200 bg-blue-50/20";

  switch (status) {
    case "imported":
      return "border-green-200 bg-green-50/20";
    case "already_exists":
      return "border-blue-200 bg-blue-50/20";
    case "possible_duplicate":
    case "probable_match":
    case "needs_review":
      return "border-amber-300 bg-amber-50/30";
    case "gcal_cancelled":
      return "border-red-300 bg-red-50/30";
    case "ignored":
      return "border-zinc-300 bg-zinc-50";
    case "pending":
    case "rolled_back":
    default:
      return "border-amber-200 bg-white";
  }
}

function cardToneClass(status?: string, side: "google" | "todo" = "google") {
  if (side === "todo") {
    switch (status) {
      case "gcal_cancelled":
        return "border-red-300 bg-red-50/40";
      case "possible_duplicate":
      case "probable_match":
      case "needs_review":
        return "border-amber-300 bg-amber-50/30";
      case "already_exists":
        return "border-blue-300 bg-blue-50/30";
      case "imported":
        return "border-green-300 bg-green-50/30";
      default:
        return "border-green-200 bg-white";
    }
  }

  switch (status) {
    case "gcal_cancelled":
      return "border-red-300 bg-white";
    case "possible_duplicate":
    case "probable_match":
    case "needs_review":
      return "border-amber-300 bg-white";
    case "already_exists":
      return "border-blue-300 bg-white";
    case "imported":
      return "border-green-300 bg-white";
    case "ignored":
      return "border-zinc-300 bg-white";
    default:
      return "border-amber-200 bg-white";
  }
}

function isImportable(status: string) {
  return status === "pending" || status === "rolled_back";
}

function isForceImportable(status: string) {
  return status === "possible_duplicate" || status === "probable_match";
}

function isActionSelectable(status: string) {
  return status !== "imported" && status !== "already_exists";
}

function canIgnore(status: string) {
  return [
    "pending",
    "rolled_back",
    "needs_review",
    "possible_duplicate",
    "probable_match",
    "gcal_cancelled",
  ].includes(status);
}

function canReset(status: string) {
  return [
    "rolled_back",
    "ignored",
    "needs_review",
    "possible_duplicate",
    "probable_match",
    "gcal_cancelled",
  ].includes(status);
}

function importPageHref(date: string, excludeHorseback: boolean) {
  const params = new URLSearchParams();

  if (date) {
    params.set("date", date);
  }

  if (excludeHorseback) {
    params.set("excludeHorseback", "1");
  }

  const query = params.toString();
  return `/import/google-calendar${query ? `?${query}` : ""}`;
}

function bookingEditHref(
  id: number,
  selectedDate: string,
  excludeHorseback: boolean
) {
  const returnTo = importPageHref(selectedDate, excludeHorseback);
  return `/prenotazioni/${id}/modifica?returnTo=${encodeURIComponent(returnTo)}`;
}

function buildPossibleDuplicateKey(row: {
  booking_time: string | null;
  experience_id: number | null;
  channel_id: number | null;
  adults: number | null;
  children: number | null;
  infants: number | null;
  customer_name?: string | null;
}) {
  const customerKey = customerMatchKey(row.customer_name);

  // Se il nome manca o è generico, non basta la coincidenza degli altri
  // campi per dichiarare un possibile doppione.
  if (!customerKey) return null;

  return [
    normalizeTime(row.booking_time),
    row.experience_id ?? "",
    row.channel_id ?? "",
    Number(row.adults ?? 0),
    Number(row.children ?? 0),
    Number(row.infants ?? 0),
    customerKey,
  ].join("|");
}

function buildProbableMatchKey(row: {
  booking_time: string | null;
  experience_id: number | null;
  channel_id: number | null;
}) {
  return [
    normalizeTime(row.booking_time),
    row.experience_id ?? "",
    row.channel_id ?? "",
  ].join("|");
}

function getBestProbableMatch(
  row: StagingRow,
  candidates: BookingRow[] | undefined
) {
  if (!candidates || candidates.length === 0) return undefined;

  const rowCustomerKey = customerMatchKey(row.customer_name);
  if (!rowCustomerKey) return undefined;

  // Una "probabile corrispondenza" deve appartenere allo stesso cliente.
  // In questo modo due gruppi distinti dello stesso canale, alla stessa ora,
  // non vengono collegati tra loro.
  const sameCustomerCandidates = candidates.filter(
    (booking) =>
      booking.is_cancelled !== true &&
      customerMatchKey(booking.customer_name) === rowCustomerKey
  );

  if (sameCustomerCandidates.length === 0) return undefined;

  const rowPeople = totalPeopleNumber(row);

  const sorted = [...sameCustomerCandidates].sort((a, b) => {
    const diffA = Math.abs(totalPeopleNumber(a) - rowPeople);
    const diffB = Math.abs(totalPeopleNumber(b) - rowPeople);

    if (diffA !== diffB) return diffA - diffB;

    return a.id - b.id;
  });

  return sorted[0];
}

function todoStatusLabel(options: {
  booking: BookingRow;
  importedFromGoogleCalendar: boolean;
  linkedAsAlreadyImported: boolean;
  linkedAsGoogleCancelled: boolean;
  linkedAsProbableMatch: boolean;
}) {
  const {
    booking,
    importedFromGoogleCalendar,
    linkedAsAlreadyImported,
    linkedAsGoogleCancelled,
    linkedAsProbableMatch,
  } = options;

  if (booking.is_cancelled) return "Prenotazione annullata";
  if (linkedAsGoogleCancelled) return "Evento Google cancellato";
  if (linkedAsProbableMatch) return "Probabile corrispondenza";
  if (importedFromGoogleCalendar) return "Importata da Google Calendar";
  if (linkedAsAlreadyImported) return "Collegata a evento Google Calendar";

  return "Presente in Todo Manager";
}

function comparisonPriority(row: ComparisonRow) {
  const status = row.googleRow?.computedStatus;

  if (
    row.googleRow &&
    row.todoBooking &&
    [
      "already_exists",
      "possible_duplicate",
      "probable_match",
      "imported",
    ].includes(status || "")
  ) {
    return 1;
  }

  if (row.googleRow && ["pending", "rolled_back"].includes(status || "")) {
    return 2;
  }

  if (row.googleRow) return 3;

  return 4;
}


function normalizeTextForMatch(value: string | null | undefined) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const GENERIC_CUSTOMER_NAMES = new Set([
  "ITALY",
  "TUSCAN",
  "DA VERIFICARE",
  "SENZA NOME",
]);

function customerMatchKey(value: string | null | undefined) {
  const key = normalizeTextForMatch(value);
  if (!key || GENERIC_CUSTOMER_NAMES.has(key)) return "";
  return key;
}

const HORSEBACK_RIDING_EXPERIENCE_ID = 8;

function isHorsebackRidingExperience(
  experienceId: number | null | undefined,
  experienceName: string | null | undefined
) {
  if (experienceId === HORSEBACK_RIDING_EXPERIENCE_ID) return true;

  return normalizeTextForMatch(experienceName) === "HORSEBACK RIDING";
}

function extractTodoReferenceCodes(value: string | null | undefined) {
  const text = normalizeTextForMatch(value);
  const matches = text.match(/\bT\d{5,}\b/g) ?? [];
  return Array.from(new Set(matches));
}

function googleSearchText(row: StagingRow) {
  return [
    row.notes,
    row.original_title,
    row.customer_name,
    row.booking_reference,
  ]
    .filter(Boolean)
    .join(" ");
}

function buildReferenceCodeMap(bookings: BookingRow[]) {
  const map = new Map<string, BookingRow[]>();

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

function getBestReferenceMatchFromGoogleTitle(
  row: StagingRow,
  referenceCodeMap: Map<string, BookingRow[]>
) {
  const codes = extractTodoReferenceCodes(googleSearchText(row));

  for (const code of codes) {
    const candidates = referenceCodeMap.get(code) ?? [];

    if (candidates.length === 1) {
      return candidates[0];
    }

    if (candidates.length > 1) {
      const activeCandidates = candidates.filter(
        (booking) => booking.is_cancelled !== true
      );

      if (activeCandidates.length === 1) {
        return activeCandidates[0];
      }

      const sameExperience = activeCandidates.filter(
        (booking) =>
          row.experience_id !== null &&
          booking.experience_id === row.experience_id
      );

      if (sameExperience.length === 1) {
        return sameExperience[0];
      }

      return activeCandidates[0] ?? candidates[0];
    }
  }

  return undefined;
}

const NAME_STOP_WORDS = new Set([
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
      if (NAME_STOP_WORDS.has(token)) return false;
      if (/^\d+$/.test(token)) return false;
      if (/^T\d+$/i.test(token)) return false;
      if (/^GCAL$/i.test(token)) return false;
      return true;
    });
}

function getBestNameMatchFromGoogleTitle(row: StagingRow, bookings: BookingRow[]) {
  const googleText = googleSearchText(row);
  const googleTokens = new Set(nameTokens(googleText));

  if (googleTokens.size === 0) return undefined;

  const candidates = bookings.filter((booking) => {
    if (booking.is_cancelled === true) return false;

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

  if (candidates.length !== 1) return undefined;

  return candidates[0];
}

function MetricCard({
  label,
  value,
  tone = "zinc",
}: {
  label: string;
  value: number;
  tone?: "zinc" | "green" | "amber" | "red" | "blue";
}) {
  const toneClass =
    tone === "green"
      ? "border-green-200 bg-green-50 text-green-900"
      : tone === "amber"
      ? "border-amber-200 bg-amber-50 text-amber-900"
      : tone === "red"
      ? "border-red-200 bg-red-50 text-red-900"
      : tone === "blue"
      ? "border-blue-200 bg-blue-50 text-blue-900"
      : "border-zinc-200 bg-white text-zinc-900";

  return (
    <div className={`rounded-2xl border p-4 shadow-sm ${toneClass}`}>
      <div className="text-xs font-bold uppercase tracking-wide opacity-70">
        {label}
      </div>
      <div className="mt-1 text-3xl font-black">{value}</div>
    </div>
  );
}

function FieldLine({
  label,
  value,
  strong = false,
  plain = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
  plain?: boolean;
}) {
  return (
    <div className="grid grid-cols-[125px_minmax(0,1fr)] gap-3 text-sm">
      <div
        className={`text-[11px] uppercase tracking-wide text-zinc-500 ${
          plain ? "font-normal" : "font-bold"
        }`}
      >
        {label}
      </div>
      <div
        className={`min-w-0 break-words ${
          strong
            ? "font-black text-zinc-950"
            : plain
            ? "font-normal text-zinc-700"
            : "font-semibold text-zinc-800"
        }`}
      >
        {value || "—"}
      </div>
    </div>
  );
}

function NotesBox({
  children,
  tone = "zinc",
}: {
  children: ReactNode;
  tone?: "zinc" | "green" | "amber" | "red";
}) {
  const toneClass =
    tone === "green"
      ? "border-green-200 bg-green-50 text-green-900"
      : tone === "amber"
      ? "border-amber-200 bg-amber-50 text-amber-900"
      : tone === "red"
      ? "border-red-200 bg-red-50 text-red-900"
      : "border-zinc-200 bg-zinc-50 text-zinc-700";

  return (
    <div className={`rounded-xl border p-3 text-xs ${toneClass}`}>
      <div className="mb-1 font-black uppercase tracking-wide">
        Note interne / avvisi
      </div>
      <div className="whitespace-pre-wrap leading-relaxed">{children}</div>
    </div>
  );
}

function ExcludeHorsebackActionField({
  excludeHorseback,
}: {
  excludeHorseback: boolean;
}) {
  return excludeHorseback ? (
    <input type="hidden" name="exclude_horseback" value="true" />
  ) : null;
}

function GoogleCalendarCard({
  row,
  experienceName,
  channelName,
}: {
  row: ComputedStagingRow;
  experienceName: string;
  channelName: string;
}) {
  const title = String(row.notes || row.original_title || "").trim();
  const noteTone =
    row.computedStatus === "gcal_cancelled"
      ? "red"
      : row.computedStatus === "possible_duplicate" ||
        row.computedStatus === "probable_match" ||
        row.computedStatus === "needs_review"
      ? "amber"
      : row.computedStatus === "imported"
      ? "green"
      : "zinc";

  return (
    <div
      className={`h-full rounded-2xl border p-4 shadow-sm ${cardToneClass(
        row.computedStatus,
        "google"
      )}`}
    >
      <div className="mb-4 text-sm font-black leading-tight text-zinc-950">
        <span className="mr-2 inline-flex rounded-full bg-zinc-900 px-2.5 py-1 align-middle text-xs font-black text-white">
          {normalizeTime(row.booking_time) || "—"}
        </span>

        <span
          className={`mr-2 inline-flex rounded-full px-2.5 py-1 align-middle text-xs font-black ring-1 ${statusClass(
            row.computedStatus
          )}`}
        >
          {statusLabel(row.computedStatus)}
        </span>

        <span className="align-middle">{title || "Senza titolo"}</span>
      </div>

      <div className="space-y-2">
        <FieldLine
          label="Nome cliente"
          value={row.customer_name || "Da verificare"}
          strong
        />
        <FieldLine label="Stato" value={statusLabel(row.computedStatus)} />
        {row.cancellation_history.length > 0 ? (
          <FieldLine label="Stato Google" value={`${row.observed_google_status || "unknown"} · ${row.google_observation_verified ? "osservazione verificata" : "osservazione non verificata"}`} />
        ) : null}
        <FieldLine
          label="Data esperienza"
          value={formatDateShortIt(row.booking_date)}
          strong
        />
        <FieldLine
          label="Data evento GCal"
          value={formatDateTimeIt(row.gcal_updated_at)}
          plain
        />
        <FieldLine
          label="Ora esperienza"
          value={normalizeTime(row.booking_time) || "—"}
          strong
        />
        <FieldLine label="Esperienza" value={experienceName} />
        <FieldLine label="Canale" value={channelName} />
        <FieldLine label="Persone" value={peopleLabel(row)} strong />
        <FieldLine
          label="Rif. collegamento"
          value={
            row.matchedBooking
              ? `Todo #${row.matchedBooking.id}${
                  row.matchReason ? ` - ${row.matchReason}` : ""
                }`
              : "—"
          }
        />
      </div>

      <div className="mt-4 space-y-3">
        {row.cancellation_history.length > 0 ? (
          <NotesBox tone={row.cancellation_reconciled ? "green" : "amber"}>
            {row.cancellation_reconciled
              ? "Annullamento operativo riconciliato. Stato Google conservato separatamente."
              : "Riconciliazione da rivedere. Consultare lo storico della decisione."}
            {row.cancellation_history.map((entry, index) => (
              <div key={index} className="mt-2 break-words">
                {formatDateTimeIt(entry.recorded_at)} · {entry.state} · {entry.actor}: {entry.reason}
              </div>
            ))}
          </NotesBox>
        ) : null}
        {row.matchReason && row.matchedBooking ? (
          <NotesBox tone="amber">
            Collegamento rilevato:{" "}
            <span className="font-black">{row.matchReason}</span> con
            prenotazione Todo Manager #{row.matchedBooking.id}.
          </NotesBox>
        ) : null}

        {row.computedStatus === "possible_duplicate" ? (
          <NotesBox tone="amber">
            Possibile doppione. Se hai verificato che non è un doppione, usa
            “Importa comunque”.
          </NotesBox>
        ) : row.computedStatus === "probable_match" ? (
          <NotesBox tone="amber">
            Probabile corrispondenza trovata, ma i dati non coincidono al 100%.
            Controlla soprattutto il numero persone prima di importare o
            modificare.
          </NotesBox>
        ) : null}

        <NotesBox tone={noteTone}>
          {title || "Nessuna nota disponibile per questo evento."}
        </NotesBox>
      </div>
    </div>
  );
}

function EmptyGoogleCard() {
  return (
    <div className="flex h-full min-h-[320px] flex-col justify-center rounded-2xl border border-dashed border-blue-300 bg-blue-50/40 p-5 text-center">
      <div className="text-lg font-black text-blue-900">
        Nessun evento Google Calendar abbinato
      </div>
      <div className="mt-2 text-sm font-medium text-blue-800">
        Questa prenotazione esiste in Todo Manager ma non ha una riga Google
        Calendar corrispondente in questa schermata.
      </div>
    </div>
  );
}

function TodoBookingCard({
  booking,
  selectedDate,
  excludeHorseback,
  importedFromGoogleCalendar,
  linkedAsAlreadyImported,
  linkedAsGoogleCancelled,
  linkedAsProbableMatch,
}: {
  booking: BookingRow;
  selectedDate: string;
  excludeHorseback: boolean;
  importedFromGoogleCalendar: boolean;
  linkedAsAlreadyImported: boolean;
  linkedAsGoogleCancelled: boolean;
  linkedAsProbableMatch: boolean;
}) {
  const isCancelledBooking = booking.is_cancelled === true;

  const status = todoStatusLabel({
    booking,
    importedFromGoogleCalendar,
    linkedAsAlreadyImported,
    linkedAsGoogleCancelled,
    linkedAsProbableMatch,
  });

  const tone =
    linkedAsGoogleCancelled || isCancelledBooking
      ? "red"
      : importedFromGoogleCalendar ||
        linkedAsAlreadyImported ||
        linkedAsProbableMatch
      ? "amber"
      : "green";

  return (
    <div
      className={`h-full rounded-2xl border p-4 shadow-sm ${
        linkedAsGoogleCancelled
          ? "border-red-300 bg-red-50/40 ring-2 ring-red-100"
          : isCancelledBooking
          ? "border-zinc-300 bg-zinc-100 text-zinc-500"
          : importedFromGoogleCalendar ||
            linkedAsAlreadyImported ||
            linkedAsProbableMatch
          ? "border-amber-300 bg-amber-50/30 ring-2 ring-amber-100"
          : "border-green-200 bg-white"
      }`}
    >
      <div className="mb-4 flex flex-wrap items-start gap-2">
        <span className="rounded-full bg-zinc-900 px-2.5 py-1 text-xs font-black text-white">
          {normalizeTime(booking.booking_time) || "—"}
        </span>

        <div
          className={`min-w-0 flex-1 text-sm font-black ${
            isCancelledBooking ? "text-zinc-500 line-through" : "text-zinc-950"
          }`}
        >
          {booking.customer_name || "Senza nome"}
        </div>

        <span className="rounded-full bg-green-100 px-2.5 py-1 text-xs font-black text-green-900 ring-1 ring-green-200">
          #{booking.id}
        </span>

        <span className="rounded-full bg-blue-100 px-2.5 py-1 text-xs font-black text-blue-900 ring-1 ring-blue-200">
          BU {booking.business_unit_id ?? "—"}
        </span>
      </div>

      <div className="space-y-2">
        <FieldLine
          label="Nome cliente"
          value={booking.customer_name || "Senza nome"}
          strong
        />
        <FieldLine label="Stato" value={status} />
        <FieldLine label="Data evento GCal" value="—" />
        <FieldLine
          label="Data esperienza"
          value={formatDateShortIt(booking.booking_date)}
        />
        <FieldLine
          label="Ora esperienza"
          value={normalizeTime(booking.booking_time) || "—"}
          strong
        />
        <FieldLine label="Esperienza" value={booking.experience_name || "—"} />
        <FieldLine label="Canale" value={booking.booking_source || "—"} />
        <FieldLine label="Persone" value={peopleLabel(booking)} strong />
        <FieldLine
          label="Rif. collegamento"
          value={
            linkedAsGoogleCancelled
              ? "Evento Google cancellato"
              : linkedAsProbableMatch
              ? "Da GCAL - persone diverse"
              : importedFromGoogleCalendar
              ? "Import Google Calendar"
              : linkedAsAlreadyImported
              ? "Da GCAL"
              : "—"
          }
        />
      </div>

      <div className="mt-4 space-y-3">
        {linkedAsGoogleCancelled && !isCancelledBooking ? (
          <NotesBox tone="red">
            Attenzione: l’evento Google Calendar collegato a questa prenotazione
            è stato cancellato. La prenotazione Todo Manager è ancora attiva e
            va controllata manualmente.
          </NotesBox>
        ) : linkedAsProbableMatch ? (
          <NotesBox tone="amber">
            Abbinamento probabile: stessa ora, stessa esperienza e stesso canale,
            ma i dati non coincidono completamente. Controllare prima di
            importare o modificare.
          </NotesBox>
        ) : linkedAsAlreadyImported ? (
          <NotesBox tone="amber">
            Evidenziata perché negli eventi Google Calendar risulta già
            importata con questa prenotazione Todo Manager.
          </NotesBox>
        ) : null}

        <NotesBox tone={tone}>
          {booking.notes || "Nessuna nota interna presente."}
        </NotesBox>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <Link prefetch={false}
          href={bookingEditHref(booking.id, selectedDate, excludeHorseback)}
          className="rounded-xl bg-zinc-900 px-3 py-2 text-xs font-black text-white shadow-sm hover:bg-zinc-800"
        >
          Modifica
        </Link>

        {isCancelledBooking ? (
          <>
            <form action={restoreBookingFromImport} className="inline-block">
              <input type="hidden" name="id" value={booking.id} />
              <input type="hidden" name="return_date" value={selectedDate} />
              <ExcludeHorsebackActionField excludeHorseback={excludeHorseback} />
              <button
                type="submit"
                className="rounded-xl border border-green-200 bg-green-50 px-3 py-2 text-xs font-black text-green-700 shadow-sm hover:bg-green-100"
              >
                Ripristina
              </button>
            </form>

            <form action={deleteBookingFromImport} className="inline-block">
              <input type="hidden" name="id" value={booking.id} />
              <input type="hidden" name="return_date" value={selectedDate} />
              <ExcludeHorsebackActionField excludeHorseback={excludeHorseback} />
              <button
                type="submit"
                className="rounded-xl border border-red-300 bg-red-600 px-3 py-2 text-xs font-black text-white shadow-sm hover:bg-red-700"
              >
                Elimina
              </button>
            </form>
          </>
        ) : (
          <form action={cancelBooking} className="inline-block">
            <input type="hidden" name="id" value={booking.id} />
            <button
              type="submit"
              className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs font-black text-red-700 shadow-sm hover:bg-red-100"
            >
              Cancella
            </button>
          </form>
        )}
      </div>
    </div>
  );
}

function EmptyTodoCard({ googleRow }: { googleRow?: ComputedStagingRow }) {
  const isCancelledByGoogle = googleRow?.computedStatus === "gcal_cancelled";

  return (
    <div
      className={`flex h-full min-h-[320px] flex-col justify-center rounded-2xl border border-dashed p-5 text-center ${
        isCancelledByGoogle
          ? "border-red-300 bg-red-50/40"
          : "border-zinc-300 bg-zinc-50"
      }`}
    >
      <div className="text-lg font-black text-zinc-800">
        Nessuna prenotazione Todo Manager corrispondente
      </div>

      <div className="mx-auto mt-3 max-w-md rounded-xl border border-red-200 bg-red-50 p-3 text-left text-xs font-medium leading-relaxed text-red-800">
        Non è stata trovata una prenotazione Todo Manager probabile per questo
        evento Google Calendar. Verificare manualmente se esiste una
        prenotazione correlata o se occorrono azioni come cancellazione,
        aggiornamento o note interne.
      </div>
    </div>
  );
}

function RowActions({
  googleRow,
  todoBooking,
  selectedDate,
  excludeHorseback,
}: {
  googleRow?: ComputedStagingRow;
  todoBooking?: BookingRow;
  selectedDate: string;
  excludeHorseback: boolean;
}) {
  const status = googleRow?.computedStatus;
  const hasGoogleRow = Boolean(googleRow);

  const canImportNormal = status ? isImportable(status) : false;
  const canForceImportRow = status ? isForceImportable(status) : false;
  const hasReconciliation = Boolean(googleRow?.cancellation_reconciled || googleRow?.cancellation_review_required);
  const canIgnoreRow = status && !hasReconciliation
    ? canIgnore(status) && isActionSelectable(status)
    : false;
  const canResetRow = status && !hasReconciliation ? canReset(status) : false;
  const canModifyBooking = Boolean(todoBooking);
  const canCancelBooking = Boolean(todoBooking && !todoBooking.is_cancelled);
  const canRestoreBooking = Boolean(todoBooking && todoBooking.is_cancelled);
  const canDeleteBooking = Boolean(todoBooking && todoBooking.is_cancelled);

  const statusText = status
    ? status === "possible_duplicate"
      ? "Da controllare"
      : status === "probable_match"
      ? "Da controllare - persone diverse"
      : status === "gcal_cancelled"
      ? "Cancellazione / controllo"
      : status === "pending" || status === "rolled_back"
      ? "OK / abbinabile"
      : statusLabel(status)
    : "Solo Todo Manager";

  const statusTone =
    status === "gcal_cancelled"
      ? "border-red-200 bg-red-50 text-red-800"
      : status === "possible_duplicate" ||
        status === "probable_match" ||
        status === "needs_review"
      ? "border-amber-200 bg-amber-50 text-amber-800"
      : status === "pending" || status === "rolled_back" || status === "imported"
      ? "border-green-200 bg-green-50 text-green-800"
      : "border-zinc-200 bg-zinc-50 text-zinc-700";

  return (
    <div className="flex h-full flex-col justify-center gap-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-4">
      <div
        className={`rounded-full border px-3 py-2 text-center text-xs font-black ${statusTone}`}
      >
        {statusText}
      </div>

      {hasGoogleRow ? (
        <>
          <form action={importSelectedGoogleCalendarRows}>
            <input type="hidden" name="return_date" value={selectedDate} />
            <ExcludeHorsebackActionField excludeHorseback={excludeHorseback} />
            <input type="hidden" name="row_ids" value={googleRow!.id} />
            <button
              type="submit"
              disabled={!canImportNormal}
              className="w-full rounded-xl bg-green-700 px-3 py-3 text-xs font-black text-white shadow-sm hover:bg-green-800 disabled:cursor-not-allowed disabled:opacity-35"
            >
              Importa
            </button>
          </form>

          <form action={importSelectedGoogleCalendarRows}>
            <input type="hidden" name="return_date" value={selectedDate} />
            <ExcludeHorsebackActionField excludeHorseback={excludeHorseback} />
            <input type="hidden" name="row_ids" value={googleRow!.id} />
            <input type="hidden" name="force_import" value="true" />
            <button
              type="submit"
              disabled={!canForceImportRow}
              className="w-full rounded-xl border border-red-200 bg-white px-3 py-3 text-xs font-black text-red-700 shadow-sm hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-35"
            >
              Importa comunque
            </button>
          </form>

          <form action={ignoreSelectedGoogleCalendarRows}>
            <input type="hidden" name="return_date" value={selectedDate} />
            <ExcludeHorsebackActionField excludeHorseback={excludeHorseback} />
            <input type="hidden" name="row_ids" value={googleRow!.id} />
            <button
              type="submit"
              disabled={!canIgnoreRow}
              className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-3 text-xs font-black text-zinc-800 shadow-sm hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-35"
            >
              Ignora
            </button>
          </form>

          <form action={resetSelectedGoogleCalendarRows}>
            <input type="hidden" name="return_date" value={selectedDate} />
            <ExcludeHorsebackActionField excludeHorseback={excludeHorseback} />
            <input type="hidden" name="row_ids" value={googleRow!.id} />
            <button
              type="submit"
              disabled={!canResetRow}
              className="w-full rounded-xl border border-zinc-300 bg-white px-3 py-3 text-xs font-black text-zinc-800 shadow-sm hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-35"
            >
              Rimetti da importare
            </button>
          </form>
        </>
      ) : (
        <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-center text-xs font-bold text-blue-800">
          Nessuna azione Google Calendar disponibile.
        </div>
      )}

      {canModifyBooking ? (
        <Link prefetch={false}
          href={bookingEditHref(todoBooking!.id, selectedDate, excludeHorseback)}
          className="w-full rounded-xl bg-zinc-900 px-3 py-3 text-center text-xs font-black text-white shadow-sm hover:bg-zinc-800"
        >
          Modifica prenotazione
        </Link>
      ) : (
        <button
          type="button"
          disabled
          className="w-full cursor-not-allowed rounded-xl bg-zinc-200 px-3 py-3 text-xs font-black text-zinc-500 opacity-60"
        >
          Modifica prenotazione
        </button>
      )}

      {canRestoreBooking ? (
        <form action={restoreBookingFromImport}>
          <input type="hidden" name="id" value={todoBooking!.id} />
          <input type="hidden" name="return_date" value={selectedDate} />
          <ExcludeHorsebackActionField excludeHorseback={excludeHorseback} />
          <button
            type="submit"
            className="w-full rounded-xl border border-green-200 bg-green-50 px-3 py-3 text-xs font-black text-green-700 shadow-sm hover:bg-green-100"
          >
            Ripristina prenotazione
          </button>
        </form>
      ) : canCancelBooking ? (
        <form action={cancelBooking}>
          <input type="hidden" name="id" value={todoBooking!.id} />
          <button
            type="submit"
            className="w-full rounded-xl border border-red-200 bg-red-50 px-3 py-3 text-xs font-black text-red-700 shadow-sm hover:bg-red-100"
          >
            Cancella prenotazione
          </button>
        </form>
      ) : (
        <button
          type="button"
          disabled
          className="w-full cursor-not-allowed rounded-xl border border-zinc-200 bg-white px-3 py-3 text-xs font-black text-zinc-400 opacity-60"
        >
          Cancella prenotazione
        </button>
      )}

      {canDeleteBooking ? (
        <form action={deleteBookingFromImport}>
          <input type="hidden" name="id" value={todoBooking!.id} />
          <input type="hidden" name="return_date" value={selectedDate} />
          <ExcludeHorsebackActionField excludeHorseback={excludeHorseback} />
          <button
            type="submit"
            className="w-full rounded-xl border border-red-300 bg-red-600 px-3 py-3 text-xs font-black text-white shadow-sm hover:bg-red-700"
          >
            Elimina prenotazione
          </button>
        </form>
      ) : null}
    </div>
  );
}

function TodoStickySummaryTable({
  bookings,
  selectedDate,
  excludeHorseback,
}: {
  bookings: BookingRow[];
  selectedDate: string;
  excludeHorseback: boolean;
}) {
  const sortedBookings = [...bookings].sort((a, b) => {
    const experienceA = normalizeTextForMatch(a.experience_name || "");
    const experienceB = normalizeTextForMatch(b.experience_name || "");

    if (experienceA !== experienceB) {
      return experienceA.localeCompare(experienceB);
    }

    const channelA = normalizeTextForMatch(a.booking_source || "");
    const channelB = normalizeTextForMatch(b.booking_source || "");

    if (channelA !== channelB) {
      return channelA.localeCompare(channelB);
    }

    const timeA = normalizeTime(a.booking_time);
    const timeB = normalizeTime(b.booking_time);

    if (timeA !== timeB) return timeA.localeCompare(timeB);

    const customerA = normalizeTextForMatch(a.customer_name || "");
    const customerB = normalizeTextForMatch(b.customer_name || "");

    if (customerA !== customerB) {
      return customerA.localeCompare(customerB);
    }

    return a.id - b.id;
  });

  const experienceNames = Array.from(
    new Set(
      sortedBookings.map((booking) => booking.experience_name || "Senza esperienza")
    )
  );

  const experienceColorClasses = [
    {
      row: "bg-blue-50/70 hover:bg-blue-100/80",
      left: "border-l-blue-400",
      badge: "bg-blue-100 text-blue-900 ring-blue-200",
    },
    {
      row: "bg-emerald-50/70 hover:bg-emerald-100/80",
      left: "border-l-emerald-400",
      badge: "bg-emerald-100 text-emerald-900 ring-emerald-200",
    },
    {
      row: "bg-purple-50/70 hover:bg-purple-100/80",
      left: "border-l-purple-400",
      badge: "bg-purple-100 text-purple-900 ring-purple-200",
    },
    {
      row: "bg-orange-50/70 hover:bg-orange-100/80",
      left: "border-l-orange-400",
      badge: "bg-orange-100 text-orange-900 ring-orange-200",
    },
    {
      row: "bg-cyan-50/70 hover:bg-cyan-100/80",
      left: "border-l-cyan-400",
      badge: "bg-cyan-100 text-cyan-900 ring-cyan-200",
    },
    {
      row: "bg-pink-50/70 hover:bg-pink-100/80",
      left: "border-l-pink-400",
      badge: "bg-pink-100 text-pink-900 ring-pink-200",
    },
    {
      row: "bg-lime-50/70 hover:bg-lime-100/80",
      left: "border-l-lime-400",
      badge: "bg-lime-100 text-lime-900 ring-lime-200",
    },
    {
      row: "bg-rose-50/70 hover:bg-rose-100/80",
      left: "border-l-rose-400",
      badge: "bg-rose-100 text-rose-900 ring-rose-200",
    },
    {
      row: "bg-sky-50/70 hover:bg-sky-100/80",
      left: "border-l-sky-400",
      badge: "bg-sky-100 text-sky-900 ring-sky-200",
    },
    {
      row: "bg-teal-50/70 hover:bg-teal-100/80",
      left: "border-l-teal-400",
      badge: "bg-teal-100 text-teal-900 ring-teal-200",
    },
  ];

  const experienceColorMap = new Map(
    experienceNames.map((name, index) => [
      name,
      experienceColorClasses[index % experienceColorClasses.length],
    ])
  );

  return (
    <details className="fixed right-6 top-[88px] z-40 w-[270px] rounded-2xl border border-yellow-300 bg-yellow-50/95 p-3 shadow-2xl backdrop-blur [&[open]]:left-[260px] [&[open]]:right-6 [&[open]]:w-auto">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-xl bg-yellow-200 px-3 py-2 text-sm font-black text-yellow-950">
        <span className="truncate">
          📌 Todo · {formatDateShortIt(selectedDate)} · {sortedBookings.length}
        </span>
        <span className="shrink-0 text-xs font-bold text-yellow-800">↕</span>
      </summary>

      <div className="mt-3">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-black text-zinc-950">
              Prenotazioni Todo Manager del giorno
            </h3>
            <p className="text-xs font-semibold text-zinc-600">
              Ordinate per esperienza, poi canale, ora e cliente
            </p>
          </div>

          <div className="rounded-full bg-yellow-200 px-3 py-1 text-xs font-black text-yellow-900">
            {formatDateShortIt(selectedDate)} · {sortedBookings.length}{" "}
            prenotazioni
          </div>
        </div>

        {sortedBookings.length === 0 ? (
          <div className="rounded-xl bg-white p-3 text-sm font-semibold text-zinc-600">
            Nessuna prenotazione Todo Manager presente per questa data.
          </div>
        ) : (
          <div className="max-h-[360px] overflow-auto rounded-xl border border-yellow-200 bg-white">
            <table className="w-full min-w-[1050px] border-collapse text-left text-xs">
              <thead className="sticky top-0 z-10 bg-yellow-100 text-[11px] uppercase tracking-wide text-yellow-950">
                <tr>
                  <th className="border-b border-yellow-200 px-2 py-2">Ora</th>
                  <th className="border-b border-yellow-200 px-2 py-2">
                    Nome cliente
                  </th>
                  <th className="border-b border-yellow-200 px-2 py-2">
                    Esperienza
                  </th>
                  <th className="border-b border-yellow-200 px-2 py-2">
                    Canale
                  </th>
                  <th className="border-b border-yellow-200 px-2 py-2">
                    Persone
                  </th>
                  <th className="border-b border-yellow-200 px-2 py-2">
                    Rif. / ID
                  </th>
                  <th className="border-b border-yellow-200 px-2 py-2">
                    Stato
                  </th>
                  <th className="border-b border-yellow-200 px-2 py-2">
                    Azioni
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-yellow-100">
                {sortedBookings.map((booking) => {
                  const isCancelledBooking = booking.is_cancelled === true;
                  const experienceName =
                    booking.experience_name || "Senza esperienza";
                  const colors =
                    experienceColorMap.get(experienceName) ??
                    experienceColorClasses[0];

                  return (
                    <tr
                      key={booking.id}
                      className={`border-l-4 ${colors.left} ${
                        isCancelledBooking
                          ? "bg-red-50 text-zinc-500"
                          : colors.row
                      }`}
                    >
                      <td className="px-2 py-2 align-top">
                        <span className="rounded-full bg-zinc-900 px-2 py-1 text-[11px] font-black text-white">
                          {normalizeTime(booking.booking_time) || "—"}
                        </span>
                      </td>

                      <td className="px-2 py-2 align-top font-black text-zinc-950">
                        <span
                          className={isCancelledBooking ? "line-through" : ""}
                        >
                          {booking.customer_name || "Senza nome"}
                        </span>
                      </td>

                      <td className="max-w-[240px] px-2 py-2 align-top">
                        <span
                          className={`inline-flex rounded-full px-2 py-1 text-[11px] font-black ring-1 ${colors.badge}`}
                        >
                          {experienceName}
                        </span>
                      </td>

                      <td className="max-w-[160px] px-2 py-2 align-top font-bold text-zinc-800">
                        {booking.booking_source || "—"}
                      </td>

                      <td className="px-2 py-2 align-top font-black text-zinc-950">
                        {peopleLabel(booking)}
                      </td>

                      <td className="max-w-[150px] break-all px-2 py-2 align-top font-mono text-[11px] font-bold text-zinc-800">
                        {booking.booking_reference || "—"}
                      </td>

                      <td className="px-2 py-2 align-top">
                        {isCancelledBooking ? (
                          <span className="rounded-full bg-red-100 px-2 py-1 text-[11px] font-black text-red-800">
                            Annullata
                          </span>
                        ) : (
                          <span className="rounded-full bg-green-100 px-2 py-1 text-[11px] font-black text-green-800">
                            Attiva
                          </span>
                        )}
                      </td>

                      <td className="px-2 py-2 align-top">
                        <div className="flex flex-wrap gap-2">
                          <Link prefetch={false}
                            href={bookingEditHref(booking.id, selectedDate, excludeHorseback)}
                            className="rounded-lg bg-zinc-900 px-2 py-1.5 text-[11px] font-black text-white shadow-sm hover:bg-zinc-800"
                          >
                            Modifica
                          </Link>

                          {isCancelledBooking ? (
                            <form
                              action={deleteBookingFromImport}
                              className="inline-block"
                            >
                              <input
                                type="hidden"
                                name="id"
                                value={booking.id}
                              />
                              <input
                                type="hidden"
                                name="return_date"
                                value={selectedDate}
                              />
                              <ExcludeHorsebackActionField
                                excludeHorseback={excludeHorseback}
                              />
                              <button
                                type="submit"
                                className="rounded-lg border border-red-300 bg-red-600 px-2 py-1.5 text-[11px] font-black text-white shadow-sm hover:bg-red-700"
                              >
                                Elimina
                              </button>
                            </form>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </details>
  );
}

export default async function GoogleCalendarImportPage({
  searchParams,
}: PageProps) {
  const params = await searchParams;
  const selectedDate = getParam(params.date) || todayRome();
  const excludeHorseback = isEnabledParam(params.excludeHorseback);

  const { data: stagingData, error: stagingError } = await supabaseServer
    .from("google_calendar_import_review")
    .select(
      "id, booking_date, booking_time, booking_reference, customer_name, adults, children, infants, experience_id, channel_id, booking_source, notes, gcal_uid, original_title, import_status, imported_booking_id, gcal_updated_at, gcal_html_link, cancellation_reconciled, cancellation_review_required, cancellation_history, observed_google_status, google_observation_verified"
    )
    .eq("booking_date", selectedDate)
    .order("booking_time", { ascending: true })
    .order("id", { ascending: true });

  const stagingRowsRaw = ((stagingData ?? []) as StagingRow[]).map((row) =>
    isTuscanEscapeBlockRow(row) ? { ...row, ...TUSCAN_ESCAPE_STAGING_DEFAULTS } : row
  );

  const { data: bookingsData } = await supabaseServer
    .from("bookings")
    .select(
      "id, booking_date, booking_reference, booking_time, experience_id, channel_id, adults, children, infants, customer_name, experience_name, booking_source, notes, business_unit_id, is_cancelled"
    )
    .eq("booking_date", selectedDate)
    .order("booking_time", { ascending: true })
    .order("id", { ascending: true });

  const existingBookingsRaw = (bookingsData ?? []) as BookingRow[];

  // Una prenotazione già collegata può essere stata spostata su Google Calendar
  // a un altro giorno. In quel caso non è presente nella query del giorno
  // selezionato, ma imported_booking_id continua a indicare la prenotazione
  // Todo Manager corretta.
  const linkedBookingIds = Array.from(
    new Set(
      stagingRowsRaw
        .map((row) => row.imported_booking_id)
        .filter((id): id is number => typeof id === "number" && id > 0)
    )
  );

  const { data: linkedBookingsData } =
    linkedBookingIds.length > 0
      ? await supabaseServer
          .from("bookings")
          .select(
            "id, booking_date, booking_reference, booking_time, experience_id, channel_id, adults, children, infants, customer_name, experience_name, booking_source, notes, business_unit_id, is_cancelled"
          )
          .in("id", linkedBookingIds)
      : { data: [] };

  const linkedBookingsRaw = (linkedBookingsData ?? []) as BookingRow[];

  const experienceIds = Array.from(
    new Set(
      [...stagingRowsRaw, ...existingBookingsRaw]
        .map((row) => row.experience_id)
        .filter((id): id is number => typeof id === "number")
    )
  );

  const { data: experiencesData } =
    experienceIds.length > 0
      ? await supabaseServer
          .from("experiences")
          .select("id, name")
          .in("id", experienceIds)
      : { data: [] };

  const experiences = (experiencesData ?? []) as ExperienceRow[];
  const experienceMap = new Map(experiences.map((item) => [item.id, item.name]));

  const stagingRows = excludeHorseback
    ? stagingRowsRaw.filter(
        (row) =>
          !isHorsebackRidingExperience(
            row.experience_id,
            row.experience_id !== null
              ? experienceMap.get(row.experience_id)
              : null
          )
      )
    : stagingRowsRaw;

  const existingBookings = excludeHorseback
    ? existingBookingsRaw.filter(
        (booking) =>
          !isHorsebackRidingExperience(
            booking.experience_id,
            booking.experience_name ||
              (booking.experience_id !== null
                ? experienceMap.get(booking.experience_id)
                : null)
          )
      )
    : existingBookingsRaw;

  const channelIds = Array.from(
    new Set(
      stagingRows
        .map((row) => row.channel_id)
        .filter((id): id is number => typeof id === "number")
    )
  );

  const { data: channelsData } =
    channelIds.length > 0
      ? await supabaseServer
          .from("channels")
          .select("id, name")
          .in("id", channelIds)
      : { data: [] };

  const channels = (channelsData ?? []) as ChannelRow[];
  const channelMap = new Map(channels.map((item) => [item.id, item.name]));

  const existingReferenceMap = new Map(
    existingBookings
      .filter((booking) => booking.booking_reference)
      .map((booking) => [booking.booking_reference as string, booking])
  );

  const existingIdMap = new Map(
    [...existingBookings, ...linkedBookingsRaw].map((booking) => [
      booking.id,
      booking,
    ])
  );

  const duplicateKeyMap = new Map<string, BookingRow>();
  const probableMatchMap = new Map<string, BookingRow[]>();
  const referenceCodeMap = buildReferenceCodeMap(existingBookings);

  for (const booking of existingBookings) {
    if (booking.is_cancelled) continue;

    const duplicateKey = buildPossibleDuplicateKey(booking);
    if (duplicateKey) {
      duplicateKeyMap.set(duplicateKey, booking);
    }

    const probableKey = buildProbableMatchKey(booking);
    const existingList = probableMatchMap.get(probableKey) ?? [];
    existingList.push(booking);
    probableMatchMap.set(probableKey, existingList);
  }

  const rowsWithComputedStatus: ComputedStagingRow[] = stagingRows.map((row) => {
    const isTuscanEscapeBlock = isTuscanEscapeBlockRow(row);
    const existingByReference = existingReferenceMap.get(row.booking_reference);
    const existingByImportedId = row.imported_booking_id
      ? existingIdMap.get(row.imported_booking_id)
      : undefined;
    const rowDuplicateKey = buildPossibleDuplicateKey(row);
    const possibleDuplicate = rowDuplicateKey
      ? duplicateKeyMap.get(rowDuplicateKey)
      : undefined;

    const referenceMatchFromGoogleTitle = getBestReferenceMatchFromGoogleTitle(
      row,
      referenceCodeMap
    );

    const probableMatch = getBestProbableMatch(
      row,
      probableMatchMap.get(buildProbableMatchKey(row))
    );

    const probableNameMatch = getBestNameMatchFromGoogleTitle(
      row,
      existingBookings
    );

    let computedStatus = canRetryTuscanEscapeImport(row) ? "pending" : row.import_status;
    let matchedBooking: BookingRow | undefined;
    let matchReason = "";

    const canReevaluateMatching = [
      "pending",
      "rolled_back",
      "possible_duplicate",
      "probable_match",
    ].includes(row.import_status) || canRetryTuscanEscapeImport(row);

    // I vecchi stati possible_duplicate/probable_match vengono ricalcolati
    // con le regole nuove. Se non c'è più una corrispondenza reale tornano
    // ad essere una nuova riga importabile.
    if (
      row.import_status === "possible_duplicate" ||
      row.import_status === "probable_match"
    ) {
      computedStatus = "pending";
    }

    if (row.cancellation_reconciled || row.cancellation_review_required) {
      computedStatus = row.cancellation_reconciled ? "cancellation_reconciled" : "needs_review";
      matchedBooking = existingByImportedId;
      matchReason = "collegamento approvato nella riconciliazione";
    } else if (row.import_status === "gcal_cancelled") {
      computedStatus = "gcal_cancelled";
      matchedBooking = existingByImportedId;
      matchReason = existingByImportedId
        ? "evento cancellato da Google Calendar"
        : "";
    } else if (
      canReevaluateMatching &&
      existingByReference
    ) {
      computedStatus = "already_exists";
      matchedBooking = existingByReference;
      matchReason = "stesso riferimento";
    } else if (
      canReevaluateMatching &&
      !isTuscanEscapeBlock &&
      referenceMatchFromGoogleTitle
    ) {
      computedStatus = "already_exists";
      matchedBooking = referenceMatchFromGoogleTitle;
      matchReason = "stesso riferimento trovato nel titolo Google Calendar";
    } else if (
      canReevaluateMatching &&
      !isTuscanEscapeBlock &&
      possibleDuplicate
    ) {
      computedStatus = "possible_duplicate";
      matchedBooking = possibleDuplicate;
      matchReason = "stessa data, ora, esperienza, canale e persone";
    } else if (
      canReevaluateMatching &&
      !isTuscanEscapeBlock &&
      probableMatch
    ) {
      computedStatus = "probable_match";
      matchedBooking = probableMatch;
      matchReason = "stessa ora, esperienza e canale, ma persone diverse";
    } else if (
      canReevaluateMatching &&
      !isTuscanEscapeBlock &&
      probableNameMatch
    ) {
      computedStatus = "probable_match";
      matchedBooking = probableNameMatch;
      matchReason = "nome cliente trovato nel titolo Google Calendar";
    } else if (
      existingByImportedId &&
      row.import_status !== "possible_duplicate" &&
      row.import_status !== "probable_match"
    ) {
      matchedBooking = existingByImportedId;
      matchReason = "già importata";
    }

    // Stored links and reference matches remain visible as evidence, but do
    // not imply that a new event is a date change of the linked booking.
    if (row.imported_booking_id && !existingByImportedId && row.import_status !== "gcal_cancelled") {
      computedStatus = "needs_review";
    }
    const candidate = existingByImportedId || matchedBooking;
    if (row.import_status !== "gcal_cancelled" && candidate &&
      (existingByImportedId || computedStatus === "already_exists")) {
      const inspection = inspectBookingLink(row, candidate);
      if (!inspection.compatible) {
        computedStatus = "needs_review";
        matchedBooking = candidate;
        matchReason = "Collegamento da verificare: nuova prenotazione o spostamento da confermare";
      }
    }

    return {
      ...row,
      computedStatus,
      matchedBooking,
      matchReason,
    };
  });

  const googleCount = rowsWithComputedStatus.length;
  const todoCount = existingBookings.length;

  const importableCount = rowsWithComputedStatus.filter((row) =>
    isImportable(row.computedStatus)
  ).length;

  const forceImportableCount = rowsWithComputedStatus.filter((row) =>
    isForceImportable(row.computedStatus)
  ).length;

  const cancelledGoogleCount = rowsWithComputedStatus.filter(
    (row) => row.computedStatus === "gcal_cancelled"
  ).length;

  const importedBookingIdsFromGoogle = new Set(
    rowsWithComputedStatus
      .filter((row) => row.computedStatus === "imported" && row.imported_booking_id)
      .map((row) => row.imported_booking_id as number)
  );

  const alreadyImportedLinkedBookingIds = new Set(
    rowsWithComputedStatus
      .filter(
        (row) =>
          Boolean(row.matchedBooking?.id) &&
          (row.matchReason === "già importata" ||
            row.computedStatus === "already_exists")
      )
      .map((row) => row.matchedBooking!.id)
  );

  const googleCancelledLinkedBookingIds = new Set(
    rowsWithComputedStatus
      .filter(
        (row) =>
          row.computedStatus === "gcal_cancelled" && row.matchedBooking?.id
      )
      .map((row) => row.matchedBooking!.id)
  );

  const probableMatchLinkedBookingIds = new Set(
    rowsWithComputedStatus
      .filter(
        (row) => row.computedStatus === "probable_match" && row.matchedBooking?.id
      )
      .map((row) => row.matchedBooking!.id)
  );

  const matchedBookingIds = new Set(
    rowsWithComputedStatus
      .filter((row) => row.matchedBooking?.id)
      .map((row) => row.matchedBooking!.id)
  );

  const comparisonRows: ComparisonRow[] = (
    [
      ...rowsWithComputedStatus.map((row) => ({
        id: `gcal-${row.id}`,
        googleRow: row,
        todoBooking: row.matchedBooking,
      })),
      ...existingBookings
        .filter((booking) => !matchedBookingIds.has(booking.id))
        .map((booking) => ({
          id: `todo-${booking.id}`,
          todoBooking: booking,
        })),
    ] as ComparisonRow[]
  ).sort((a, b) => {
    const priorityDiff = comparisonPriority(a) - comparisonPriority(b);
    if (priorityDiff !== 0) return priorityDiff;

    const timeA = normalizeTime(
      a.googleRow?.booking_time || a.todoBooking?.booking_time || ""
    );

    const timeB = normalizeTime(
      b.googleRow?.booking_time || b.todoBooking?.booking_time || ""
    );

    if (timeA !== timeB) return timeA.localeCompare(timeB);

    const idA = a.googleRow?.id || a.todoBooking?.id || 0;
    const idB = b.googleRow?.id || b.todoBooking?.id || 0;

    return idA - idB;
  });

  return (
    <AppShell
      title="Import Google Calendar"
      subtitle="Controllo storico per giorno: ogni riga confronta Google Calendar e Todo Manager"
    >
      <div className="space-y-6">
        <SectionCard title="Seleziona giorno">
          <form
            method="get"
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
          >
            <div>
              <label className="mb-1 block text-sm font-medium text-zinc-700">
                Giorno esperienza da controllare
              </label>
              <input
                type="date"
                name="date"
                defaultValue={selectedDate}
                className="w-full rounded-xl border border-zinc-300 px-3 py-3 text-[16px] sm:w-auto"
              />
            </div>

            {excludeHorseback ? (
              <input type="hidden" name="excludeHorseback" value="1" />
            ) : null}

            <button
              type="submit"
              className="rounded-xl bg-zinc-900 px-4 py-3 text-sm font-semibold text-white"
            >
              Mostra giorno
            </button>
          </form>

          <div
            className={`mt-4 flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
              excludeHorseback
                ? "border-amber-200 bg-amber-50"
                : "border-zinc-200 bg-zinc-50"
            }`}
          >
            <div>
              <div
                className={`text-sm font-black ${
                  excludeHorseback ? "text-amber-900" : "text-zinc-900"
                }`}
              >
                {excludeHorseback
                  ? "Filtro attivo: Horseback Riding esclusa"
                  : "Horseback Riding inclusa"}
              </div>
              <div
                className={`mt-1 text-xs ${
                  excludeHorseback ? "text-amber-800" : "text-zinc-600"
                }`}
              >
                Il filtro agisce sia sugli eventi Google Calendar sia sulle
                prenotazioni Todo Manager del giorno.
              </div>
            </div>

            <Link prefetch={false}
              href={importPageHref(selectedDate, !excludeHorseback)}
              className={`shrink-0 rounded-xl px-4 py-3 text-center text-sm font-black shadow-sm ${
                excludeHorseback
                  ? "bg-amber-600 text-white hover:bg-amber-700"
                  : "border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-100"
              }`}
            >
              {excludeHorseback
                ? "Mostra anche Horseback Riding"
                : "Escludi Horseback Riding"}
            </Link>
          </div>
        </SectionCard>

        <SectionCard title={`Confronto del giorno - ${formatDateIt(selectedDate)}`}>
          <div className="mb-5 grid gap-3 md:grid-cols-5">
            <MetricCard label="Google Calendar" value={googleCount} tone="zinc" />
            <MetricCard label="Todo Manager" value={todoCount} tone="blue" />
            <MetricCard label="Importabili" value={importableCount} tone="green" />
            <MetricCard
              label="Possibili / probabili"
              value={forceImportableCount}
              tone="amber"
            />
            <MetricCard
              label="Cancellate GCal"
              value={cancelledGoogleCount}
              tone="red"
            />
          </div>

          <TodoStickySummaryTable
            bookings={existingBookings}
            selectedDate={selectedDate}
            excludeHorseback={excludeHorseback}
          />

          <div className="h-[70px]" />

          {stagingError ? (
            <div className="rounded-xl bg-red-50 p-4 text-sm text-red-800">
              Errore lettura staging: {stagingError.message}
            </div>
          ) : comparisonRows.length === 0 ? (
            <div className="rounded-xl bg-white p-4 text-sm text-zinc-600">
              Nessun evento Google Calendar e nessuna prenotazione Todo Manager
              trovata per questa data.
            </div>
          ) : (
            <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white">
              <div className="hidden border-b border-zinc-200 bg-zinc-50 xl:grid xl:grid-cols-[minmax(0,1fr)_220px_minmax(0,1fr)]">
                <div className="px-4 py-3 text-center text-sm font-black text-zinc-900">
                  Evento Google Calendar
                </div>
                <div className="border-x border-zinc-200 px-4 py-3 text-center text-sm font-black text-zinc-900">
                  Azioni
                </div>
                <div className="px-4 py-3 text-center text-sm font-black text-zinc-900">
                  Prenotazione Todo Manager probabile
                </div>
              </div>

              <div className="divide-y divide-zinc-200">
                {comparisonRows.map((comparisonRow) => {
                  const googleRow = comparisonRow.googleRow;
                  const todoBooking = comparisonRow.todoBooking;

                  const experienceName =
                    googleRow && isTuscanEscapeBlockRow(googleRow)
                      ? TUSCAN_ESCAPE_EXPERIENCE
                      : googleRow?.experience_id !== null &&
                    googleRow?.experience_id !== undefined
                      ? experienceMap.get(googleRow.experience_id) ??
                        `ID ${googleRow.experience_id}`
                      : "Da verificare";

                  const channelName =
                    googleRow && isTuscanEscapeBlockRow(googleRow)
                      ? TUSCAN_ESCAPE_NAME
                      : googleRow?.channel_id !== null &&
                    googleRow?.channel_id !== undefined
                      ? channelMap.get(googleRow.channel_id) ??
                        `ID ${googleRow.channel_id}`
                      : "Da verificare";

                  const importedFromGoogleCalendar = todoBooking
                    ? importedBookingIdsFromGoogle.has(todoBooking.id)
                    : false;

                  const linkedAsAlreadyImported = todoBooking
                    ? alreadyImportedLinkedBookingIds.has(todoBooking.id)
                    : false;

                  const linkedAsGoogleCancelled = todoBooking
                    ? googleCancelledLinkedBookingIds.has(todoBooking.id)
                    : false;

                  const linkedAsProbableMatch = todoBooking
                    ? probableMatchLinkedBookingIds.has(todoBooking.id)
                    : false;

                  return (
                    <div
                      key={comparisonRow.id}
                      className={`grid gap-3 border-l-4 p-3 xl:grid-cols-[minmax(0,1fr)_220px_minmax(0,1fr)] ${rowToneClass(
                        googleRow?.computedStatus,
                        !googleRow && Boolean(todoBooking)
                      )}`}
                    >
                      <div>
                        <div className="mb-2 text-xs font-black uppercase tracking-wide text-zinc-500 xl:hidden">
                          Evento Google Calendar
                        </div>

                        {googleRow ? (
                          <GoogleCalendarCard
                            row={googleRow}
                            experienceName={experienceName}
                            channelName={channelName}
                          />
                        ) : (
                          <EmptyGoogleCard />
                        )}
                      </div>

                      <div>
                        <div className="mb-2 text-xs font-black uppercase tracking-wide text-zinc-500 xl:hidden">
                          Azioni
                        </div>

                        <RowActions
                          googleRow={googleRow}
                          todoBooking={todoBooking}
                          selectedDate={selectedDate}
                          excludeHorseback={excludeHorseback}
                        />
                      </div>

                      <div>
                        <div className="mb-2 text-xs font-black uppercase tracking-wide text-zinc-500 xl:hidden">
                          Prenotazione Todo Manager probabile
                        </div>

                        {todoBooking ? (
                          <TodoBookingCard
                            booking={todoBooking}
                            selectedDate={selectedDate}
                            excludeHorseback={excludeHorseback}
                            importedFromGoogleCalendar={
                              importedFromGoogleCalendar
                            }
                            linkedAsAlreadyImported={linkedAsAlreadyImported}
                            linkedAsGoogleCancelled={linkedAsGoogleCancelled}
                            linkedAsProbableMatch={linkedAsProbableMatch}
                          />
                        ) : (
                          <EmptyTodoCard googleRow={googleRow} />
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </SectionCard>
      </div>
    </AppShell>
  );
}
