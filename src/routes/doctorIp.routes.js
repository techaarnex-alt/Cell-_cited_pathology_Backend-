const express = require('express');
const { authenticate, authorize } = require('../middlewares/auth');
const validateRequest = require('../middlewares/validate');
const { ROLES } = require('../constants/roles');
const controller = require('../controllers/doctorIp.controller');
const { dateRangeSchema, payoutSchema } = require('../validators/doctorIp.validator');

const router = express.Router();
router.use(authenticate);
router.get('/summary', validateRequest(dateRangeSchema, 'query'), controller.getSummary);
router.get('/:doctorId', validateRequest(dateRangeSchema, 'query'), controller.getDetails);
router.post('/:doctorId/payouts', authorize(ROLES.ADMINISTRATOR, ROLES.BILLING), validateRequest(payoutSchema), controller.recordPayout);

module.exports = router;
