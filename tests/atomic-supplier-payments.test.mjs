import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const engine = resolve('.tmp/bokun-sql/node_modules/@electric-sql/pglite/dist/index.js');
const migration = readFileSync('supabase/migrations/20261203134724_atomic_supplier_payments.sql', 'utf8');
const schema = `
  create role anon;
  create role authenticated;
  create role service_role bypassrls;
  create table suppliers(id bigint primary key);
  create table business_units(id bigint primary key);
  create table experiences(id bigint primary key, business_unit_id bigint, supplier_id bigint);
  create table experience_channel_prices(
    experience_id bigint, channel_id bigint, your_unit_price numeric, your_child_unit_price numeric,
    public_unit_price numeric, public_child_unit_price numeric, supplier_child_unit_cost numeric,
    unique(experience_id, channel_id)
  );
  create table business_unit_internal_suppliers (business_unit_id bigint, supplier_id bigint);
  create table bookings(
    id bigint generated always as identity primary key,
    booking_reference text, customer_name text, business_unit_id bigint references business_units,
    supplier_id bigint references suppliers, experience_id bigint references experiences,
    channel_id bigint, booking_date date, is_cancelled boolean default false,
    total_supplier_cost numeric, supplier_amount_paid numeric default 0,
    supplier_payment_status text not null default 'pending'
  );
  create table supplier_payments(
    id bigint generated always as identity primary key,
    supplier_id bigint not null references suppliers, business_unit_id bigint not null references business_units,
    payment_date date not null, payment_method text not null, amount numeric not null,
    notes text
  );
  grant select, insert, update on all tables in schema public to service_role;
  insert into suppliers values (1), (2);
  insert into business_units values (1), (2);
  insert into experiences values (1,1,1), (2,2,1), (3,1,2);
  insert into business_unit_internal_suppliers values (1,2);
`;
const actor = '9e6d969d-61d0-41bd-90e7-db03d6127daa';
const booking = (experience = 1, unit = 1, supplier = 1) => ({
  experience_id: experience, business_unit_id: unit, supplier_id: supplier,
  channel_id: 1, customer_name: 'Synthetic', booking_date: '2025-01-01', total_supplier_cost: 100,
});
const payment = { supplier_id: 1, business_unit_id: 1, amount: 100 };
const fingerprint = (kind, input) => createHash('sha256').update(JSON.stringify([kind, input])).digest('hex');
async function call(db, kind, input, id = randomUUID()) {
  const request = { payment_date: '2026-01-01', payment_method: 'Bonifico Bancario', ...input };
  const { rows } = await db.query(
    'select public.save_supplier_payment_operation($1,$2,$3,$4,$5) as result',
    [id, actor, fingerprint(kind, input), kind, JSON.stringify(request)],
  );
  return rows[0].result;
}
const scalar = async (db, sql) => (await db.query(sql)).rows[0].value;
const snapshot = async (db, id) => (await db.query(
  `select to_jsonb(b) - 'id' - 'customer_name' as value from bookings b where id=$1`, [id],
)).rows[0].value;
const update = async (db, id, fields) => {
  const expected = await snapshot(db, id);
  return call(db, 'update', { booking_id: id, expected, booking: {
    experience_id: expected.experience_id, business_unit_id: expected.business_unit_id,
    supplier_id: expected.supplier_id, ...fields,
  } });
};

