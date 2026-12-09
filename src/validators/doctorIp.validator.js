const Joi = require('joi');
const { PAYMENT_METHODS } = require('../constants/status');

const dateRangeSchema = Joi.object({
  startDate: Joi.date().iso(),
  endDate: Joi.date().iso().min(Joi.ref('startDate')),
  doctorId: Joi.string().hex().length(24),
});

const payoutSchema = Joi.object({
  amount: Joi.number().greater(0).precision(2).required(),
  method: Joi.string().valid(...Object.values(PAYMENT_METHODS)).default(PAYMENT_METHODS.CASH),
  reference: Joi.string().trim().allow('').max(120).default(''),
  notes: Joi.string().trim().allow('').max(1000).default(''),
  paidAt: Joi.date().iso(),
  idempotencyKey: Joi.string().trim().min(8).max(120),
});

module.exports = { dateRangeSchema, payoutSchema };
