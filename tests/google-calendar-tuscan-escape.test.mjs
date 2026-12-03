import * as crypto from "node:crypto";
import { loadServerActionAuth } from './helpers/server-action-auth-harness.mjs';
import * as bookingLink from "../lib/google-calendar-booking-link.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import * as observation from '../lib/google-calendar-observation.mjs';
import * as canonicalSync from '../lib/google-calendar-canonical-sync.mjs';
import * as reconciliation from '../lib/google-calendar-tuscan-reconciliation.mjs';

function harness(existing = null, { standardPrices = false, bookings = [], channels = [{ id: 7, name: 'Tuscan Escape' }],
  viatorEvidence = false, rpcError = false, staleStaging = false } = {}) {
  const writes = [];
  const db = { from(table) {
    let operation = 'select', payload;
    const q = {
      select() { return q; }, eq() { return q; }, in() { return q; }, is() { return q; },
      order() { return q; }, limit() { return q; },
      update(value) { operation = 'update'; payload = value; return q; },
      insert(value) { operation = 'insert'; payload = value; return q; },
      upsert(value) { operation = 'upsert'; payload = value; return q; },
      single() { return Promise.resolve(run(true)); },
      maybeSingle() { return Promise.resolve(run(true)); },
      then(ok, fail) { return Promise.resolve(run(false)).then(ok, fail); },
    };
    function run(single) {
      if (operation !== 'select') {
        writes.push({ table, operation, payload });
        return { data: single ? { id: 123 } : staleStaging ? [] : [{ id: 123 }], error: null };
      }
      const rows = {
        google_calendar_import_staging: existing ? [existing] : [],
        bookings, channels,
        experiences: [{ id: 7, name: 'PRANZO', supplier_id: 3, supplier_unit_cost: standardPrices ? 38 : 20, is_group_pricing: false }],
        experience_channel_prices: [{ your_unit_price: standardPrices ? 38 : 40, public_unit_price: standardPrices ? 0 : 50 }],
      }[table];
      assert.ok(rows, `Unexpected table ${table}`);
      return { data: single ? rows[0] ?? null : rows, error: null };
    }
    return q;
  }, async rpc(name) {
    assert.equal(name,'google_has_viator_evidence');
    return {data:rpcError?null:viatorEvidence,error:rpcError?{code:'unavailable'}:null};
  } };
  function load(file) {
    const mod = { exports: {} };
    const code = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, {
      module: mod, exports: mod.exports, Date, URLSearchParams,
      console: { info() {}, warn() {}, error() {} },
      process: { env: { GOOGLE_CALENDAR_WEBHOOK_SECRET: 'test', NEXT_PUBLIC_SUPABASE_URL: 'test', SUPABASE_SERVICE_ROLE_KEY: 'test' } },
      require(name) {
        if (name === "server-only") return {};
        if (name === "node:crypto") return crypto;
        if (name === "@/lib/webhook-security") return load("lib/webhook-security.ts");
        if (name === '@/lib/google-calendar-booking-link.mjs') return bookingLink;
        if (name === 'next/server') return { NextResponse: { json: Response.json } };
        if (name === 'next/cache') return { revalidatePath() {} };
        if (name === 'next/navigation') return { redirect() { throw new Error('redirect'); } };
        if (name === '@supabase/supabase-js') return { createClient: () => db };
        if (name === '@/lib/server-action-auth') return loadServerActionAuth();
        if (name === '@/lib/supabase-server') return { supabaseServer: db };
        if (name === '@/lib/google-calendar-tuscan-escape') return load('lib/google-calendar-tuscan-escape.ts');
        if (name === '@/lib/google-calendar-observation.mjs') return observation;
        if (name === '@/lib/google-calendar-canonical-sync.mjs') return canonicalSync;
        if (name === '@/lib/google-calendar-tuscan-reconciliation.mjs') return reconciliation;
        if (name === '@/lib/booking-pricing') return load('lib/booking-pricing.ts');
        throw new Error(`Unexpected import ${name}`);
      },
    });
    return mod.exports;
  }
  return { load, writes };
}

