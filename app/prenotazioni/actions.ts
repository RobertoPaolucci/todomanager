"use server";

import { requireServerActionUser } from "@/lib/server-action-auth";
import { runBookingSave } from "@/lib/booking-save-operation";
import { supplierPaymentError, supplierPaymentOperation } from "@/lib/supplier-payment-operation";
import { safeBookingReturnTo } from "@/lib/booking-save-result";

import { revalidatePath } from "next/cache";
import { supabaseServer } from "@/lib/supabase-server";
import { resolveParticipantPrice, applyBookingAgreement, parseAgreedUnitPrice, assertPersonAgreement, assertFmdqAgreementRates, isDirectFmdqAgreementContext } from "@/lib/booking-pricing";
import { getFmdqInternalSupplierKeys } from "@/lib/booking-pricing-server";

function parseNumber(value: FormDataEntryValue | null, fallback = 0) {
  const raw = String(value ?? "").replace(",", ".").trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isNaN(parsed) ? fallback : parsed;
}

function parseNullableNumber(value: FormDataEntryValue | null) {
  const raw = String(value ?? "").replace(",", ".").trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isNaN(parsed) ? null : parsed;
}

function parseCount(value: FormDataEntryValue | null) {
  return Math.max(0, Math.floor(parseNumber(value, 0)));
}

function normalizeText(value: FormDataEntryValue | null) {
  const text = String(value || "").trim();
  return text === "" ? null : text;
}

function normalizeBookingReference(value: FormDataEntryValue | null) {
  const text = String(value || "").trim().toUpperCase();
  return text === "" ? null : text;
}

