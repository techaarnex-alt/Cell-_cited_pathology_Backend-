const sessions = require('../services/session.service');
const ApiError = require('../utils/ApiError');
const ERROR_CODES = require('../constants/errorCodes');

const authenticate = async (req, res, next) => {
  try {
    const token = req.headers.authorization?.match(/^Bearer (\S+)$/)?.[1];
    if (!token) throw ApiError.unauthorized();
    const { user, session } = await sessions.verify(token);
    req.user = user;
    req.authSession = session;
    req.laboratoryId = user.laboratoryId;
    next();
  } catch (error) {
    if (error.code === 'ACCESS_EXPIRED') res.set('X-Access-Expired', '1');
    next(error);
  }
};

const authorize = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return next(ApiError.unauthorized('User not authenticated'));
    }

    if (allowedRoles.length && !allowedRoles.includes(req.user.role)) {
      return next(
        ApiError.forbidden(
          `User with role '${req.user.role}' is not authorized to access this resource`,
          ERROR_CODES.FORBIDDEN
        )
      );
    }

    next();
  };
};

const optionalAuth = (req, res, next) => authenticate(req, res, error =>
  next(error?.statusCode === 401 ? undefined : error));

module.exports = { authenticate, authorize, optionalAuth };
