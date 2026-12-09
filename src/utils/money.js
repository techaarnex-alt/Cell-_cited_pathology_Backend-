// Monetary values are kept as integer paise while calculating so JavaScript
// floating point values never accumulate into billing or doctor-IP totals.
const toMinor = (value) => {
  const input = String(value ?? '').trim();
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(input)) {
    throw new Error('Amount must have no more than two decimal places');
  }
  const negative = input.startsWith('-');
  const [whole, fraction = ''] = (negative ? input.slice(1) : input).split('.');
  const minor = (Number(whole) * 100) + Number((fraction + '00').slice(0, 2));
  return negative ? -minor : minor;
};

const fromMinor = (minor) => Number((Number(minor) / 100).toFixed(2));

// Percentage is represented in hundredths of a percent: 12.50% => 1250.
const toRateBasisPoints = (value) => {
  const input = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(input)) {
    throw new Error('IP percentage must have no more than two decimal places');
  }
  const [whole, fraction = ''] = input.split('.');
  const basisPoints = (Number(whole) * 100) + Number((fraction + '00').slice(0, 2));
  if (basisPoints < 0 || basisPoints > 10000) throw new Error('IP percentage must be between 0 and 100');
  return basisPoints;
};

const calculateIpMinor = (eligibleMinor, rateBasisPoints) =>
  Math.round((Number(eligibleMinor) * Number(rateBasisPoints)) / 10000);

module.exports = { toMinor, fromMinor, toRateBasisPoints, calculateIpMinor };
