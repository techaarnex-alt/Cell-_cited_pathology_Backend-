// Optional local smoke test. Uses a temporary Chrome profile, never the developer's browser.
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

async function run() {
  const port = Number(process.env.SESSION_TEST_PORT);
  assert.ok(Number.isInteger(port) && port > 0 && port < 65536);
  const server = express();
  const http = server.listen(0, '127.0.0.1');
  await new Promise(resolve => http.once('listening', resolve));
  const origin = 'http://127.0.0.1:' + http.address().port;
  const password = crypto.randomUUID();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-auth-browser-'));
  const key = crypto.randomUUID();
  let browser;
  try {
    Object.assign(process.env, { NODE_ENV: 'test', CLIENT_URL: origin,
      JWT_SECRET: crypto.randomBytes(48).toString('hex'), SESSION_IDLE_SECONDS: '9', ACCESS_TOKEN_SECONDS: '3',
      MONGODB_URI: 'mongodb://127.0.0.1:' + port + '/browser_' + crypto.randomBytes(10).toString('hex') });
    await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 3000 });
    const app = require('../src/app');
    const User = require('../src/models/User');
    const id = new mongoose.Types.ObjectId();
    const lab = new mongoose.Types.ObjectId();
    const account = { _id: id, id: String(id), username: 'browser-test', isActive: true, name: 'Test',
      laboratoryId: { _id: lab }, role: 'receptionist', save: async () => {},
      populate: async () => {}, password: await require('bcryptjs').hash(password, 4),
      comparePassword: User.prototype.comparePassword };
    User.findOne = () => ({ select: () => ({ populate: async () => account }) });
    User.findById = () => ({ ...account, laboratoryId: lab,
      populate() { this.laboratoryId = account.laboratoryId; return this; },
      lean: () => account });
    let rotations = 0;
    server.use('/api/v1/auth/refresh', (req, res, next) => {
      res.on('finish', () => { if (res.statusCode === 200) rotations++; });
      next();
    });
    server.use(['/api/v1/auth', '/api/v1/me'], (req, res, next) => {
      req.url = req.originalUrl;
      app(req, res, next);
    });
    server.use('/api', (req, res) => res.json({ success: true, data: [] }));
    const dir = path.resolve(__dirname, '../../Cell cited pathology/Cell cited pathology', process.env.SESSION_BUILD || 'dist');
    assert.ok(fs.existsSync(path.join(dir, 'index.html')));
    server.use(express.static(dir));
    server.get('/patients', (req, res) => res.sendFile(path.join(dir, 'index.html')));
    const done = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Browser timeout')), 40000);
      timer.unref();
      server.post('/' + key, express.text(), (req, res) => {
        res.end();
        const step = Number(req.body);
        console.log('Browser step', step, 'rotations', rotations);
        if (step === 7) resolve();
        if (step < 0) reject(Error('Failed browser step ' + -step));
      });
    });
    server.get('/' + key, (req, res) => res.send(`<body><script>
      const report = step => fetch(location.pathname,{method:'POST',body:String(step)});
      const delay = ms => new Promise(r => setTimeout(r,ms));
      const frame = () => { const el=document.createElement('iframe'); el.src='/patients'; document.body.append(el); return el; };
      const a=frame();
      const get=(el,sel)=>el.contentDocument?.querySelector(sel);
      const wait=async (fn,ms=5000)=>{for(let n=0;n<ms;n+=100){if(fn()) return;await delay(100)}throw Error()};
      let step=1;
      (async()=>{
        await wait(()=>get(a,'input[name=username]'));
        get(a,'input[name=username]').value='browser-test';
        const pw=get(a,'input[name=password]');
        pw.value='${password}'; pw.form.requestSubmit();
        await wait(()=>get(a,'.mobile-input-field')); await report(step++);
        a.contentWindow.location.reload();
        await delay(400);
        await wait(()=>get(a,'.mobile-input-field')); await report(step++);
        const popup=window.open('/patients','second');
        const b={get contentDocument(){return popup.document}};
        await wait(()=>get(b,'.mobile-input-field')); await report(step++);
        const input=get(a,'.mobile-input-field');
        Object.getOwnPropertyDescriptor(a.contentWindow.HTMLInputElement.prototype,'value').set.call(input,'12345');
        input.dispatchEvent(new a.contentWindow.Event('input',{bubbles:true}));
        await delay(3700);
        if(get(a,'dialog[open]') || localStorage.getItem('cell-cited-token')) throw Error();
        await report(step++);
        await wait(()=>get(a,'dialog[open]'),12000); await report(step++);
        const resume=get(a,'dialog input');
        resume.value='${password}';resume.form.requestSubmit();
        await wait(()=>!get(a,'dialog[open]'));
        if(get(a,'.mobile-input-field')!==input || input.value!=='12345') throw Error();
        await wait(()=>!get(b,'dialog[open]'));
        await report(step++);
        get(a,'.sidebar-footer .logout').click();
        await wait(()=>get(a,'input[name=username]') && get(b,'input[name=username]'));
        await report(step);
      })().catch(()=>report(-step));
    </script></body>`));
    browser = spawn(process.env.SESSION_CHROME, ['--headless=new', '--disable-background-networking',
      '--no-first-run', '--disable-popup-blocking', '--disable-background-timer-throttling', '--disable-gpu', '--user-data-dir=' + profile, origin + '/' + key],
    { windowsHide: true, stdio: 'ignore' });
    await Promise.race([done, new Promise((_, reject) => browser.once('error', reject))]);
    assert.ok(rotations > 2);
  } finally {
    browser?.kill();
    http.close();
    http.closeAllConnections();
    await mongoose.disconnect();
  }
}
run().catch(err => { console.error(err.message); process.exitCode = 1; });
