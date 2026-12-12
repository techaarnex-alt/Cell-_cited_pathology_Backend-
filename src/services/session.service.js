const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const env = require('../config/env');
const Session = require('../models/AuthSession');
const User = require('../models/User');
const ApiError = require('../utils/ApiError');

const cookie = 'cc_refresh';
const options = { httpOnly: true, secure: env.NODE_ENV === 'production',
  sameSite: 'strict', path: '/api/v1/auth' };
const claims = { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE };
const invalid = () => ApiError.unauthorized('Please sign in again.', 'SESSION_EXPIRED');
const live = () => ({ revokedAt: null, expiresAt: { $gt: new Date() },
  lastActivity: { $gt: new Date(Date.now() - env.IDLE_MS) } });
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
// Authenticate the session ID and nonce before treating a hash mismatch as replay.
const mac = value => crypto.createHmac('sha256', env.JWT_SECRET).update('refresh:' + value).digest('base64url');
function issue(id) {
  const value = id + '.' + crypto.randomBytes(32).toString('base64url');
  return value + '.' + mac(value);
}
function read(req) {
  const raw = req.headers.cookie?.split(/;\s*/).find(c => c.startsWith(cookie + '='))?.slice(cookie.length + 1);
  if (!raw || !/^[a-f0-9]{24}\.[\w-]{43}\.[\w-]{43}$/.test(raw)) return null;
  const [id, nonce, signature] = raw.split('.');
  return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(mac(id + '.' + nonce)))
    ? { id, refreshHash: digest(raw) } : null;
}
const revoke = (filter, reason) => Session.updateMany({ ...filter, revokedAt: null },
  { $set: { revokedAt: new Date(), reason } });

function status(session) {
  return { sessionId: session.id, expiresAt: session.expiresAt,
    idleUntil: new Date(+session.lastActivity + env.IDLE_MS), serverTime: new Date() };
}
function respond(res, session, raw) {
  res.cookie(cookie, raw, { ...options, maxAge: Math.max(0, +session.expiresAt - Date.now()) });
  const token = jwt.sign({ id: session.userId, sid: session.id, role: session.role,
    laboratoryId: session.laboratoryId }, env.JWT_SECRET,
  { ...claims, algorithm: 'HS256', expiresIn: env.ACCESS_SECONDS });
  return { ...status(session), token, accessSeconds: env.ACCESS_SECONDS };
}
async function start(req, res, user) {
  const previous = read(req);
  if (previous) await revoke({ _id: previous.id }, 'replaced');
  const session = new Session({ userId: user._id, role: user.role, laboratoryId: user.laboratoryId._id,
    securityVersion: user.securityVersion || 0, familyId: crypto.randomUUID(),
    lastActivity: new Date(), expiresAt: new Date(Date.now() + env.SESSION_MS) });
  const raw = issue(session.id);
  session.refreshHash = digest(raw);
  await session.save();
  return respond(res, session, raw);
}
async function owner(session) {
  if (!session) throw invalid();
  const user = await User.findById(session.userId);
  if (!user?.isActive || user.role !== session.role || String(user.laboratoryId) !== String(session.laboratoryId)
      || (user.securityVersion || 0) !== session.securityVersion) {
    await revoke({ _id: session.id }, 'account changed');
    throw invalid();
  }
  return user;
}
async function verify(token) {
  let payload;
  try {
    payload = jwt.verify(token, env.JWT_SECRET, { ...claims, algorithms: ['HS256'] });
  } catch (err) {
    if (err.name === 'TokenExpiredError') throw ApiError.unauthorized('Access token expired', 'ACCESS_EXPIRED');
    throw invalid();
  }
  if (!payload.sid || !payload.id || !payload.exp) throw invalid();
  const session = await Session.findOne({ _id: payload.sid, userId: payload.id, ...live() });
  return { session, user: await owner(session) };
}
async function refresh(req, res) {
  const previous = read(req);
  if (!previous) throw invalid();
  const raw = issue(previous.id);
  const session = await Session.findOneAndUpdate({
    _id: previous.id, refreshHash: previous.refreshHash, ...live(),
  }, { $set: { refreshHash: digest(raw) } }, { returnDocument: 'after' });
  if (!session) {
    await revoke({ _id: previous.id }, 'refresh replay or expiry');
    throw invalid();
  }
  const user = await owner(session);
  await user.populate('laboratoryId');
  if (!user.laboratoryId) throw invalid();
  return { ...respond(res, session, raw), user: { id: user.id, username: user.username,
    name: user.name, email: user.email, role: user.role, laboratory: user.laboratoryId } };
}
async function activity(req) {
  const updated = await Session.findOneAndUpdate({ _id: req.authSession.id, ...live() },
    { $max: { lastActivity: new Date() } }, { returnDocument: 'after' });
  if (!updated) throw invalid();
  return status(updated);
}
async function logout(req, res, all = false) {
  const current = read(req);
  if (all) await revoke({ userId: req.user._id }, 'logout all');
  else {
    if (current) await revoke({ _id: current.id }, 'logout');
    if (req.authSession && req.authSession.id !== current?.id) await revoke({ _id: req.authSession.id }, 'logout');
  }
  res.clearCookie(cookie, options);
}
module.exports = { start, verify, refresh, activity, status, logout, revoke };
