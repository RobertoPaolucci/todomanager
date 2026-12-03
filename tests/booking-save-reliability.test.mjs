import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { isRedirectError } from 'next/dist/client/components/redirect-error.js';
import { getRedirectError } from 'next/dist/client/components/redirect.js';
import { pricingHarness, nodes, textContent } from './helpers/booking-pricing-harness.mjs';

const correlationId = 'c769542b-39a1-44d8-9e45-735df251bf73';
const privateDetail = 'PRIVATE_NAME private@example.test +393331234567 PRIVATE_NOTES secret-cookie secret-token';
const dbError = code => ({ data: null, error: { code, message: privateDetail, details: privateDetail, hint: privateDetail } });
const bookingWrite = query => query.table === 'bookings' && query.operation !== 'select';
const input = (tree, name) => nodes(tree).find(node => node.props?.name === name);
const saveButtons = tree => nodes(tree).filter(node => node.type === 'button' && node.props.type === 'submit');

for (const create of [true, false]) {
  const operation = create ? 'create' : 'update';
  test(`${operation}: confirmed write, existing economics and Next redirect are preserved`, async () => {
    const h = pricingHarness();
    const result = await h.save({ save_correlation_id: correlationId }, create);
    assert.equal(result.saved, true);
    assert.equal(h.writes.filter(bookingWrite).length, 1);
    assert.deepEqual(h.logs.map(log => log.stage), [
      'start', 'authentication', 'validation', 'database_write', 'write_confirmed', 'post_write', 'revalidation', 'redirect',
    ]);
    assert.ok(h.logs.every(log => log.correlationId === correlationId && log.operation === operation));
    assert.equal(h.logs.at(-1).outcome, 'saved');
    assert.equal(h.tables.supplier_payments.length, 1);
  });

  test(`${operation}: validation fails before any write`, async () => {
    const h = pricingHarness();
    const result = await h.save({ booking_date: '' }, create);
    assert.equal(result.code, 'VALIDATION');
    assert.equal(result.outcome, 'not_saved');
    assert.equal(h.writes.length, 0);
  });

  for (const throws of [false, true]) {
    test(`${operation}: unavailable read ${throws ? 'throws' : 'returns error'} before booking write`, async () => {
      const h = pricingHarness({ queryFault(query) {
        if (query.table === 'experiences') {
          if (throws) throw Error(privateDetail);
          return dbError('');
        }
      } });
      const result = await h.save({}, create);
      assert.equal(result.code, 'SERVICE_UNAVAILABLE');
      assert.equal(result.outcome, 'not_saved');
      assert.equal(h.writes.length, 0);
      assert.ok(!JSON.stringify([result, h.logs]).includes(privateDetail));
    });
  }

  for (const code of ['23502', '23503', '23505', '23514', '22007', '42501']) {
    test(`${operation}: database rejection ${code} confirms failure`, async () => {
      const h = pricingHarness({ queryFault: query => bookingWrite(query) && query.phase === 'before' ? dbError(code) : null });
      const result = await h.save({}, create);
      assert.equal(result.code, 'SAVE_FAILED');
      assert.equal(result.outcome, 'not_saved');
      assert.equal(h.writes.length, 0);
      assert.ok(!JSON.stringify([result, h.logs]).includes(privateDetail));
    });
  }

  for (const phase of ['before', 'after']) {
    for (const throws of [false, true]) {
      test(`${operation}: transport ${throws ? 'exception' : 'empty error code'} ${phase} write remains uncertain without retry`, async () => {
        let attempts = 0;
        const h = pricingHarness({ queryFault(query) {
          if (bookingWrite(query) && query.phase === 'before') attempts++;
          if (bookingWrite(query) && query.phase === phase) {
            if (throws) throw Error(privateDetail);
            return dbError('');
          }
        } });
        const result = await h.save({ booking_reference: '' }, create);
        assert.equal(result.code, 'SAVE_UNCERTAIN');
        assert.equal(result.outcome, 'uncertain');
        assert.equal(attempts, 1);
        assert.equal(h.writes.filter(bookingWrite).length, phase === 'after' ? 1 : 0);
        assert.equal(h.redirects.length, 0);
        assert.equal(h.logs.at(-1).event, 'booking_save.uncertain');
        assert.ok(!JSON.stringify([result, h.logs]).includes(privateDetail));
      });
    }
  }

  for (const throws of [false, true]) {
    test(`${operation}: payment failure ${throws ? 'throws' : 'returns error'} rolls back the booking`, async () => {
      const h = pricingHarness({ queryFault(query) {
        if (query.table === 'supplier_payments') {
          if (throws) throw Error(privateDetail);
          return dbError('23514');
        }
      } });
      const result = await h.save({ supplier_payment_status: 'paid', supplier_amount_paid: 950 }, create);
      assert.equal(result.code, throws ? 'SAVE_UNCERTAIN' : 'SAVE_FAILED');
      assert.equal(result.outcome, throws ? 'uncertain' : 'not_saved');
      assert.equal(result.bookingId, undefined);
      assert.equal(h.writes.filter(bookingWrite).length, 0);
      assert.equal(h.redirects.length, 0);
      assert.ok(!h.logs.some(log => log.stage === 'write_confirmed'));
      assert.ok(!JSON.stringify([result, h.logs]).includes(privateDetail));
    });
  }

  test(`${operation}: revalidation failure cannot masquerade as an unsuccessful write`, async () => {
    const h = pricingHarness({ revalidateFault() { throw Error(privateDetail); } });
    const result = await h.save({}, create);
    assert.equal(result.code, 'SAVED_WITH_WARNING');
    assert.equal(result.outcome, 'saved');
    assert.equal(h.writes.filter(bookingWrite).length, 1);
    assert.equal(h.logs.at(-1).stage, 'revalidation');
    assert.equal(h.redirects.length, 0);
  });

  for (const [code, authGetUser] of [
    ['AUTH_REQUIRED', async () => ({ error: { status: 401 } })],
    ['FORBIDDEN', async () => ({ error: { status: 403 } })],
    ['AUTH_UNAVAILABLE', async () => { throw Error(privateDetail); }],
  ]) {
    test(`${operation}: Phase 1 guard returns ${code} with correlation and no DB effects`, async () => {
      let reads = 0;
      const h = pricingHarness({ authGetUser, queryFault() { reads++; } });
      const result = await h.save({ save_correlation_id: correlationId }, create);
      assert.equal(result.code, code);
      assert.equal(result.correlationId, correlationId);
      assert.equal(result.outcome, 'not_saved');
      assert.equal(reads, 0);
      assert.equal(h.writes.length, 0);
      assert.equal(h.logs.at(-1).stage, 'authentication');
    });
  }
}

