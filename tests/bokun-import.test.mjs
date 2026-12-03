import * as crypto from "node:crypto";
import { loadServerActionAuth } from './helpers/server-action-auth-harness.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';

// Execute the real TypeScript route/actions with only Next and database I/O
// replaced. No secrets, network, live database, or additional test dependency.
const routeFile = 'app/api/webhooks/prenotazioni/route.ts';
const secret = "isolated-bookings-test-secret";
function harness(seed = [], env = { BOOKINGS_WEBHOOK_SECRET: secret }) {
  const tables = {
    bookings: structuredClone(seed),
    channels: [{ id: 1, name: 'Direct' }, { id: 3, name: 'GetYourGuide' }],
    experiences: [{ id: 1, bokun_id: '100', name: 'Tour', supplier_id: 1, business_unit_id: 2 }],
    experience_channel_prices: [1, 2, 3, 4, 5, 6].map(channel_id => ({
      id: channel_id, experience_id: 1, channel_id, your_unit_price: 20,
      public_unit_price: 30, supplier_adult_unit_cost: 10,
    })),
    import_logs: [], payment_reconciliation_imports: [],
  };
  let forcedInsertError = null;
  let experienceError = null;
  const logs = [];
  const capture = value => logs.push(JSON.parse(value));
  let databaseCalls = 0;
  let emptyUpdate = false;
  const db = { from(table) {
    databaseCalls++;
    let predicates = [], maximum = Infinity, sorting = null, operation = 'select', payload;
    const q = {
      select() { return q; },
      eq(k, v) { predicates.push(row => row[k] === v); return q; },
      in(k, values) { predicates.push(row => values.includes(row[k])); return q; },
      is(k, v) { predicates.push(row => (row[k] ?? null) === v); return q; },
      not(k, op, v) {
        assert.equal(op, 'is'); assert.equal(v, null);
        predicates.push(row => row[k] != null); return q;
      },
      order(k, options = {}) { sorting = [k, options.ascending !== false]; return q; },
      limit(n) { maximum = n; return q; },
      insert(data) { operation = 'insert'; payload = data; return q; },
      update(data) { operation = 'update'; payload = data; return q; },
      async single() { return execute(true); },
      async maybeSingle() { return execute(true); },
      then(ok, fail) { return Promise.resolve().then(() => execute(false)).then(ok, fail); },
    };
    function execute(single) {
      if (table === 'experiences' && experienceError) return { data: null, error: experienceError };
      if (operation === 'update' && emptyUpdate) return { data: single ? null : [], error: null };
      let rows = tables[table].filter(row => predicates.every(p => p(row)));
      if (sorting) rows.sort((a, b) => (a[sorting[0]] - b[sorting[0]]) * (sorting[1] ? 1 : -1));
      rows = rows.slice(0, maximum);
      if (operation === 'insert') {
        if (forcedInsertError && table === 'bookings') return { data: null, error: forcedInsertError };
        if (table === 'bookings' && tables.bookings.some(row =>
          payload.bokun_booking_reference
            ? row.bokun_booking_reference === payload.bokun_booking_reference && row.business_unit_id === payload.business_unit_id
            : false
        )) return { data: null, error: { code: '23505', message: 'unique constraint' } };
        const row = { id: Math.max(0, ...tables[table].map(r => r.id)) + 1, ...structuredClone(payload) };
        tables[table].push(row); rows = [row];
      }
      if (operation === 'update') rows.forEach(row => Object.assign(row, structuredClone(payload)));
      if (single && rows.length > 1) return { data: null, error: { message: 'multiple rows' } };
      return { data: structuredClone(single ? rows[0] ?? null : rows), error: null };
    }
    return q;
  } };
  const cache = new Map();
  function load(path) {
    if (cache.has(path)) return cache.get(path);
    const loadedModule = { exports: {} };
    const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      fileName: path,
    });
    const requireMock = name => {
      if (name === 'server-only') return {};
      if (name === 'node:crypto') return crypto;
      if (name === '@/lib/webhook-security') return load(resolve('lib/webhook-security.ts'));
      if (name === '@/lib/server-action-auth') return loadServerActionAuth();
      if (name === '@/lib/supabase-server') return { supabaseServer: db };
      if (name === 'next/cache') return { revalidatePath() {} };
      if (name === 'next/server') return { NextResponse: { json: Response.json } };
      if (name === '@/lib/bokun-booking-identity') return load(resolve('lib/bokun-booking-identity.ts'));
      if (name === '@/lib/booking-pricing') return load(resolve('lib/booking-pricing.ts'));
      if (name === '@/lib/booking-pricing-server') return load(resolve('lib/booking-pricing-server.ts'));
      throw new Error(`Unexpected dependency: ${name}`);
    };
    vm.runInNewContext(outputText, {
      exports: loadedModule.exports, module: loadedModule, require: requireMock,
      console: { info: capture, warn: capture, error: capture }, process: { env }, Date, Set, Map, Error, SyntaxError,
    }, { filename: path });
    cache.set(path, loadedModule.exports);
    return loadedModule.exports;
  }
  const route = load(resolve(routeFile));
  return {
    tables, load, logs, get databaseCalls() { return databaseCalls; },
    failExperience(error) { experienceError = error; },
    failInsert(error) { forcedInsertError = error; },
    returnEmptyUpdate() { emptyUpdate = true; },
    async send(overrides = {}, authorization = `Bearer ${secret}`) {
      const response = await route.POST(new Request('http://localhost/api/webhooks/prenotazioni', {
        method: 'POST', headers: { ...(authorization ? { authorization } : {}), 'content-type': 'application/json' },
        body: JSON.stringify({
          bokun_id: '100', bokun_booking_reference: 'GET-101955189',
          externalBookingReference: 'GYGBLHFXQZ7B', status: 'CONFIRMED',
          customer_name: 'Test customer', booking_date: '2026-10-24',
          booking_time: '10:00', adults: 2, channel_id: 1, booking_source: 'Direct',
          ...overrides,
        }),
      }));
      return { status: response.status, body: await response.json() };
    },
  };
}

