import * as crypto from "node:crypto";
import * as bookingLink from "../lib/google-calendar-booking-link.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import * as observation from "../lib/google-calendar-observation.mjs";
import * as canonicalSync from "../lib/google-calendar-canonical-sync.mjs";
import * as reconciliation from "../lib/google-calendar-tuscan-reconciliation.mjs";

const older = "2026-10-01T10:00:00.000Z";
const newer = "2026-10-02T10:00:00.000Z";
const plain = "569b4a1925014716a1262afe926cd13e";
const encoded = "_6kr3iohkc4ojichl60oj8dph6pgj2chm69gmcp9p68r66p1h6dig";
const attendanceFields = ["observed_total_guests", "effective_total_guests", "attendance_source",
  "attendance_quality", "attendance_parser_version", "event_classification", "exclusion_reason"];
const payload = (extra = {}) => ({ event_id: plain, title: "2 pranzo", status: "confirmed",
  updated: older, start: "2026-10-10T12:00:00+02:00", ...extra });
const clone = value => JSON.parse(JSON.stringify(value));

// Exercise the real route, normalizer and writer without network or credentials.
function harness(secret = "test-secret") {
  const tables = {
    google_calendar_events: [], google_calendar_event_aliases: [], google_calendar_import_staging: [],
    channels: [{ id: 1, name: "Fattoria Madonna della Querce", type: null }],
    bookings: [], experiences: [], experience_channel_prices: [], fmdq_monthly_invoices: [],
  };
  const writes = [];
  const logs = [];
  const db = { beforeWrite: null, beforeStagingWrite: null, readError: null, from(table) {
    assert.ok(Object.hasOwn(tables, table), `Unexpected table ${table}`);
    let operation = "select", values, limit = Infinity;
    const filters = [];
    const query = {
      select() { return query; },
      eq(field, value) { filters.push(row => typeof row[field] === "object" && row[field] !== null
        ? JSON.stringify(row[field]) === value : row[field] === value); return query; },
      is(field, value) { filters.push(row => {
        const [column, index] = field.split("->");
        return ((index === undefined ? row[column] : row[column]?.[Number(index)]) ?? null) === value;
      }); return query; },
      gt(field, value) { filters.push(row => row[field] > value); return query; },
      order() { return query; }, limit(value) { limit = value; return query; },
      insert(value) { operation = "insert"; values = clone(value); return query; },
      update(value) { operation = "update"; values = clone(value); return query; },
      upsert(value) { operation = "upsert"; values = clone(value); return query; },
      maybeSingle() { return Promise.resolve(run(true)); },
      then(ok, fail) { return Promise.resolve().then(() => run(false)).then(ok, fail); },
    };
    function run(single) {
      if (operation === "select") {
        if (db.readError && table === "google_calendar_events") return { data: null, error: db.readError };
        const rows = tables[table].filter(row => filters.every(filter => filter(row))).slice(0, limit);
        return { data: clone(single ? rows[0] ?? null : rows), error: null };
      }
      if (table === "google_calendar_events" && db.beforeWrite) {
        const callback = db.beforeWrite;
        db.beforeWrite = null;
        callback();
      }
      if (table === "google_calendar_import_staging" && db.beforeStagingWrite) {
        const callback = db.beforeStagingWrite;
        db.beforeStagingWrite = null;
        callback();
      }
      let affected = [];
      if (operation === "insert") {
        if (tables[table].some(row => row.identity_namespace === values.identity_namespace
          && row.canonical_uid === values.canonical_uid && row.occurrence_id === values.occurrence_id)) {
          return { data: null, error: { code: "23505" } };
        }
        const row = { id: tables[table].length + 1, ...values };
        tables[table].push(row);
        affected = [row];
      } else if (operation === "update") {
        affected = tables[table].filter(row => filters.every(filter => filter(row)));
        for (const row of affected) Object.assign(row, values);
      } else {
        let row = tables[table].find(row => row.gcal_uid === values.gcal_uid);
        if (row) Object.assign(row, values);
        else { row = { id: tables[table].length + 1, ...values }; tables[table].push(row); }
        affected = [row];
      }
      if (affected.length) writes.push({ table, operation, values });
      return { data: clone(affected), error: null };
    }
    return query;
  } };
  function load(file) {
    const mod = { exports: {} };
    const code = ts.transpileModule(readFileSync(file, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, {
      module: mod, exports: mod.exports, Date, Error,
      console: { info: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) },
      process: { env: { GOOGLE_CALENDAR_WEBHOOK_SECRET: secret,
        NEXT_PUBLIC_SUPABASE_URL: "test", SUPABASE_SERVICE_ROLE_KEY: "test" } },
      require(name) {
        if (name === "server-only") return {};
        if (name === "node:crypto") return crypto;
        if (name === "@/lib/webhook-security") return load("lib/webhook-security.ts");
        if (name === "@/lib/google-calendar-booking-link.mjs") return bookingLink;
        if (name === "next/server") return { NextResponse: { json: Response.json } };
        if (name === "next/cache") return { revalidatePath() {} };
        if (name === "@supabase/supabase-js") return { createClient: () => db };
        if (name === "@/lib/google-calendar-observation.mjs") return observation;
        if (name === "@/lib/google-calendar-canonical-sync.mjs") return canonicalSync;
        if (name === "@/lib/google-calendar-tuscan-reconciliation.mjs") return reconciliation;
        if (name === "@/lib/booking-pricing") return load("lib/booking-pricing.ts");
        if (name === "@/lib/google-calendar-tuscan-escape") return load("lib/google-calendar-tuscan-escape.ts");
        throw new Error(`Unexpected import ${name}`);
      },
    });
    return mod.exports;
  }
  const route = load("app/api/webhooks/google-calendar/route.ts");
  return { db, tables, writes, logs,
    canonical: () => tables.google_calendar_events[0],
    canonicalWrites: () => writes.filter(write => write.table === "google_calendar_events"),
    send: (body, credential = "test-secret", header = "x-webhook-secret") => route.POST(new Request("http://local.test/webhook", {
      method: "POST", headers: { "content-type": "application/json", ...(header ? { [header]: credential } : {}) },
      body: JSON.stringify(body),
    })),
  };
}