function round2(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function getTodayDate() {
  return new Date().toISOString().split("T")[0];
}

function isDuplicateBookingReferenceError(error: { code?: string } | null) {
  return error?.code === "23505";
}

function toNumberOrNull(value: number | string | null | undefined) {
  if (value === null || value === undefined || value === "") return null;

  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveChildPrice(
  childValue: number | string | null | undefined,
  adultFallback: number
) {
  const parsed = toNumberOrNull(childValue);
  return parsed === null ? adultFallback : parsed;
}

function isQuadExperienceName(value: string | null | undefined) {
  return String(value ?? "").trim().toLowerCase().includes("quad");
}

function getGroupPricingUnits(params: {
  isGroupPricing: boolean;
  experienceName: string | null | undefined;
  pricingPax: number;
}) {
  if (!params.isGroupPricing) return params.pricingPax;

  if (isQuadExperienceName(params.experienceName)) {
    return Math.max(1, Math.ceil(params.pricingPax / 2));
  }

  return 1;
}

function isDirectChannel(
  channel?: { name?: string | null; type?: string | null } | null
) {
  const type = String(channel?.type ?? "").trim().toLowerCase();
  const name = String(channel?.name ?? "").trim().toLowerCase();

  return type === "direct" || name === "direct" || name === "diretto";
}

function isAgencyChannel(
  channel?: { name?: string | null; type?: string | null } | null
) {
  const type = String(channel?.type ?? "").trim().toLowerCase();
  return type === "agency";
}

function isAutoReferenceChannel(
  channel?: { name?: string | null; type?: string | null } | null
) {
  return isDirectChannel(channel) || isAgencyChannel(channel);
}

function getBookingReferencePrefix(
  channel?: { name?: string | null; type?: string | null } | null
) {
  if (isDirectChannel(channel)) return "DIR";
  if (isAgencyChannel(channel)) return "AGY";
  return null;
}

function extractProgressiveByPrefix(
  value: string | null | undefined,
  prefix: string
) {
  const match = String(value ?? "").match(
    new RegExp(`^${prefix}-(\\d{6})$`, "i")
  );
  return match ? Number(match[1]) : 0;
}

async function getNextBookingReferenceByPrefix(prefix: string) {
  const { data, error } = await supabaseServer
    .from("bookings")
    .select("booking_reference")
    .ilike("booking_reference", `${prefix}-%`)
    .order("booking_reference", { ascending: false })
    .limit(200);

  if (error) {
    throw new Error(`Errore generazione riferimento ${prefix}: ${error.message}`);
  }

  const maxProgressive = (data ?? []).reduce((max, row) => {
    return Math.max(
      max,
      extractProgressiveByPrefix(row.booking_reference, prefix)
    );
  }, 0);

  return `${prefix}-${String(maxProgressive + 1).padStart(6, "0")}`;
}

async function resolveBookingReference(params: {
  channel?: { name?: string | null; type?: string | null } | null;
  rawReference: FormDataEntryValue | null;
}) {
  const manualReference = normalizeBookingReference(params.rawReference);

  if (manualReference) {
    return manualReference;
  }

  const prefix = getBookingReferencePrefix(params.channel);

  if (!prefix) {
    return null;
  }

  return await getNextBookingReferenceByPrefix(prefix);
}

export async function createBooking(formData: FormData) {
  return runBookingSave(formData, "create", async (save, actor) => {
  const returnTo = safeBookingReturnTo(formData.get("returnTo"));
  const intent = String(formData.get("intent") || "save").trim();
  const operation = supplierPaymentOperation(formData, actor, "create");
  const destination = (id: number) => intent === "save_and_new"
    ? `/prenotazioni/nuova?saved=1&bookingId=${id}`
    : `/prenotazioni/${id}/modifica?returnTo=${encodeURIComponent(returnTo)}&justCreated=true`;
  const previous = await operation.previous<{ id: number }>();
  if (previous?.unavailable) {
    save.mark("database_write");
    return save.writeFailure(null);
  }
  if (previous && "conflict" in previous) return save.conflict("Questo identificativo appartiene a un salvataggio diverso.");
  if (previous?.result?.id) return { redirectTo: destination(previous.result.id) };


  const channel_id = Number(formData.get("channel_id") || 0);
  const experience_id = Number(formData.get("experience_id") || 0);

  const raw_booking_reference = formData.get("booking_reference");
  const manual_booking_reference = normalizeBookingReference(
    raw_booking_reference
  );

  const booking_created_at = String(
    formData.get("booking_created_at") || ""
  ).trim();

  const raw_customer_name = String(formData.get("customer_name") || "").trim();
  const customer_phone = String(formData.get("customer_phone") || "").trim();
  const customer_email = String(formData.get("customer_email") || "").trim();

  const booking_date = String(formData.get("booking_date") || "").trim();
  const booking_time = String(formData.get("booking_time") || "").trim();

  const adults = parseCount(formData.get("adults"));
  const children = parseCount(formData.get("children"));
  const infants = parseCount(formData.get("infants"));
  const non_paying_adults = parseCount(formData.get("non_paying_adults"));

  const total_people = adults + children + infants + non_paying_adults;

  const customer_payment_status = String(
    formData.get("customer_payment_status") || "pending"
  ).trim();
  const supplier_payment_status = String(
    formData.get("supplier_payment_status") || "pending"
  ).trim();
  const supplier_payment_method =
    String(formData.get("supplier_payment_method") || "").trim() ||
    "Bonifico Bancario";

  const supplier_amount_paid = parseNumber(
    formData.get("supplier_amount_paid"),
    0
  );
  const notes = String(formData.get("notes") || "").trim();

  if (!channel_id || !experience_id || !booking_date || !booking_created_at) {
    return { error: "Compila tutti i campi obbligatori." };
  }

  const { data: experience, error: experienceError } = await supabaseServer
    .from("experiences")
    .select(
      "id, name, supplier_id, supplier_unit_cost, is_group_pricing, business_unit_id"
    )
    .eq("id", experience_id)
    .single();

  if (experienceError && experienceError.code !== "PGRST116") return save.readFailure();
  if (experienceError || !experience) {
    return { error: "Esperienza non trovata." };
  }

  if (!experience.business_unit_id) {
    return {
      error:
        "Questa esperienza non ha una business unit assegnata. Apri l’esperienza e collega la business unit corretta prima di salvare la prenotazione.",
    };
  }

  const { data: channel, error: channelError } = await supabaseServer
    .from("channels")
    .select("id, name, type, fattura_mensile_fmdq")
    .eq("id", channel_id)
    .single();

  if (channelError && channelError.code !== "PGRST116") return save.readFailure();
  if (channelError || !channel) {
    return { error: "Canale non trovato." };
  }

  if (isDirectChannel(channel) && !raw_customer_name) {
    return { error: "Per il canale Direct il nome cliente è obbligatorio." };
  }

  const customer_name = raw_customer_name || channel.name;
  const experience_name = String(experience.name || "").trim();
  const isGroupPricing = experience.is_group_pricing === true;
  let agreed_unit_price: number | null;
  try {
    agreed_unit_price = parseAgreedUnitPrice(formData.get("agreed_unit_price"));
    assertPersonAgreement(agreed_unit_price, isGroupPricing);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Prezzo concordato non valido." };
  }
  const business_unit_id = Number(experience.business_unit_id);
  let supplier_unit_cost = Number(experience.supplier_unit_cost || 0);
  let newChannelPrice: Record<string, unknown> | undefined;

  const { data: storedPriceRowData, error: priceError } = await supabaseServer
    .from("experience_channel_prices")
    .select(
      "pricing_mode, price_tiers, your_unit_price, your_child_unit_price, public_unit_price, public_child_unit_price, supplier_child_unit_cost, supplier_adult_unit_cost"
    )
    .eq("experience_id", experience_id)
    .eq("channel_id", channel_id)
    .single();

  let your_unit_price = 0;
  let your_child_unit_price = 0;
  let public_unit_price = 0;
  let public_child_unit_price = 0;
  let supplier_child_unit_cost = supplier_unit_cost;

  if (priceError && priceError.code !== "PGRST116") return save.readFailure();
  let priceRowData = storedPriceRowData;
  try {
    if (priceRowData) priceRowData = resolveParticipantPrice(priceRowData, adults, children, isGroupPricing);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Tariffa non disponibile." };
  }
  if (priceRowData) {
    if (priceRowData.pricing_mode === "tiered") supplier_unit_cost = Number(priceRowData.supplier_adult_unit_cost);
    your_unit_price = Number(priceRowData.your_unit_price || 0);
    public_unit_price = Number(priceRowData.public_unit_price || 0);

    your_child_unit_price = resolveChildPrice(
      priceRowData.your_child_unit_price,
      your_unit_price
    );

    public_child_unit_price = resolveChildPrice(
      priceRowData.public_child_unit_price,
      public_unit_price
    );

    supplier_child_unit_cost = resolveChildPrice(
      priceRowData.supplier_child_unit_cost,
      supplier_unit_cost
    );
  } else {
    if (agreed_unit_price !== null) return { error: "Configura prima il listino: il prezzo concordato non crea né modifica prezzi canale." };
    your_unit_price = parseNumber(formData.get("new_your_unit_price"), 0);
    public_unit_price = parseNumber(formData.get("new_public_unit_price"), 0);

    const new_your_child_unit_price = parseNullableNumber(
      formData.get("new_your_child_unit_price")
    );
    const new_public_child_unit_price = parseNullableNumber(
      formData.get("new_public_child_unit_price")
    );
    const new_supplier_child_unit_cost = parseNullableNumber(
      formData.get("new_supplier_child_unit_cost")
    );

    your_child_unit_price = new_your_child_unit_price ?? your_unit_price;
    public_child_unit_price =
      new_public_child_unit_price ?? public_unit_price;
    supplier_child_unit_cost =
      new_supplier_child_unit_cost ?? supplier_unit_cost;

    if (your_unit_price > 0) {
      newChannelPrice = {
        experience_id,
        channel_id,
        your_unit_price,
        your_child_unit_price: new_your_child_unit_price,
        public_unit_price,
        public_child_unit_price: new_public_child_unit_price,
        supplier_child_unit_cost: new_supplier_child_unit_cost,
      };
    } else {
      return { error: "⚠️ Prezzo mancante. Inserisci i prezzi per procedere." };
    }
  }

  const pricingPax = adults + children;
  const groupPricingUnits = getGroupPricingUnits({
    isGroupPricing,
    experienceName: experience_name,
    pricingPax,
  });

  let total_to_you = isGroupPricing
    ? round2(your_unit_price * groupPricingUnits)
    : round2(adults * your_unit_price + children * your_child_unit_price);

  const total_customer = isGroupPricing
    ? round2(public_unit_price * groupPricingUnits)
    : round2(adults * public_unit_price + children * public_child_unit_price);

  let total_supplier_cost = isGroupPricing
    ? round2(supplier_unit_cost * groupPricingUnits)
    : round2(
        adults * supplier_unit_cost + children * supplier_child_unit_cost
      );

  let margin_total = round2(total_to_you - total_supplier_cost);

  if (agreed_unit_price !== null) {
    const keys = await getFmdqInternalSupplierKeys();
    try {
      const directFmdq = isDirectFmdqAgreementContext(
        keys.has(`${business_unit_id}:${experience.supplier_id}`), channel.fattura_mensile_fmdq);
      if (directFmdq) assertFmdqAgreementRates({
        yourAdult: your_unit_price, yourChild: your_child_unit_price,
        supplierAdult: supplier_unit_cost, supplierChild: supplier_child_unit_cost,
        invoiceAdult: Number(priceRowData?.supplier_adult_unit_cost ?? supplier_unit_cost),
        invoiceChild: Number(priceRowData?.supplier_child_unit_cost ?? priceRowData?.supplier_adult_unit_cost ?? supplier_unit_cost),
      });
      const effective = applyBookingAgreement({ your_unit_price, supplier_unit_cost, total_to_you, total_supplier_cost, margin_total },
        { price: agreed_unit_price, adults, children, isGroupPricing, directFmdq });
      ({ your_unit_price, supplier_unit_cost, total_to_you, total_supplier_cost, margin_total } = effective);
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Impossibile applicare il prezzo concordato." };
    }
  }

  const shouldAutoGenerateBookingReference =
    isAutoReferenceChannel(channel) && !manual_booking_reference;

  let insertedBooking: { id: number } | null = null;
  let insertError: { code?: string; message?: string } | null = null;

  const maxAttempts = shouldAutoGenerateBookingReference ? 5 : 1;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const booking_reference = await resolveBookingReference({
      channel,
      rawReference: raw_booking_reference,
    });

    save.mark("database_write");
    const { data, error } = await operation.write<{ id: number }>({
      payment_date: getTodayDate(), payment_method: supplier_payment_method,
      price: newChannelPrice,
      booking: {
        business_unit_id,
        channel_id,
        booking_source: channel.name,
        experience_id,
        supplier_id: experience.supplier_id,
        booking_reference,
        booking_created_at,
        customer_name,
        customer_phone: customer_phone || null,
        customer_email: customer_email || null,
        experience_name,
        booking_date,
        booking_time: booking_time || null,
        adults,
        children,
        infants,
        non_paying_adults,
        total_people,
        pax: total_people,
        total_amount: total_customer,
        agreed_unit_price,
        ...(priceRowData?.pricing_mode === "tiered" ? {
          price_tier_snapshot: priceRowData,
          total_to_you_source: agreed_unit_price === null ? "configured_price" : null,
        } : {}),
        ...(agreed_unit_price !== null ? { total_to_you_source: null } : {}),
        your_unit_price,
        public_unit_price,
        supplier_unit_cost,
        total_to_you,
        total_customer,
        total_supplier_cost,
        margin_total,
        customer_payment_status,
        supplier_payment_status,
        supplier_amount_paid,
        notes: notes || null,
        is_cancelled: false,
      },
    });

    if (!error) {
      insertedBooking = data;
      insertError = null;
      break;
    }

    if (
      shouldAutoGenerateBookingReference &&
      isDuplicateBookingReferenceError(error)
    ) {
      save.referenceConflict();
      insertError = error;
      continue;
    }

    insertError = error;
    break;
  }

  if (insertError || !insertedBooking?.id) {
    if (isDuplicateBookingReferenceError(insertError)) {
      return save.conflict("⚠️ Attenzione: Questo Numero di Riferimento esiste già. Usa un codice diverso.");
    }

    const message = supplierPaymentError(insertError);
    return message ? save.conflict(message) : save.writeFailure(insertError);
  }

  save.confirmed(insertedBooking.id);
  save.mark("post_write");

  save.mark("revalidation");
  revalidatePath("/prenotazioni");
  revalidatePath("/prenotazioni/nuova");
  revalidatePath("/pagamenti");
  if (experience.supplier_id) {
    revalidatePath(`/pagamenti/${experience.supplier_id}`);
  }
  revalidatePath("/");

  return { redirectTo: destination(insertedBooking.id) };
  });
}

export async function updateBooking(formData: FormData) {
  return runBookingSave(formData, "update", async (save, actor) => {
  const returnTo = safeBookingReturnTo(formData.get("returnTo"));
  const operation = supplierPaymentOperation(formData, actor, "update");
  const previous = await operation.previous<{ id: number }>();
  if (previous?.unavailable) {
    save.mark("database_write");
    return save.writeFailure(null);
  }
  if (previous && "conflict" in previous) return save.conflict("Questo identificativo appartiene a un salvataggio diverso.");
  if (previous?.result?.id) return { redirectTo: returnTo };

  const id = Number(formData.get("id") || 0);
  const channel_id = Number(formData.get("channel_id") || 0);
  const experience_id = Number(formData.get("experience_id") || 0);

  const raw_booking_reference = formData.get("booking_reference");
  const submittedBookingReference = normalizeBookingReference(raw_booking_reference);

  const booking_created_at = String(
    formData.get("booking_created_at") || ""
  ).trim();
  const raw_customer_name = String(formData.get("customer_name") || "").trim();
  const customer_phone = normalizeText(formData.get("customer_phone"));
  const customer_email = normalizeText(formData.get("customer_email"));
  const booking_date = String(formData.get("booking_date") || "").trim();
  const booking_time = normalizeText(formData.get("booking_time"));

  const adults = parseCount(formData.get("adults"));
  const children = parseCount(formData.get("children"));
  const infants = parseCount(formData.get("infants"));
  const non_paying_adults = parseCount(formData.get("non_paying_adults"));

  const total_people = adults + children + infants + non_paying_adults;

  let customer_payment_status: string | null = String(
    formData.get("customer_payment_status") || "pending"
  ).trim();
  let supplier_payment_status: string | null = String(
    formData.get("supplier_payment_status") || "pending"
  ).trim();
  const supplier_payment_method =
    String(formData.get("supplier_payment_method") || "").trim() ||
    "Bonifico Bancario";
  let supplier_amount_paid: number | null = parseNumber(
    formData.get("supplier_amount_paid"),
    0
  );
  const notes = normalizeText(formData.get("notes"));

  if (!id) return { error: "ID prenotazione non valido." };
  if (!channel_id || !experience_id || !booking_date || !booking_created_at) {
    return { error: "Compila tutti i campi obbligatori." };
  }

  const { data: currentBooking, error: currentBookingError } =
    await supabaseServer
      .from("bookings")
      .select(
        "id, business_unit_id, supplier_id, booking_reference, customer_name, total_supplier_cost, customer_payment_status, supplier_payment_status, supplier_amount_paid, is_cancelled, experience_id, channel_id, agreed_unit_price, adults, children, your_unit_price, public_unit_price, supplier_unit_cost, total_to_you, total_customer, total_amount, margin_total, total_to_you_source, price_tier_snapshot"
      )
      .eq("id", id)
      .single();

  if (currentBookingError && currentBookingError.code !== "PGRST116") return save.readFailure();
  if (currentBookingError || !currentBooking) {
    return { error: "Prenotazione non trovata." };
  }

  // Absent payment inputs are not an instruction to reset or resynchronise payments.
  if (!formData.has("customer_payment_status")) customer_payment_status = currentBooking.customer_payment_status;
  if (!formData.has("supplier_payment_status")) supplier_payment_status = currentBooking.supplier_payment_status;
  if (!formData.has("supplier_amount_paid")) supplier_amount_paid = currentBooking.supplier_amount_paid;

  const { data: experience, error: experienceError } = await supabaseServer
    .from("experiences")
    .select(
      "id, name, supplier_id, supplier_unit_cost, is_group_pricing, business_unit_id"
    )
    .eq("id", experience_id)
    .single();

  if (experienceError && experienceError.code !== "PGRST116") return save.readFailure();
  if (experienceError || !experience) {
    return { error: "Esperienza non trovata." };
  }

  if (!experience.business_unit_id) {
    return {
      error:
        "Questa esperienza non ha una business unit assegnata. Apri l’esperienza e collega la business unit corretta prima di salvare la prenotazione.",
    };
  }

  const { data: channel, error: channelError } = await supabaseServer
    .from("channels")
    .select("id, name, type, fattura_mensile_fmdq")
    .eq("id", channel_id)
    .single();

  if (channelError && channelError.code !== "PGRST116") return save.readFailure();
  if (channelError || !channel) {
    return { error: "Canale non trovato." };
  }

  if (isDirectChannel(channel) && !raw_customer_name) {
    return { error: "Per il canale Direct il nome cliente è obbligatorio." };
  }

  const customer_name = raw_customer_name || channel.name;
  const experience_name = String(experience.name || "").trim();
  const isGroupPricing = experience.is_group_pricing === true;
  let agreed_unit_price: number | null;
  try {
    agreed_unit_price = parseAgreedUnitPrice(formData.has("agreed_unit_price")
      ? formData.get("agreed_unit_price") : currentBooking.agreed_unit_price);
    const contextChanged = Number(currentBooking.experience_id) !== experience_id || Number(currentBooking.channel_id) !== channel_id;
    if (contextChanged && agreed_unit_price !== null && formData.get("confirm_agreed_price_context") !== "yes") {
      return { error: "Esperienza o canale cambiati: rimuovi il prezzo concordato o confermalo esplicitamente per la nuova selezione." };
    }
    assertPersonAgreement(agreed_unit_price, isGroupPricing);
  } catch (error) {
    return { error: error instanceof Error ? error.message : "Prezzo concordato non valido." };
  }
  const business_unit_id = Number(experience.business_unit_id);
  let supplier_unit_cost = Number(experience.supplier_unit_cost || 0);
  let newChannelPrice: Record<string, unknown> | undefined;

  const preserveEconomics = Number(currentBooking.experience_id) === experience_id
    && Number(currentBooking.channel_id) === channel_id
    && Number(currentBooking.adults) === adults && Number(currentBooking.children) === children
    && agreed_unit_price === (currentBooking.agreed_unit_price ?? null);
  const calculated = preserveEconomics ? currentBooking : await (async () => {
    const { data: storedPriceRow, error: priceError } = await supabaseServer
      .from("experience_channel_prices")
      .select(
        "pricing_mode, price_tiers, your_unit_price, your_child_unit_price, public_unit_price, public_child_unit_price, supplier_child_unit_cost, supplier_adult_unit_cost"
      )
      .eq("experience_id", experience_id)
      .eq("channel_id", channel_id)
      .single();

    let your_unit_price = 0;
    let your_child_unit_price = 0;
    let public_unit_price = 0;
    let public_child_unit_price = 0;
    let supplier_child_unit_cost = supplier_unit_cost;

    if (priceError && priceError.code !== "PGRST116") return save.readFailure();
    let priceRow = storedPriceRow;
    try {
      if (priceRow) priceRow = resolveParticipantPrice(priceRow, adults, children, isGroupPricing);
    } catch (error) {
      return { error: error instanceof Error ? error.message : "Tariffa non disponibile." };
    }
    if (priceRow) {
      if (priceRow.pricing_mode === "tiered") supplier_unit_cost = Number(priceRow.supplier_adult_unit_cost);
      your_unit_price = Number(priceRow.your_unit_price || 0);
      public_unit_price = Number(priceRow.public_unit_price || 0);

      your_child_unit_price = resolveChildPrice(
        priceRow.your_child_unit_price,
        your_unit_price
      );

      public_child_unit_price = resolveChildPrice(
        priceRow.public_child_unit_price,
        public_unit_price
      );

      supplier_child_unit_cost = resolveChildPrice(
        priceRow.supplier_child_unit_cost,
        supplier_unit_cost
      );
    } else {
      if (agreed_unit_price !== null) return { error: "Configura prima il listino: il prezzo concordato non crea né modifica prezzi canale." };
      your_unit_price = parseNumber(formData.get("new_your_unit_price"), 0);
      public_unit_price = parseNumber(formData.get("new_public_unit_price"), 0);

      const new_your_child_unit_price = parseNullableNumber(
        formData.get("new_your_child_unit_price")
      );
      const new_public_child_unit_price = parseNullableNumber(
        formData.get("new_public_child_unit_price")
      );
      const new_supplier_child_unit_cost = parseNullableNumber(
        formData.get("new_supplier_child_unit_cost")
      );

      your_child_unit_price = new_your_child_unit_price ?? your_unit_price;
      public_child_unit_price =
        new_public_child_unit_price ?? public_unit_price;
      supplier_child_unit_cost =
        new_supplier_child_unit_cost ?? supplier_unit_cost;

      if (your_unit_price > 0) {
        newChannelPrice = {
          experience_id,
          channel_id,
          your_unit_price,
          your_child_unit_price: new_your_child_unit_price,
          public_unit_price,
          public_child_unit_price: new_public_child_unit_price,
          supplier_child_unit_cost: new_supplier_child_unit_cost,
        };
      } else {
        return { error: "⚠️ Prezzo mancante. Inserisci i prezzi per procedere." };
      }
    }

    const pricingPax = adults + children;
    const groupPricingUnits = getGroupPricingUnits({
      isGroupPricing,
      experienceName: experience_name,
      pricingPax,
    });

    let total_to_you = isGroupPricing
      ? round2(your_unit_price * groupPricingUnits)
      : round2(adults * your_unit_price + children * your_child_unit_price);

    let total_customer = isGroupPricing
      ? round2(public_unit_price * groupPricingUnits)
      : round2(adults * public_unit_price + children * public_child_unit_price);

    let total_supplier_cost = isGroupPricing
      ? round2(supplier_unit_cost * groupPricingUnits)
      : round2(
          adults * supplier_unit_cost + children * supplier_child_unit_cost
        );

    let margin_total = round2(total_to_you - total_supplier_cost);

    if (agreed_unit_price !== null) {
      const keys = await getFmdqInternalSupplierKeys();
      try {
        const directFmdq = isDirectFmdqAgreementContext(
          keys.has(`${business_unit_id}:${experience.supplier_id}`), channel.fattura_mensile_fmdq);
        if (directFmdq) assertFmdqAgreementRates({
          yourAdult: your_unit_price, yourChild: your_child_unit_price,
          supplierAdult: supplier_unit_cost, supplierChild: supplier_child_unit_cost,
          invoiceAdult: Number(priceRow?.supplier_adult_unit_cost ?? supplier_unit_cost),
          invoiceChild: Number(priceRow?.supplier_child_unit_cost ?? priceRow?.supplier_adult_unit_cost ?? supplier_unit_cost),
        });
        const effective = applyBookingAgreement({ your_unit_price, supplier_unit_cost, total_to_you, total_supplier_cost, margin_total },
          { price: agreed_unit_price, adults, children, isGroupPricing, directFmdq });
        ({ your_unit_price, supplier_unit_cost, total_to_you, total_supplier_cost, margin_total } = effective);
      } catch (error) {
        return { error: error instanceof Error ? error.message : "Impossibile applicare il prezzo concordato." };
      }
    }

    // A known Bokun total is an actual amount, not an adult price to multiply.
    if (agreed_unit_price === null && currentBooking.experience_id === experience_id
      && currentBooking.channel_id === channel_id && ["bokun_webhook", "bokun_api_backfill"].includes(currentBooking.total_to_you_source)) {
      total_to_you = Number(currentBooking.total_to_you);
      if (currentBooking.price_tier_snapshot) total_customer = Number(currentBooking.total_customer);
      margin_total = round2(total_to_you - total_supplier_cost);
    }
    return { your_unit_price, public_unit_price, supplier_unit_cost, total_to_you, total_customer, total_supplier_cost, margin_total,
      price_tier_snapshot: priceRow?.pricing_mode === "tiered" ? priceRow : null,
      total_to_you_source: agreed_unit_price !== null ? null
        : currentBooking.experience_id === experience_id && currentBooking.channel_id === channel_id
          && ["bokun_webhook", "bokun_api_backfill"].includes(currentBooking.total_to_you_source)
          ? currentBooking.total_to_you_source : priceRow?.pricing_mode === "tiered" ? "configured_price" : null };

  })();
  if ("error" in calculated && calculated.error !== undefined) return calculated;
  const { your_unit_price, public_unit_price, total_to_you, total_customer, total_supplier_cost, margin_total } = calculated;
  supplier_unit_cost = calculated.supplier_unit_cost;

  const oldSupplierId = Number(currentBooking.supplier_id || 0);
  const newSupplierId = Number(experience.supplier_id || 0);

  // Editing an existing booking must never allocate a new reference.
  // Omit untouched references, including NULL, from the update payload.
  const referenceChanged = formData.has("booking_reference") &&
    String(raw_booking_reference ?? "") !== String(currentBooking.booking_reference ?? "");
  const channelChanged = channel_id !== Number(currentBooking.channel_id);

  save.mark("database_write");
  const { data: updated, error } = await operation.write<{ id: number }>({
    booking_id: id,
    payment_date: getTodayDate(), payment_method: supplier_payment_method,
    price: newChannelPrice,
    expected: {
      supplier_id: currentBooking.supplier_id,
      business_unit_id: currentBooking.business_unit_id,
      total_supplier_cost: currentBooking.total_supplier_cost,
      supplier_amount_paid: currentBooking.supplier_amount_paid,
      supplier_payment_status: currentBooking.supplier_payment_status,
      is_cancelled: currentBooking.is_cancelled,
      agreed_unit_price: currentBooking.agreed_unit_price,
      adults: currentBooking.adults,
      children: currentBooking.children,
      experience_id: currentBooking.experience_id,
      channel_id: currentBooking.channel_id,
    },
    booking: {
      business_unit_id,
      ...(channelChanged ? { channel_id, booking_source: channel.name } : {}),
      experience_id,
      supplier_id: experience.supplier_id,
      ...(referenceChanged ? { booking_reference: submittedBookingReference } : {}),
      booking_created_at,
      customer_name,
      customer_phone,
      customer_email,
      experience_name: experience.name,
      booking_date,
      booking_time,
      adults,
      children,
      infants,
      non_paying_adults,
      total_people,
      pax: total_people,
      ...(!preserveEconomics ? { total_amount: total_customer } : {}),
      agreed_unit_price,
      ...(agreed_unit_price !== null || currentBooking.agreed_unit_price != null
        ? { total_to_you_source: null } : {}),
      ...(!preserveEconomics ? { your_unit_price, public_unit_price, supplier_unit_cost,
        total_to_you, total_customer, total_supplier_cost, margin_total, price_tier_snapshot: calculated.price_tier_snapshot,
        total_to_you_source: calculated.total_to_you_source } : {}),
      ...(formData.has("customer_payment_status") ? { customer_payment_status } : {}),
      ...(formData.has("supplier_payment_status") ? { supplier_payment_status } : {}),
      ...(formData.has("supplier_amount_paid") ? { supplier_amount_paid } : {}),
      notes,
    },
  });
  if (error) {
    if (isDuplicateBookingReferenceError(error)) {
      return save.conflict("Questo numero di riferimento è già usato da un’altra prenotazione.");
    }
    const message = supplierPaymentError(error);
    return message ? save.conflict(message) : save.writeFailure(error);
  }
  if (updated?.id !== id) return save.writeFailure(null);

  save.confirmed(id);
  save.mark("post_write");
  save.mark("revalidation");
  revalidatePath("/prenotazioni");
  revalidatePath(`/prenotazioni/${id}/modifica`);
  revalidatePath("/pagamenti");
  if (oldSupplierId) {
    revalidatePath(`/pagamenti/${oldSupplierId}`);
  }
  if (newSupplierId && newSupplierId !== oldSupplierId) {
    revalidatePath(`/pagamenti/${newSupplierId}`);
  } else if (newSupplierId) {
    revalidatePath(`/pagamenti/${newSupplierId}`);
  }

  revalidatePath("/");
  revalidatePath("/report");
  revalidatePath("/fatturazione-fmdq");
  if (newSupplierId) revalidatePath(`/fornitori/${newSupplierId}/report`);
  if (oldSupplierId && oldSupplierId !== newSupplierId) revalidatePath(`/fornitori/${oldSupplierId}/report`);
  return { redirectTo: returnTo };
  });
}

export async function cancelBooking(formData: FormData) {
  await requireServerActionUser();
  const id = Number(formData.get("id") || 0);

  if (!id) {
    throw new Error("ID prenotazione non valido.");
  }

  const { error } = await supabaseServer
    .from("bookings")
    .update({
      is_cancelled: true,
      cancelled_at: new Date().toISOString(),
    })
    .eq("id", id);

  if (error) throw new Error(`Errore: ${error.message}`);

  revalidatePath("/prenotazioni");
  revalidatePath("/import/google-calendar");
  revalidatePath("/");
  revalidatePath("/pagamenti");
}

export async function restoreBooking(formData: FormData) {
  await requireServerActionUser();
  const id = Number(formData.get("id") || 0);

  if (!id) {
    throw new Error("ID prenotazione non valido.");
  }

  const { error } = await supabaseServer
    .from("bookings")
    .update({
      is_cancelled: false,
      cancelled_at: null,
    })
    .eq("id", id);

  if (error) throw new Error(`Errore: ${error.message}`);

  revalidatePath("/prenotazioni");
  revalidatePath("/import/google-calendar");
  revalidatePath("/");
  revalidatePath("/pagamenti");
}

export async function clearAlert(formData: FormData) {
  await requireServerActionUser();
  const id = Number(formData.get("id") || 0);
  if (!id) return;

  const { error } = await supabaseServer
    .from("bookings")
    .update({ notes: null })
    .eq("id", id);

  if (error) throw new Error(`Errore: ${error.message}`);

  revalidatePath("/prenotazioni");
  revalidatePath("/");
}
