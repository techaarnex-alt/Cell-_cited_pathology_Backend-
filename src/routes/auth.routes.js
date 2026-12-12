const express = require('express');
const router = express.Router();
const authController = require('../controllers/auth.controller');
const { authenticate, optionalAuth } = require('../middlewares/auth');
const validateRequest = require('../middlewares/validate');
const {
  loginSchema,
  forgetPasswordSchema,
  resetPasswordSchema,
  updateProfileSchema,
} = require('../validators/auth.validator');

const env = require('../config/env');
const rateLimit = require('express-rate-limit');
const ApiError = require('../utils/ApiError');
const limit = rateLimit({ windowMs: 600000, max: 15, skipSuccessfulRequests: true,
  message: { success: false, message: 'Too many attempts. Try again later.' } });
const renewLimit = rateLimit({ windowMs: 60000, max: 90 });
const guard = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  const origin = req.get('Origin');
  if (req.get('Sec-Fetch-Site') === 'cross-site' || (origin && !env.CLIENT_URL.includes(origin)) ||
      (req.get('X-Session-Request') !== '1' && !req.is('application/json'))) {
    return next(ApiError.forbidden('Untrusted session request'));
  }
  next();
};
const passwordAuth = (req, res, next) => req.body.oldPassword || !req.body.otp
  ? authenticate(req, res, next) : next();

router.post('/refresh', guard, renewLimit, authController.refresh);
router.post('/logout-all', guard, authenticate, authController.logoutAll);
router.get('/session', authenticate, authController.status);
router.post('/activity', authenticate, authController.activity);

/**
 * @openapi
 * /api/v1/auth/login:
 *   post:
 *     summary: User login
 *     description: Authenticate laboratory staff and receive JWT access token.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/LoginRequest'
 *     responses:
 *       200:
 *         description: Login successful
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StandardSuccessResponse'
 *       401:
 *         description: Invalid credentials
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StandardErrorResponse'
 */
router.post('/login', guard, limit, validateRequest(loginSchema), authController.login);

/**
 * @openapi
 * /api/v1/auth/logout:
 *   post:
 *     summary: User logout
 *     description: Invalidate active user session and log audit event.
 *     tags:
 *       - Authentication
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: Logout successful
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StandardSuccessResponse'
 */
router.post('/logout', guard, optionalAuth, authController.logout);

/**
 * @openapi
 * /api/v1/auth/forget-password:
 *   post:
 *     summary: Request password reset OTP
 *     description: Generates a 6-digit OTP, stores its expiration (10 mins), and sends an email via EmailJS.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ForgetPasswordRequest'
 *     responses:
 *       200:
 *         description: OTP generated and sent
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StandardSuccessResponse'
 *       404:
 *         description: Account not found
 */
router.post('/forget-password', limit, validateRequest(forgetPasswordSchema), authController.forgetPassword);
router.post('/forgot-password', limit, validateRequest(forgetPasswordSchema), authController.forgetPassword);

/**
 * @openapi
 * /api/v1/auth/password-reset:
 *   post:
 *     summary: Reset password with OTP
 *     description: Validates the 6-digit OTP and resets the user password.
 *     tags:
 *       - Authentication
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ResetPasswordRequest'
 *     responses:
 *       200:
 *         description: Password reset successful
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StandardSuccessResponse'
 *       400:
 *         description: Invalid or expired OTP
 */
router.post('/password-reset', limit, validateRequest(resetPasswordSchema), passwordAuth, authController.resetPassword);
router.post('/reset-password', limit, validateRequest(resetPasswordSchema), passwordAuth, authController.resetPassword);
router.post('/change-password', limit, validateRequest(resetPasswordSchema), passwordAuth, authController.resetPassword);

/**
 * @openapi
 * /api/v1/me:
 *   get:
 *     summary: Get current authenticated user profile
 *     description: Retrieve current user identity, role, and laboratory context.
 *     tags:
 *       - Authentication
 *     security:
 *       - BearerAuth: []
 *     responses:
 *       200:
 *         description: User profile retrieved
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StandardSuccessResponse'
 *       401:
 *         description: Unauthorized
 */
router.get('/me', authenticate, authController.getMe);

/**
 * @openapi
 * /api/v1/auth/profile:
 *   put:
 *     summary: Update authenticated user profile
 *     description: Update name, username, email, phone number, address, and authorised signatory. Requires valid token.
 *     tags:
 *       - Authentication
 *     security:
 *       - BearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               name: { type: string, example: 'Super Administrator' }
 *               fullName: { type: string, example: 'Super Administrator' }
 *               username: { type: string, example: 'admin' }
 *               email: { type: string, example: 'admin@cellcited.com' }
 *               phone: { type: string, example: '9554448906, 6307342505' }
 *               phones: { type: array, items: { type: string } }
 *               phoneNumber: { type: string }
 *               address: { type: string, example: 'Shop No. 17, City Trade Centre' }
 *               authorisedSignatory: { type: string, example: 'Dr. Sanjay Singh, MBBS, MD Pathologist' }
 *     responses:
 *       200:
 *         description: User profile updated successfully
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/StandardSuccessResponse'
 *       400:
 *         description: Validation error or username already taken
 *       401:
 *         description: Unauthorized - token missing or invalid
 */
router.put('/profile', authenticate, validateRequest(updateProfileSchema), authController.updateProfile);
router.patch('/profile', authenticate, validateRequest(updateProfileSchema), authController.updateProfile);
router.put('/me', authenticate, validateRequest(updateProfileSchema), authController.updateProfile);
router.patch('/me', authenticate, validateRequest(updateProfileSchema), authController.updateProfile);

module.exports = router;
