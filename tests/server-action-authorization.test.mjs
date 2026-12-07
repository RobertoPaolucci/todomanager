import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as nodeCrypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { loadServerActionAuth } from './helpers/server-action-auth-harness.mjs';
import { pricingHarness } from './helpers/booking-pricing-harness.mjs';

const inventory = {
  'app/prenotazioni/actions.ts': ['createBooking', 'updateBooking', 'cancelBooking', 'restoreBooking', 'clearAlert'],
  'app/canali/actions.ts': ['createChannel', 'updateChannel', 'deleteChannel'],
  'app/fornitori/actions.ts': ['createSupplier', 'updateSupplier', 'deleteSupplier'],
  'app/esperienze/actions.ts': ['createExperience', 'updateExperience', 'deleteExperience'],
  'app/esperienze/[id]/prezzi/actions.ts': ['saveExperienceChannelPrices'],
  'app/fatturazione-fmdq/actions.ts': ['saveFmdqInvoice'],
  'app/pagamenti/actions.ts': ['addSupplierPayment', 'bulkMarkSupplierPaymentsPaid'],
  'app/pagamenti/recovery.ts': ['recoverSupplierPayment'],
  'app/disponibilita-cavalli/actions.ts': ['confirmCognanelloAvailability'],
  'app/prenotazioni/import/actions.ts': ['getCloudData', 'saveMappingToCloud', 'clearLogsFromCloud', 'importBokunBookings'],
  'app/prenotazioni/riconciliazione/actions.ts': ['getReconciledPaymentsHistory', 'getPaymentReconciliationImportHistory', 'reconcilePayments'],
  'app/import/google-calendar/actions.ts': ['importSelectedGoogleCalendarRows', 'ignoreSelectedGoogleCalendarRows', 'resetSelectedGoogleCalendarRows', 'restoreBookingFromImport', 'deleteBookingFromImport'],
  'app/booking-cancellation-alert-actions.ts': ['acknowledgeBookingCancellationAlert'],
  'app/google-calendar-alert-actions.ts': ['acknowledgeGoogleCalendarAlert'],
  'app/manual-booking-notification-actions.ts': ['createManualBookingNotification', 'acknowledgeManualBookingNotification'],
};
const version = `v1:${'a'.repeat(32)}`;
const user = { id: 'verified-operator', role: 'authenticated', is_anonymous: false };
const { webcrypto } = nodeCrypto;

function argsFor(name) {
  if (name === 'createManualBookingNotification') return [1];
  if (name === 'recoverSupplierPayment') return [nodeCrypto.randomUUID()];
  if (name.startsWith('acknowledge')) return [1, version];
  if (name === 'saveMappingToCloud') return ['Tour', 1];
  if (name === 'importBokunBookings') return [[], {}];
  if (name === 'reconcilePayments') return [[{ booking_reference: 'REF-123456', booking_date: '2026-10-01' }]];
  if (name.startsWith('get') || name === 'clearLogsFromCloud') return [];
  const form = new FormData();
  for (const [key, value] of Object.entries({ id: 1, name: 'Tour', type: 'direct',
    channel_id: 1, experience_id: 1, supplier_id: 1, business_unit_id: 1,
    booking_date: '2026-10-01', booking_created_at: '2026-09-01', customer_name: 'Customer',
    notification_id: 1, month: '2026-10', amount: 10, payment_date: '2026-10-01',
    payment_method: 'Bonifico Bancario', selected_payments: '{"1":10}', row_ids: 1,
    // Forged client fields must not influence identity or bypass authorization.
    actor_id: 'forged-admin', role: 'authenticated', is_anonymous: 'false',
  })) form.set(key, String(value));
  return [form];
}

