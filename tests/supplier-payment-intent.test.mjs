import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

test('uncertain saves keep an opaque receipt key after reload even when the form or selection changes', async () => {
  const source = ts.transpileModule(readFileSync('lib/supplier-payment-intent.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const values = new Map();
  const sessionStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key),
  };
  function loadPage() {
    const exports = {};
    vm.runInNewContext(source, {
      exports, crypto, TextEncoder, Event,
      window: Object.assign(new EventTarget(), { sessionStorage }),
    });
    return exports;
  }
  const original = loadPage();
  for (const [scope, field] of [
    ['booking-create', 'booking_reference'],
    ['booking-update:21', 'booking_reference'],
    ['supplier-payment:5', 'amount'],
    ['supplier-payment-bulk:5', 'selected_payments'],
  ]) {
    const form = new FormData();
    form.set(field, 'original');
    await original.beginSupplierPaymentIntent(form, scope);
    const id = form.get('supplier_operation_id');
    assert.ok(id);
    const {
      beginSupplierPaymentIntent, clearSupplierPaymentIntent,
      pendingSupplierPaymentIntent, supplierPaymentIntentChanged,
    } = loadPage();
    const pending = pendingSupplierPaymentIntent(scope);
    assert.equal(pending.split(':')[0], id);
    assert.ok(!pending.includes('original'));
    assert.equal(pendingSupplierPaymentIntent(scope + ':other'), null);
    const modified = new FormData();
    modified.set(field, 'changed');
    await assert.rejects(beginSupplierPaymentIntent(modified, scope), { message: supplierPaymentIntentChanged });
    assert.equal(modified.has('supplier_operation_id'), false);
    const completeRetry = await beginSupplierPaymentIntent(form, scope);
    assert.equal(form.get('supplier_operation_id'), id);
    completeRetry(true);
    assert.equal(pendingSupplierPaymentIntent(scope), pending);
    clearSupplierPaymentIntent(scope, pending);
    assert.equal(pendingSupplierPaymentIntent(scope), null);
  }
});