test('create: only confirmed unique conflicts retain the existing bounded reference allocation retry', async () => {
  let attempts = 0;
  const h = pricingHarness({ queryFault(query) {
    if (bookingWrite(query) && query.phase === 'before' && ++attempts < 3) return dbError('23505');
  } });
  assert.equal((await h.save({ booking_reference: '' }, true)).saved, true);
  assert.equal(attempts, 3);
  assert.equal(h.writes.filter(bookingWrite).length, 1);
});

test('create: an error message mentioning duplicate is not evidence that a retry is safe', async () => {
  let attempts = 0;
  const h = pricingHarness({ queryFault(query) {
    if (bookingWrite(query)) { attempts++; return { data: null, error: { code: '', message: 'duplicate unique_booking_ref' } }; }
  } });
  assert.equal((await h.save({ booking_reference: '' }, true)).code, 'SAVE_UNCERTAIN');
  assert.equal(attempts, 1);
});

test('create: missing response data after a committed insert is uncertain', async () => {
  const h = pricingHarness({ queryFault: query => bookingWrite(query) && query.phase === 'after' ? { data: null, error: null } : null });
  assert.equal((await h.save({}, true)).code, 'SAVE_UNCERTAIN');
  assert.equal(h.writes.filter(bookingWrite).length, 1);
});

test('update: zero matched rows is a confirmed concurrency conflict', async () => {
  const h = pricingHarness();
  h.beforeUpdate(() => { h.booking.agreed_unit_price = 12; });
  const result = await h.save();
  assert.equal(result.code, 'SAVE_FAILED');
  assert.equal(result.outcome, 'not_saved');
  assert.equal(h.redirects.length, 0);
});

test('update: missing response data after a committed update stays uncertain', async () => {
  const h = pricingHarness({ queryFault: query => bookingWrite(query) && query.phase === 'after' ? { data: null, error: null } : null });
  assert.equal((await h.save()).code, 'SAVE_UNCERTAIN');
  assert.equal(h.writes.filter(bookingWrite).length, 1);
});