test("new verified event writes canonical and verified marker only after authentication", async () => {
  const h = harness();
  assert.equal((await h.send(payload(), "wrong")).status, 401);
  assert.equal(h.writes.length, 0);
  assert.equal((await h.send(payload())).status, 200);
  assert.equal(h.canonical().canonical_uid, plain);
  assert.equal(h.canonical().uid_semantics, "event_id");
  assert.equal(h.canonical().gcal_event_status, "confirmed");
  assert.equal(h.canonical().gcal_updated_at, older);
  assert.equal(h.canonical().gcal_observation_verified, true);
  assert.equal(h.canonical().effective_total_guests, 2);
  assert.equal(h.tables.google_calendar_import_staging.length, 1);
  assert.ok(!Object.hasOwn(h.canonical(), "google_observation"));
  assert.ok(!JSON.stringify(h.canonical()).includes("test-secret"));
});

async function linkedTuscanHarness({ rpcAvailable = true } = {}) {
  const h = harness();
  await h.send(payload({ title: "Tuscan escape" }));
  const stage = h.tables.google_calendar_import_staging[0];
  Object.assign(stage, { import_status: "imported", imported_booking_id: 2142 });
  const fixture = JSON.parse(readFileSync("tests/fixtures/tuscan-october-2026-readonly.json", "utf8"));
  const booking = structuredClone(fixture.bookings.find(row => row.id === 2142));
  Object.assign(booking, { booking_date: stage.booking_date, booking_time: stage.booking_time,
    booking_reference: stage.booking_reference });
  h.tables.bookings.push(booking);
  h.tables.channels.push({ id: 7, name: "Tuscan Escape", type: null });
  h.tables.experiences.push(fixture.experiences[0]);
  h.tables.experience_channel_prices.push({ id: 1, experience_id: 7, channel_id: 7,
    your_unit_price: 38, public_unit_price: 0, supplier_adult_unit_cost: 38 });
  if (rpcAvailable) h.db.rpc = async (name, args) => {
    assert.equal(name, "reconcile_tuscan_google_booking");
    assert.deepEqual(args.expected_booking, booking);
    assert.deepEqual(args.expected_staging, stage);
    assert.deepEqual(args.expected_canonical, h.canonical());
    Object.assign(booking, args.proposed);
    stage.import_status = "imported";
    h.writes.push({ table: "bookings", operation: "rpc", values: args.proposed });
    return { data: true, error: null };
  };
  return { ...h, booking, stage };
}