for (const action of ['BOOKING_CONFIRMED', 'BOOKING_MODIFIED', 'BOOKING_CANCELLED']) {
  test(`experience diagnostics distinguish absent, technical and duplicate: ${action}`, async () => {
    for (const kind of ['absent', 'technical', 'duplicate']) {
      const h = harness();
      if (kind === 'absent') h.tables.experiences.length = 0;
      if (kind === 'technical') h.failExperience({ code: 'XX123', message: 'internal detail', details: 'private detail', hint: 'private hint' });
      if (kind === 'duplicate') h.tables.experiences.push({ ...h.tables.experiences[0], id: 99, business_unit_id: 1 });
      const before = structuredClone(h.tables);
      const result = await h.send({ action });
      assert.equal(result.status, kind === 'absent' ? 404 : 500);
      if (kind === 'absent') assert.deepEqual(result.body, {
        error: 'Esperienza non trovata', bokun_id_ricevuto: '100', bokun_id_risolto: '100',
      });
      else assert.notEqual(result.body.error, 'Esperienza non trovata');
      assert.doesNotMatch(JSON.stringify(result.body), /XX123|internal detail|private/);
      assert.ok(h.logs.length > 0);
      if (kind === 'technical') assert.match(JSON.stringify(h.logs), /experience_lookup_failed/);
      if (kind === 'duplicate') assert.match(JSON.stringify(h.logs), /experience_cardinality/);
      assert.deepEqual(h.tables, before);
    }
  });
}

test('experience alias retains received/resolved IDs in missing diagnostics', async () => {
  const h = harness();
  const result = await h.send({ bokun_id: '115190' });
  assert.equal(result.status, 404);
  assert.equal(result.body.bokun_id_ricevuto, '115190');
  assert.equal(result.body.bokun_id_risolto, '956472');
});

const widgetPayload = {
  bokun_channel_id: 'DIRECT_ONLINE_WIDGETS',
  bokun_booking_reference: 'TOD-104300123', booking_reference: 'TOD-T146861412',
  externalBookingReference: '', channel_id: null, booking_source: undefined,
  action: 'BOOKING_CONFIRMED', source_total_price: 90,
};

for (const [unit, channel] of [[2, 4], [1, 6]]) {
  for (const incoming of [undefined, null, 1]) {
    test(`new widget BU${unit} incomplete channel ${incoming} resolves ${channel}`, async () => {
      const h = harness(); h.tables.experiences[0].business_unit_id = unit;
      const result = await h.send({ ...widgetPayload, channel_id: incoming });
      assert.equal(result.status, 200);
      assert.equal(result.body.channel_id, channel);
      assert.equal(h.tables.bookings[0].channel_id, channel);
      assert.notEqual(h.tables.bookings[0].booking_source, 'Direct');
      assert.equal(h.tables.bookings[0].total_to_you, 40);
      assert.equal(Object.hasOwn(h.tables.bookings[0], 'bokun_channel_id'), false);
    });
  }
}

for (const [marker, channel] of [['OTA_VIATOR', 2], ['OTA_GETYOURGUIDE', 3], ['OTA_FREEDOME', 5], [undefined, 1]]) {
  test(`non-widget ${marker} retains explicit channel ${channel}`, async () => {
    const h = harness();
    const result = await h.send({ ...widgetPayload, bokun_channel_id: marker, channel_id: channel });
    assert.equal(result.status, 200);
    assert.equal(h.tables.bookings[0].channel_id, channel);
  });
}

for (const channel of [4, 6]) {
  test(`existing widget ${channel} survives incomplete events and repeated modifications regardless of BU convention`, async () => {
    const h = harness();
    assert.equal((await h.send({ ...widgetPayload, channel_id: channel })).status, 200);
    for (const incoming of [null, undefined, 1, channel]) {
      const payload = { ...widgetPayload, channel_id: incoming, action: 'BOOKING_MODIFIED', booking_time: '12:00' };
      assert.equal((await h.send(payload)).status, 200);
      assert.equal(h.tables.bookings[0].channel_id, channel);
      const before = structuredClone(h.tables.bookings);
      assert.equal((await h.send(payload)).body.action, 'unchanged');
      assert.deepEqual(h.tables.bookings, before);
    }
    const before = structuredClone(h.tables.bookings[0]);
    const cancelled = await h.send({ ...widgetPayload, action: 'BOOKING_CANCELLED' });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.matched_booking_id, before.id);
    const { is_cancelled, notes, ...preserved } = h.tables.bookings[0];
    assert.equal(is_cancelled, true);
    assert.match(notes, /Prenotazione cancellata/);
    assert.deepEqual({ ...preserved, is_cancelled: before.is_cancelled, notes: before.notes }, before);
    assert.equal((await h.send({ ...widgetPayload, action: 'BOOKING_CANCELLED' })).body.action, 'unchanged');
  });
}

for (const action of ['BOOKING_CONFIRMED', 'BOOKING_MODIFIED', 'BOOKING_CANCELLED']) {
  test(`simulated 2175 Direct widget requires review without writes: ${action}`, async () => {
    const h = harness();
    h.tables.experiences[0].bokun_id = '999224';
    const payload = { ...widgetPayload, bokun_id: 999224 };
    await h.send({ ...payload, bokun_channel_id: undefined, channel_id: 1 });
    Object.assign(h.tables.bookings[0], { id: 2175, total_to_you: 0, total_customer: 0, total_supplier_cost: 0, margin_total: 0 });
    const before = structuredClone(h.tables);
    for (const channel_id of [null, 1, 4, 6]) {
      const result = await h.send({ ...payload, channel_id, action });
      assert.equal(result.status, 409);
      assert.equal(result.body.reason, 'bokun_channel_conflict');
      assert.equal(result.body.updated_existing_booking, false);
      assert.deepEqual(h.tables, before);
    }
    assert.match(JSON.stringify(h.logs), /bokun_channel_conflict/);
  });

  for (const ota of [2, 3, 5]) {
    test(`widget explicit or stored OTA ${ota} conflicts before writes: ${action}`, async () => {
      const h = harness();
      await h.send(widgetPayload);
      const before = structuredClone(h.tables);
      assert.equal((await h.send({ ...widgetPayload, channel_id: ota, action })).status, 409);
      assert.deepEqual(h.tables, before);
      h.tables.bookings[0].channel_id = ota;
      const stored = structuredClone(h.tables);
      assert.equal((await h.send({ ...widgetPayload, action })).status, 409);
      assert.deepEqual(h.tables, stored);
    });
  }
}

test('simulated 2240 retains Todointheworld and economics with new widget marker', async () => {
  const h = await todoHarness();
  await h.send(todoPayload);
  const before = structuredClone(h.tables.bookings);
  for (const action of ['BOOKING_CONFIRMED', 'BOOKING_MODIFIED']) {
    const result = await h.send({ ...todoPayload, bokun_channel_id: 'DIRECT_ONLINE_WIDGETS', channel_id: null, booking_source: undefined, action });
    assert.equal(result.body.action, 'unchanged');
    assert.deepEqual(h.tables.bookings, before);
  }
});

