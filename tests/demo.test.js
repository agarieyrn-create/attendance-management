'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { ROOT } = require('./helpers/gas-env');

function loadDemo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kintai-demo-'));
  execFileSync(process.execPath, [path.join(ROOT, 'demo', 'build.js'), dir]);
  const store = {};
  const window = {
    localStorage: {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; }
    },
    crypto: crypto.webcrypto,
    TextEncoder,
    console: { log() {}, warn() {}, error() {}, info() {} }
  };
  window.window = window;
  const context = vm.createContext(window);
  ['gas-shim.js', 'server.js'].forEach((f) => vm.runInContext(fs.readFileSync(path.join(dir, f), 'utf8'), context));
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  return { gas: context.__GAS, server: context.__SERVER, store, html };
}

test('デモ: 自前の HMAC-SHA256 が Node の crypto と一致する', () => {
  const { gas } = loadDemo();
  const key = 'k'.repeat(70);
  const sig = gas.Utilities.computeHmacSha256Signature('勤怠データ', key).map((b) => (b + 256) % 256);
  assert.deepEqual(Buffer.from(sig), crypto.createHmac('sha256', key).update('勤怠データ').digest());
});

test('デモ: 架空データで本番と同じ API が動く', () => {
  const { gas, server, html } = loadDemo();
  assert.match(html, /<meta name="robots" content="noindex,nofollow">/);
  assert.doesNotMatch(html, /<\?/);

  gas.freshState();
  server.clearMemo('');
  server.seed();
  const call = (name, ...args) => {
    server.clearMemo('');
    return JSON.parse(JSON.stringify(server.api[name](...args)));
  };
  const tokens = {};
  server.accounts.forEach((a) => {
    const res = call('apiLogin', a.id, a.password);
    assert.equal(res.success, true, res.message);
    tokens[a.id] = res.data.token;
  });

  const today = call('apiGetDashboard', tokens.EMP003).data.today.date;
  const [y, m] = today.split('/').map(Number);
  const prev = m === 1 ? (y - 1) + '/12' : y + '/' + String(m - 1).padStart(2, '0');
  const records = call('apiGetMonthlyAttendance', tokens.EMP003, prev).data
    .concat(call('apiGetMonthlyAttendance', tokens.EMP003, today.slice(0, 7)).data);
  const forgotten = records.find((r) => r.clockIn && !r.clockOut && r.date < today);
  assert.ok(forgotten, '退勤の打刻忘れの日が1日ある（修正機能の体験用）');
  const res = call('apiUpdateAttendance', tokens.EMP003, { date: forgotten.date, clockIn: forgotten.clockIn, clockOut: '18:10', reason: '退勤の打刻忘れ' });
  assert.equal(res.success, true, res.message);
  assert.equal(call('apiGetPendingRequests', tokens.EMP002).success, true);
  assert.ok(call('apiGet36Alerts', tokens.EMP001).data.length >= 1, '残業の多い社員の警告が出る');
  const doc = call('apiGetDocument', tokens.EMP003, 'work-rules').data;
  assert.match(doc.content, /株式会社ひなた商事/);
});
