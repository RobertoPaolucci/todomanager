import { loadServerActionAuth } from './server-action-auth-harness.mjs';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import vm from 'node:vm';
import ts from 'typescript';
import * as nodeCrypto from 'node:crypto';
const { webcrypto } = nodeCrypto;
import { isRedirectError } from 'next/dist/client/components/redirect-error.js';
import { getRedirectError } from 'next/dist/client/components/redirect.js';

// Real application modules, with only framework/database/PDF drawing boundaries replaced.
export function pricingHarness({ runEffects = false, fetch: fetchMock, authToken = 'fixture-session-token',
  queryFault, revalidateFault, actionOverride, authGetUser } = {}) {
  const channel = { id: 22, name: 'Test agency', type: 'agency', fattura_mensile_fmdq: true };
  const experience = { id: 7, name: 'Tour della Cinta Senese con pranzo', supplier_id: 3,
    business_unit_id: 1, supplier_unit_cost: 38, is_group_pricing: false, bokun_id: '956472' };
  const price = { id: 487, experience_id: 7, channel_id: 22, your_unit_price: 38,
    your_child_unit_price: 16, public_unit_price: 0, public_child_unit_price: 0,
    supplier_adult_unit_cost: 38, supplier_child_unit_cost: 16 };
  const booking = { id: 2010, channel_id: 22, experience_id: 7, supplier_id: 3, business_unit_id: 1,
    booking_reference: 'AGY-000123', bokun_booking_reference: 'TEST-2010',
    booking_source: channel.name, experience_name: experience.name,
    customer_name: 'Local fixture', booking_created_at: '2026-09-01', booking_date: '2026-09-29', booking_time: '12:00',
    adults: 25, children: 0, infants: 0, non_paying_adults: 2, total_people: 27, pax: 27,
    your_unit_price: 38, public_unit_price: 0, supplier_unit_cost: 38,
    total_to_you: 950, total_customer: 0, total_amount: 0, total_supplier_cost: 950, margin_total: 0,
    agreed_unit_price: null, customer_payment_status: 'paid', supplier_payment_status: 'partial', supplier_amount_paid: 123,
    is_cancelled: false, notes: 'Preserve', channels: channel, suppliers: { id: 3, name: 'Fattoria Madonna della Querce' },
    experience: { is_group_pricing: false } };
  const tables = { bookings: [booking], channels: [channel], experiences: [experience], experience_channel_prices: [price],
    supplier_payments: [{ id: 1, supplier_id: 3, amount: 123, notes: 'Existing payment' }],
    business_units: [{ id: 1, code: 'fmdq' }], business_unit_internal_suppliers: [{ business_unit_id: 1, supplier_id: 3 }],
    fmdq_monthly_invoices: [], suppliers: [booking.suppliers],
    google_calendar_import_staging: [], google_calendar_events: [], google_calendar_event_aliases: [],
    supplier_payment_operations: [] };
  const writes = [], pdfTexts = [], hooks = [], effects = [];
  const logs = [], transitions = [], redirects = [];
  class TestButton { constructor(value) { this.value = value; } }
  class TestFormData extends FormData {
    constructor(form) {
      super();
      if (form) for (const [key, value] of form.entries()) this.append(key, value);
    }
  }
  let hookIndex = 0, beforeUpdate = null;
  const db = {
    // Contract double for Server Action tests. The SQL itself runs in atomic-supplier-payments.test.mjs.
    async rpc(name, { p_id, p_actor, p_fingerprint, p_kind, p_input }) {
      if (name !== 'save_supplier_payment_operation' || !['create', 'update'].includes(p_kind)) {
        throw new Error(`Unexpected RPC ${name} / ${p_kind}`);
      }
      const reject = message => ({ data: null, error: { code: '22023', message } });
      const receipt = tables.supplier_payment_operations.find(row => row.id === p_id);
      if (receipt) return receipt.actor_id === p_actor && receipt.fingerprint === p_fingerprint
        ? { data: receipt.result, error: null } : reject('payment_operation_conflict');
      const payload = structuredClone(p_input.booking);
      const creating = p_kind === 'create';
      const current = tables.bookings.find(row => row.id === p_input.booking_id);
      if (!creating && beforeUpdate) { const callback = beforeUpdate; beforeUpdate = null; callback(); }
      if (!creating && (!current || Object.entries(p_input.expected).some(([key, value]) => current[key] !== value))) {
        return reject('booking_changed');
      }
      const snapshot = current && structuredClone(current);
      const oldPaid = Number(current?.supplier_amount_paid || 0);
      const next = { ...current, ...payload };
      const scopeChanged = current && (current.business_unit_id !== next.business_unit_id || current.supplier_id !== next.supplier_id);
      const explicit = Object.hasOwn(payload, 'supplier_amount_paid') || Object.hasOwn(payload, 'supplier_payment_status');
      const cost = Number(next.total_supplier_cost || 0);
      let paid = Number(next.supplier_amount_paid || 0);
      if (explicit && next.supplier_payment_status === 'paid' &&
        ((creating && !paid) || !Object.hasOwn(payload, 'supplier_amount_paid'))) paid = cost;
      if (oldPaid && scopeChanged && (!explicit || current.supplier_id === next.supplier_id)) return reject('payment_scope_requires_review');
      const costChanged = !creating && cost !== current.total_supplier_cost;
      if (!oldPaid && current?.supplier_payment_status === 'paid' && (scopeChanged || costChanged || explicit)) {
        return reject('legacy_payment_requires_review');
      }
      if ((paid && (!next.supplier_id || !next.business_unit_id)) ||
        (explicit && oldPaid && (!current.supplier_id || !current.business_unit_id))) return reject('invalid_payment_scope');
      if (explicit) payload.supplier_amount_paid = paid;
      if (explicit || (oldPaid && costChanged)) {
        payload.supplier_payment_status = !paid ? 'pending' : paid >= cost ? 'paid' : 'partial';
      }
      const counts = [writes.length, tables.bookings.length, tables.supplier_payments.length, tables.experience_channel_prices.length];
      const rollback = () => {
        if (current) { for (const key of Object.keys(current)) delete current[key]; Object.assign(current, snapshot); }
        writes.length = counts[0];
        tables.bookings.length = counts[1];
        tables.supplier_payments.length = counts[2];
        tables.experience_channel_prices.length = counts[3];
      };
      if (p_input.price) await db.from('experience_channel_prices').insert(p_input.price);
      const written = creating ? await db.from('bookings').insert(payload).single()
        : await db.from('bookings').update(payload).eq('id', current.id).single();
      if (written.error || !written.data) {
        if (writes.length === counts[0] || written.error?.code) rollback();
        return written;
      }
      if (written.data.supplier_id !== next.supplier_id || written.data.business_unit_id !== next.business_unit_id) {
        rollback();
        return reject('booking_scope_changed');
      }
      const record = (supplier_id, business_unit_id, amount) =>
        db.from('supplier_payments').insert({ supplier_id, business_unit_id, amount });
      try {
        if (explicit && !next.is_cancelled) {
          if (scopeChanged && oldPaid) {
            const reversal = await record(snapshot.supplier_id, snapshot.business_unit_id, -oldPaid);
            if (reversal.error) { rollback(); return reversal; }
          }
          const delta = paid - (scopeChanged ? 0 : oldPaid);
          if (delta) {
            const movement = await record(next.supplier_id, next.business_unit_id, delta);
            if (movement.error) { rollback(); return movement; }
          }
        }
      } catch (error) {
        rollback();
        throw error;
      }
      const result = { id: written.data.id, booking_reference: written.data.booking_reference };
      tables.supplier_payment_operations.push({ id: p_id, actor_id: p_actor, fingerprint: p_fingerprint, result });
      return { data: result, error: null };
    },
    auth: {
      async getUser(token) {
        if (token === 'fixture-session-token') {
          return { data: { user: { id: 'test-user', role: 'authenticated', is_anonymous: false } }, error: null };
        }
        return { data: { user: null }, error: { status: 401, code: 'bad_jwt' } };
      },
    },
    from(table) {
    let predicates = [], operation = 'select', payload, limit = Infinity;
    const q = {
      select() { return q; }, eq(k, v) { predicates.push(row => row[k] === v); return q; },
      ilike(k, pattern) {
        // Reference allocation queries use a literal prefix followed by %.
        if (!/^[A-Z]+-%$/i.test(pattern)) throw new Error(`Unexpected ilike pattern ${pattern}`);
        predicates.push(row => String(row[k] ?? '').toLowerCase().startsWith(pattern.slice(0, -1).toLowerCase()));
        return q;
      },
      is(k, v) { predicates.push(row => (row[k] ?? null) === v); return q; },
      not(k, op, v) {
        if (op !== 'is' || v !== null) throw new Error('Unexpected negated filter');
        predicates.push(row => row[k] != null); return q;
      },
      gte(k, v) { predicates.push(row => row[k] >= v); return q; }, lte(k, v) { predicates.push(row => row[k] <= v); return q; },
      gt(k, v) { predicates.push(row => row[k] > v); return q; },
      in(k, v) { predicates.push(row => v.includes(row[k])); return q; },
      order() { return q; }, limit(n) { limit = n; return q; },
      insert(value) { operation = 'insert'; payload = value; return q; },
      upsert(value) { operation = 'upsert'; payload = value; return q; },
      update(value) { operation = 'update'; payload = value; return q; },
      single() { return Promise.resolve(run(true)); }, maybeSingle() { return Promise.resolve(run(true)); },
      then(ok, fail) { return Promise.resolve().then(() => run(false)).then(ok, fail); },
    };
    function run(single) {
      if (!tables[table]) throw new Error(`Unexpected table ${table}`);
      const fault = queryFault?.({ table, operation, phase: 'before', payload });
      if (fault) return fault;
      if (operation === 'update' && beforeUpdate) { const callback = beforeUpdate; beforeUpdate = null; callback(); }
      let rows = tables[table].filter(row => predicates.every(test => test(row))).slice(0, limit);
      if (operation !== 'select') writes.push({ table, operation, payload: structuredClone(payload) });
      if (operation === 'insert') {
        const row = { id: Math.max(0, ...tables[table].map(row => row.id || 0)) + 1, ...structuredClone(payload) };
        tables[table].push(row); rows = [row];
      }
      if (operation === 'upsert') {
        let row = tables[table].find(item => item.gcal_uid === payload.gcal_uid);
        if (row) Object.assign(row, structuredClone(payload));
        else { row = { id: Math.max(0, ...tables[table].map(item => item.id || 0)) + 1, ...structuredClone(payload) }; tables[table].push(row); }
        rows = [row];
      }
      if (operation === 'update') rows.forEach(row => Object.assign(row, structuredClone(payload)));
      const lost = queryFault?.({ table, operation, phase: 'after', payload });
      if (lost) return lost;
      return { data: structuredClone(single ? rows[0] ?? null : rows), error: null };
    }
    return q;
  } };
  const cache = new Map();
  function load(relative) {
    const file = resolve(relative);
    if (cache.has(file)) return cache.get(file);
    let source = readFileSync(file, 'utf8');
    if (file.endsWith('report\\page.tsx') || file.endsWith('report/page.tsx')) {
      source += '\nexport { getBookingIncome, getBookingGross, getBookingSupplierCost, getPayingPeopleCount };';
    }
    const mod = { exports: {} };
    const code = ts.transpileModule(source, { fileName: file.replace(/\.mjs$/, '.ts'), compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
    } }).outputText;
    const jsx = (type, props, key) => ({ type, props, key });
    const requireMock = name => {
      if (name === "node:crypto") return nodeCrypto;
      if (name === 'server-only') return {};
      if (name === 'next/dist/client/components/redirect-error') return { isRedirectError };
      if (name === '@/app/prenotazioni/actions' && actionOverride) return actionOverride;
      if (name === '@/lib/server-action-auth') return loadServerActionAuth({
        cookies: async () => ({ get: key => key === 'tm-auth-token' && authToken ? { value: authToken } : undefined }),
        getUser: authGetUser ?? db.auth.getUser,
      });
      if (name === '@/lib/supabase-server') return { supabaseServer: db };
      if (name === '@supabase/supabase-js') return { createClient: () => db };
      if (name === 'next/cache') return { revalidatePath(path) { revalidateFault?.(path); } };
      if (name === 'next/navigation') return { redirect(path) {
        redirects.push(path);
        const error = getRedirectError(path, 'push', 303);
        error.message = `REDIRECT:${path}`;
        throw error;
      } };
      if (name === 'next/server') return { NextResponse: { json: Response.json } };
      if (name === 'next/headers') return { cookies: async () => ({ get(key) { return key === 'tm-auth-token' && authToken ? { value: authToken } : undefined; } }) };
      if (name === 'react/jsx-runtime') return { jsx, jsxs: jsx };
      if (name === 'react') return {
        startTransition(fn) { transitions.push(Promise.resolve().then(fn).catch(error => error)); },
        useRef(initial) { const i = hookIndex++; if (!(i in hooks)) hooks[i] = { current: initial }; return hooks[i]; },
        useMemo: fn => fn(), useEffect(effect) { if (runEffects) effects.push(effect); }, useState(initial) {
        const i = hookIndex++;
        if (!(i in hooks)) hooks[i] = initial;
        return [hooks[i], value => { hooks[i] = typeof value === 'function' ? value(hooks[i]) : value; }];
      } };
      if (name === 'pdf-lib') return { rgb: (...args) => args, StandardFonts: { Helvetica: 'regular', HelveticaBold: 'bold' },
        PDFDocument: { async create() { return {
          async embedFont() { return { widthOfTextAtSize: (text, size) => text.length * size / 2 }; },
          addPage() { return { drawText(text) { pdfTexts.push(text); }, drawLine() {}, drawRectangle() {} }; },
          async save() { return new Uint8Array([37, 80, 68, 70]); },
        }; } } };
      if (name.startsWith('@/components/') || name === 'next/link') return { default: name };
      if (name.startsWith('@/')) return load(/\.(ts|mjs)$/.test(name) ? name.slice(2) : `${name.slice(2)}.ts`);
      if (name.endsWith('.mjs') && name.startsWith('./')) return load(resolve(dirname(file), name));
      if (name === './actions') return load(resolve(dirname(file), 'actions.ts'));
      if (name === '../payment-selection' || name === './payment-selection') return load(resolve(dirname(file), `${name}.ts`));
      if (name === '../SupplierPaymentForm') return { default: name };
      throw new Error(`Unexpected import ${name}`);
    };
    vm.runInNewContext(code, { module: mod, exports: mod.exports, require: requireMock,
      console: { info(value) { logs.push(JSON.parse(value)); }, log() {}, error(...args) { logs.push(args); }, warn() {} },
      crypto: webcrypto, TextEncoder, FormData: TestFormData, HTMLButtonElement: TestButton,
      window: { scrollTo() {}, location: { href: '' } },
      process: { env: { BOOKINGS_WEBHOOK_SECRET: 'offline-bookings-test', GOOGLE_CALENDAR_WEBHOOK_SECRET: 'offline-test', NEXT_PUBLIC_SUPABASE_URL: 'offline-test', SUPABASE_SERVICE_ROLE_KEY: 'offline-test' } },
      fetch: fetchMock, Date, Set, Map, Error, Response, Request, URL, URLSearchParams, Buffer, Uint8Array }, { filename: file });
    cache.set(file, mod.exports);
    return mod.exports;
  }
  function form(values = {}) {
    const data = new FormData();
    for (const key of ['id', 'channel_id', 'experience_id', 'booking_reference', 'customer_name',
      'booking_date', 'booking_time', 'booking_created_at', 'adults', 'children', 'infants', 'non_paying_adults', 'notes']) data.set(key, String(booking[key]));
    for (const [key, value] of Object.entries(values)) data.set(key, String(value));
    return data;
  }
  async function save(values = {}, create = false) {
    try { return await load('app/prenotazioni/actions.ts')[create ? 'createBooking' : 'updateBooking'](form(values)); }
    catch (error) { if (error.message.startsWith('REDIRECT:')) return { saved: true }; throw error; }
  }
  async function webhook(values = {}) {
    const auth = "Bearer offline-bookings-test";
    const response = await load('app/api/webhooks/prenotazioni/route.ts').POST(new Request('http://local.test/webhook', {
      method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' },
      body: JSON.stringify({ bokun_id: experience.bokun_id, bokun_booking_reference: booking.bokun_booking_reference,
        channel_id: booking.channel_id, booking_source: channel.name, adults: booking.adults, children: booking.children,
        infants: booking.infants, booking_date: booking.booking_date, customer_name: booking.customer_name,
        action: 'BOOKING_MODIFIED', ...values }),
    }));
    return { status: response.status, body: await response.json() };
  }
  function renderForm(props = {}) {
    hookIndex = 0;
    return load('components/BookingForm.tsx').default({ channels: tables.channels,
      experiences: tables.experiences.map(item => ({ ...item, is_fmdq_internal_supplier: true,
        experience_channel_prices: tables.experience_channel_prices.filter(p => p.experience_id === item.id) })),
      today: '2026-09-29', initialData: booking, isEditing: true, ...props });
  }
  return { db, tables, booking, experience, channel, price, writes, pdfTexts, load, form, save, webhook, renderForm,
    logs, redirects, TestButton, transitions,
    flushEffects() { for (const effect of effects.splice(0)) effect(); },
    beforeUpdate(callback) { beforeUpdate = callback; } };
}

export function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.props?.children)];
}

export function textContent(tree) {
  if (Array.isArray(tree)) return tree.map(textContent).join('');
  if (tree === null || tree === undefined || typeof tree === 'boolean') return '';
  if (typeof tree === 'object') return textContent(tree.props?.children);
  return String(tree);
}