test("linked Tuscan webhook updates existing booking, replays, follows later changes and routes cancellation to review", async () => {
  const h = await linkedTuscanHarness();
  const lunch = payload({ title: "9 pranzo Tuscan escape", updated: newer });
  const result = await (await h.send(lunch)).json();
  assert.equal(result.booking_reconciliation.action, "updated");
  assert.equal(result.import_status, "imported");
  assert.equal(h.booking.adults, 8); assert.equal(h.booking.non_paying_adults, 1);
  assert.equal(h.booking.total_to_you, 288); assert.equal(h.booking.experience_id, 7);
  assert.equal(h.canonical().event_classification, "customer_event");
  const replay = await (await h.send(lunch)).json();
  assert.equal(replay.booking_reconciliation.action, "unchanged");
  assert.equal(h.tables.bookings.length, 1);
  await h.send(payload({ title: "6 pranzo Tuscan escape", updated: "2026-10-03T10:00:00Z" }));
  assert.equal(h.booking.adults, 5); assert.equal(h.booking.total_to_you, 190);
  const before = clone(h.booking);
  await h.send({ event_id: plain, status: "cancelled", updated: "2026-10-04T10:00:00Z" });
  assert.equal(h.stage.import_status, "gcal_cancelled");
  assert.equal(h.canonical().gcal_event_status, "cancelled");
  assert.deepEqual(h.booking, before);
  await h.send(payload({ title: "6 pranzo Tuscan escape", updated: newer }));
  assert.deepEqual(h.booking, before);
});

test("linked Tuscan legacy chronology, manual edits and missing transaction stay in review with no booking writes", async () => {
  for (const kind of ["legacy", "manual", "no_rpc"]) {
    const h = await linkedTuscanHarness({ rpcAvailable: kind !== "no_rpc" });
    if (kind === "legacy") h.canonical().gcal_observation_verified = false;
    if (kind === "manual") h.booking.notes = "Manual approval";
    const before = clone(h.booking);
    const response = await (await h.send(payload({ title: "6 pranzo Tuscan escape", updated: newer }))).json();
    assert.equal(response.booking_reconciliation.action, "needs_review");
    assert.equal(h.stage.import_status, "needs_review");
    assert.deepEqual(h.booking, before);
    assert.equal(h.tables.bookings.length, 1);
    if (kind === "legacy") assert.equal(h.canonical().event_classification, "operational_block");
  }
});

test("identical replay, encoded identity, verified alias and concurrent insert are idempotent", async () => {
  const h = harness();
  await h.send(payload());
  const before = clone(h.canonical());
  await h.send(payload());
  await h.send(payload({ event_id: encoded }));
  h.tables.google_calendar_event_aliases.push({ id: 1, event_id: before.id,
    identity_namespace: "legacy_unscoped", occurrence_id: null,
    original_uid: "alternate", canonical_uid: plain, verified: true });
  await h.send(payload({ event_id: "alternate" }));
  assert.deepEqual(h.canonical(), before);
  assert.equal(h.canonicalWrites().length, 1);
  assert.equal(h.tables.google_calendar_events.length, 1);
  // Equal Google version with different content must stay a review conflict.
  await h.send(payload({ title: "5 pranzo" }));
  assert.deepEqual(h.canonical(), before);
  assert.ok(JSON.stringify(h.logs).includes("equal_timestamp_conflict"));

  const racing = harness();
  racing.db.beforeWrite = () => racing.tables.google_calendar_events.push(clone(before));
  await racing.send(payload());
  assert.equal(racing.tables.google_calendar_events.length, 1);
  assert.equal(racing.canonicalWrites().length, 0);
});