test('isolated supplier payments: SQL migration, writes, rollback, replay and roles', {
  skip: !existsSync(engine) && 'Install project test PGlite in .tmp/bokun-sql',
}, async t => {
  const { PGlite } = await import(pathToFileURL(engine).href);
  const db = await PGlite.create();
  t.after(() => db.close());
  await db.exec(schema);
  await db.exec(migration);

  await t.test('cumulative payment, partial balance, duplicate key and mismatched replay', async () => {
    await call(db, 'create', { booking: booking() });
    await call(db, 'create', { booking: booking() });
    const id = randomUUID();
    const input = { ...payment, amount: 130 };
    assert.deepEqual(await call(db, 'payment', input, id), { saved: true });
    assert.deepEqual(await call(db, 'payment', input, id), { saved: true });
    await assert.rejects(call(db, 'payment', { ...input, amount: 131 }, id), /payment_operation_conflict/);
    assert.equal(Number(await scalar(db, 'select count(*) value from supplier_payments')), 1);
    assert.equal(Number(await scalar(db, 'select supplier_amount_paid value from bookings where id=2')), 30);
  });

  await t.test('failure on last write rolls back both bookings and the receipt; same key can retry', async () => {
    await call(db, 'create', { booking: booking() });
    const id = randomUUID();
    const input = { ...payment, amount: 150 };
    await db.exec('alter table supplier_payments add constraint fault check (amount <> 150)');
    await assert.rejects(call(db, 'payment', input, id), /fault/);
    assert.equal(Number(await scalar(db, 'select sum(supplier_amount_paid) value from bookings')), 130);
    assert.equal(Number(await scalar(db, `select count(*) value from supplier_payment_operations where id='${id}'`)), 0);
    await db.exec('alter table supplier_payments drop constraint fault');
    await call(db, 'payment', input, id);
    assert.equal(Number(await scalar(db, 'select sum(supplier_amount_paid) value from bookings')), 280);
  });

  await t.test('manual cost changes preserve the paid amount without creating new movements', async () => {
    const { id } = await call(db, 'create', { booking: { ...booking(), supplier_payment_status: 'paid' } });
    const before = await scalar(db, 'select count(*) value from supplier_payments');
    await update(db, id, { total_supplier_cost: 130 });
    assert.equal((await snapshot(db, id)).supplier_payment_status, 'partial');
    await update(db, id, { total_supplier_cost: 80 });
    assert.equal((await snapshot(db, id)).supplier_payment_status, 'paid');
    assert.equal((await snapshot(db, id)).supplier_amount_paid, 100);
    assert.equal(await scalar(db, 'select count(*) value from supplier_payments'), before);
  });

  await t.test('supplier change reverses and records; failure of second leg keeps original state', async () => {
    const { id } = await call(db, 'create', { booking: { ...booking(), supplier_amount_paid: 50 } });
    const fields = { experience_id: 3, supplier_id: 2, supplier_amount_paid: 60 };
    await db.exec('alter table supplier_payments add constraint fault check (supplier_id <> 2)');
    await assert.rejects(update(db, id, fields), /fault/);
    assert.equal((await snapshot(db, id)).supplier_id, 1);
    assert.equal(Number(await scalar(db, 'select count(*) value from supplier_payments where amount = -50')), 0);
    await db.exec('alter table supplier_payments drop constraint fault');
    await update(db, id, fields);
    assert.equal((await snapshot(db, id)).supplier_id, 2);
    assert.equal(Number(await scalar(db, 'select count(*) value from supplier_payments where amount = -50 and supplier_id=1')), 1);
    assert.equal(Number(await scalar(db, 'select count(*) value from supplier_payments where amount = 60 and supplier_id=2')), 1);
  });

  await t.test('legacy paid without recorded amount requires review only when its cost changes', async () => {
    const { rows: [{ id }] } = await db.query(`insert into bookings
      (experience_id, business_unit_id, supplier_id, total_supplier_cost, supplier_payment_status)
      values (1,1,1,100,'paid') returning id`);
    await assert.rejects(update(db, id, { total_supplier_cost: 130 }), /legacy_payment_requires_review/);
    await update(db, id, { booking_reference: 'LEGACY' });
    assert.equal((await snapshot(db, id)).supplier_amount_paid, 0);
  });

  await t.test('historical positive balance cannot be reversed using an unlinked movement or a matching note', async () => {
    const { rows: [{ id }] } = await db.query(`insert into bookings
      (experience_id, business_unit_id, supplier_id, total_supplier_cost, supplier_amount_paid, supplier_payment_status)
      values (1,1,1,100,50,'partial') returning id`);
    await db.query(`insert into supplier_payments (supplier_id, business_unit_id, amount, payment_date, payment_method, notes)
      values (1,1,50,'2025-01-01','Bonifico Bancario',$1)`,
      [`Registrazione pagamento da Nuova Prenotazione - prenotazione #${id}`]);
    const before = await scalar(db, 'select count(*) value from supplier_payments');
    await assert.rejects(update(db, id, { experience_id: 3, supplier_id: 2, supplier_amount_paid: 50 }), /legacy_payment_requires_review/);
    await assert.rejects(update(db, id, { supplier_amount_paid: 20 }), /legacy_payment_requires_review/);
    await update(db, id, { booking_reference: 'LEGACY-PARTIAL' });
    assert.equal((await snapshot(db, id)).supplier_amount_paid, 50);
    assert.equal((await snapshot(db, id)).supplier_id, 1);
    assert.equal(await scalar(db, 'select count(*) value from supplier_payments'), before);
  });

  await t.test('bulk checks confirmed residuals, keeping the business units separate', async () => {
    const { id: first } = await call(db, 'create', { booking: booking() });
    const { id: second } = await call(db, 'create', { booking: booking(2, 2) });
    await assert.rejects(call(db, 'bulk', { supplier_id: 1, selected: { [first]: 100, [second]: 99 } }), /payment_residual_changed/);
    assert.equal((await snapshot(db, first)).supplier_amount_paid, 0);
    const key = randomUUID();
    const input = { supplier_id: 1, selected: { [first]: 100, [second]: 100 } };
    const result = await call(db, 'bulk', input, key);
    assert.deepEqual(result.paid.map(Number), [Number(first), Number(second)]);
    assert.deepEqual(await call(db, 'bulk', input, key), result);
    assert.equal(Number(await scalar(db, 'select count(*) value from supplier_payments where business_unit_id=2')), 1);
  });

  await t.test('only service role executes the RPC; service role can persist receipts', async () => {
    await db.exec('set role authenticated');
    await assert.rejects(call(db, 'payment', payment), /permission denied/);
    await db.exec('reset role; set role service_role');
    const row = await call(db, 'create', { booking: booking(2, 2) });
    assert.ok(row.id);
    await db.exec('reset role');
  });
});