const { isTuscanEscapeBlockRow, canRetryTuscanEscapeImport } = harness().load('lib/google-calendar-tuscan-escape.ts');

for (const title of ['Tuscan Escape', 'Tuscan Escape t', 'Tuscan Escape - Blocco data']) {
  test(`${title} is a block in both title and notes`, async () => {
    assert.equal(isTuscanEscapeBlockRow({ original_title: title }), true);
    assert.equal(isTuscanEscapeBlockRow({ notes: title }), true);
    const h = harness();
    const response = await h.load('app/api/webhooks/google-calendar/route.ts').POST(request(title));
    assert.equal(response.status, 200);
    const row = h.writes[0].payload;
    assert.equal(row.experience_id, 22);
    assert.equal(row.adults, 1);
    assert.equal(row.customer_name, 'Tuscan Escape');
  });
}

function request(title, extra = {}) {
  return new Request('http://local.test/webhook', { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-webhook-secret': 'test' },
    body: JSON.stringify({ event_id: 'test-event', title, start: '2026-09-30T12:00:00+02:00', ...extra }),
  });
}

for (const total of [9, 7, 8, 12]) {
  test(`${total} pranzo Tuscan Escape follows normal webhook and import pricing`, async () => {
    const title = `${total} pranzo Tuscan Escape`;
    assert.equal(isTuscanEscapeBlockRow({ original_title: title, booking_source: 'Tuscan Escape', customer_name: 'Tuscan Escape', notes: 'Tuscan Escape' }), false);
    const h = harness();
    const response = await h.load('app/api/webhooks/google-calendar/route.ts').POST(request(title, { description: 'Tuscan Escape' }));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).non_paying_adults, 1);
    const row = h.writes[0].payload;
    assert.equal(row.adults, total - 1);
    assert.equal(row.experience_id, 7);
    assert.equal(row.channel_id, 7);
    assert.equal(row.booking_source, 'Tuscan Escape');
    assert.equal(row.customer_name, 'Tuscan');
    const importing = harness({ ...row, id: 1 });
    const form = new FormData();
    form.set('row_ids', '1');
    await assert.rejects(importing.load('app/import/google-calendar/actions.ts').importSelectedGoogleCalendarRows(form), /redirect/);
    const booking = importing.writes.find(w => w.table === 'bookings').payload;
    assert.equal(booking.experience_id, 7);
    assert.equal(booking.adults, total - 1);
    assert.equal(booking.non_paying_adults, 1);
    assert.equal(booking.total_people, total);
    assert.equal(booking.total_to_you, (total - 1) * 40);
  });
}

test('channel/customer alone never identify blocks; retry is limited to unlinked blocks', () => {
  assert.equal(isTuscanEscapeBlockRow({ booking_source: 'Tuscan Escape', customer_name: 'Tuscan Escape' }), false);
  assert.equal(isTuscanEscapeBlockRow({ original_title: '2 pranzo', notes: 'Tuscan Escape' }), false);
  const retry = { original_title: 'Tuscan Escape t', import_status: 'needs_review', imported_booking_id: null };
  assert.equal(canRetryTuscanEscapeImport(retry), true);
  assert.equal(canRetryTuscanEscapeImport({ ...retry, original_title: '9 pranzo Tuscan Escape', booking_source: 'Tuscan Escape' }), false);
  assert.equal(canRetryTuscanEscapeImport({ ...retry, imported_booking_id: 123 }), false);
  assert.equal(canRetryTuscanEscapeImport({ ...retry, import_status: 'gcal_cancelled' }), false);
});

