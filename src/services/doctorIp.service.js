const Doctor = require('../models/Doctor');
const DoctorPayout = require('../models/DoctorPayout');
const Payment = require('../models/Payment');
const Report = require('../models/Report');
const ApiError = require('../utils/ApiError');
const { toMinor, fromMinor } = require('../utils/money');
const { logAuditEvent } = require('./audit.service');

const dateFilter = (query = {}, field = 'paidAt') => {
  const filter = {};
  if (query.startDate || query.endDate) {
    filter[field] = {};
    if (query.startDate) filter[field].$gte = new Date(`${query.startDate}T00:00:00.000Z`);
    if (query.endDate) filter[field].$lte = new Date(`${query.endDate}T23:59:59.999Z`);
  }
  return filter;
};

const addAmounts = (rows, key) => fromMinor(rows.reduce((total, row) => total + toMinor(row[key] || 0), 0));

const buildSummary = (doctor, transactions, payouts) => {
  const eligibleCollections = addAmounts(transactions, 'ipEligibleAmount');
  const ipEarned = addAmounts(transactions, 'ipAmount');
  const ipPaid = addAmounts(payouts, 'amount');
  return {
    doctor: { id: doctor._id, doctorCode: doctor.doctorCode, name: doctor.name, currentReferralPercentage: doctor.referralPercentage },
    eligibleCollections,
    ipEarned,
    ipPaid,
    outstandingBalance: fromMinor(toMinor(ipEarned) - toMinor(ipPaid)),
    transactionCount: transactions.length,
    missingRateTransactionCount: transactions.filter((row) => row.ipStatus === 'rate_required').length,
  };
};

const getDoctorIpSummary = async (laboratoryId, query = {}) => {
  const doctorFilter = { laboratoryId };
  if (query.doctorId) doctorFilter._id = query.doctorId;
  const doctors = await Doctor.find(doctorFilter).sort({ name: 1 }).lean();
  const ids = doctors.map((doctor) => doctor._id);
  if (!ids.length) return { summaries: [], selfTransactions: [], missingRateTransactions: [] };

  const [transactions, payouts] = await Promise.all([
    Payment.find({ laboratoryId, doctorId: { $in: ids }, ...dateFilter(query) })
      .populate('reportId', 'reportNumber patientSnapshot doctorSnapshot')
      .sort({ paidAt: -1 }).lean(),
    DoctorPayout.find({ laboratoryId, doctorId: { $in: ids }, ...dateFilter(query) }).sort({ paidAt: -1 }).lean(),
  ]);
  const summaries = doctors.map((doctor) => buildSummary(
    doctor,
    transactions.filter((row) => String(row.doctorId) === String(doctor._id)),
    payouts.filter((row) => String(row.doctorId) === String(doctor._id)),
  ));
  const selfTransactions = await Payment.find({ laboratoryId, ipStatus: 'self', ...dateFilter(query) })
    .populate('reportId', 'reportNumber patientSnapshot').sort({ paidAt: -1 }).lean();
  return { summaries, selfTransactions, missingRateTransactions: transactions.filter((row) => row.ipStatus === 'rate_required') };
};

const getDoctorIpDetails = async (laboratoryId, doctorId, query = {}) => {
  const doctor = await Doctor.findOne({ _id: doctorId, laboratoryId }).lean();
  if (!doctor) throw ApiError.notFound('Doctor not found');
  const [transactions, payouts] = await Promise.all([
    Payment.find({ laboratoryId, doctorId, ...dateFilter(query) }).populate('reportId', 'reportNumber patientSnapshot').sort({ paidAt: -1 }).lean(),
    DoctorPayout.find({ laboratoryId, doctorId, ...dateFilter(query) }).sort({ paidAt: -1 }).lean(),
  ]);
  const bookingMap = new Map();
  for (const transaction of transactions) {
    const key = String(transaction.reportId?._id || transaction.reportId);
    const booking = bookingMap.get(key) || {
      reportId: transaction.reportId?._id || transaction.reportId,
      reportNumber: transaction.reportId?.reportNumber || 'Unknown report',
      patient: transaction.reportId?.patientSnapshot?.name || 'Patient unavailable',
      rateApplied: transaction.doctorRateSnapshot,
      rateStatus: transaction.ipStatus,
      eligibleCollections: 0,
      ipEarned: 0,
      transactions: [],
    };
    booking.eligibleCollections = fromMinor(toMinor(booking.eligibleCollections) + toMinor(transaction.ipEligibleAmount || 0));
    booking.ipEarned = fromMinor(toMinor(booking.ipEarned) + toMinor(transaction.ipAmount || 0));
    booking.transactions.push(transaction);
    bookingMap.set(key, booking);
  }
  return { ...buildSummary(doctor, transactions, payouts), bookings: [...bookingMap.values()], payouts, transactions };
};

const recordDoctorPayout = async (laboratoryId, doctorId, data, actor, req) => {
  const doctor = await Doctor.findOne({ _id: doctorId, laboratoryId });
  if (!doctor) throw ApiError.notFound('Doctor not found');
  const idempotencyKey = data.idempotencyKey || req?.headers['idempotency-key'];
  if (idempotencyKey) {
    const existing = await DoctorPayout.findOne({ laboratoryId, idempotencyKey });
    if (existing) return { payout: existing, idempotent: true };
  }
  const amount = fromMinor(toMinor(data.amount));
  if (amount <= 0) throw ApiError.badRequest('Payout amount must be greater than zero');
  const [earnedRows, existingPayouts] = await Promise.all([
    Payment.find({ laboratoryId, doctorId: doctor._id, ipStatus: 'eligible' }).select('ipAmount').lean(),
    DoctorPayout.find({ laboratoryId, doctorId: doctor._id }).select('amount').lean(),
  ]);
  const outstandingMinor = toMinor(addAmounts(earnedRows, 'ipAmount')) - toMinor(addAmounts(existingPayouts, 'amount'));
  if (toMinor(amount) > outstandingMinor) {
    throw ApiError.badRequest(`Payout exceeds the available doctor IP balance of ₹${fromMinor(Math.max(0, outstandingMinor)).toFixed(2)}`);
  }
  const payout = await DoctorPayout.create({
    laboratoryId, doctorId: doctor._id, amount, method: data.method, reference: data.reference || '', notes: data.notes || '',
    paidAt: data.paidAt ? new Date(data.paidAt) : new Date(), idempotencyKey: idempotencyKey || undefined, recordedBy: actor?._id || null,
  });
  await logAuditEvent({ laboratoryId, actorId: actor?._id, actorRole: actor?.role, entityType: 'DoctorPayout', entityId: payout._id,
    action: 'DOCTOR_IP_PAYOUT_RECORDED', afterJson: payout.toObject(), req });
  return { payout, idempotent: false };
};

// Used by the migration script to identify historic records without treating
// a doctor's current rate as if it were historical evidence.
const markHistoricReportsWithoutRates = async (laboratoryId = null) => {
  const filter = { doctorId: { $ne: null }, doctorRateSnapshotPresent: { $exists: false } };
  if (laboratoryId) filter.laboratoryId = laboratoryId;
  const reports = await Report.collection.find(filter).toArray();
  return reports.length;
};

module.exports = { getDoctorIpSummary, getDoctorIpDetails, recordDoctorPayout, markHistoricReportsWithoutRates };