test("newer verified update and reactivation update the same identity, preserving history", async () => {
  const h = harness();
  await h.send(payload());
  Object.assign(h.canonical(), { historical_booking_id: 99, historical_total_guests: 7,
    historical_source: "google_calendar_ics", historical_snapshot_at: older });
  const id = h.canonical().id;
  await h.send(payload({ title: "4 pranzo", updated: newer, start: "2026-10-11T13:00:00+02:00" }));
  assert.equal(h.canonical().id, id);
  assert.equal(h.canonical().effective_total_guests, 4);
  assert.equal(h.canonical().event_date, "2026-10-11");
  assert.equal(h.canonical().historical_total_guests, 7);
  assert.ok(h.canonicalWrites().every(write => !Object.keys(write.values).some(key => key.startsWith("historical_"))));
  await h.send(payload({ status: "cancelled", updated: "2026-10-03T10:00:00Z" }));
  await h.send(payload({ title: "6 pranzo", updated: "2026-10-04T10:00:00Z" }));
  assert.equal(h.canonical().id, id);
  assert.equal(h.canonical().gcal_event_status, "confirmed");
  assert.equal(h.canonical().effective_total_guests, 6);
  assert.equal(h.tables.google_calendar_events.length, 1);
});

test("older verified update never overwrites, including a concurrent newer update", async () => {
  const h = harness();
  await h.send(payload({ updated: newer, title: "4 pranzo" }));
  const before = clone(h.canonical());
  await h.send(payload());
  assert.deepEqual(h.canonical(), before);
  assert.equal(h.canonicalWrites().length, 1);
  h.db.beforeWrite = () => Object.assign(h.canonical(), {
    gcal_updated_at: "2026-10-04T10:00:00.000Z", original_title: "8 pranzo",
    observed_total_guests: 8, effective_total_guests: 8,
  });
  await h.send(payload({ updated: "2026-10-03T10:00:00Z", title: "6 pranzo" }));
  assert.equal(h.canonical().effective_total_guests, 8);
  assert.equal(h.canonicalWrites().length, 1);
});

test("verified minimal cancellation preserves attendance, date and title", async () => {
  const h = harness();
  await h.send(payload());
  const before = clone(h.canonical());
  const cancellation = { event_id: plain, status: "cancelled", updated: newer };
  await h.send(cancellation);
  assert.equal(h.canonical().gcal_event_status, "cancelled");
  assert.equal(h.canonical().gcal_observation_verified, true);
  for (const field of [...attendanceFields, "event_date", "event_time", "original_title"]) {
    assert.equal(h.canonical()[field], before[field]);
  }
  assert.equal(h.tables.google_calendar_import_staging[0].import_status, "gcal_cancelled");
  const cancelled = clone(h.canonical());
  await h.send(cancellation);
  assert.deepEqual(h.canonical(), cancelled);
  assert.equal(h.canonicalWrites().length, 2);
});

test("missing/invalid status or updated never writes canonical, while staging continues", async () => {
  for (const invalid of [{ status: undefined }, { updated: undefined }, { status: "canceled" },
    { updated: "2026-10-01" }, { updated: "2026-02-30T10:00:00Z" }, { status: "unknown" },
    { event_id: undefined, uid: plain }, { id: "conflicting-id" }]) {
    const h = harness();
    await h.send(payload({ ...invalid, gcal_observation_verified: true,
      google_observation: { sourceVerified: true, googleStatus: "confirmed", googleUpdatedAt: newer } }));
    assert.equal(h.canonicalWrites().length, 0);
    if (invalid.status !== "canceled") assert.equal(h.tables.google_calendar_import_staging.length, 1);
  }
  const h = harness();
  h.db.readError = { code: "42703", message: "missing schema" };
  assert.equal((await h.send(payload())).status, 200);
  assert.equal(h.canonicalWrites().length, 0);
  assert.equal(h.tables.google_calendar_import_staging.length, 1);
  assert.ok(JSON.stringify(h.logs).includes("canonical_sync_failed"));
});

