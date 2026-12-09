const catchAsync = require('../utils/catchAsync');
const { sendSuccess } = require('../utils/response');
const doctorIpService = require('../services/doctorIp.service');

const getSummary = catchAsync(async (req, res) => sendSuccess(res, 200, 'Doctor IP summary retrieved successfully',
  await doctorIpService.getDoctorIpSummary(req.laboratoryId, req.query)));

const getDetails = catchAsync(async (req, res) => sendSuccess(res, 200, 'Doctor IP details retrieved successfully',
  await doctorIpService.getDoctorIpDetails(req.laboratoryId, req.params.doctorId, req.query)));

const recordPayout = catchAsync(async (req, res) => {
  const result = await doctorIpService.recordDoctorPayout(req.laboratoryId, req.params.doctorId, req.body, req.user, req);
  return sendSuccess(res, result.idempotent ? 200 : 201, result.idempotent ? 'Existing doctor payout returned' : 'Doctor payout recorded successfully', result.payout);
});

module.exports = { getSummary, getDetails, recordPayout };