test('widget new Bókun identity rebooks separately and old cancellation never touches replacement', async () => {
  const h = harness(); await h.send(widgetPayload);
  await h.send({ ...widgetPayload, action: 'BOOKING_CANCELLED' });
  const old = structuredClone(h.tables.bookings[0]);
  assert.equal((await h.send({ ...widgetPayload, bokun_booking_reference: 'TOD-NEW', booking_reference: 'TOD-T146861413' })).body.action, 'created');
  await h.send({ ...widgetPayload, action: 'BOOKING_CANCELLED' });
  assert.deepEqual(h.tables.bookings[0], old);
  assert.equal(h.tables.bookings[1].is_cancelled, false);
});

test('widget requires canonical identity and rejects unsupported BU without an explicit widget channel', async () => {
  const h = harness();
  assert.equal((await h.send({ ...widgetPayload, bokun_booking_reference: '' })).status, 409);
  h.tables.experiences[0].business_unit_id = 3;
  assert.equal((await h.send(widgetPayload)).status, 409);
  assert.equal(h.tables.bookings.length, 0);
  // Tuscany Horse Trekking's explicit channel remains authoritative in any BU.
  assert.equal((await h.send({ ...widgetPayload, channel_id: 4 })).status, 200);
  assert.equal(h.tables.bookings[0].channel_id, 4);
});

test('widget rejects a conflicting explicit 4/6 and strong OTA source/reference signals', async () => {
  const h = harness(); await h.send(widgetPayload);
  const before = structuredClone(h.tables);
  for (const override of [{ channel_id: 6 }, { booking_source: 'Viator' }, { externalBookingReference: 'GYG123' }]) {
    assert.equal((await h.send({ ...widgetPayload, ...override })).status, 409);
    assert.deepEqual(h.tables, before);
  }
});

const cancellationPayload = {
  bokun_id: '958091', bokun_booking_reference: '', externalBookingReference: '',
  confirmationCode: 'GET-98090108', productConfirmationCode: 'TOD-T138861035',
  productId: 958091, status: 'CANCELLED', action: 'BOOKING_ITEM_CANCELLED',
  booking_date: '2026-09-11', booking_time: '17:00', adults: 2,
  customer_name: 'Eva', channel_id: 1, booking_source: 'Direct',
};

function cancellationHarness() {
  const common = {
    business_unit_id: 2, experience_id: 1, experience_name: 'Horseback Riding',
    booking_date: '2026-09-11', booking_time: '17:00', adults: 2,
    children: 0, infants: 0, total_people: 2, is_cancelled: false,
    notes: 'Existing note',
  };
  const h = harness([
    { ...common, id: 1717, booking_reference: 'GYGG45NY7H58',
      bokun_booking_reference: 'GET-98090108', channel_id: 3, booking_source: 'GetYourGuide' },
    { ...common, id: 2100, booking_reference: 'EVA-DIRECT',
      bokun_booking_reference: null, channel_id: 1, booking_source: 'Direct', customer_name: 'Eva' },
  ]);
  h.tables.experiences[0].bokun_id = '958091';
  h.tables.experiences[0].name = 'Horseback Riding';
  return h;
}

test('GET-98090108 cancels only historical row 1717, never identical-slot Eva 2100; replay is idempotent', async () => {
  const h = cancellationHarness();
  const before = structuredClone(h.tables.bookings);
  const result = await h.send(cancellationPayload);
  assert.equal(result.status, 200);
  assert.equal(result.body.matched_booking_id, 1717);
  assert.equal(result.body.matched_bokun_booking_reference, 'GET-98090108');
  assert.equal(result.body.matching_method, 'bokun_booking_reference');
  assert.equal(result.body.updated_existing_booking, true);
  assert.equal(result.body.channel_id, 3);
  assert.equal(result.body.booking_source, 'GetYourGuide');
  assert.equal(h.tables.bookings[0].is_cancelled, true);
  assert.deepEqual(h.tables.bookings[1], before[1]);
  const { is_cancelled, notes, ...preserved } = h.tables.bookings[0];
  assert.equal(is_cancelled, true);
  assert.deepEqual({ ...preserved, is_cancelled: false, notes: before[0].notes }, before[0]);
  assert.ok(notes.includes('Existing note'));
  const after = structuredClone(h.tables.bookings);
  const replay = await h.send(cancellationPayload);
  assert.equal(replay.body.action, 'unchanged');
  assert.equal(replay.body.updated_existing_booking, false);
  assert.equal(replay.body.matched_booking_id, 1717);
  assert.deepEqual(h.tables.bookings, after);
});

for (const scenario of ['unknown', 'legacy without cart', 'duplicate', 'other unit', 'wrong experience']) {
  test(`strict cancellation refuses ${scenario} with 409 and no writes`, async () => {
    const h = cancellationHarness();
    const payload = { ...cancellationPayload };
    if (scenario === 'unknown') payload.confirmationCode = 'GET-99999999';
    if (scenario === 'legacy without cart') {
      h.tables.bookings[0].bokun_booking_reference = null;
      payload.externalBookingReference = 'GYGG45NY7H58';
    }
    if (scenario === 'duplicate') h.tables.bookings.push({ ...h.tables.bookings[0], id: 2200 });
    if (scenario === 'other unit') h.tables.bookings[0].business_unit_id = 3;
    if (scenario === 'wrong experience') h.tables.bookings[0].experience_id = 99;
    const before = structuredClone(h.tables.bookings);
    const result = await h.send(payload);
    assert.equal(result.status, 409);
    assert.equal(result.body.updated_existing_booking, false);
    assert.equal(result.body.reason, 'bokun_reconciliation_required');
    assert.deepEqual(h.tables.bookings, before);
  });
}

test('identified GYG channel and NULL external reference survive misleading Direct payload', async () => {
  const h = cancellationHarness();
  h.tables.bookings[0].booking_reference = null;
  const result = await h.send({ ...cancellationPayload, externalBookingReference: 'DIFFERENT' });
  assert.equal(result.status, 200);
  assert.equal(result.body.channel_id, 3);
  assert.equal(result.body.booking_source, 'GetYourGuide');
  assert.equal(h.tables.bookings[0].booking_reference, null);
});

test('UPDATE returning no row never reports updated_existing_booking=true', async () => {
  const h = cancellationHarness();
  h.returnEmptyUpdate();
  const before = structuredClone(h.tables.bookings);
  const result = await h.send(cancellationPayload);
  assert.equal(result.status, 409);
  assert.equal(result.body.success, false);
  assert.equal(result.body.updated_existing_booking, false);
  assert.equal(result.body.matched_booking_id, 1717);
  assert.deepEqual(h.tables.bookings, before);
});