test("manual-review protects fields even when approved concurrently with the live update", async () => {
  for (const concurrent of [false, true]) {
    const h = harness();
    await h.send(payload());
    const protect = () => Object.assign(h.canonical(), {
      effective_total_guests: 9, attendance_parser_version: "farm-attendance-v1+manual-review",
      attendance_source: "historical", attendance_quality: "historical_reference",
      event_classification: "unclassified", exclusion_reason: "manual decision",
    });
    if (concurrent) h.db.beforeWrite = protect;
    else protect();
    await h.send(payload({ title: "4 pranzo", updated: newer }));
    assert.equal(h.canonical().observed_total_guests, 4);
    assert.equal(h.canonical().effective_total_guests, 9);
    assert.equal(h.canonical().attendance_parser_version, "farm-attendance-v1+manual-review");
    assert.equal(h.canonical().attendance_source, "historical");
    assert.equal(h.canonical().attendance_quality, "historical_reference");
    assert.equal(h.canonical().event_classification, "unclassified");
    assert.equal(h.canonical().exclusion_reason, "manual decision");
    assert.ok(JSON.stringify(h.logs).includes("manual_attendance_approval_required"));
  }
});


test("different Google events sharing a reference never overwrite the old staging/link", async () => {
  const h=harness();
  await h.send(payload({ title:"2 pranzo Airbnb HM12ABC345 Francesco" }));
  const old=h.tables.google_calendar_import_staging[0];
  Object.assign(old,{ imported_booking_id:2300, import_status:"imported" });
  const before=clone(old);
  const result=await (await h.send(payload({ event_id:"different-event", title:"2+1 bambino pranzo Airbnb HM12ABC345 Francesco", updated:newer }))).json();
  assert.equal(result.reference_collision,true);
  assert.equal(result.import_status,"needs_review");
  assert.deepEqual(old,before);
  assert.equal(h.tables.google_calendar_import_staging.length,2);
  assert.equal(h.tables.google_calendar_import_staging[1].imported_booking_id,null);
});

async function reconciledAirbnbHarness() {
  const h = harness();
  h.tables.channels.push({ id: 8, name: "Airbnb", type: "ota" });
  // Synthetic Google observation: the release tests do not need operational snapshots.
  const body = payload({ title: "2+1 bambino pranzo airbnb Francesco",
    start: "2026-11-14T12:00:00+01:00" });
  assert.equal((await h.send(body)).status, 200);
  const stage = h.tables.google_calendar_import_staging[0];
  Object.assign(stage, { id: 676, booking_reference: "TA8ZAA5N", customer_name: "FRANCESCO",
    import_status: "imported", imported_booking_id: 2300 });
  const booking = { ...stage, id: 2300, is_cancelled: false, was_modified: true,
    total_to_you: 90, total_customer: 120, total_supplier: 95,
    payment_status: "pending", supplier_paid_amount: 0 };
  h.tables.bookings.push(booking);
  h.writes.length = 0;
  return { ...h, booking, stage, body };
}

test("reconciled Airbnb replay keeps TA8ZAA5N and booking 2300 without reopening review", async () => {
  const h = await reconciledAirbnbHarness();
  const before = clone(h.booking);
  for (let i = 0; i < 2; i++) {
    const result = await (await h.send(h.body)).json();
    assert.equal(result.import_status, "imported");
    assert.equal(result.booking_reference, "TA8ZAA5N");
    assert.equal(result.booking_link_review.compatible, true);
    assert.equal(h.stage.imported_booking_id, 2300);
  }
  assert.deepEqual(h.booking, before);
  assert.equal(h.canonicalWrites().length, 0);
  assert.equal(h.writes.filter(w => w.table === "bookings").length, 0);
});

