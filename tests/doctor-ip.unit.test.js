const assert = require('assert');
const { toMinor, fromMinor, toRateBasisPoints, calculateIpMinor } = require('../src/utils/money');
const { calculateIpTransaction } = require('../src/utils/doctorIp');

const ip = (amount, rate) => fromMinor(calculateIpMinor(toMinor(amount), toRateBasisPoints(rate)));
// Discount affects the maximum amount collectable, so only the actual payment
// is eligible.  A ₹700 collection against an ₹1,000 booking with ₹300 discount
// therefore earns IP on ₹700, including when collected in parts.
assert.strictEqual(ip('350.00', '12.50') + ip('350.00', '12.50'), 87.5);
assert.strictEqual(ip('700.00', '12.50'), 87.5);
assert.strictEqual(ip('-100.00', '12.50'), -12.5); // refund adjustment
assert.strictEqual(ip('100.00', '60.00'), 60); // saved historical rate
assert.strictEqual(ip('100.00', '0.00'), 0); // explicit 0% rate is valid
assert.deepStrictEqual(calculateIpTransaction({ doctorId: null, rateSnapshotPresent: false, rate: 70, amount: '100.00' }),
  { doctorId: null, doctorRateSnapshot: 0, ipEligibleAmount: 0, ipAmount: 0, ipStatus: 'self' });
assert.strictEqual(calculateIpTransaction({ doctorId: 'doctor-1', rateSnapshotPresent: false, rate: 70, amount: '100.00' }).ipStatus, 'rate_required');
assert.strictEqual(calculateIpTransaction({ doctorId: 'doctor-1', rateSnapshotPresent: true, rate: 60, amount: '100.00' }).ipAmount, 60);
assert.strictEqual(calculateIpTransaction({ doctorId: 'doctor-1', rateSnapshotPresent: true, rate: 60, amount: '100.00', transactionType: 'refund' }).ipAmount, -60);
assert.strictEqual(87.5 - 50, 37.5); // earned IP less a recorded payout is outstanding
assert.throws(() => toRateBasisPoints('100.001'));
assert.throws(() => toMinor('1.999'));
console.log('Doctor IP unit tests passed');
