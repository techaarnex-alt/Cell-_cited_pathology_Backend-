const { toMinor, fromMinor, toRateBasisPoints, calculateIpMinor } = require('./money');

const calculateIpTransaction = ({ doctorId, rateSnapshotPresent, rate, amount, transactionType = 'payment' }) => {
  const amountMinor = toMinor(amount);
  if (amountMinor <= 0) throw new Error('Transaction amount must be greater than zero');
  const signedMinor = transactionType === 'refund' ? -amountMinor : amountMinor;
  if (!doctorId) return { doctorId: null, doctorRateSnapshot: 0, ipEligibleAmount: 0, ipAmount: 0, ipStatus: 'self' };
  if (!rateSnapshotPresent || rate == null) return { doctorId, doctorRateSnapshot: null, ipEligibleAmount: fromMinor(signedMinor), ipAmount: 0, ipStatus: 'rate_required' };
  const rateBasisPoints = toRateBasisPoints(rate);
  return { doctorId, doctorRateSnapshot: Number(rate), ipEligibleAmount: fromMinor(signedMinor),
    ipAmount: fromMinor(calculateIpMinor(signedMinor, rateBasisPoints)), ipStatus: 'eligible' };
};

module.exports = { calculateIpTransaction };
