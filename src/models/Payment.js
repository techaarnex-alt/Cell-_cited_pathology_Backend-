const { randomUUID } = require('node:crypto');
const mongoose = require('mongoose');
const { PAYMENT_METHODS } = require('../constants/status');

const paymentSchema = new mongoose.Schema(
  {
    laboratoryId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Laboratory',
      required: [true, 'Laboratory reference is required'],
      index: true,
    },
    invoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Invoice',
      required: [true, 'Invoice reference is required'],
      index: true,
    },
    reportId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Report',
      required: [true, 'Report reference is required'],
      index: true,
    },
    amount: {
      type: Number,
      required: [true, 'Payment amount is required'],
      min: [0.01, 'Payment amount must be greater than zero'],
    },
    paidAt: {
      type: Date,
      default: Date.now,
    },
    method: {
      type: String,
      enum: Object.values(PAYMENT_METHODS),
      default: PAYMENT_METHODS.CASH,
    },
    reference: {
      type: String,
      trim: true,
      default: '',
    },
    receivedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    notes: {
      type: String,
      trim: true,
      default: '',
    },
    transactionType: { type: String, enum: ['payment', 'refund'], default: 'payment', index: true },
    // These are immutable snapshots used for doctor IP.  A negative eligible/IP
    // amount represents a refund adjustment.
    ipEligibleAmount: { type: Number, required: true, default: 0 },
    ipAmount: { type: Number, required: true, default: 0 },
    doctorId: { type: mongoose.Schema.Types.ObjectId, ref: 'Doctor', default: null, index: true },
    doctorRateSnapshot: { type: Number, default: null, min: 0, max: 100 },
    ipStatus: { type: String, enum: ['eligible', 'self', 'rate_required'], default: 'rate_required' },
    idempotencyKey: { type: String, trim: true, required: true, default: () => randomUUID() },
  },
  {
    timestamps: true,
  }
);

paymentSchema.index({ laboratoryId: 1, invoiceId: 1 });
paymentSchema.index({ laboratoryId: 1, paidAt: -1 });
paymentSchema.index({ laboratoryId: 1, doctorId: 1, paidAt: -1 });
paymentSchema.index({ laboratoryId: 1, idempotencyKey: 1 }, { unique: true, sparse: true });

const Payment = mongoose.model('Payment', paymentSchema);

module.exports = Payment;