const compiled = new Map();
function actionHarness(options = {}) {
  const events = [];
  let token = Object.hasOwn(options, 'token') ? options.token : 'signed-user-token';
  const auth = loadServerActionAuth({
    cookies: options.cookies ?? (async () => ({ get: name => {
      assert.equal(name, 'tm-auth-token');
      return token ? { value: token } : undefined;
    } })),
    getUser: async received => {
      events.push(`auth:${received}`);
      if (options.getUser) return options.getUser(received);
      if (options.throws) throw Error('private upstream detail');
      return { data: { user: Object.hasOwn(options, 'user') ? options.user : user }, error: options.error ?? null };
    },
    ...(options.env ? { env: options.env } : {}),
  });
  const db = options.db ?? new Proxy({}, { get(_target, key) {
    // Even reads and access to service-role Auth are forbidden before validation.
    events.push(`service:${String(key)}`);
    return () => { throw Error('DB_BOUNDARY'); };
  } });
  const modules = new Map();
  function load(path) {
    path = resolve(path);
    if (modules.has(path)) return modules.get(path);
    if (!compiled.has(path)) compiled.set(path, ts.transpileModule(readFileSync(path, 'utf8'), {
      fileName: path.replace(/\.mjs$/, '.ts'),
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText);
    const mod = { exports: {} };
    vm.runInNewContext(compiled.get(path), {
      module: mod, exports: mod.exports, Error, Date, URLSearchParams, URL, crypto: webcrypto,
      console: { info() {}, error() { events.push('log'); } },
      require(name) {
        if (name === 'server-only') return {};
        if (name === 'node:crypto') return nodeCrypto;
        if (name === '@/lib/server-action-auth') return auth;
        if (name === '@/lib/supabase-server') return { supabaseServer: db };
        if (name === 'next/cache') return { revalidatePath() { events.push('revalidate'); } };
        if (name === 'next/navigation') return { redirect() { events.push('redirect'); throw Error('REDIRECT'); } };
        if (name.startsWith('@/lib/')) return load(name.slice(2) + (name.endsWith('.mjs') ? '' : '.ts'));
        throw Error(`Unexpected dependency: ${name}`);
      },
    });
    modules.set(path, mod.exports);
    return mod.exports;
  }
  return { load, events, setToken(value) { token = value; } };
}

test('receipt recovery is read-only, scoped to the verified operator, and independent of the current form', async () => {
  const id = nodeCrypto.randomUUID();
  let result;
  let reads = 0;
  const filters = [];
  const db = {
    from(table) {
      assert.equal(table, 'supplier_payment_operations');
      return this;
    },
    select() { return this; },
    eq(field, value) { filters.push([field, value]); return this; },
    async maybeSingle() {
      reads++;
      assert.deepEqual(filters.splice(0), [['id', id], ['actor_id', user.id]]);
      return { data: result ? { result } : null };
    },
  };
  const { recoverSupplierPayment: recover } = actionHarness({ db }).load('app/pagamenti/recovery.ts');
  assert.equal((await recover('invalid')).error, 'Identificativo operazione non valido.');
  assert.equal(reads, 0);
  assert.equal((await recover(id)).missing, true);
  result = { id: 21, booking_reference: 'DIR-000021' };
  assert.equal((await recover(id)).bookingId, 21);
  result = { saved: true };
  assert.equal((await recover(id)).saved, true);
  result = { paid: [21], failures: [{ id: 22, reason: 'Rejected' }], movements: [{ id: 1, booking_id: 21 }] };
  const bulk = await recover(id);
  assert.deepEqual(bulk.paid, [21]);
  assert.deepEqual(bulk.failures, result.failures);
  assert.equal('movements' in bulk, false);
  assert.equal(reads, 4);
});

const denied = [
  ['missing cookie', { token: null }, 'AUTH_REQUIRED'],
  ['empty cookie', { token: '' }, 'AUTH_REQUIRED'],
  ['forged token', { token: 'forged', error: { status: 403, code: 'bad_jwt' } }, 'AUTH_REQUIRED'],
  ['expired token', { error: { status: 401 } }, 'AUTH_REQUIRED'],
  ['expired session', { error: { status: 403, code: 'session_expired' } }, 'AUTH_REQUIRED'],
  ['missing session', { error: { status: 403, code: 'session_not_found' } }, 'AUTH_REQUIRED'],
  ['deleted user', { error: { status: 403, code: 'user_not_found' } }, 'AUTH_REQUIRED'],
  ['no user', { user: null }, 'AUTH_REQUIRED'],
  ['no user ID', { user: { role: 'authenticated' } }, 'AUTH_REQUIRED'],
  ['anonymous sign-in', { user: { ...user, is_anonymous: true } }, 'FORBIDDEN'],
  ['anon role', { user: { ...user, role: 'anon', user_metadata: { role: 'authenticated' } } }, 'FORBIDDEN'],
  ['service role', { user: { ...user, role: 'service_role' } }, 'FORBIDDEN'],
  ['forbidden account', { error: { status: 403 } }, 'FORBIDDEN'],
  ...[0, 408, 429, 500, 503].map(status => [`Auth status ${status}`, { error: { status } }, 'AUTH_UNAVAILABLE']),
  ['network exception', { throws: true }, 'AUTH_UNAVAILABLE'],
  ['missing Auth configuration', { env: {} }, 'AUTH_UNAVAILABLE'],
];

for (const [file, names] of Object.entries(inventory)) {
  for (const name of names) {
    test(`${name}: all unauthorized requests stop before service-role access or effects`, async () => {
      for (const [scenario, options, code] of denied) {
        const h = actionHarness(options);
        const action = h.load(file)[name];
        let result;
        try { result = await action(...argsFor(name)); }
        catch (error) { result = error; }
        assert.equal(result?.code, code, `${name}: ${scenario}`);
        assert.ok(h.events.every(event => event.startsWith('auth:')), `${scenario}: ${h.events}`);
        assert.doesNotMatch(JSON.stringify(result), /private upstream detail|signed-user-token|public-test-key/);
      }
    });

    test(`${name}: waits for verified identity before accessing privileged operations`, async () => {
      let finish;
      const h = actionHarness({ getUser: () => new Promise(resolve => { finish = resolve; }) });
      const task = h.load(file)[name](...argsFor(name)).catch(error => error);
      // Allow cookies(), the guard and action to reach the pending Auth response.
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(h.events, ['auth:signed-user-token']);
      finish({ data: { user }, error: null });
      await task;
      assert.ok(h.events.some(event => event.startsWith('service:')), name);
      assert.equal(h.events[0], 'auth:signed-user-token');
    });
  }
}

test('security inventory covers every exported Server Action and rejects unreviewed inline actions', () => {
  assert.equal(Object.values(inventory).flat().length, 36);
  const found = {};
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) { walk(path); continue; }
      if (!/\.(ts|tsx)$/.test(path)) continue;
      const source = readFileSync(path, 'utf8');
      if (!/["']use server["']/.test(source)) continue;
      const tree = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
      assert.equal(tree.statements[0]?.expression?.text, 'use server', `Review inline action: ${path}`);
      found[path] = tree.statements.filter(node => ts.isFunctionDeclaration(node) &&
        node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)).map(node => node.name.text);
    }
  }
  walk('app');
  assert.deepEqual(found, inventory);
});