test("a later identical Airbnb observation stays reconciled but real changes reopen review", async () => {
  for (const change of [null, { start: "2026-11-21T12:00:00+01:00" },
    { start: "2026-11-14T13:00:00+01:00" }, { title: "3+1 bambino pranzo airbnb Francesco" },
    { title: "2+1 bambino pranzo airbnb TA8ZAA5N Francesco aggiornamento" },
    { title: "2+1 bambino pranzo airbnb AB123456 Francesco" }]) {
    const h = await reconciledAirbnbHarness();
    const before = clone(h.booking);
    const result = await (await h.send({ ...h.body, ...change, updated: "2026-10-11T09:00:00Z" })).json();
    assert.equal(result.import_status, change ? "needs_review" : "imported");
    assert.equal(h.stage.imported_booking_id, 2300);
    if (!change?.title?.includes("AB123456")) assert.equal(h.stage.booking_reference, "TA8ZAA5N");
    assert.deepEqual(h.booking, before);
    assert.equal(h.writes.filter(w => w.table === "bookings").length, 0);
  }
});

test("Airbnb reschedule before manual reconciliation stays in review and never moves a booking", async () => {
  const h = await reconciledAirbnbHarness();
  h.booking.booking_date = "2026-11-07";
  Object.assign(h.stage, { booking_reference: "FRANCESCO", customer_name: null, import_status: "needs_review" });
  const before = clone(h.booking);
  const result = await (await h.send(h.body)).json();
  assert.equal(result.import_status, "needs_review");
  assert.deepEqual(h.booking, before);
  assert.equal(h.stage.imported_booking_id, 2300);
});

test("a different Google UID with the same name cannot acquire the reconciled Airbnb link", async () => {
  const h = await reconciledAirbnbHarness();
  const before = clone(h.stage);
  await h.send({ ...h.body, event_id: "unrelated-francesco-event", updated: "2026-10-11T09:00:00Z" });
  assert.deepEqual(h.stage, before);
  assert.equal(h.tables.google_calendar_import_staging.length, 2);
  assert.equal(h.tables.google_calendar_import_staging[1].imported_booking_id, null);
  assert.equal(h.tables.bookings.length, 1);
});

test("missing chronology, equal-version conflicts and cancellations cannot silently close Airbnb review", async () => {
  for (const change of [{ updated: undefined }, { status: "tentative" },
    { title: "3+1 bambino pranzo airbnb Francesco" }, { status: "cancelled", updated: "2026-10-11T09:00:00Z" }]) {
    const h = await reconciledAirbnbHarness();
    const before = clone(h.booking);
    const result = await (await h.send({ ...h.body, ...change })).json();
    assert.equal(result.import_status, change.status === "cancelled" ? "gcal_cancelled" : "needs_review");
    assert.equal(h.stage.imported_booking_id, 2300);
    assert.deepEqual(h.booking, before);
  }
});

test("an in-flight Airbnb webhook cannot overwrite a concurrently reconciled staging snapshot", async () => {
  const h = await reconciledAirbnbHarness();
  const before = clone(h.booking);
  let reconciled;
  h.db.beforeStagingWrite = () => {
    h.stage.gcal_updated_at = "2026-10-12T09:00:00Z";
    reconciled = clone(h.stage);
  };
  const response = await h.send({ ...h.body, updated: "2026-10-11T09:00:00Z", start: "2026-11-21T12:00:00+01:00" });
  assert.equal(response.status, 409);
  assert.deepEqual(h.stage, reconciled);
  assert.deepEqual(h.booking, before);
});
test("reconciled webhook observes aliases and minimal reactivation before staging skips; failures request retry without staging writes", async () => {
  const h = harness();
  await h.send(payload());
  const approved = [{ state: "approved", decision_id: "test", staging_id: 1, booking_id: 2051 }];
  h.canonical().cancellation_reconciliation_history = approved;
  h.canonical().gcal_observation_verified = false;
  h.canonical().gcal_event_status = "unknown";
  h.tables.google_calendar_import_staging[0].import_status = "gcal_cancelled";
  h.tables.google_calendar_import_staging[0].imported_booking_id = 2051;
  h.tables.google_calendar_event_aliases.push({ id: 1, event_id: h.canonical().id,
    identity_namespace: "legacy_unscoped", occurrence_id: null,
    original_uid: "alternate", canonical_uid: plain, verified: true });
  let calls = 0;
  h.db.rpc = async (name, args) => {
    calls++;
    assert.equal(name, "observe_reconciled_google_cancellation");
    assert.equal(args.event_id, h.canonical().id);
    assert.equal(args.observation.status, "confirmed");
    return { data: [...approved, { state: "reopened" }], error: null };
  };
  const response = await h.send({ event_id: "alternate", status: "confirmed", updated: newer });
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
  assert.equal(h.canonical().gcal_event_status, "unknown");
  assert.equal(h.tables.google_calendar_import_staging.length, 1);
  for (const failure of [async () => ({ data: null, error: { code: "PGRST202" } }),
    async () => { throw new Error("network failure"); }]) {
    h.db.rpc = failure;
    const count = h.writes.length;
    assert.equal((await h.send(payload({ updated: newer }))).status, 503);
    assert.equal(h.writes.length, count);
  }
});