test('save and new uses a new form identity only after a confirmed successful creation', async () => {
  const h = pricingHarness();
  const page = h.load('app/prenotazioni/nuova/page.tsx').default;
  const initial = await page({ searchParams: Promise.resolve({}) });
  await h.save({ intent: 'save_and_new' }, true);
  const id = h.tables.bookings.at(-1).id;
  const saved = await page({ searchParams: Promise.resolve({ saved: '1', bookingId: String(id) }) });
  const formNode = tree => nodes(tree).find(node => node.props?.returnTo === '/prenotazioni/nuova');
  assert.equal(formNode(initial).key, 'new');
  assert.equal(formNode(saved).key, id);
  assert.equal(formNode(saved).props.initialData, undefined);
});

test('a repeated booking form recovers the committed result before attempting another write', async () => {
  const h = pricingHarness();
  const fields = { supplier_operation_id: correlationId, supplier_amount_paid: 100, booking_reference: '' };
  assert.equal((await h.save(fields, true)).saved, true);
  assert.equal((await h.save(fields, true)).saved, true);
  assert.equal(h.tables.bookings.length, 2);
  assert.equal(h.tables.supplier_payments.length, 2);
  assert.equal((await h.save({ ...fields, supplier_amount_paid: 101 }, true)).code, 'SAVE_FAILED');
});

test('a failed receipt lookup after a commit keeps the result uncertain for the same key', async () => {
  let outage = false;
  const h = pricingHarness({ queryFault(query) {
    if (outage && query.table === 'supplier_payment_operations') return dbError('503');
  } });
  const fields = { supplier_operation_id: correlationId, supplier_amount_paid: 100 };
  assert.equal((await h.save(fields, true)).saved, true);
  outage = true;
  assert.equal((await h.save(fields, true)).code, 'SAVE_UNCERTAIN');
  assert.equal(h.tables.bookings.length, 2);
  outage = false;
  assert.equal((await h.save(fields, true)).saved, true);
  assert.equal(h.tables.supplier_payments.length, 2);
});

test('supplier change stops and rolls back if the reversal fails', async () => {
  let payments = 0;
  const h = pricingHarness({ queryFault(query) {
    if (query.table === 'supplier_payments' && query.phase === 'before' && ++payments === 1) return dbError('23514');
  } });
  h.experience.supplier_id = 4;
  const result = await h.save({ supplier_amount_paid: 123 });
  assert.equal(result.code, 'SAVE_FAILED');
  assert.equal(payments, 1);
  assert.equal(h.booking.supplier_id, 3);
  assert.equal(h.tables.supplier_payments.length, 1);
});

const paymentMovements = h => h.writes.filter(write => write.table === 'supplier_payments')
  .map(({ payload: { business_unit_id, supplier_id, amount } }) => [business_unit_id, supplier_id, amount]);

for (const unit of [1, 2]) {
  test(`BU ${unit}: creation uses the saved booking scope and ignores submitted scope IDs`, async () => {
    const h = pricingHarness();
    h.experience.business_unit_id = unit;
    const result = await h.save({
      business_unit_id: 3 - unit, supplier_id: 99, supplier_amount_paid: 80,
    }, true);
    assert.equal(result.saved, true);
    assert.deepEqual(paymentMovements(h), [[unit, 3, 80]]);
  });

  test(`BU ${unit}: changing or repeating a paid amount records only the existing delta`, async () => {
    const h = pricingHarness();
    h.booking.business_unit_id = h.experience.business_unit_id = unit;
    assert.equal((await h.save({ supplier_amount_paid: 150 })).saved, true);
    assert.equal((await h.save({ supplier_amount_paid: 150 })).saved, true);
    assert.equal((await h.save({ supplier_amount_paid: 90 })).saved, true);
    assert.deepEqual(paymentMovements(h), [[unit, 3, 27], [unit, 3, -60]]);
  });

  test(`BU ${unit}: supplier change reverses and rebooks within the same unit`, async () => {
    const h = pricingHarness();
    h.booking.business_unit_id = h.experience.business_unit_id = unit;
    h.experience.supplier_id = 4;
    assert.equal((await h.save({ supplier_amount_paid: 100 })).saved, true);
    assert.deepEqual(paymentMovements(h), [[unit, 3, -123], [unit, 4, 100]]);
  });
}

test('changing supplier and business unit uses the original scope for the reversal', async () => {
  const h = pricingHarness();
  h.experience.business_unit_id = 2;
  h.experience.supplier_id = 4;
  assert.equal((await h.save({ supplier_amount_paid: 100 })).saved, true);
  assert.deepEqual(paymentMovements(h), [[1, 3, -123], [2, 4, 100]]);
});