test('normal CONFIRMED retains external ref, stores Bókun identity and uses GYG prices', async () => {
  const h = harness();
  const result = await h.send();
  assert.equal(result.status, 200); assert.equal(result.body.action, 'created');
  const row = h.tables.bookings[0];
  assert.equal(row.booking_reference, 'GYGBLHFXQZ7B');
  assert.equal(row.bokun_booking_reference, 'GET-101955189');
  assert.equal(row.channel_id, 3); assert.equal(row.booking_source, 'GetYourGuide');
  assert.equal(row.total_customer, 60);
});

const viatorPayload = {
  bokun_booking_reference: 'VIA-103724193', externalBookingReference: '1446865537',
  channel_id: 2, booking_source: 'Viator', booking_date: '2026-09-14', adults: 2,
};

function viatorHarness() {
  const h = harness();
  Object.assign(h.tables.experience_channel_prices.find(p => p.channel_id === 2), {
    your_unit_price: 90, public_unit_price: 110, supplier_adult_unit_cost: 110,
  });
  return h;
}

test('Viator uses source_total_price 171.6 as the whole booking total for two adults', async () => {
  const h = viatorHarness();
  const result = await h.send({ ...viatorPayload, source_total_price: 171.6 });
  assert.equal(result.status, 200);
  assert.equal(result.body.action, 'created');
  assert.equal(result.body.totals.total_to_you, 171.60);
  const row = h.tables.bookings[0];
  assert.equal(row.total_to_you, 171.60);
  assert.equal(row.total_to_you_source, 'bokun_webhook');
  assert.equal(row.total_supplier_cost, 220);
  assert.equal(row.total_customer, 220);
  assert.equal(row.your_unit_price, 90);
  assert.equal(row.margin_total, -48.40);
  assert.equal(row.booking_reference, '1446865537');
  assert.equal(row.bokun_booking_reference, 'VIA-103724193');
  const replay = await h.send({ ...viatorPayload, source_total_price: 171.6 });
  assert.equal(replay.body.action, 'unchanged');
  assert.equal(h.tables.bookings.length, 1);
});

for (const [label, value] of [
  ['missing', undefined], ['null', null], ['empty', ''], ['whitespace', '   '],
  ['negative', -1], ['invalid text', 'invalid'], ['infinity', 'Infinity'],
  ['NaN', 'NaN'], ['boolean', true], ['array', [171.6]], ['object', { amount: 171.6 }],
]) {
  test(`Viator falls back to configured prices when source_total_price is ${label}`, async () => {
    const h = viatorHarness();
    const result = await h.send({ ...viatorPayload, source_total_price: value });
    assert.equal(result.status, 200);
    assert.equal(result.body.totals.total_to_you, 180);
    assert.equal(h.tables.bookings[0].total_to_you, 180);
    assert.equal(h.tables.bookings[0].total_to_you_source, 'configured_price');
    assert.equal(h.tables.bookings[0].total_supplier_cost, 220);
    assert.equal(h.tables.bookings[0].margin_total, -40);
  });
}

for (const value of [0, '171.6']) {
  test(`Viator accepts source_total_price ${JSON.stringify(value)} without multiplying it`, async () => {
    const h = viatorHarness();
    const result = await h.send({ ...viatorPayload, source_total_price: value });
    assert.equal(result.status, 200);
    assert.equal(h.tables.bookings[0].total_to_you, Number(value));
    assert.equal(h.tables.bookings[0].total_to_you_source, 'bokun_webhook');
    assert.equal(h.tables.bookings[0].total_supplier_cost, 220);
  });
}

for (const [channel_id, externalBookingReference] of [
  [3, 'GYGBLHFXQZ7B'], [1, 'DIRECT-TEST'], [4, 'TOD123'], [5, 'FREE123'], [6, 'FMDQ123'],
]) {
  test(`channel ${channel_id} ignores source_total_price and preserves configured economics`, async () => {
    const h = harness();
    const result = await h.send({ channel_id, externalBookingReference, source_total_price: 171.6 });
    assert.equal(result.status, 200);
    const row = h.tables.bookings[0];
    assert.equal(row.channel_id, channel_id);
    assert.equal(row.total_to_you, 40);
    assert.equal(Object.hasOwn(row, 'total_to_you_source'), false);
    assert.equal(row.total_supplier_cost, 20);
    assert.equal(row.margin_total, 20);
  });
}

test('Viator MODIFIED updates only the identified booking with the new source total and margin', async () => {
  const h = viatorHarness();
  await h.send(viatorPayload);
  await h.send({ ...viatorPayload, bokun_booking_reference: 'VIA-OTHER', externalBookingReference: 'OTHER-VIATOR' });
  const otherBefore = structuredClone(h.tables.bookings[1]);
  const result = await h.send({ ...viatorPayload, status: 'MODIFIED', source_total_price: 171.6 });
  assert.equal(result.status, 200);
  assert.equal(result.body.action, 'updated');
  assert.ok(result.body.changed_fields.includes('total_to_you'));
  assert.ok(result.body.changed_fields.includes('margin_total'));
  assert.equal(h.tables.bookings.length, 2);
  assert.equal(h.tables.bookings[0].total_to_you, 171.60);
  assert.equal(h.tables.bookings[0].total_supplier_cost, 220);
  assert.equal(h.tables.bookings[0].margin_total, -48.40);
  assert.deepEqual(h.tables.bookings[1], otherBefore);
  const second = await h.send({ ...viatorPayload, action: 'BOOKING_MODIFIED', source_total_price: 160 });
  assert.equal(second.body.action, 'updated');
  assert.equal(h.tables.bookings[0].total_to_you, 160);
  assert.equal(h.tables.bookings[0].margin_total, -60);
});

test('Viator cancellation ignores source_total_price and preserves stored economics', async () => {
  const h = viatorHarness();
  await h.send({ ...viatorPayload, source_total_price: 171.6 });
  const before = structuredClone(h.tables.bookings[0]);
  const result = await h.send({ ...viatorPayload, status: 'CANCELLED', source_total_price: 0 });
  assert.equal(result.status, 200);
  assert.equal(h.tables.bookings[0].is_cancelled, true);
  const { is_cancelled, notes, ...preserved } = h.tables.bookings[0];
  assert.equal(is_cancelled, true);
  assert.match(notes, /Prenotazione cancellata/);
  assert.deepEqual({ ...preserved, is_cancelled: before.is_cancelled, notes: before.notes }, before);
});

