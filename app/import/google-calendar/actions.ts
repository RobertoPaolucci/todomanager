"use server";

import { requireServerActionUser } from "@/lib/server-action-auth";

import { inspectBookingLink, resolveGoogleBokunLink } from "@/lib/google-calendar-booking-link.mjs";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { supabaseServer } from "@/lib/supabase-server";
import { resolveParticipantPrice, type TierPricingRule, effectiveFmdqInvoiceRates } from "@/lib/booking-pricing";
import {
  canRetryTuscanEscapeImport,
  isTuscanEscapeBlockRow,
  TUSCAN_ESCAPE_NAME,
  TUSCAN_ESCAPE_EXPERIENCE,
  TUSCAN_ESCAPE_STAGING_DEFAULTS,
  TUSCAN_ESCAPE_SUPPLIER_ID,
  TUSCAN_ESCAPE_BUSINESS_UNIT_ID,
} from "@/lib/google-calendar-tuscan-escape";

type StagingRow = {
  id: number;
  booking_date: string;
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
};

type ExperienceRow = {
  id: number;
  name: string;
  supplier_id: number | null;
  supplier_unit_cost: number | string | null;
  is_group_pricing: boolean | null;
};

type ChannelRow = {
  id: number;
  name: string;
};

type PriceRow = TierPricingRule & {
  supplier_adult_unit_cost?: number | null;
  supplier_child_unit_cost?: number | null;
  your_unit_price: number | string | null;
  public_unit_price: number | string | null;
};

const FMDQ_BUSINESS_UNIT_ID = 1;

function getSelectedIds(formData: FormData) {
  return formData
    .getAll("row_ids")
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value > 0);
}

function getReturnDate(formData: FormData) {
  return String(formData.get("return_date") ?? "").trim();
}

function getExcludeHorseback(formData: FormData) {
  const value = String(formData.get("exclude_horseback") ?? "")
    .trim()
    .toLowerCase();

  return value === "1" || value === "true" || value === "yes";
}

function shouldForceImport(formData: FormData) {
  return String(formData.get("force_import") ?? "").trim() === "true";
}

function redirectBack(date: string, excludeHorseback: boolean) {
  revalidatePath("/import/google-calendar");
  revalidatePath("/prenotazioni");
  revalidatePath("/");

  const params = new URLSearchParams();

  if (date) {
    params.set("date", date);
  }

  if (excludeHorseback) {
    params.set("excludeHorseback", "1");
  }

  const query = params.toString();
  redirect(`/import/google-calendar${query ? `?${query}` : ""}`);
}

function normalizeTime(value: string | null | undefined) {
  if (!value) return "";
  return String(value).slice(0, 5);
}