test('creation with a missing experience unit is rejected before recording a movement', async () => {
  const h = pricingHarness();
  h.experience.business_unit_id = null;
  const result = await h.save({ supplier_amount_paid: 80 }, true);
  assert.equal(result.code, 'VALIDATION');
  assert.deepEqual(h.writes, []);
});

test('creation with a missing supplier rejects a paid booking', async () => {
  const h = pricingHarness();
  h.experience.supplier_id = null;
  const result = await h.save({ supplier_amount_paid: 80 }, true);
  assert.equal(result.code, 'SAVE_FAILED');
  assert.deepEqual(paymentMovements(h), []);
});

for (const field of ['business_unit_id', 'supplier_id']) {
  test(`supplier change with missing previous ${field} emits neither movement`, async () => {
    const h = pricingHarness();
    h.booking[field] = null;
    h.experience.supplier_id = 4;
    const result = await h.save({ supplier_amount_paid: 100 });
    assert.equal(result.code, 'SAVE_FAILED');
    assert.deepEqual(paymentMovements(h), []);
  });

  for (const create of [false, true]) {
    test(`${create ? 'create' : 'update'}: inconsistent confirmed ${field} emits no movement`, async () => {
      const h = pricingHarness({ queryFault(query) {
        if (bookingWrite(query) && query.phase === 'after') {
          const row = { id: create ? 2011 : 2010, business_unit_id: 1, supplier_id: 3, [field]: 99 };
          return { data: create ? row : [row], error: null };
        }
      } });
      const result = await h.save({ supplier_amount_paid: 100 }, create);
      assert.equal(result.code, 'SAVE_FAILED');
      assert.deepEqual(paymentMovements(h), []);
    });
  }
}

test('a concurrent change to the original payment scope rejects the stale write', async () => {
  const h = pricingHarness();
  h.beforeUpdate(() => { h.booking.business_unit_id = 2; });
  const result = await h.save({ supplier_amount_paid: 100 });
  assert.equal(result.code, 'SAVE_FAILED');
  assert.equal(h.booking.supplier_amount_paid, 123);
  assert.deepEqual(paymentMovements(h), []);
});

test('same supplier in another business unit never absorbs a previously paid balance as a delta', async () => {
  const h = pricingHarness();
  h.experience.business_unit_id = 2;
  const result = await h.save({ supplier_amount_paid: 100 });
  assert.equal(result.code, 'SAVE_FAILED');
  assert.deepEqual(paymentMovements(h), []);
});

test('returnTo accepts only exact supported internal destinations and keeps filter queries', async () => {
  const h = pricingHarness();
  const { safeBookingReturnTo } = h.load('lib/booking-save-result.ts');
  const allowed = ['/prenotazioni', '/prenotazioni/nuova', '/prenotazioni?date=2026-12-01',
    '/import/google-calendar?date=2026-12-01&excludeHorseback=1', '/pagamenti/3?q=test%20query'];
  for (const path of allowed) assert.equal(safeBookingReturnTo(path), path);
  for (const path of ['https://evil.test', '//evil.test', '/\\evil.test', 'javascript:alert(1)',
    '/import/google-calendar-evil', '/import/google-calendar/../../api/test', '/api/test', '/login',
    '/prenotazioni#fragment', '/prenotazioni%2f..', '/%70renotazioni', '/pagamenti/0',
    '/prenotazioni?x=%0d%0aLocation:evil', '/prenotazioni?x=%zz', '/prenotazioni\n', null]) {
    assert.equal(safeBookingReturnTo(path), '/prenotazioni', String(path));
  }
  await h.save({ returnTo: '//evil.test' });
  assert.equal(h.redirects.at(-1), '/prenotazioni');
  await h.save({ returnTo: allowed[3] });
  assert.equal(h.redirects.at(-1), allowed[3]);
});

test('save and new and create redirect retain existing Next.js destinations', async () => {
  const h = pricingHarness();
  const action = h.load('app/prenotazioni/actions.ts').createBooking;
  await assert.rejects(action(h.form({ intent: 'save_and_new' })), error => isRedirectError(error));
  assert.match(h.redirects.at(-1), /^\/prenotazioni\/nuova\?saved=1&bookingId=\d+$/);
  await h.save({ returnTo: '//evil.test' }, true);
  assert.match(h.redirects.at(-1), /^\/prenotazioni\/\d+\/modifica\?returnTo=%2Fprenotazioni&justCreated=true$/);
});