test('Viator persists provenance even when source total equals configured price; retry is unchanged', async () => {
  const h = viatorHarness();
  await h.send(viatorPayload);
  const result = await h.send({ ...viatorPayload, source_total_price: 180 });
  assert.equal(result.body.action, 'updated');
  assert.deepEqual(Array.from(result.body.changed_fields), ['total_to_you_source']);
  assert.equal(h.tables.bookings[0].total_to_you_source, 'bokun_webhook');
  assert.equal((await h.send({ ...viatorPayload, source_total_price: 180 })).body.action, 'unchanged');
  await h.send(viatorPayload);
  assert.equal(h.tables.bookings[0].total_to_you_source, 'configured_price');
});

test('Viator source metadata can be added to a legacy total without changing economics', async () => {
  const h = viatorHarness();
  await h.send({ ...viatorPayload, source_total_price: 171.6 });
  delete h.tables.bookings[0].total_to_you_source;
  const result = await h.send({ ...viatorPayload, source_total_price: 171.6 });
  assert.deepEqual(Array.from(result.body.changed_fields), ['total_to_you_source']);
  assert.equal(h.tables.bookings[0].total_to_you, 171.6);
  assert.equal(h.tables.bookings[0].total_to_you_source, 'bokun_webhook');
});

for (const event of [{ action: 'MODIFIED' }, { status: 'MODIFIED' }, { action: 'BOOKING_MODIFIED' }]) {
  test(`modification updates same Bókun row: ${JSON.stringify(event)}`, async () => {
    const h = harness(); await h.send();
    const result = await h.send({ ...event, booking_time: '11:00' });
    assert.equal(result.body.action, 'updated');
    assert.equal(h.tables.bookings.length, 1);
    assert.equal(h.tables.bookings[0].booking_time, '11:00');
  });
}

test('cancel, rebook, duplicate old cancellation only affect their own Bókun reference', async () => {
  const h = harness(); await h.send(); await h.send({ status: 'CANCELLED' });
  const old = structuredClone(h.tables.bookings[0]);
  const result = await h.send({ bokun_booking_reference: 'GET-103074524', booking_time: '17:00', notes: 'Has been rebooked by GetYourGuide from GET-101955189' });
  assert.equal(result.body.action, 'created');
  assert.equal(h.tables.bookings.length, 2);
  await h.send({ status: 'CANCELLED' });
  assert.deepEqual(h.tables.bookings[0], old);
  assert.equal(h.tables.bookings[1].is_cancelled, false);
  assert.equal(h.tables.bookings[1].booking_time, '17:00');
  assert.equal(h.tables.bookings[0].booking_reference, h.tables.bookings[1].booking_reference);
});

test('late old cancellation after new booking does not cancel replacement', async () => {
  const h = harness(); await h.send();
  await h.send({ bokun_booking_reference: 'GET-103074524', booking_time: '17:00' });
  await h.send({ action: 'BOOKING_ITEM_CANCELLED' });
  assert.equal(h.tables.bookings[0].is_cancelled, true);
  assert.equal(h.tables.bookings[1].is_cancelled, false);
});

test('cancellation with only cart ID preserves known GYG channel', async () => {
  const h = harness(); await h.send();
  const result = await h.send({ status: 'CANCELLED', externalBookingReference: '', channel_id: 1, booking_source: 'Direct' });
  assert.equal(result.status, 200);
  assert.equal(h.tables.bookings[0].is_cancelled, true);
  assert.equal(h.tables.bookings[0].booking_source, 'GetYourGuide');
  assert.equal(h.tables.bookings[0].channel_id, 3);
});

test('same event repeated is unchanged and creates no additional row', async () => {
  const h = harness(); await h.send();
  const result = await h.send();
  assert.equal(result.body.action, 'unchanged'); assert.equal(h.tables.bookings.length, 1);
});

test('external reference arriving later is preserved on the identified booking', async () => {
  const h = harness();
  await h.send({ externalBookingReference: '', channel_id: 3, booking_source: 'GetYourGuide' });
  assert.equal(h.tables.bookings[0].booking_reference, null);
  await h.send();
  assert.equal(h.tables.bookings[0].booking_reference, 'GYGBLHFXQZ7B');
  assert.equal(h.tables.bookings.length, 1);
});

const todoPayload = {
  bokun_id: '1276082', bokun_booking_reference: 'TOD-104921603',
  externalBookingReference: '', booking_reference: 'TOD-T147665882',
  channel_id: 4, booking_source: 'Todointheworld', source_total_price: 70,
  booking_date: '2026-09-26', booking_time: '16:00', adults: 2,
  status: 'CONFIRMED', action: 'BOOKING_CONFIRMED',
};

async function todoHarness() {
  const h = harness();
  Object.assign(h.tables.experiences[0], {
    id: 27, bokun_id: '1276082', name: 'Walk with goats or donkeys in Tuscany',
    is_group_pricing: false,
  });
  h.tables.experience_channel_prices.forEach(price => Object.assign(price, {
    experience_id: 27, your_unit_price: 38, public_unit_price: 38, supplier_adult_unit_cost: 20,
  }));
  assert.equal((await h.send({ ...todoPayload, booking_reference: undefined, productConfirmationCode: 'TOD-T147665882' })).status, 200);
  h.tables.bookings[0].id = 2240;
  return h;
}

for (const reference of [null, '', '   ']) {
  for (const status of ['CONFIRMED', 'MODIFIED']) {
    test(`Todointheworld ${status} fills ${JSON.stringify(reference)} with explicit product ref; replay is unchanged`, async () => {
      const h = await todoHarness();
      h.tables.bookings[0].booking_reference = reference;
      const result = await h.send({ ...todoPayload, status, action: `BOOKING_${status}` });
      assert.equal(result.status, 200);
      assert.equal(result.body.action, 'updated');
      assert.deepEqual(result.body.changed_fields, ['booking_reference']);
      const row = h.tables.bookings[0];
      assert.equal(row.id, 2240);
      assert.equal(row.booking_reference, 'TOD-T147665882');
      assert.equal(row.bokun_booking_reference, 'TOD-104921603');
      assert.equal(row.business_unit_id, 2);
      assert.equal(row.channel_id, 4);
      assert.equal(row.booking_source, 'Todointheworld');
      assert.equal(row.total_customer, 76);
      assert.equal(row.total_to_you, 76);
      assert.equal(row.total_supplier_cost, 40);
      assert.equal(row.margin_total, 36);
      const beforeReplay = structuredClone(h.tables.bookings);
      assert.equal((await h.send({ ...todoPayload, status, action: `BOOKING_${status}` })).body.action, 'unchanged');
      assert.deepEqual(h.tables.bookings, beforeReplay);
    });
  }
}