const embeddedPath = process.env.ATOMIC_PAYMENTS_EMBEDDED_MODULE;
test('isolated PostgreSQL: overlapping requests serialize and recheck committed residuals', {
  skip: !embeddedPath && 'Set ATOMIC_PAYMENTS_EMBEDDED_MODULE to an isolated embedded-postgres module',
}, async t => {
  const { default: EmbeddedPostgres } = await import(pathToFileURL(resolve(embeddedPath)).href);
  const { createServer } = await import('node:net');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const port = await new Promise((done, reject) => {
    const socket = createServer().on('error', reject).listen(0, '127.0.0.1', () => {
      const port = socket.address().port;
      socket.close(error => error ? reject(error) : done(port));
    });
  });
  const dir = await mkdtemp(resolve(tmpdir(), 'tm-atomic-pg-'));
  const server = new EmbeddedPostgres({ databaseDir: dir, port, user: 'postgres',
    password: randomUUID(), persistent: true, onLog() {} });
  t.after(async () => {
    await server.stop();
    // On Windows a background process can keep the directory open briefly after exit.
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  await server.initialise();
  await server.start();
  const a = server.getPgClient(), b = server.getPgClient();
  await Promise.all([a.connect(), b.connect()]);
  // Close the clients before stopping the isolated server.
  try {
    await a.query(schema);
    await a.query(migration);
    const pid = await scalar(b, 'select pg_backend_pid() value');
    const waitForLock = async () => {
      for (let i = 0; i < 50; i++) {
        const { rows } = await a.query('select cardinality(pg_blocking_pids($1)) as n', [pid]);
        if (rows[0].n > 0) return;
        await delay(20);
      }
      assert.fail('Second database connection never waited for the first transaction');
    };
    await call(a, 'create', { booking: booking() });
    await a.query('begin');
    const first = await call(a, 'payment', { ...payment, amount: 70 });
    const blocked = call(b, 'payment', { ...payment, amount: 70 }).then(
      result => ({ result }), error => ({ error }),
    );
    await waitForLock();
    await a.query('commit');
    assert.deepEqual(first, { saved: true });
    assert.match((await blocked).error?.message, /payment_exceeds_residual/);
    const key = randomUUID();
    await a.query('begin');
    await call(a, 'payment', { ...payment, amount: 30 }, key);
    const replay = call(b, 'payment', { ...payment, amount: 30 }, key);
    await waitForLock();
    await a.query('commit');
    assert.deepEqual(await replay, { saved: true });
    assert.equal(Number(await scalar(a, 'select count(*) value from supplier_payments')), 2);
    assert.equal(Number(await scalar(a, 'select supplier_amount_paid value from bookings')), 100);
  } finally {
    await Promise.all([a.end(), b.end()]);
  }
});