test('diagnostics have an exact technical allowlist and never serialize malicious IDs or sensitive errors', async () => {
  const h = pricingHarness({ queryFault: query => bookingWrite(query) ? dbError('23514') : null });
  const result = await h.save({ save_correlation_id: privateDetail, customer_name: privateDetail,
    customer_phone: privateDetail, customer_email: privateDetail, notes: privateDetail }, true);
  assert.match(result.correlationId, /^[0-9a-f-]{36}$/);
  for (const log of h.logs) {
    assert.ok(Object.keys(log).every(key => ['event', 'operation', 'correlationId', 'stage', 'outcome', 'code'].includes(key)));
    assert.equal(log.correlationId, result.correlationId);
  }
  assert.ok(!JSON.stringify(h.logs).includes(privateDetail));
  assert.ok(!JSON.stringify(result).includes(privateDetail));
});

test('each invocation has independent diagnostics even when saves run concurrently', async () => {
  const h = pricingHarness();
  await Promise.all([h.save({}, true), h.save({}, true)]);
  const ids = h.logs.filter(log => log.stage === 'start').map(log => log.correlationId);
  assert.equal(new Set(ids).size, 2);
  for (const id of ids) assert.equal(h.logs.filter(log => log.correlationId === id).at(-1).stage, 'redirect');
});

// Component handlers and hook state run offline. FormData models the DOM fields;
// browser reset, layout, native validation and real router navigation need browser QA.
function submit(h, tree, data, intent = 'save') {
  let prevented = false;
  assert.equal(tree.props.action, undefined, 'React action auto-reset must not be registered');
  tree.props.onSubmit({ preventDefault() { prevented = true; }, currentTarget: data,
    nativeEvent: { submitter: intent === null ? null : new h.TestButton(intent) } });
  assert.equal(prevented, true);
}

for (const create of [true, false]) {
  test(`form ${create ? 'create' : 'update'}: double-click, keyboard and mixed buttons invoke exactly once`, async () => {
    let finish, calls = 0, submitted;
    const action = data => { calls++; submitted = data; return new Promise(resolve => { finish = resolve; }); };
    const h = pricingHarness({ actionOverride: { createBooking: action, updateBooking: action } });
    const props = { isEditing: !create };
    const tree = h.renderForm(props);
    const data = h.form({ customer_phone: '123', customer_email: 'fixture@example.test' });
    submit(h, tree, data, 'save_and_new');
    submit(h, tree, data, 'save');
    submit(h, tree, data, null);
    await setImmediate();
    assert.equal(calls, 1);
    assert.equal(submitted.get('intent'), 'save_and_new');
    assert.match(submitted.get('save_correlation_id'), /^[0-9a-f-]{36}$/);
    const pending = h.renderForm(props);
    assert.ok(saveButtons(pending).every(node => node.props.disabled));
    assert.equal(nodes(pending).find(node => node.type === 'fieldset').props.disabled, true);
    assert.match(textContent(pending), /Salvataggio in corso/);
    finish({ code: 'VALIDATION', outcome: 'not_saved', error: 'Dati non validi', correlationId });
    await Promise.all(h.transitions);
    assert.ok(saveButtons(h.renderForm(props)).every(node => !node.props.disabled));
  });
}