test('Todointheworld preserves an existing commercial reference and prefers incoming external ref', async () => {
  const h = await todoHarness();
  await h.send({ ...todoPayload, externalBookingReference: 'COMMERCIAL-123' });
  assert.equal(h.tables.bookings[0].booking_reference, 'COMMERCIAL-123');
  const before = structuredClone(h.tables.bookings);
  assert.equal((await h.send(todoPayload)).body.action, 'unchanged');
  assert.deepEqual(h.tables.bookings, before);
});

for (const field of ['productConfirmationCode', 'externalBookingReference']) {
  test(`Todointheworld does not fill product ref from ${field} without explicit booking_reference`, async () => {
    const h = await todoHarness();
    const before = structuredClone(h.tables.bookings);
    const result = await h.send({ ...todoPayload, booking_reference: undefined, [field]: 'TOD-T147665882' });
    assert.equal(result.body.action, 'unchanged');
    assert.deepEqual(h.tables.bookings, before);
  });
}

for (const [channel_id, booking_source, bokun_booking_reference, commercialReference] of [
  [2, 'Viator', 'VIA-103724193', '1446865537'],
  [3, 'GetYourGuide', 'GET-101955189', 'GYGBLHFXQZ7B'],
  [5, 'Freedome', 'FREE-123', 'FREE123'],
  [6, 'Fattoria Madonna della Querce', 'FMDQ-123', 'FMDQ123'],
  [1, 'Direct', 'DIRECT-123', 'DIRECT123'],
]) {
  for (const externalBookingReference of ['', commercialReference]) {
    test(`${booking_source} ignores TOD-T product ref with external ref ${JSON.stringify(externalBookingReference)}`, async () => {
      const h = harness();
      const payload = { channel_id, booking_source, bokun_booking_reference, externalBookingReference };
      assert.equal((await h.send({ ...payload, productConfirmationCode: 'TOD-T147665882' })).status, 200);
      const before = structuredClone(h.tables.bookings);
      const result = await h.send({ ...payload, booking_reference: 'TOD-T147665882' });
      assert.equal(result.status, 200);
      assert.equal(result.body.action, 'unchanged');
      assert.equal(result.body.channel_id, channel_id);
      assert.deepEqual(h.tables.bookings, before);
    });
  }
}

for (const reference of [null, '', 'COMMERCIAL-123', 'TOD-T147665881']) {
  test(`Todointheworld cancellation preserves reference ${JSON.stringify(reference)}`, async () => {
    const h = await todoHarness();
    h.tables.bookings[0].booking_reference = reference;
    const before = structuredClone(h.tables.bookings[0]);
    const result = await h.send({ ...todoPayload, status: 'CANCELLED', action: 'BOOKING_ITEM_CANCELLED' });
    assert.equal(result.status, 200);
    assert.equal(h.tables.bookings[0].is_cancelled, true);
    const { is_cancelled, notes, ...preserved } = h.tables.bookings[0];
    assert.equal(is_cancelled, true);
    assert.match(notes, /Prenotazione cancellata/);
    assert.deepEqual({ ...preserved, is_cancelled: before.is_cancelled, notes: before.notes }, before);
  });
}

test('Todointheworld product ref never matches a different cart for modification, cancellation or rebooking', async () => {
  const h = await todoHarness();
  await h.send(todoPayload);
  const before = structuredClone(h.tables.bookings);
  const newCart = { ...todoPayload, bokun_booking_reference: 'TOD-104921604' };
  for (const status of ['MODIFIED', 'CANCELLED']) {
    assert.equal((await h.send({ ...newCart, status, action: `BOOKING_${status}` })).status, 409);
    assert.deepEqual(h.tables.bookings, before);
  }
  assert.equal((await h.send(newCart)).status, 409, 'one item cannot belong to two carts in the same unit');
  assert.equal((await h.send({ ...newCart, booking_reference: 'TOD-T147665883' })).body.action, 'created');
  assert.equal(h.tables.bookings.length, 2);
  assert.deepEqual(h.tables.bookings[0], before[0]);
  assert.equal(h.tables.bookings[1].bokun_booking_reference, 'TOD-104921604');
  assert.equal(h.tables.bookings[1].booking_reference, null);
});

test('Todointheworld fills only the matched business unit and refuses product ref as cart identity', async () => {
  const h = await todoHarness();
  const other = { ...structuredClone(h.tables.bookings[0]), id: 2241, business_unit_id: 3 };
  h.tables.bookings.push(other);
  const otherBefore = structuredClone(other);
  assert.equal((await h.send(todoPayload)).body.action, 'updated');
  assert.equal(h.tables.bookings[0].booking_reference, 'TOD-T147665882');
  assert.deepEqual(h.tables.bookings[1], otherBefore);
  const before = structuredClone(h.tables.bookings);
  assert.equal((await h.send({ ...todoPayload, bokun_booking_reference: 'TOD-T147665882' })).status, 409);
  assert.deepEqual(h.tables.bookings, before);
});

test('concurrent confirmations create exactly one row; conflict can be retried', async () => {
  const h = harness();
  const results = await Promise.all([h.send(), h.send()]);
  assert.equal(h.tables.bookings.length, 1);
  assert.ok(results.every(r => [200, 409].includes(r.status)));
  assert.equal((await h.send()).body.action, 'unchanged');
});

test('missing Bókun ID cannot update, cancel or insert using only GYG ref', async () => {
  const h = harness(); await h.send(); const before = structuredClone(h.tables.bookings);
  for (const status of ['CONFIRMED', 'MODIFIED', 'CANCELLED']) {
    assert.equal((await h.send({ bokun_booking_reference: '', status })).status, 409);
  }
  assert.deepEqual(h.tables.bookings, before);
});

test('legacy ambiguity requires explicit reconciliation without historical changes', async () => {
  const legacy = { id: 1999, business_unit_id: 2, booking_reference: 'GYGBLHFXQZ7B', is_cancelled: true, booking_time: '10:00', booking_source: 'Direct' };
  const h = harness([legacy]);
  const result = await h.send({ bokun_booking_reference: 'GET-103074524', booking_time: '17:00' });
  assert.equal(result.status, 409); assert.match(result.body.error, /1999/);
  assert.deepEqual(h.tables.bookings, [legacy]);
});

test('unmatched cancellation or modification never uses another cart with same external ref', async () => {
  const h = harness(); await h.send();
  for (const status of ['CANCELLED', 'MODIFIED']) {
    const result = await h.send({ bokun_booking_reference: 'GET-999999', status });
    assert.equal(result.body.skipped, true);
  }
  assert.equal(h.tables.bookings.length, 1); assert.equal(h.tables.bookings[0].is_cancelled, false);
});