function toNumber(value: number | string | null | undefined) {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

function cleanNote(row: StagingRow) {
  return String(row.notes || row.original_title || "").trim();
}

function rowSourceText(row: StagingRow) {
  return [row.booking_source, row.notes, row.original_title]
    .filter(Boolean)
    .join(" ");
}

function isItalyOnABudgetRow(row: StagingRow) {
  const text = rowSourceText(row);
  return /italy\s+on\s+a\s+budget/i.test(text) || /italy\s+budget\s+tour/i.test(text);
}

function getTuscanEscapeTotal(row: StagingRow) {
  const text = String(row.notes || row.original_title || "").trim();
  const match = text.match(/^\s*(\d+)\s+pranzo\s+tuscan\s+escape\b/i);

  if (!match) return null;

  const total = Number(match[1] || 0);
  return Number.isFinite(total) && total > 0 ? total : null;
}

function isTuscanEscapeGuideRow(row: StagingRow) {
  return getTuscanEscapeTotal(row) !== null;
}

function normalizeCustomerForMatch(value: string | null | undefined) {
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
  const key = normalizeCustomerForMatch(value);
  if (!key || GENERIC_CUSTOMER_NAMES.has(key)) return "";
  return key;
}

function getResolvedCustomerName(row: StagingRow) {
  if (isTuscanEscapeBlockRow(row)) return TUSCAN_ESCAPE_NAME;
  if (isItalyOnABudgetRow(row)) return "Italy";
  if (isTuscanEscapeGuideRow(row)) return "Tuscan";
  return String(row.customer_name ?? "").trim() || "Da verificare";
}

function getImportPeople(row: StagingRow) {
  if (isTuscanEscapeBlockRow(row)) {
    return { adults: 1, children: 0, infants: 0, nonPayingAdults: 0 };
  }
  let adults = Number(row.adults ?? 0);
  let children = Number(row.children ?? 0);
  let infants = Number(row.infants ?? 0);
  let nonPayingAdults = 0;

  if (isItalyOnABudgetRow(row)) {
    const text = String(row.notes || row.original_title || "");
    const guideMatch = text.match(
      /\+\s*(?:(\d+)\s*)?(?:guida|guide|driver|autista)\b/i
    );

    if (guideMatch) {
      nonPayingAdults = Math.max(1, Number(guideMatch[1] || 1));
    }
  }

  const tuscanEscapeTotal = getTuscanEscapeTotal(row);

  if (tuscanEscapeTotal !== null) {
    adults = Math.max(tuscanEscapeTotal - 1, 0);
    children = 0;
    infants = 0;
    nonPayingAdults = 1;
  }

  return {
    adults,
    children,
    infants,
    nonPayingAdults,
  };
}

async function markRow(
  rowId: number,
  importStatus: string,
  importedBookingId?: number | null,
  expected?: StagingRow,
) {
  let query = supabaseServer
    .from("google_calendar_import_staging")
    .update({
      import_status: importStatus,
      imported_booking_id: importedBookingId ?? null,
    })
    .eq("id", rowId);
  if (expected) {
    for (const [field, value] of Object.entries(expected)) {
      query = value === null ? query.is(field, null) : query.eq(field, value);
    }
    const { data, error } = await query.select("id").maybeSingle();
    if (error || !data) throw new Error("Staging modificato o aggiornamento non verificato: rileggere prima di ripetere la riconciliazione Bókun.");
  } else {
    await query;
  }
}

async function findExistingByReference(bookingReference: string) {
  const { data, error } = await supabaseServer
    .from("bookings")
    .select("*")
    .eq("booking_reference", bookingReference)
    .limit(2);

  if (error) throw new Error("Impossibile verificare il riferimento prenotazione");
  if (data && data.length > 1) throw new Error("Riferimento prenotazione ambiguo");
  return data?.[0] ?? null;
}

async function findPossibleDuplicate(row: StagingRow) {
  // Il nome generico del blocco non identifica un cliente: conta il riferimento.
  if (isTuscanEscapeBlockRow(row)) return null;
  const rowTime = normalizeTime(row.booking_time);
  const people = getImportPeople(row);
  const rowCustomerKey = customerMatchKey(getResolvedCustomerName(row));

  // Senza un nome cliente affidabile non dichiariamo un doppione
  // solo perché data, ora, esperienza, canale e persone coincidono.
  if (!rowCustomerKey) return null;

  const { data } = await supabaseServer
    .from("bookings")
    .select(
      "id, booking_time, experience_id, channel_id, adults, children, infants, customer_name, is_cancelled"
    )
    .eq("booking_date", row.booking_date)
    .eq("experience_id", row.experience_id)
    .eq("channel_id", row.channel_id)
    .eq("adults", people.adults)
    .eq("children", people.children)
    .eq("infants", people.infants);

  const possibleDuplicate = (data ?? []).find(
    (booking) =>
      booking.is_cancelled !== true &&
      normalizeTime(booking.booking_time) === rowTime &&
      customerMatchKey(booking.customer_name) === rowCustomerKey
  );

  return possibleDuplicate ?? null;
}

async function getExperience(experienceId: number | null) {
  const { data, error } = await supabaseServer
    .from("experiences")
    .select("id, name, supplier_id, supplier_unit_cost, is_group_pricing")
    .eq("id", experienceId)
    .single();

  if (error || !data) return null;

  return data as ExperienceRow;
}

async function getChannel(channelId: number | null) {
  const { data, error } = await supabaseServer
    .from("channels")
    .select("id, name")
    .eq("id", channelId)
    .single();

  if (error || !data) return null;

  return data as ChannelRow;
}

async function getPrice(experienceId: number | null, channelId: number | null) {
  const { data, error } = await supabaseServer
    .from("experience_channel_prices")
    .select("pricing_mode, price_tiers, your_unit_price, public_unit_price, your_child_unit_price, public_child_unit_price, supplier_adult_unit_cost, supplier_child_unit_cost")
    .eq("experience_id", experienceId)
    .eq("channel_id", channelId)
    .limit(1);

  if (error || !data?.[0]) return null;

  return data[0] as PriceRow;
}

export async function importSelectedGoogleCalendarRows(formData: FormData) {
  await requireServerActionUser();
  const selectedIds = getSelectedIds(formData);
  const returnDate = getReturnDate(formData);
  const excludeHorseback = getExcludeHorseback(formData);
  const forceImport = shouldForceImport(formData);

  if (selectedIds.length === 0) {
    redirectBack(returnDate, excludeHorseback);
  }

  const { data: rowsData } = await supabaseServer
    .from("google_calendar_import_staging")
    .select(
      "id, booking_date, booking_time, booking_reference, customer_name, adults, children, infants, experience_id, channel_id, booking_source, notes, gcal_uid, original_title, import_status, imported_booking_id"
    )
    .in("id", selectedIds);

  const rows = (rowsData ?? []) as StagingRow[];

  for (const row of rows) {
    const isTuscanEscapeBlock = isTuscanEscapeBlockRow(row);
    if (row.import_status === "gcal_cancelled") {
      continue;
    }
    const bokunLink = await resolveGoogleBokunLink(supabaseServer, row, FMDQ_BUSINESS_UNIT_ID, row);
    if (bokunLink.applicable) {
      await markRow(row.id, bokunLink.import_status, bokunLink.imported_booking_id, row);
      continue;
    }
    // Linked Tuscan rows are reconciled transactionally by the webhook, never
    // reinserted by reset/force-import (including a changed reference).
    if (row.channel_id === 7 && row.imported_booking_id) continue;

    // Reconciled Viator links cannot be force-imported, even after a later
    // Google observation changes the operational fields or review status.
    if (row.channel_id === 2 && row.imported_booking_id) continue;

    if (row.imported_booking_id && !["possible_duplicate", "probable_match"].includes(row.import_status)) {
      if (row.booking_source === "Airbnb" && ["imported", "already_exists"].includes(row.import_status)) {
        const { data: linkedBooking, error } = await supabaseServer.from("bookings")
          .select("*").eq("id", row.imported_booking_id).maybeSingle();
        if (!error && inspectBookingLink(row, linkedBooking).compatible) continue;
      }
      await markRow(row.id, "needs_review", row.imported_booking_id);
      continue;
    }

    const canProcessNormally =
      row.import_status === "pending" || row.import_status === "rolled_back" ||
      canRetryTuscanEscapeImport(row);

    // Serve per rivalutare i vecchi "possible_duplicate" creati con la
    // precedente regola che non confrontava il nome cliente.
    const canReevaluatePossibleDuplicate =
      row.import_status === "possible_duplicate";

    const canProcessWithForce =
      canProcessNormally ||
      canReevaluatePossibleDuplicate ||
      row.import_status === "probable_match";

    if (
      forceImport
        ? !canProcessWithForce
        : !(canProcessNormally || canReevaluatePossibleDuplicate)
    ) {
      continue;
    }

    if ([2, 6].includes(row.channel_id ?? 0) && /\d{6,}/.test(row.original_title ?? "")) {
      const { data: blocked, error } = await supabaseServer.rpc("google_has_viator_evidence", { p_staging_id: row.id });
      if (error || typeof blocked !== "boolean") throw new Error("Impossibile verificare il collegamento Viator/Google Calendar");
      if (blocked) {
        await markRow(row.id, "needs_review", row.imported_booking_id);
        continue;
      }
    }

    const existingByReference = await findExistingByReference(
      row.booking_reference
    );

    if (existingByReference) {
      const inspection = inspectBookingLink({ ...row, ...getImportPeople(row), customer_name: getResolvedCustomerName(row) }, existingByReference);
      await markRow(row.id, inspection.compatible ? "already_exists" : "needs_review", existingByReference.id);
      continue;
    }

    const possibleDuplicate = await findPossibleDuplicate(row);

    if (possibleDuplicate && !forceImport) {
      await markRow(row.id, "possible_duplicate", possibleDuplicate.id);
      continue;
    }

    const experience = isTuscanEscapeBlock
      ? {
          id: TUSCAN_ESCAPE_STAGING_DEFAULTS.experience_id,
          name: TUSCAN_ESCAPE_EXPERIENCE,
          supplier_id: TUSCAN_ESCAPE_SUPPLIER_ID,
          supplier_unit_cost: 0,
          is_group_pricing: false,
        }
      : await getExperience(row.experience_id);
    const channel = isTuscanEscapeBlock
      ? { id: TUSCAN_ESCAPE_STAGING_DEFAULTS.channel_id, name: TUSCAN_ESCAPE_NAME }
      : await getChannel(row.channel_id);
    let price: PriceRow | null = isTuscanEscapeBlock
      ? { your_unit_price: 0, public_unit_price: 0 }
      : await getPrice(row.experience_id, row.channel_id);

    if (!experience || !channel || !price) {
      await markRow(row.id, "needs_review", null);
      continue;
    }

    const {
      adults,
      children,
      infants,
      nonPayingAdults,
    } = getImportPeople(row);

    try { price = resolveParticipantPrice(price, adults, children, Boolean(experience.is_group_pricing)); }
    catch { await markRow(row.id, "needs_review", null); continue; }
    const payingPax = Math.max(adults + children, 1);
    const totalPeople = Math.max(
      adults + children + infants + nonPayingAdults,
      1
    );

    let yourUnitPrice = toNumber(price.your_unit_price);
    const publicUnitPrice = toNumber(price.public_unit_price);
    let supplierUnitCost = isTuscanEscapeBlock ? 0 : toNumber(experience.supplier_unit_cost);
    if (price.pricing_mode === "tiered") supplierUnitCost = Number(price.supplier_adult_unit_cost);
    const isGroupPricing = isTuscanEscapeBlock ? false : Boolean(experience.is_group_pricing);
    if (!isTuscanEscapeBlock && row.channel_id === 7 && getTuscanEscapeTotal(row) !== null
      && experience.id === 7 && experience.supplier_id === 3
      && !isGroupPricing && yourUnitPrice === 38 && supplierUnitCost === 38 && publicUnitPrice === 0) {
      const rates = effectiveFmdqInvoiceRates({ price: null, directFmdq: true, isGroupPricing: false,
        adult: 38, child: 16, channelId: 7, payingClients: payingPax,
        guideEvidence: { effective_total_guests: adults, excluded_staff: nonPayingAdults, attendance_quality: "parsed" } });
      yourUnitPrice = rates.adult;
      supplierUnitCost = rates.adult;
    }

    const totalToYou = isGroupPricing
      ? yourUnitPrice
      : price.pricing_mode === "tiered" ? adults * yourUnitPrice + children * Number(price.your_child_unit_price ?? yourUnitPrice) : yourUnitPrice * payingPax;

    const totalCustomer = isGroupPricing
      ? publicUnitPrice
      : price.pricing_mode === "tiered" ? adults * publicUnitPrice + children * Number(price.public_child_unit_price ?? publicUnitPrice) : publicUnitPrice * payingPax;

    const totalSupplierCost = isGroupPricing
      ? supplierUnitCost
      : price.pricing_mode === "tiered" ? adults * supplierUnitCost + children * Number(price.supplier_child_unit_cost ?? supplierUnitCost) : supplierUnitCost * payingPax;

    const marginTotal = totalToYou - totalSupplierCost;

    const customerName = getResolvedCustomerName(row);

    const notes = cleanNote(row);

    const { data: insertedBooking, error: insertError } = await supabaseServer
      .from("bookings")
      .insert({
        customer_name: customerName,
        experience_name: experience.name,
        booking_date: row.booking_date,
        pax: payingPax,
        total_amount: totalCustomer,
        customer_payment_status: "pending",
        supplier_payment_status: "pending",
        booking_source: isTuscanEscapeBlock ? TUSCAN_ESCAPE_NAME : channel.name,
        booking_reference: row.booking_reference,
        booking_created_at: new Date().toISOString().slice(0, 10),
        booking_time: normalizeTime(row.booking_time),
        adults,
        children,
        total_people: totalPeople,
        notes,
        channel_id: channel.id,
        experience_id: experience.id,
        supplier_id: experience.supplier_id,
        your_unit_price: yourUnitPrice,
        public_unit_price: publicUnitPrice,
        supplier_unit_cost: supplierUnitCost,
        ...(price.pricing_mode === "tiered" ? { price_tier_snapshot: price, total_to_you_source: "configured_price" } : {}),
        total_to_you: totalToYou,
        total_customer: totalCustomer,
        total_supplier_cost: totalSupplierCost,
        margin_total: marginTotal,
        is_cancelled: false,
        supplier_amount_paid: 0,
        infants,
        was_modified: false,
        business_unit_id: isTuscanEscapeBlock
          ? TUSCAN_ESCAPE_BUSINESS_UNIT_ID
          : FMDQ_BUSINESS_UNIT_ID,
        non_paying_adults: nonPayingAdults,
      })
      .select("id")
      .single();

    if (insertError || !insertedBooking) {
      await markRow(row.id, "needs_review", null);
      continue;
    }

    if (isTuscanEscapeBlock) {
      const { error } = await supabaseServer
        .from("google_calendar_import_staging")
        .update({
          customer_name: TUSCAN_ESCAPE_NAME,
          booking_source: TUSCAN_ESCAPE_NAME,
          adults,
          children,
          infants,
          experience_id: experience.id,
          channel_id: channel.id,
          import_status: "imported",
          imported_booking_id: insertedBooking.id,
        })
        .eq("id", row.id);

      if (error) {
        throw new Error(`Blocco creato, errore collegamento staging: ${error.message}`);
      }
    } else {
      await markRow(row.id, "imported", insertedBooking.id);
    }
  }

  redirectBack(returnDate, excludeHorseback);
}

export async function ignoreSelectedGoogleCalendarRows(formData: FormData) {
  await requireServerActionUser();
  const selectedIds = getSelectedIds(formData);
  const returnDate = getReturnDate(formData);
  const excludeHorseback = getExcludeHorseback(formData);

  if (selectedIds.length > 0) {
    await supabaseServer
      .from("google_calendar_import_staging")
      .update({
        import_status: "ignored",
        imported_booking_id: null,
      })
      .in("id", selectedIds)
      .is("imported_booking_id", null)
      .in("import_status", [
        "pending",
        "rolled_back",
        "needs_review",
        "possible_duplicate",
        "probable_match",
        "gcal_cancelled",
      ]);
  }

  redirectBack(returnDate, excludeHorseback);
}

export async function resetSelectedGoogleCalendarRows(formData: FormData) {
  await requireServerActionUser();
  const selectedIds = getSelectedIds(formData);
  const returnDate = getReturnDate(formData);
  const excludeHorseback = getExcludeHorseback(formData);

  if (selectedIds.length > 0) {
    await supabaseServer
      .from("google_calendar_import_staging")
      .update({
        import_status: "pending",
        imported_booking_id: null,
      })
      .in("id", selectedIds)
      .is("imported_booking_id", null)
      .in("import_status", [
        "rolled_back",
        "ignored",
        "needs_review",
        "possible_duplicate",
        "probable_match",
        "gcal_cancelled",
      ]);
  }

  redirectBack(returnDate, excludeHorseback);
}

export async function restoreBookingFromImport(formData: FormData) {
  await requireServerActionUser();
  const bookingId = Number(formData.get("id"));
  const returnDate = getReturnDate(formData);
  const excludeHorseback = getExcludeHorseback(formData);

  if (!Number.isFinite(bookingId) || bookingId <= 0) {
    redirectBack(returnDate, excludeHorseback);
  }

  await supabaseServer
    .from("bookings")
    .update({
      is_cancelled: false,
    })
    .eq("id", bookingId);

  redirectBack(returnDate, excludeHorseback);
}

export async function deleteBookingFromImport(formData: FormData) {
  await requireServerActionUser();
  const bookingId = Number(formData.get("id"));
  const returnDate = getReturnDate(formData);
  const excludeHorseback = getExcludeHorseback(formData);

  if (!Number.isFinite(bookingId) || bookingId <= 0) {
    redirectBack(returnDate, excludeHorseback);
  }

  await supabaseServer
    .from("bookings")
    .delete()
    .eq("id", bookingId)
    .eq("is_cancelled", true);

  redirectBack(returnDate, excludeHorseback);
}