test('booking fetch-action proxy handoff preserves auth errors; all Actions still deny forged requests', async () => {
  const mod = { exports: {} };
  const source = ts.transpileModule(readFileSync('proxy.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, { module: mod, exports: mod.exports, URL, atob,
    process: { env: {} }, require(name) {
      if (name === '@supabase/supabase-js') return { createClient() { throw Error('Unexpected Auth I/O'); } };
      if (name === 'next/server') return { NextResponse: {
        next: () => ({ kind: 'next' }),
        json: () => ({ kind: 'denied' }),
        redirect: () => ({ kind: 'redirect', headers: new Headers() }),
      } };
      throw Error(`Unexpected dependency: ${name}`);
    },
  });
  for (const path of ['/prenotazioni/nuova', '/prenotazioni/2010/modifica']) {
    const url = new URL(path, 'https://todo.example.test');
    const req = { method: 'POST', url: url.href, nextUrl: url,
      cookies: { get: () => undefined }, headers: new Headers({ 'next-action': 'forged' }) };
    assert.equal((await mod.exports.proxy(req)).kind, 'next');
    assert.equal((await mod.exports.proxy({ ...req, method: 'GET' })).kind, 'redirect');
    assert.equal((await mod.exports.proxy({ ...req, headers: new Headers() })).kind, 'redirect');
    for (const [file, names] of Object.entries(inventory)) {
      for (const name of names) {
        const h = actionHarness({ token: null });
        let result;
        try { result = await h.load(file)[name](...argsFor(name)); }
        catch (error) { result = error; }
        assert.equal(result?.code, 'AUTH_REQUIRED', name);
        assert.ok(h.events.every(event => event.startsWith('auth:')));
      }
    }
  }
  for (const path of ['/prenotazioni', '/canali', '/prenotazioni/2010/modifica/extra', '/prenotazioni/0/modifica']) {
    const url = new URL(path, 'https://todo.example.test');
    assert.equal((await mod.exports.proxy({ method: 'POST', url: url.href, nextUrl: url,
      cookies: { get: () => undefined }, headers: new Headers({ 'next-action': 'forged' }) })).kind, 'redirect');
  }
});

test('authorization is checked again after a valid call; neither user nor failure is cached', async () => {
  const h = actionHarness({ getUser: async token => token === 'signed-user-token'
    ? { data: { user }, error: null } : { data: { user: null }, error: { status: 401 } } });
  const action = h.load('app/canali/actions.ts').deleteChannel;
  await assert.rejects(action(...argsFor('deleteChannel')), /DB_BOUNDARY/);
  h.events.length = 0;
  h.setToken('expired');
  await assert.rejects(action(...argsFor('deleteChannel')), { code: 'AUTH_REQUIRED' });
  assert.deepEqual(h.events, ['auth:expired']);
  h.setToken(null);
  await assert.rejects(action(...argsFor('deleteChannel')), { code: 'AUTH_REQUIRED' });
  assert.deepEqual(h.events, ['auth:expired']);
});