test('identity parser accepts explicit/cart aliases, rejects conflicts and product-only identity', () => {
  const h = harness(); const lib = h.load(resolve('lib/bokun-booking-identity.ts'));
  assert.equal(lib.getBokunBookingReference({ confirmationCode: 'GET-103074524' }), 'GET-103074524');
  assert.equal(lib.getBokunBookingReference({ 'Cart confirmation code': 'GET-103074524' }), 'GET-103074524');
  assert.equal(lib.getBokunBookingReference({ productConfirmationCode: 'TOD-T145243238', notes: 'from GET-101955189' }), '');
  assert.throws(() => lib.getBokunBookingReference({ bokun_booking_reference: 'TOD-T145243238' }));
  assert.throws(() => lib.getBokunBookingReference({ bokun_booking_reference: 'GET-1', confirmationCode: 'GET-2' }));
});

test('list history keeps rebooking separate, preserves legacy grouping', () => {
  const { getBookingHistoryIdentity: key } = harness().load(resolve('lib/bokun-booking-identity.ts'));
  const base = { id: 1, business_unit_id: 2, booking_reference: 'GYGBLHFXQZ7B' };
  assert.notEqual(key({ ...base, bokun_booking_reference: 'GET-101955189' }), key({ ...base, bokun_booking_reference: 'GET-103074524' }));
  assert.notEqual(key(base), key({ ...base, bokun_booking_reference: 'GET-101955189' }));
  assert.equal(key(base), key({ ...base, id: 2 }));
});

for (const [ref, channel, source] of [['VIA123', 2, 'Viator'], ['TOD123', 4, 'Todointheworld'], ['FREE123', 5, 'Freedome'], ['FMDQ123', 6, 'Fattoria Madonna della Querce']]) {
  test(`legacy channel mapping preserved: ${source}`, async () => {
    const h = harness();
    const result = await h.send({ bokun_booking_reference: '', externalBookingReference: ref, channel_id: channel, booking_source: source });
    assert.equal(result.status, 200); assert.equal(result.body.channel_id, channel);
    assert.equal(h.tables.bookings[0].booking_reference, ref);
  });
}

const csvRow = (cart, status = 'CONFIRMED', time = '17:00') => ({
  'Cart confirmation code': cart, 'Ext. booking ref': 'GYGBLHFXQZ7B',
  'Product confirmation code': 'TOD-T145243238', 'Product title': 'Tour',
  'Start date': `2026-10-24 ${time}`, 'Customer': 'Test customer',
  'Booking channel': 'Direct', Participants: 'Adults: 2', Status: status,
});

test('Bókun CSV imports both carts, identifies GYG and dedupes repeated rows', async () => {
  const h = harness(); const { importBokunBookings } = h.load(resolve('app/prenotazioni/import/actions.ts'));
  const rows = [csvRow('GET-101955189', 'CANCELLED', '10:00'), csvRow('GET-103074524')];
  const result = await importBokunBookings([...rows, ...rows], { Tour: 1 });
  assert.equal(result.imported, 2); assert.equal(result.skipped, 2); assert.equal(result.errors.length, 0);
  assert.equal(h.tables.bookings[0].is_cancelled, true); assert.equal(h.tables.bookings[1].is_cancelled, false);
  assert.ok(h.tables.bookings.every(row => row.channel_id === 3 && row.booking_source === 'GetYourGuide' && row.business_unit_id === 2));
});

test('CSV reports unrelated UNIQUE failure instead of silently treating new rebooking as duplicate', async () => {
  const h = harness(); h.failInsert({ code: '23505', message: 'legacy reference uniqueness still present' });
  const { importBokunBookings } = h.load(resolve('app/prenotazioni/import/actions.ts'));
  const result = await importBokunBookings([csvRow('GET-103074524')], { Tour: 1 });
  assert.equal(result.skipped, 0); assert.equal(result.errors.length, 1);
});

test('webhook redacts unrelated UNIQUE failure without claiming concurrent duplicate', async () => {
  const h = harness(); h.failInsert({ code: '23505', message: 'legacy reference uniqueness still present' });
  const result = await h.send();
  assert.equal(result.status, 500);
  assert.equal(result.body.error, 'Errore interno webhook');
  assert.ok(h.logs.some(log => log.stage === 'booking_insert' && log.status === 500));
  assert.doesNotMatch(JSON.stringify(h.logs), /legacy reference uniqueness/);
  assert.equal(result.body.retryable, undefined);
});

test('CSV refuses unresolved legacy GYG rows and Bókun GYG without cart ref', async () => {
  const h = harness([{ id: 1999, business_unit_id: 2, booking_reference: 'GYGBLHFXQZ7B' }]);
  const { importBokunBookings } = h.load(resolve('app/prenotazioni/import/actions.ts'));
  const result = await importBokunBookings([csvRow('GET-103074524'), csvRow('')], { Tour: 1 });
  assert.equal(result.imported, 0); assert.equal(result.errors.length, 2);
  assert.equal(h.tables.bookings.length, 1);
});

test('payment reconciliation using composite identity pays only selected active booking', async () => {
  const h = harness(); await h.send(); await h.send({ status: 'CANCELLED' });
  await h.send({ bokun_booking_reference: 'GET-103074524', booking_time: '17:00' });
  const { reconcilePayments } = h.load(resolve('app/prenotazioni/riconciliazione/actions.ts'));
  const result = await reconcilePayments([{ business_unit_id: 2, bokun_booking_reference: 'GET-103074524', booking_reference: 'GYGBLHFXQZ7B', booking_date: '2026-10-24' }]);
  assert.equal(result.updated, 1);
  assert.notEqual(h.tables.bookings[0].customer_payment_status, 'paid');
  assert.equal(h.tables.bookings[1].customer_payment_status, 'paid');
});

test('payment reconciliation refuses two active carts with same GYG ref', async () => {
  const h = harness(); await h.send();
  await h.send({ bokun_booking_reference: 'GET-103074524', booking_time: '17:00' });
  const { reconcilePayments } = h.load(resolve('app/prenotazioni/riconciliazione/actions.ts'));
  await assert.rejects(reconcilePayments([{ booking_reference: 'GYGBLHFXQZ7B', booking_date: '2026-10-24' }]), /business_unit_id/);
  assert.ok(h.tables.bookings.every(row => row.customer_payment_status !== 'paid'));
});

function secondUnit(h) {
  h.tables.experiences.push({ ...h.tables.experiences[0], id: 2, bokun_id: '200', business_unit_id: 3 });
  h.tables.experience_channel_prices.push(...h.tables.experience_channel_prices.map(p => ({ ...p, id: p.id + 10, experience_id: 2 })));
}