test('new standard Tuscan lunches preserve EUR36 for eight paying clients and EUR38 otherwise', async () => {
  for (const [total, expected] of [[9,288],[8,266],[6,190]]) {
    const h = harness({ id:1, booking_date:'2026-10-09', booking_time:'13:15', booking_reference:'GCAL-test',
      original_title:`${total} pranzo Tuscan escape`, notes:`${total} pranzo Tuscan escape`,
      adults:total-1, children:0, infants:0, channel_id:7, experience_id:7, import_status:'pending', imported_booking_id:null },
    { standardPrices:true });
    const form=new FormData(); form.set('row_ids','1');
    await assert.rejects(h.load('app/import/google-calendar/actions.ts').importSelectedGoogleCalendarRows(form),/redirect/);
    const booking=h.writes.find(w=>w.table==='bookings').payload;
    assert.equal(booking.total_to_you,expected); assert.equal(booking.total_supplier_cost,expected);
    assert.equal(booking.non_paying_adults,1); assert.equal(booking.pax,total-1);
  }
});

test('reset/force cannot reinsert linked Tuscan lunches even when their reference changed',async()=>{
  for (const status of ['pending','rolled_back','needs_review','probable_match']) {
    const h=harness({ id:1, channel_id:7, import_status:status, imported_booking_id:2142,
      booking_reference:'GCAL-changed', original_title:'6 pranzo Tuscan escape' });
    const form=new FormData(); form.set('row_ids','1'); form.set('force_import','true');
    await assert.rejects(h.load('app/import/google-calendar/actions.ts').importSelectedGoogleCalendarRows(form),/redirect/);
    assert.equal(h.writes.length,0);
  }
});

test('operational block import keeps placeholder, zero economics and block experience',async()=>{
  const h=harness({ id:1, channel_id:7, import_status:'pending', imported_booking_id:null,
    booking_date:'2026-10-12', booking_time:'13:15', booking_reference:'GCAL-block',
    original_title:'Tuscan escape', notes:'Tuscan escape', adults:1,children:0,infants:0 });
  const form=new FormData(); form.set('row_ids','1');
  await assert.rejects(h.load('app/import/google-calendar/actions.ts').importSelectedGoogleCalendarRows(form),/redirect/);
  const booking=h.writes.find(w=>w.table==='bookings').payload;
  assert.deepEqual([booking.experience_id,booking.adults,booking.non_paying_adults,booking.total_people,booking.pax],[22,1,0,1,1]);
  assert.equal(booking.total_to_you,0); assert.equal(booking.total_supplier_cost,0);
});


test('Airbnb webhook corrects Francesco and reviews the incompatible stored booking link', async () => {
  const h = harness({ id:676, gcal_uid:'test-event', imported_booking_id:2300, import_status:'already_exists' }, {
    channels:[{ id:12, name:'Airbnb' }],
    bookings:[{ id:2300, customer_name:'Francesco', booking_reference:'FRANCESCO', booking_date:'2026-11-07',
      booking_time:'12:00', adults:2, children:0, infants:0, channel_id:12, experience_id:7, is_cancelled:false }],
  });
  const response = await h.load('app/api/webhooks/google-calendar/route.ts').POST(request('2+1 bambino pranzo Airbnb Francesco', { start:'2026-11-14T12:00:00+01:00' }));
  assert.equal(response.status,200);
  const result = await response.json();
  assert.equal(result.customer_name,'Francesco');
  assert.equal(result.booking_reference,'GCAL-test-event');
  assert.equal(result.import_status,'needs_review');
  assert.equal(result.booking_link_review.compatible,false);
  assert.equal(h.writes[0].payload.imported_booking_id,2300);
  assert.equal(h.writes.filter(w=>w.table==='bookings').length,0);
});

test('bulk import refuses incompatible references and linked bookings even with force', async () => {
  const row = { id:676, gcal_uid:'test-event', booking_date:'2026-11-14', booking_time:'12:00',
    customer_name:'Francesco', booking_reference:'FRANCESCO', adults:2, children:1, infants:0,
    experience_id:7, channel_id:12, import_status:'pending', imported_booking_id:null };
  for (const linked of [null,2300]) {
    const h=harness({ ...row, imported_booking_id:linked }, { bookings:[{ ...row, id:2300, booking_date:'2026-11-07', is_cancelled:false }] });
    const form=new FormData(); form.set('row_ids','676'); form.set('force_import','true');
    await assert.rejects(h.load('app/import/google-calendar/actions.ts').importSelectedGoogleCalendarRows(form),/redirect/);
    assert.equal(h.writes.filter(w=>w.table==='bookings').length,0);
    assert.equal(h.writes[0].payload.import_status,'needs_review');
    assert.equal(h.writes[0].payload.imported_booking_id,2300);
  }
});

