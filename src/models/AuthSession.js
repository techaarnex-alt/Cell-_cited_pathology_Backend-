const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
  familyId: { type: String, required: true },
  refreshHash: { type: String, required: true, select: false },
  securityVersion: Number,
  role: String,
  laboratoryId: mongoose.Schema.Types.ObjectId,
  lastActivity: { type: Date, required: true },
  expiresAt: { type: Date, required: true },
  revokedAt: { type: Date, default: null },
  reason: String,
}, { timestamps: true });
schema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
schema.index({ userId: 1, revokedAt: 1 });
module.exports = mongoose.model('AuthSession', schema);