test('same Bokun ref in different units: create, modify, cancel and retry are isolated', async () => {
  const h = harness(); secondUnit(h);
  await h.send(); await h.send({ bokun_id: '200' });
  assert.equal(h.tables.bookings.length, 2);
  const first = structuredClone(h.tables.bookings[0]);
  await h.send({ bokun_id: '200', status: 'MODIFIED', booking_time: '17:00' });
  await h.send({ bokun_id: '200', status: 'CANCELLED', booking_time: '17:00' });
  await h.send({ bokun_id: '200', status: 'CANCELLED', booking_time: '17:00' });
  assert.deepEqual(h.tables.bookings[0], first);
  assert.equal(h.tables.bookings[1].is_cancelled, true);
  assert.equal(h.tables.bookings[1].booking_time, '17:00');
  assert.equal(h.tables.bookings.length, 2);
});

test('missing business unit refuses every Bokun event without modifying other units', async () => {
  const h = harness(); await h.send(); const before = structuredClone(h.tables.bookings);
  h.tables.experiences[0].business_unit_id = null;
  for (const status of ['CONFIRMED', 'MODIFIED', 'CANCELLED']) {
    assert.notEqual((await h.send({ status, business_unit_id: 2 })).status, 200);
  }
  assert.deepEqual(h.tables.bookings, before);
});

test('CSV dedupe uses both unit and Bokun ref and rejects missing unit', async () => {
  const h = harness(); secondUnit(h);
  const { importBokunBookings } = h.load(resolve('app/prenotazioni/import/actions.ts'));
  await importBokunBookings([csvRow('GET-101955189')], { Tour: 1 });
  assert.equal((await importBokunBookings([csvRow('GET-101955189')], { Tour: 2 })).imported, 1);
  assert.equal((await importBokunBookings([csvRow('GET-101955189')], { Tour: 2 })).skipped, 1);
  h.tables.experiences[1].business_unit_id = null;
  assert.equal((await importBokunBookings([csvRow('GET-999')], { Tour: 2 })).errors.length, 1);
  assert.equal(h.tables.bookings.length, 2);
});

test('history scopes identical cart refs and isolates unidentified business units', () => {
  const { getBookingHistoryIdentity: key } = harness().load(resolve('lib/bokun-booking-identity.ts'));
  const b = { id: 1, bokun_booking_reference: 'GET-1', business_unit_id: 2 };
  assert.notEqual(key(b), key({ ...b, business_unit_id: 3 }));
  assert.notEqual(key({ ...b, business_unit_id: null }), key({ ...b, id: 2, business_unit_id: null }));
});

test('payments require unit and cart even with one OTA candidate, and isolate accounts', async () => {
  const h = harness(); secondUnit(h); await h.send(); await h.send({ bokun_id: '200' });
  const { reconcilePayments } = h.load(resolve('app/prenotazioni/riconciliazione/actions.ts'));
  const item = { booking_reference: 'GYGBLHFXQZ7B', booking_date: '2026-10-24' };
  await assert.rejects(reconcilePayments([item]), /business_unit_id/);
  await assert.rejects(reconcilePayments([{ ...item, bokun_booking_reference: 'GET-101955189' }]), /Business unit/);
  const result = await reconcilePayments([{ ...item, business_unit_id: 3, bokun_booking_reference: 'GET-101955189' }]);
  assert.equal(result.updated, 1);
  assert.notEqual(h.tables.bookings[0].customer_payment_status, 'paid');
  assert.equal(h.tables.bookings[1].customer_payment_status, 'paid');
});

test('OTA-only payment is rejected even for one active Bokun booking', async () => {
  const h = harness(); await h.send();
  const before = structuredClone(h.tables.bookings);
  const { reconcilePayments } = h.load(resolve('app/prenotazioni/riconciliazione/actions.ts'));
  await assert.rejects(reconcilePayments([{ booking_reference: 'GYGBLHFXQZ7B', booking_date: '2026-10-24' }]), /business_unit_id/);
  assert.deepEqual(h.tables.bookings, before);
});

test('unmatched events cannot select same cart in another unit or legacy NULL scope', async () => {
  const h = harness([{ id: 1999, business_unit_id: null, booking_reference: 'GYGBLHFXQZ7B' }]);
  secondUnit(h); await h.send();
  const before = structuredClone(h.tables.bookings);
  for (const status of ['MODIFIED', 'CANCELLED']) {
    assert.equal((await h.send({ bokun_id: '200', status })).status, 409);
  }
  assert.deepEqual(h.tables.bookings, before);
});

test("booking webhook fails closed before touching the database", async () => {
  for (const [env, authorization, status] of [
    [{ BOOKINGS_WEBHOOK_SECRET: secret }, "", 401],
    [{ BOOKINGS_WEBHOOK_SECRET: secret }, "Bearer incorrect-booking-secret", 401],
    [{ BOOKINGS_WEBHOOK_SECRET: secret }, secret, 401],
    [{}, `Bearer ${secret}`, 503],
    [{ BOOKINGS_WEBHOOK_SECRET: "   " }, `Bearer ${secret}`, 503],
  ]) {
    const h = harness([], env);
    const result = await h.send({}, authorization);
    assert.equal(result.status, status);
    assert.equal(h.databaseCalls, 0);
    assert.equal(h.tables.bookings.length, 0);
    assert.doesNotMatch(JSON.stringify([result, h.logs]), /isolated-bookings-test-secret|incorrect-booking-secret/);
  }
});

test("Make booking events retain their effects and log only technical diagnostics", async () => {
  const h = harness();
  const privateFields = {
    customer_name: "Private Customer",
    customer_email: "private-webhook@example.test",
    customer_phone: "+390550012345",
    notes: "Private booking description",
  };
  assert.equal((await h.send(privateFields)).body.action, "created");
  assert.equal((await h.send({ ...privateFields, action: "BOOKING_MODIFIED", adults: 3 })).body.action, "updated");
  assert.equal((await h.send({ ...privateFields, action: "BOOKING_CANCELLED" })).body.action, "updated");
  assert.equal((await h.send({ ...privateFields, action: "BOOKING_CANCELLED" })).body.action, "unchanged");
  assert.equal(h.tables.bookings.length, 1);
  assert.equal(h.tables.bookings[0].is_cancelled, true);
  assert.deepEqual(h.logs.filter(log => log.code).map(log => log.code), ["created", "updated", "cancelled", "unchanged"]);
  h.failExperience({ message: privateFields.customer_email, details: privateFields.notes, hint: secret });
  assert.equal((await h.send(privateFields)).status, 500);
  const logs = JSON.stringify(h.logs);
  for (const value of [...Object.values(privateFields), secret, "GET-101955189", "GYGBLHFXQZ7B"]) {
    assert.ok(!logs.includes(value));
  }
});