for (const code of ['VALIDATION', 'AUTH_REQUIRED', 'FORBIDDEN', 'AUTH_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'SAVE_FAILED']) {
  test(`form ${code}: all submitted fields survive and safe retry is enabled`, async () => {
    const action = async () => ({ code, outcome: 'not_saved', error: 'Errore verificato', correlationId });
    const h = pricingHarness({ actionOverride: { createBooking: action, updateBooking: action } });
    let tree = h.renderForm();
    input(tree, 'booking_reference').props.onChange({ target: { value: 'CUSTOM-REF' } });
    input(tree, 'adults').props.onChange({ target: { value: '3' } });
    input(tree, 'agreed_unit_price').props.onChange({ target: { value: '38' } });
    tree = h.renderForm();
    const data = h.form({ booking_reference: 'CUSTOM-REF', adults: 3, agreed_unit_price: 38,
      customer_name: 'Edited Name', customer_phone: '+39123', customer_email: 'edited@example.test',
      booking_created_at: '2026-11-01', booking_date: '2026-12-01', booking_time: '10:30', notes: 'Edited\nnotes',
      infants: 2, non_paying_adults: 3, new_your_unit_price: 11, new_public_unit_price: 13 });
    const before = [...data];
    submit(h, tree, data);
    await Promise.all(h.transitions);
    tree = h.renderForm();
    assert.deepEqual([...data], before);
    assert.equal(input(tree, 'booking_reference').props.value, 'CUSTOM-REF');
    assert.equal(input(tree, 'adults').props.value, 3);
    assert.equal(input(tree, 'agreed_unit_price').props.value, '38');
    assert.ok(saveButtons(tree).every(node => !node.props.disabled));
    assert.match(textContent(tree), /Errore verificato/);
    if (code === 'AUTH_REQUIRED') {
      const link = nodes(tree).find(node => node.props?.href === '/login');
      assert.equal(link.props.target, '_blank');
    }
  });
}

test('form: client-side validation retains data without starting an action', async () => {
  const h = pricingHarness();
  const data = h.form({ customer_name: '', notes: 'Unsaved note' });
  submit(h, h.renderForm(), data);
  assert.equal(h.transitions.length, 0);
  assert.equal(data.get('notes'), 'Unsaved note');
  assert.match(textContent(h.renderForm()), /Devi inserire il nome cliente/);
});

for (const response of ['rejected', 'missing', 'uncertain', 'saved']) {
  test(`form ${response}: preserves data and prevents unverified resubmission`, async () => {
    let calls = 0;
    const action = async () => {
      calls++;
      if (response === 'rejected') throw Error(privateDetail);
      if (response === 'missing') return undefined;
      return { code: response === 'saved' ? 'SAVED_WITH_WARNING' : 'SAVE_UNCERTAIN',
        outcome: response === 'saved' ? 'saved' : 'uncertain', error: 'Verifica prima di ripetere', correlationId, bookingId: 2010 };
    };
    const h = pricingHarness({ actionOverride: { createBooking: action, updateBooking: action } });
    const data = h.form({ notes: 'Retain me' });
    submit(h, h.renderForm(), data);
    await Promise.all(h.transitions);
    let tree = h.renderForm();
    assert.equal(data.get('notes'), 'Retain me');
    assert.ok(saveButtons(tree).every(node => node.props.disabled));
    assert.equal(tree.props['aria-busy'], false);
    submit(h, tree, data);
    assert.equal(calls, 1);
    assert.ok(!textContent(tree).includes(privateDetail));
    const verify = nodes(tree).find(node => node.type === 'input' && node.props.type === 'checkbox');
    if (response === 'saved') assert.equal(verify, undefined);
    else {
      verify.props.onChange({ target: { checked: true } });
      tree = h.renderForm();
      assert.ok(saveButtons(tree).every(node => !node.props.disabled));
      submit(h, tree, data);
      await Promise.all(h.transitions);
      assert.equal(calls, 2);
    }
  });
}

test('form: response lost after successful real action does not trigger a second database write', async () => {
  let h;
  const action = async data => {
    try { await h.load('app/prenotazioni/actions.ts').createBooking(data); }
    catch (error) { if (!isRedirectError(error)) throw error; }
    throw Error('Simulated lost response');
  };
  h = pricingHarness({ actionOverride: { createBooking: action } });
  const props = { isEditing: false };
  const data = h.form();
  submit(h, h.renderForm(props), data);
  await Promise.all(h.transitions);
  assert.equal(h.writes.filter(bookingWrite).length, 1);
  assert.match(textContent(h.renderForm(props)), /potrebbe essere già stata salvata/);
  submit(h, h.renderForm(props), data);
  assert.equal(h.writes.filter(bookingWrite).length, 1);
});

test('form: actual Next.js redirect sentinel is rethrown, without error UI or premature unlock', async () => {
  const redirectError = getRedirectError('/prenotazioni', 'push', 303);
  const h = pricingHarness({ actionOverride: { updateBooking: async () => { throw redirectError; } } });
  submit(h, h.renderForm(), h.form());
  assert.equal((await Promise.all(h.transitions))[0], redirectError);
  const tree = h.renderForm();
  assert.ok(saveButtons(tree).every(node => node.props.disabled));
  assert.ok(!nodes(tree).some(node => node.props?.role === 'alert'));
});

test('form: view-only blocks keyboard submission and return links are normalized', () => {
  const h = pricingHarness();
  const tree = h.renderForm({ viewOnly: true, returnTo: 'https://evil.test' });
  submit(h, tree, h.form());
  assert.equal(h.transitions.length, 0);
  assert.equal(input(tree, 'returnTo').props.value, '/prenotazioni');
});