test('bulk import preserves an already reconciled Airbnb link and reviews a later mismatch', async () => {
  for (const mismatch of [false, true]) {
    const row = { id:676, gcal_uid:'same-event', booking_date:'2026-11-14', booking_time:'12:00',
      customer_name:'FRANCESCO', booking_reference:'TA8ZAA5N', adults:2, children:1, infants:0,
      experience_id:7, channel_id:8, booking_source:'Airbnb', import_status:'imported', imported_booking_id:2300 };
    const h = harness(row, { bookings:[{ ...row, id:2300, is_cancelled:false,
      booking_date: mismatch ? '2026-11-07' : '2026-11-14' }] });
    const form = new FormData(); form.set('row_ids','676'); form.set('force_import','true');
    await assert.rejects(h.load('app/import/google-calendar/actions.ts').importSelectedGoogleCalendarRows(form), /redirect/);
    assert.equal(h.writes.filter(w => w.table === 'bookings').length, 0);
    assert.equal(h.writes.length, mismatch ? 1 : 0);
    if (mismatch) assert.equal(h.writes[0].payload.import_status, 'needs_review');
  }
});

test('Viator FMDQ webhook keeps reviewed identity and returns resolved channel; stale staging fails closed',async()=>{
  const row={id:716,gcal_uid:'test-event',imported_booking_id:2402,import_status:'imported',
    booking_date:'2026-10-28',booking_time:'09:30',booking_reference:'BR-1460201663',customer_name:'Anita Dreise',
    experience_id:15,channel_id:2,booking_source:'Viator',adults:1,children:0,infants:0,
    original_title:'1 e-bike noleggio 1460201663 Anita Dreise'};
  for(const staleStaging of [false,true]) {
    const h=harness(row,{staleStaging,channels:[{id:6,name:'Fattoria Madonna della Querce'}],
      bookings:[{...row,id:2402,business_unit_id:1,bokun_booking_reference:null,is_cancelled:false}]});
    const response=await h.load('app/api/webhooks/google-calendar/route.ts').POST(request(row.original_title,
      {start:'2026-10-28T09:30:00+01:00'}));
    assert.equal(response.status,staleStaging?409:200);
    if(!staleStaging) {
      const result=await response.json();
      assert.equal(result.channel_id,2); assert.equal(result.customer_name,'Anita Dreise');
      assert.equal(result.booking_reference,'BR-1460201663'); assert.equal(result.import_status,'imported');
    }
    assert.equal(h.writes.filter(w=>w.table==='bookings').length,0);
    assert.equal(h.writes[0].payload.imported_booking_id,2402);
  }
});

test('Viator links cannot be force imported; email-first Google rows and failed checks cannot create',async()=>{
  for(const status of ['pending','rolled_back','needs_review','possible_duplicate','probable_match','imported']) {
    const h=harness({id:716,channel_id:2,import_status:status,imported_booking_id:2402});
    const form=new FormData(); form.set('row_ids','716'); form.set('force_import','true');
    await assert.rejects(h.load('app/import/google-calendar/actions.ts').importSelectedGoogleCalendarRows(form),/redirect/);
    assert.equal(h.writes.length,0);
  }
  for(const rpcError of [false,true]) {
    const h=harness({id:716,channel_id:6,import_status:'pending',imported_booking_id:null,
      original_title:'1 e-bike noleggio 1460201663 Anita Dreise'}, {viatorEvidence:true,rpcError});
    const form=new FormData(); form.set('row_ids','716'); form.set('force_import','true');
    await assert.rejects(h.load('app/import/google-calendar/actions.ts').importSelectedGoogleCalendarRows(form),
      rpcError?/Impossibile verificare/:/redirect/);
    assert.equal(h.writes.filter(w=>w.table==='bookings').length,0);
    if(!rpcError) assert.equal(h.writes[0].payload.import_status,'needs_review');
  }
});