test('real Supabase Auth transport uses the public key, exact token, no cache and bounded timeout', async () => {
  let requests = 0;
  const auth = loadServerActionAuth({ createClient, fetch: async (input, init) => {
    requests++;
    assert.equal(String(input), 'https://auth.example.test/auth/v1/user');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('apikey'), 'public-test-key');
    assert.equal(headers.get('authorization'), 'Bearer fixture-session-token');
    assert.equal(init.cache, 'no-store');
    assert.ok(init.signal instanceof AbortSignal);
    return Response.json(user);
  } });
  assert.equal((await auth.authorizeServerAction()).user.id, user.id);
  assert.equal(requests, 1);
});

test('Auth timeout is classified as unavailable without trusting the token', async t => {
  // Supabase logs transport exceptions; keep this expected offline failure quiet.
  t.mock.method(console, 'error', () => {});
  const auth = loadServerActionAuth({ createClient,
    abortSignal: { timeout(ms) { assert.equal(ms, 10_000); return AbortSignal.abort(); } },
    fetch: async (_input, init) => { init.signal.throwIfAborted(); },
  });
  assert.equal((await auth.authorizeServerAction()).code, 'AUTH_UNAVAILABLE');
});

test('valid Cognanello Basic Auth cannot authorize any general action, even on a Basic-protected URL', async () => {
  const mod = { exports: {} };
  const code = ts.transpileModule(readFileSync('proxy.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { module: mod, exports: mod.exports, URL, atob,
    process: { env: { COGNANELLO_BASIC_USER: 'portal-user', COGNANELLO_BASIC_PASSWORD: 'portal-password',
      NEXT_PUBLIC_SUPABASE_URL: 'https://auth.example.test', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-test-key' } },
    require(name) {
      if (name === '@supabase/supabase-js') return { createClient() { throw Error('Basic Auth must not create a Todo Manager identity'); } };
      if (name === 'next/server') return { NextResponse: {
        next: () => ({ kind: 'next' }), rewrite: () => ({ kind: 'rewrite' }),
        redirect: () => ({ kind: 'redirect', headers: new Headers() }),
      } };
      throw Error(`Unexpected dependency: ${name}`);
    },
  });
  for (const path of ['/cognanello', '/prenotazioni/riepilogo?source=cognanello', '/cognanello/api/availability', '/api/cognanello/availability']) {
    for (const token of [null, 'forged-token']) {
      const url = new URL(path, 'https://todo.example.test');
      url.clone = () => new URL(url);
      const request = { method: 'POST', url: url.href, nextUrl: url,
        headers: new Headers({ authorization: `Basic ${btoa('portal-user:portal-password')}`, 'next-action': 'action-id' }),
        cookies: { get: key => key === 'tm-auth-token' && token ? { value: token } : undefined },
      };
      assert.ok(['next', 'rewrite'].includes((await mod.exports.proxy(request)).kind));
      for (const [file, names] of Object.entries(inventory)) {
        const h = actionHarness({ cookies: async () => request.cookies, error: { status: 401 } });
        for (const name of names) {
          let result;
          try { result = await h.load(file)[name](...argsFor(name)); }
          catch (error) { result = error; }
          assert.equal(result?.code, 'AUTH_REQUIRED', `${path}: ${name}`);
          assert.ok(h.events.every(event => event.startsWith('auth:')));
        }
      }
    }
  }
  const url = new URL('https://todo.example.test/prenotazioni');
  assert.equal((await mod.exports.proxy({ url: url.href, nextUrl: url, cookies: { get: () => undefined },
    headers: new Headers({ authorization: `Basic ${btoa('portal-user:portal-password')}` }),
  })).kind, 'redirect');
});

test('booking create/update/cancel/restore writes work for a verified operator', async () => {
  const h = pricingHarness();
  assert.equal((await h.save({}, true)).saved, true);
  assert.equal((await h.save()).saved, true);
  const actions = h.load('app/prenotazioni/actions.ts');
  await actions.cancelBooking(h.form());
  assert.equal(h.booking.is_cancelled, true);
  await actions.restoreBooking(h.form());
  assert.equal(h.booking.is_cancelled, false);
  assert.ok(h.writes.some(write => write.table === 'bookings' && write.operation === 'insert'));
  assert.ok(h.writes.some(write => write.table === 'bookings' && write.operation === 'update'));
});
