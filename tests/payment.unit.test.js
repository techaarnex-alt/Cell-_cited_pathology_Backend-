const test = require('node:test');
const assert = require('node:assert/strict');
const { Types } = require('mongoose');
const Payment = require('../src/models/Payment');
const Invoice = require('../src/models/Invoice');
const billing = require('../src/services/billing.service');

const laboratoryId = new Types.ObjectId();
const invoiceId = new Types.ObjectId();
const reportId = new Types.ObjectId();
const fields = { laboratoryId, invoiceId, reportId, amount: 120, method: 'Cash' };

test('separate payments and refunds without client keys use distinct indexed values', async () => {
  const rows = ['payment', 'payment', 'refund'].map(transactionType =>
    new Payment({ ...fields, transactionType, idempotencyKey: undefined }));
  await Promise.all(rows.map(row => row.validate()));
  assert.ok(rows.every(row => row.idempotencyKey));
  assert.equal(new Set(rows.map(row => row.idempotencyKey)).size, 3);
});

test('retries return current invoice and incompatible reuse is rejected', async t => {
  const payment = new Payment({ ...fields, idempotencyKey: 'unique-attempt-1' });
  const request = { amount: fields.amount, idempotencyKey: payment.idempotencyKey };
  t.mock.method(Payment, 'findOne', async filter => {
    assert.deepEqual(filter, { laboratoryId, idempotencyKey: payment.idempotencyKey });
    return payment;
  });
  t.mock.method(Invoice, 'findOne', async () => ({ paid: 120, balance: 80 }));
  const result = await billing.recordPayment(laboratoryId, invoiceId, request);
  assert.equal(result.idempotent, true);
  assert.equal(result.invoice.balance, 80);
  await assert.rejects(billing.recordPayment(laboratoryId, new Types.ObjectId(), request), { statusCode: 409 });
  await assert.rejects(billing.recordPayment(laboratoryId, invoiceId, { ...request, amount: 130 }), { statusCode: 409 });
  await assert.rejects(billing.recordRefund(laboratoryId, invoiceId, request), { statusCode: 409 });
});
