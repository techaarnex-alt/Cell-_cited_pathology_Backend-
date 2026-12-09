const mongoose = require('mongoose');
const { PAYMENT_METHODS } = require('../constants/status');

const doctorPayoutSchema = new mongoose.Schema({
  laboratoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'Laboratory', required: true, index: true },
  doctorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Doctor', required: true, index: true },
  amount: { type: Number, required: true, min: 0.01 },
  paidAt: { type: Date, required: true, default: Date.now },
  method: { type: String, enum: Object.values(PAYMENT_METHODS), default: PAYMENT_METHODS.CASH },
  reference: { type: String, trim: true, default: '' },
  notes: { type: String, trim: true, default: '' },
  idempotencyKey: { type: String, trim: true, default: undefined },
  recordedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

doctorPayoutSchema.index({ laboratoryId: 1, doctorId: 1, paidAt: -1 });
doctorPayoutSchema.index({ laboratoryId: 1, idempotencyKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('DoctorPayout', doctorPayoutSchema);
