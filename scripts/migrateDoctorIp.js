/*
 * One-time, idempotent migration for the doctor IP ledger.
 * It only trusts a rate that already existed in report.doctorSnapshot. It
 * never consults the doctor's current percentage for historical activity.
 */
const { connectDB, disconnectDB } = require('../src/config/db');
const Report = require('../src/models/Report');
const Payment = require('../src/models/Payment');
const { toMinor, fromMinor, toRateBasisPoints, calculateIpMinor } = require('../src/utils/money');

const own = (value, key) => Object.prototype.hasOwnProperty.call(value || {}, key);

const snapshotFor = (report, payment) => {
  const amountMinor = toMinor(payment.amount);
  const type = payment.transactionType === 'refund' ? 'refund' : 'payment';
  const signed = type === 'refund' ? -amountMinor : amountMinor;
  if (!report?.doctorId) return { transactionType: type, doctorId: null, doctorRateSnapshot: 0, ipEligibleAmount: 0, ipAmount: 0, ipStatus: 'self' };
  const hasRate = report.doctorRateSnapshotPresent === true || own(report.doctorSnapshot, 'referralPercentage');
  const rawRate = report.doctorSnapshot?.referralPercentage;
  if (!hasRate || rawRate == null || Number(rawRate) < 0 || Number(rawRate) > 100) {
    return { transactionType: type, doctorId: report.doctorId, doctorRateSnapshot: null, ipEligibleAmount: fromMinor(signed), ipAmount: 0, ipStatus: 'rate_required' };
  }
  const rate = Number(rawRate);
  return { transactionType: type, doctorId: report.doctorId, doctorRateSnapshot: rate, ipEligibleAmount: fromMinor(signed),
    ipAmount: fromMinor(calculateIpMinor(signed, toRateBasisPoints(rate))), ipStatus: 'eligible' };
};

const run = async () => {
  await connectDB();
  const reports = await Report.collection.find({}).toArray();
  const byId = new Map(reports.map((report) => [String(report._id), report]));
  const reportUpdates = reports.filter((report) => !own(report, 'doctorRateSnapshotPresent')).map((report) => ({
    updateOne: { filter: { _id: report._id }, update: { $set: { doctorRateSnapshotPresent: report.doctorId ? own(report.doctorSnapshot, 'referralPercentage') : false } } },
  }));
  if (reportUpdates.length) await Report.collection.bulkWrite(reportUpdates, { ordered: false });
  const payments = await Payment.collection.find({ ipStatus: { $exists: false } }).toArray();
  const paymentUpdates = payments.map((payment) => ({ updateOne: { filter: { _id: payment._id }, update: { $set: snapshotFor(byId.get(String(payment.reportId)), payment) } } }));
  if (paymentUpdates.length) await Payment.collection.bulkWrite(paymentUpdates, { ordered: false });
  console.log(`Doctor IP migration complete: ${reportUpdates.length} report snapshots marked, ${paymentUpdates.length} payment ledger rows backfilled.`);
  await disconnectDB();
};

run().catch(async (error) => { console.error(error); await disconnectDB(); process.exitCode = 1; });