test("concurrent approval defeats canonical CAS; replan preserves append-only audit without audit snapshots in filters", async () => {
  const h = harness();
  await h.send(payload());
  h.canonical().cancellation_reconciliation_history = [];
  h.db.beforeWrite = () => {
    h.canonical().cancellation_reconciliation_history = [{ state: "approved", decision_id: "concurrent" }];
  };
  let calls = 0;
  h.db.rpc = async () => {
    calls++;
    if (h.canonical().cancellation_reconciliation_history.length === 1) {
      h.canonical().cancellation_reconciliation_history.push({ state: "reopened", decision_id: "concurrent" });
    }
    return { data: clone(h.canonical().cancellation_reconciliation_history), error: null };
  };
  await h.send(payload({ title: "4 pranzo", updated: newer }));
  assert.equal(calls, 1);
  assert.equal(h.canonical().effective_total_guests, 4);
  assert.equal(h.canonical().cancellation_reconciliation_history.length, 2);
  assert.equal(h.canonicalWrites().length, 2);
  assert.ok(h.canonicalWrites().every(write => !("cancellation_reconciliation_history" in write.values)));
});

test("Calendar Make authentication preserves header precedence and the legacy JSON field", async () => {
  for (const header of ["x-webhook-secret", "x-google-calendar-secret", null]) {
    const h = harness();
    const response = await h.send(payload(header ? {} : { secret: "test-secret" }), "test-secret", header);
    assert.equal(response.status, 200);
    assert.ok(h.writes.length);
    assert.doesNotMatch(await response.text(), /test-secret/);
  }

  for (const [configuredSecret, credential, header, extra, status] of [
    ["test-secret", "incorrect-credential", "x-webhook-secret", { secret: "test-secret" }, 401],
    ["test-secret", "", null, {}, 401],
    ["test-secret", "", null, { secret: 123 }, 401],
    ["", "test-secret", "x-webhook-secret", {}, 500],
    [null, "test-secret", "x-webhook-secret", {}, 500],
  ]) {
    const h = harness(configuredSecret);
    const response = await h.send(payload(extra), credential, header);
    assert.equal(response.status, status);
    assert.equal(h.writes.length, 0);
    assert.doesNotMatch(JSON.stringify([await response.text(), h.logs]), /test-secret|incorrect-credential|GOOGLE_CALENDAR_WEBHOOK_SECRET/);
  }
});

test("Calendar diagnostics omit event contents, identifiers from Make and raw database errors", async () => {
  const h = harness();
  const title = "2 pranzo Private Calendar Customer";
  const description = "Private Calendar description calendar@example.test +390550012345";
  h.db.readError = { message: description, details: title };
  const response = await h.send(payload({ title, description, secret: "test-secret" }), "", null);
  assert.equal(response.status, 200);
  assert.ok(h.writes.length);
  const logs = JSON.stringify(h.logs);
  assert.match(logs, /canonical_sync_failed/);
  assert.match(logs, /upserted_staging/);
  for (const value of [title, description, plain, "test-secret"]) assert.ok(!logs.includes(value));
});
