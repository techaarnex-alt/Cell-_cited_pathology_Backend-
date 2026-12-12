const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const request = require('supertest');
const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');

test('Express auth with isolated Mongo sessions and an in-memory account', {
  skip: !process.env.SESSION_TEST_PORT,
}, async t => {
  const port = Number(process.env.SESSION_TEST_PORT);
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
  const origin = 'https://lab.example.test';
  Object.assign(process.env, { NODE_ENV: 'production', CLIENT_URL: origin,
    MONGODB_URI: 'mongodb://127.0.0.1:' + port + '/auth_test_' + crypto.randomBytes(10).toString('hex'),
    JWT_SECRET: crypto.randomBytes(48).toString('hex') });
  const app = require('../src/app');
  const User = require('../src/models/User');
  const Session = require('../src/models/AuthSession');
  const env = require('../src/config/env');
  const connect = () => mongoose.connect(env.MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
  await connect();
  t.after(() => mongoose.disconnect());
  await Session.createIndexes();
  const password = crypto.randomUUID();
  const id = new mongoose.Types.ObjectId();
  const lab = new mongoose.Types.ObjectId();
  const account = { _id: id, id: String(id), username: 'session-test', isActive: true,
    laboratoryId: lab, role: 'receptionist', save: async () => {},
    populate: async () => {}, password: await bcrypt.hash(password, 4),
    comparePassword: User.prototype.comparePassword };
  t.mock.method(User, 'findOne', () => ({ select: () => ({ populate: async () => account }) }));
  t.mock.method(User, 'findById', async () => account);
  const post = path => request(app).post('/api/v1/auth/' + path).set('Origin', origin).set('X-Session-Request', '1');
  const login = () => post('login').send({ username: account.username, password }).expect(200);
  const cookie = response => response.headers['set-cookie'][0].split(';')[0];
  const status = token => request(app).get('/api/v1/auth/session').auth(token, { type: 'bearer' });
  const rotate = value => post('refresh').set('Cookie', value);
  await post('login').send({ username: account.username, password: crypto.randomUUID() }).expect(401);
  await post('login').send({ username: account.username, password, expectedUserId: String(lab) }).expect(403);
  await post('refresh').set('Origin', 'https://other.example.test').expect(403);
  await request(app).post('/api/v1/auth/refresh').expect(403);
  const first = await login();
  assert.equal(first.headers['access-control-allow-origin'], origin);
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/api/v1/auth']) {
    assert.ok(first.headers['set-cookie'][0].includes(flag));
  }
  const { token, sessionId } = first.body.data;
  const payload = jwt.decode(token);
  assert.equal(payload.exp - payload.iat, 900);
  assert.ok(!JSON.stringify(first.body).includes(cookie(first).slice(11)));
  await status(token).expect(200);
  await request(app).get('/api/v1/formulas').auth(token, { type: 'bearer' }).expect(403);
  const expired = jwt.sign({ id, sid: sessionId }, env.JWT_SECRET,
    { issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE, expiresIn: -1 });
  await status(expired).expect(401).expect('X-Access-Expired', '1');
  const before = await Session.findById(sessionId);
  const stored = await Session.findById(sessionId).select('+refreshHash');
  assert.ok(stored.refreshHash === crypto.createHash('sha256').update(cookie(first).split('=')[1]).digest('hex'));
  assert.ok(Math.abs(+before.expiresAt - +before.lastActivity - 604800000) < 100);
  const wrongAudience = jwt.sign({ id, sid: sessionId }, env.JWT_SECRET,
    { issuer: env.JWT_ISSUER, audience: 'invalid', expiresIn: 600 });
  await status(wrongAudience).expect(401);
  await mongoose.disconnect();
  await connect();
  const second = await rotate(cookie(first)).expect(200);
  assert.ok(cookie(first) !== cookie(second));
  assert.equal(+new Date(second.body.data.idleUntil), +before.lastActivity + env.IDLE_MS);
  await rotate(cookie(first)).expect(401);
  await status(second.body.data.token).expect(401);
  await rotate(cookie(second)).expect(401);
  const current = await login();
  const data = current.body.data;
  const change = fields => Session.updateOne({ _id: data.sessionId }, { $set: fields });
  await Session.collection.updateOne({ _id: new mongoose.Types.ObjectId(data.sessionId) },
    { $set: { createdAt: new Date(Date.now() - 3600000), lastActivity: new Date(Date.now() - 1740000) } });
  await status(data.token).expect(200);
  await post('activity').auth(data.token, { type: 'bearer' }).expect(200);
  assert.ok(Date.now() - (await Session.findById(data.sessionId)).lastActivity < 5000);
  await change({ lastActivity: new Date(Date.now() - 1800001) });
  await status(data.token).expect(401);
  await rotate(cookie(current)).expect(401);
  const max = await login();
  await Session.updateOne({ _id: max.body.data.sessionId }, { expiresAt: new Date(Date.now() - 1) });
  await rotate(cookie(max)).expect(401);
  const third = await login();
  await post('logout').set('Cookie', cookie(third)).expect(200);
  await status(third.body.data.token).expect(401);
  const a = await login();
  const b = await login();
  await post('logout-all').auth(a.body.data.token, { type: 'bearer' }).expect(200);
  await status(b.body.data.token).expect(401);
  // A fresh Node process has no access to the original module or in-memory session state.
  const prior = await login();
  const result = require('node:child_process').spawnSync(process.execPath, ['-e', `
    const mongoose = require('mongoose');
    const request = require('supertest');
    const app = require('./src/app');
    const User = require('./src/models/User');
    const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
    User.findById = async () => ({ ...input.user, populate: async () => {} });
    (async () => {
      await mongoose.connect(process.env.MONGODB_URI);
      await request(app).post('/api/v1/auth/refresh').set('X-Session-Request', '1')
        .set('Cookie', input.cookie).expect(200);
    })().catch(() => { process.exitCode = 1; }).finally(() => mongoose.disconnect());
  `], {
    cwd: require('node:path').resolve(__dirname, '..'), timeout: 15000, windowsHide: true,
    input: JSON.stringify({ cookie: cookie(prior),
      user: { id, laboratoryId: lab, role: account.role, isActive: true } }),
  });
  assert.equal(result.status, 0, 'A fresh API process must restore a valid session');
  const secured = await login();
  const document = User.hydrate({ _id: id, name: 'Session test', username: account.username,
    password: account.password, laboratoryId: lab, isActive: true, role: account.role });
  t.mock.method(User.collection, 'updateOne', async () => ({ matchedCount: 1, modifiedCount: 1 }));
  document.password = crypto.randomUUID();
  await document.save();
  assert.equal(document.securityVersion, 1);
  await status(secured.body.data.token).expect(401);
  const disabled = await login();
  account.isActive = false;
  await status(disabled.body.data.token).expect(401);
  account.isActive = true;
  const changed = await login();
  account.role = 'technician';
  await status(changed.body.data.token).expect(401);
});
