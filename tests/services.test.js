'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createGasEnvironment } = require('./helpers/gas-env');
const { baseSheets } = require('./helpers/fixtures');

const plain = (value) => JSON.parse(JSON.stringify(value));

function setup(now, options) {
  const env = createGasEnvironment(Object.assign({ sheets: baseSheets(), now: now || '2025-11-25T09:00' }, options || {}));
  env.context.saveCredential_('EMP001', 'admin-pass-1', false);
  env.context.saveCredential_('EMP002', 'manager-pass-1', false);
  env.context.saveCredential_('EMP003', 'user-pass-1', false);
  env.context.saveCredential_('EMP004', 'other-pass-1', false);
  env.context.saveCredential_('EMP005', 'retired-pass-1', false);
  return env;
}

function login(env, id, password) {
  const res = plain(env.context.apiLogin(id, password));
  assert.equal(res.success, true, res.message);
  return res.data.token;
}

function attendanceRow(id, employeeId, date, clockIn, clockOut, actual, overtime) {
  return [id, employeeId, date, clockIn, clockOut, 60, 'WP001', '通常', '8:00', actual, overtime, '0:00', '0:00', '', 'Web', ''];
}

function approvedLeaveRow(id, employeeId, start, end, days) {
  return [id, employeeId, 'LEAVE001', start, end, '全日', '', '2025/09/01 09:00:00', '私用', '承認', 'EMP001', '2025/09/01 10:00:00', '', days];
}

// ========================================
// 公開範囲
// ========================================

test('ブラウザから呼べる関数（_ で終わらない関数）は許可したものだけ', () => {
  const env = setup();
  const allowed = new Set([
    'doGet', 'doPost', 'initialSetup', 'generateInitialPasswords',
    'dailyCheck36Agreement', 'monthlyAggregation', 'dailyLeaveGrantCheck'
  ]);
  const builtins = new Set(['Date']);
  const exposed = Object.keys(env.context).filter((key) =>
    typeof env.context[key] === 'function' && !key.endsWith('_') && !builtins.has(key));
  const unexpected = exposed.filter((name) => !allowed.has(name) && !/^api[A-Z]/.test(name));
  assert.deepEqual(unexpected, []);
});

test('未ログインでは API を利用できない', () => {
  const env = setup();
  assert.equal(env.context.apiClockIn(null).errorCode, 'UNAUTHENTICATED');
  assert.equal(env.context.apiGetDashboard('f'.repeat(64)).errorCode, 'UNAUTHENTICATED');
  assert.equal(plain(env.context.apiGetSession(null)).data, null);
});

test('エディタ専用・トリガー専用の関数は Web から実行できない', () => {
  const env = setup();
  assert.throws(() => env.context.initialSetup(), /オーナー/);
  assert.throws(() => env.context.dailyLeaveGrantCheck({ triggerUid: '123' }), /トリガー/);
  assert.throws(() => env.context.generateInitialPasswords(), /オーナー/);
});

// ========================================
// 認証
// ========================================

test('パスワードログイン・失敗時のロック・退職者', () => {
  const env = setup();
  const bad = plain(env.context.apiLogin('EMP003', 'wrong'));
  assert.equal(bad.errorCode, 'INVALID_CREDENTIALS');

  const token = login(env, 'EMP003', 'user-pass-1');
  const session = plain(env.context.apiGetSession(token));
  assert.equal(session.data.employee.id, 'EMP003');
  assert.equal(session.data.employee.email, undefined, 'メールアドレスは返さない');

  assert.equal(plain(env.context.apiLogin('EMP005', 'retired-pass-1')).errorCode, 'INVALID_CREDENTIALS');

  for (let i = 0; i < 5; i++) env.context.apiLogin('EMP004', 'wrong');
  assert.equal(plain(env.context.apiLogin('EMP004', 'other-pass-1')).errorCode, 'LOCKED');

  env.context.apiLogout(token);
  assert.equal(plain(env.context.apiGetSession(token)).data, null);
});

test('Google アカウントのメールアドレスでログインできる', () => {
  const env = setup(undefined, { activeUserEmail: 'Manager@Example.com' });
  const session = plain(env.context.apiGetSession(null));
  assert.equal(session.data.employee.id, 'EMP002');
  assert.equal(session.data.authMethod, 'google');
});

test('パスワード変更・リセットで古いセッションは無効になる', () => {
  const env = setup();
  const token = login(env, 'EMP003', 'user-pass-1');

  assert.equal(plain(env.context.apiChangePassword(token, 'wrong', 'newpass123')).errorCode, 'INVALID_CREDENTIALS');
  assert.equal(plain(env.context.apiChangePassword(token, 'user-pass-1', 'short')).errorCode, 'WEAK_PASSWORD');

  const changed = plain(env.context.apiChangePassword(token, 'user-pass-1', 'newpass123'));
  assert.equal(changed.success, true);
  assert.equal(plain(env.context.apiGetSession(token)).data, null, '旧トークンは無効');
  assert.equal(plain(env.context.apiGetSession(changed.data.token)).data.employee.id, 'EMP003');

  const userToken = changed.data.token;
  assert.equal(plain(env.context.apiResetPassword(userToken, 'EMP002')).errorCode, 'NO_PERMISSION');

  const adminToken = login(env, 'EMP001', 'admin-pass-1');
  const reset = plain(env.context.apiResetPassword(adminToken, 'EMP003'));
  assert.equal(reset.success, true);
  assert.equal(plain(env.context.apiGetSession(userToken)).data, null);
  const relogin = plain(env.context.apiLogin('EMP003', reset.data.temporaryPassword));
  assert.equal(relogin.data.mustChangePassword, true);
});

test('一時パスワードは変更前の業務操作を拒否し、ログアウトと変更後の利用を許可する', () => {
  const env = setup();
  const adminToken = login(env, 'EMP001', 'admin-pass-1');
  const reset = plain(env.context.apiResetPassword(adminToken, 'EMP003'));
  assert.equal(reset.success, true);

  const temporaryLogin = plain(env.context.apiLogin('EMP003', reset.data.temporaryPassword));
  assert.equal(temporaryLogin.success, true);
  assert.equal(temporaryLogin.data.mustChangePassword, true);
  const forcedToken = temporaryLogin.data.token;
  assert.equal(plain(env.context.apiGetSession(forcedToken)).data.mustChangePassword, true, '一時パスワード状態でもセッションを維持する');
  assert.equal(plain(env.context.apiClockIn(forcedToken, '')).errorCode, 'PASSWORD_CHANGE_REQUIRED');
  assert.equal(plain(env.context.apiCreateLeaveRequest(forcedToken, {})).errorCode, 'PASSWORD_CHANGE_REQUIRED');

  const changed = plain(env.context.apiChangePassword(forcedToken, reset.data.temporaryPassword, 'employee-new-1'));
  assert.equal(changed.success, true, changed.message);
  assert.equal(plain(env.context.apiGetSession(forcedToken)).data, null, '変更前のセッションを無効にする');
  const activeToken = changed.data.token;
  assert.equal(plain(env.context.apiGetSession(activeToken)).data.mustChangePassword, false);
  assert.equal(plain(env.context.apiClockIn(activeToken, '')).success, true, '変更後は通常の業務操作ができる');
  assert.equal(plain(env.context.apiLogout(activeToken)).success, true);
  assert.equal(plain(env.context.apiGetSession(activeToken)).data, null, '通常セッションをログアウトできる');

  const anotherReset = plain(env.context.apiResetPassword(adminToken, 'EMP004'));
  const logoutLogin = plain(env.context.apiLogin('EMP004', anotherReset.data.temporaryPassword));
  assert.equal(logoutLogin.data.mustChangePassword, true);
  assert.equal(plain(env.context.apiLogout(logoutLogin.data.token)).success, true, '変更を完了する前でもログアウトできる');
  assert.equal(plain(env.context.apiGetSession(logoutLogin.data.token)).data, null);

  env.setActiveUser('user4@example.com');
  assert.equal(plain(env.context.apiClockIn(null, '')).success, true, 'Google 認証は一時パスワード変更要求の影響を受けない');
});

// ========================================
// 打刻
// ========================================

test('打刻: 二重打刻の防止・日付をまたぐ退勤・一意な記録ID', () => {
  const env = setup('2025-11-25T22:00');
  const token = login(env, 'EMP003', 'user-pass-1');

  const clockIn = plain(env.context.apiClockIn(token, ''));
  assert.equal(clockIn.success, true, clockIn.message);
  assert.match(clockIn.data.recordId, /^ATT20251125-[0-9A-F]{12}$/);
  assert.equal(plain(env.context.apiClockIn(token, '')).errorCode, 'ALREADY_CLOCKED_IN');

  // 翌朝 6:30 に退勤（旧実装では「本日の出勤打刻がありません」になっていた）
  env.setNow('2025-11-26T06:30');
  const status = plain(env.context.apiGetDashboard(token)).data.today.status;
  assert.equal(status.status, 'working');

  const clockOut = plain(env.context.apiClockOut(token, ''));
  assert.equal(clockOut.success, true, clockOut.message);
  assert.equal(clockOut.data.date, '2025/11/25');
  assert.equal(clockOut.data.actualHours, '7:30');

  const row = env.sheet('勤怠記録').rows()[0];
  assert.equal(row[4], '06:30');
  assert.equal(row[9], '7:30');
  assert.equal(row[11], '7:00', '深夜 22:00〜5:00');
  assert.equal(plain(env.context.apiClockOut(token, '')).errorCode, 'NOT_CLOCKED_IN');
});

test('打刻: 早朝出勤の深夜時間・休日出勤の区分', () => {
  const env = setup('2025-11-24T04:00'); // 振替休日
  const token = login(env, 'EMP003', 'user-pass-1');
  env.context.apiClockIn(token, '');
  env.setNow('2025-11-24T13:00');
  env.context.apiClockOut(token, '');
  const row = env.sheet('勤怠記録').rows()[0];
  assert.equal(row[7], '休日出勤');
  assert.equal(row[11], '1:00');
  assert.equal(row[12], '8:00');
});

// ========================================
// 勤怠の手修正
// ========================================

test('手修正: 本人と管理者のみ・休憩0分・変更履歴', () => {
  const env = setup('2025-11-25T20:00');
  const userToken = login(env, 'EMP003', 'user-pass-1');
  const otherToken = login(env, 'EMP004', 'other-pass-1');
  const adminToken = login(env, 'EMP001', 'admin-pass-1');

  env.context.apiClockIn(userToken, '');
  const update = plain(env.context.apiUpdateAttendance(userToken, {
    date: '2025/11/25', clockIn: '09:00', clockOut: '18:30', breakMinutes: 0, reason: '打刻忘れ'
  }));
  assert.equal(update.success, true, update.message);

  const row = env.sheet('勤怠記録').rows()[0];
  assert.equal(row[3], '09:00', '出勤時刻も更新される');
  assert.equal(row[5], 0, '休憩0分を指定できる');
  assert.equal(row[9], '9:30');

  const audit = env.sheet('勤怠修正履歴').rows();
  assert.ok(audit.some((r) => r[5] === '退勤' && r[6] === '' && r[7] === '18:30'));
  assert.ok(audit.every((r) => r[4] === 'EMP003' && r[8] === '打刻忘れ'));

  const denied = plain(env.context.apiUpdateAttendance(otherToken, {
    employeeId: 'EMP003', date: '2025/11/25', clockIn: '09:00', clockOut: '10:00'
  }));
  assert.equal(denied.errorCode, 'NO_PERMISSION');

  const byAdmin = plain(env.context.apiUpdateAttendance(adminToken, {
    employeeId: 'EMP003', date: '2025/11/21', clockIn: '22:00', clockOut: '06:00', breakMinutes: 60
  }));
  assert.equal(byAdmin.success, true);
  assert.equal(byAdmin.data.created, true);

  assert.equal(plain(env.context.apiUpdateAttendance(userToken, {
    date: '2025/11/30', clockIn: '09:00', clockOut: '18:00'
  })).errorCode, 'INVALID_INPUT', '未来日は不可');
  assert.equal(plain(env.context.apiUpdateAttendance(userToken, {
    date: '2025/11/20', clockIn: '9時', clockOut: '18:00'
  })).errorCode, 'INVALID_INPUT');
});

test('手修正: 新規保存で履歴書き込みが失敗した場合は両方未変更となり、再試行できる', () => {
  const env = setup('2025-11-25T20:00');
  const token = login(env, 'EMP003', 'user-pass-1');
  const input = { date: '2025/11/25', clockIn: '09:00', clockOut: '18:00', breakMinutes: 60, reason: '打刻忘れ' };
  const beforeAttendance = plain(env.sheet('勤怠記録').rows());
  env.failNextBatchUpdateForSheet('勤怠修正履歴');

  const failed = plain(env.context.apiUpdateAttendance(token, input));
  assert.equal(failed.errorCode, 'SERVER_ERROR');
  assert.deepEqual(plain(env.sheet('勤怠記録').rows()), beforeAttendance, '履歴要求の失敗時は新規勤怠行も作られない');
  assert.deepEqual(plain(env.sheet('勤怠修正履歴').rows()), [], '失敗時に監査履歴は残らない');

  const retried = plain(env.context.apiUpdateAttendance(token, input));
  assert.equal(retried.success, true, retried.message);
  assert.equal(env.sheet('勤怠記録').rows().length, 1);
  const auditRows = plain(env.sheet('勤怠修正履歴').rows());
  assert.equal(auditRows.length, 1);
  assert.equal(auditRows[0][1], retried.data.recordId);

  const repeated = plain(env.context.apiUpdateAttendance(token, input));
  assert.equal(repeated.success, true);
  assert.equal(repeated.data.recordId, retried.data.recordId);
  assert.equal(env.sheet('勤怠記録').rows().length, 1);
  assert.deepEqual(plain(env.sheet('勤怠修正履歴').rows()), auditRows);
});

test('手修正: 既存行の更新と履歴書き込みは失敗時にどちらも未変更となり、再試行できる', () => {
  const sheets = baseSheets();
  sheets['勤怠記録'].push(attendanceRow('ATT-EXISTING', 'EMP003', '2025/11/25', '09:00', '', '', ''));
  const env = setup('2025-11-25T20:00', { sheets });
  const token = login(env, 'EMP003', 'user-pass-1');
  const input = { date: '2025/11/25', clockIn: '09:15', clockOut: '18:15', breakMinutes: 45, reason: '時刻訂正' };
  const beforeAttendance = plain(env.sheet('勤怠記録').rows());
  for (const sheetName of ['勤怠修正履歴', '勤怠記録']) {
    env.failNextBatchUpdateForSheet(sheetName);
    const failed = plain(env.context.apiUpdateAttendance(token, input));
    assert.equal(failed.errorCode, 'SERVER_ERROR');
    assert.deepEqual(plain(env.sheet('勤怠記録').rows()), beforeAttendance);
    assert.deepEqual(plain(env.sheet('勤怠修正履歴').rows()), []);
  }

  const retried = plain(env.context.apiUpdateAttendance(token, input));
  assert.equal(retried.success, true, retried.message);
  const row = env.sheet('勤怠記録').rows()[0];
  assert.equal(row[3], '09:15');
  assert.equal(row[4], '18:15');
  assert.equal(row[5], 45);
  assert.deepEqual(row.slice(0, 3), beforeAttendance[0].slice(0, 3));
  assert.deepEqual(row.slice(6, 9), beforeAttendance[0].slice(6, 9));
  assert.ok(env.sheet('勤怠修正履歴').rows().some((auditRow) => auditRow[1] === 'ATT-EXISTING'));
});

// ========================================
// 休暇
// ========================================

test('休暇申請: 残数（申請中を含む）・重複・承認権限・二重承認', () => {
  const env = setup('2025-11-25T09:00');
  const managerToken = login(env, 'EMP002', 'manager-pass-1');
  const otherManagerToken = login(env, 'EMP004', 'other-pass-1');
  const adminToken = login(env, 'EMP001', 'admin-pass-1');

  const first = plain(env.context.apiCreateLeaveRequest(managerToken, {
    leaveTypeId: 'LEAVE001', startDate: '2025-12-01', endDate: '2025-12-05', unit: '全日', reason: '旅行'
  }));
  assert.equal(first.success, true, first.message);
  assert.equal(first.data.daysTaken, 5);
  assert.equal(env.mails.length, 1, '上長に通知');

  assert.equal(plain(env.context.apiCreateLeaveRequest(managerToken, {
    leaveTypeId: 'LEAVE001', startDate: '2025-12-05', endDate: '2025-12-05', unit: '午前', reason: '重複'
  })).errorCode, 'DUPLICATE_REQUEST');

  // 残 19 日 − 申請中 5 日 = 14 日 < 15 日
  assert.equal(plain(env.context.apiCreateLeaveRequest(managerToken, {
    leaveTypeId: 'LEAVE001', startDate: '2026-01-05', endDate: '2026-01-23', unit: '全日', reason: '長期'
  })).errorCode, 'INSUFFICIENT_BALANCE');

  // 他部署の上長は承認できない
  const requestId = first.data.requestId;
  assert.equal(plain(env.context.apiApproveLeaveRequest(otherManagerToken, requestId, '')).errorCode, 'NO_PERMISSION');
  assert.equal(plain(env.context.apiGetPendingRequests(otherManagerToken)).data.length, 0);
  assert.equal(plain(env.context.apiGetPendingRequests(adminToken)).data.length, 1);

  const approved = plain(env.context.apiApproveLeaveRequest(adminToken, requestId, 'OK'));
  assert.equal(approved.success, true, approved.message);
  const balance = env.sheet('休暇残数').rows()[0];
  assert.equal(balance[5], 5);
  assert.equal(balance[6], 14);
  assert.equal(plain(env.context.apiApproveLeaveRequest(adminToken, requestId, '')).errorCode, 'ALREADY_PROCESSED');

  const balances = plain(env.context.apiGetLeaveBalances(managerToken)).data.balances;
  assert.equal(balances[0].remaining, 14);
});

test('休暇申請: 入力チェック・時間単位の上限', () => {
  const env = setup('2025-11-25T09:00');
  const userToken = login(env, 'EMP003', 'user-pass-1');
  const managerToken = login(env, 'EMP002', 'manager-pass-1');

  assert.equal(plain(env.context.apiCreateLeaveRequest(userToken, {
    leaveTypeId: 'LEAVE001', startDate: '2025-12-01', endDate: '2025-12-01', unit: '全日', reason: 'x'
  })).errorCode, 'NO_BALANCE', '残数行がない有給は申請不可（旧実装では無制限に申請できた）');

  assert.equal(plain(env.context.apiCreateLeaveRequest(managerToken, {
    leaveTypeId: 'LEAVE002', startDate: '2025-12-01', unit: '午前', reason: 'x'
  })).errorCode, 'INVALID_INPUT');
  assert.equal(plain(env.context.apiCreateLeaveRequest(managerToken, {
    leaveTypeId: 'LEAVE001', startDate: '2025-12-05', endDate: '2025-12-01', unit: '全日', reason: 'x'
  })).errorCode, 'INVALID_INPUT');
  assert.equal(plain(env.context.apiCreateLeaveRequest(managerToken, {
    leaveTypeId: 'LEAVE001', startDate: '2025-11-29', endDate: '2025-11-30', unit: '全日', reason: 'x'
  })).errorCode, 'INVALID_INPUT', '土日のみ');
  assert.equal(plain(env.context.apiCreateLeaveRequest(managerToken, {
    leaveTypeId: 'LEAVE001', startDate: '2025-12-01', unit: '時間', hours: 8, reason: 'x'
  })).errorCode, 'INVALID_INPUT', '所定8時間以上の時間単位は不可');

  // 時間単位は年 40 時間（5日 × 8時間）まで
  const dates = ['2025-12-01', '2025-12-02', '2025-12-03', '2025-12-04', '2025-12-05', '2025-12-08'];
  for (let i = 0; i < 5; i++) {
    const r = plain(env.context.apiCreateLeaveRequest(managerToken, {
      leaveTypeId: 'LEAVE001', startDate: dates[i], unit: '時間', hours: 7, reason: '通院'
    }));
    assert.equal(r.success, true, r.message);
  }
  assert.equal(plain(env.context.apiCreateLeaveRequest(managerToken, {
    leaveTypeId: 'LEAVE001', startDate: dates[5], unit: '時間', hours: 7, reason: '通院'
  })).errorCode, 'HOURLY_LIMIT');
});

// ========================================
// 有給休暇の付与
// ========================================

test('有給付与: 入社6か月後に10日・二重付与しない・繰越は前回付与分まで', () => {
  const env = setup('2025-11-01T00:10', { activeUserEmail: 'owner@example.com' });

  env.context.dailyLeaveGrantCheck();
  env.context.dailyLeaveGrantCheck();
  let rows = env.sheet('休暇残数').rows().filter((r) => r[0] === 'EMP003');
  assert.equal(rows.length, 1);
  assert.deepEqual(plain(rows[0].slice(0, 7)), ['EMP003', 'LEAVE001', 2025, 0, 10, 0, 10]);

  // EMP002（2021/04/01 入社）: 2026/10/01 は6回目の付与で18日。前年付与14日のうち残り分を繰越
  env.setNow('2026-10-01T00:10');
  env.context.dailyLeaveGrantCheck();
  rows = env.sheet('休暇残数').rows().filter((r) => r[0] === 'EMP002');
  const latest = rows[rows.length - 1];
  assert.deepEqual(plain(latest.slice(0, 7)), ['EMP002', 'LEAVE001', 2026, 14, 18, 0, 32]);
});

test('有給付与: 直前の付与期間の行がない場合、それより古い（時効済みの）付与分は繰り越さない', () => {
  const env = setup('2026-10-01T00:10', { activeUserEmail: 'owner@example.com' });
  const balances = env.sheet('休暇残数');
  // EMP002 の 2025 年度（直前の付与期間）の行を消し、2024 年度の行だけ残す
  balances.data = balances.data.filter((r) => !(r[0] === 'EMP002' && r[2] === 2025));
  balances.data.push(['EMP002', 'LEAVE001', 2024, 0, 16, 6, 10, '2024/10/01']);
  env.context.clearMemo_();

  env.context.dailyLeaveGrantCheck();
  const rows = balances.rows().filter((r) => r[0] === 'EMP002' && r[2] === 2026);
  assert.equal(rows.length, 1);
  assert.deepEqual(plain(rows[0].slice(0, 7)), ['EMP002', 'LEAVE001', 2026, 0, 18, 0, 18],
    '修正前は 2024 年度の残り 10 日が繰り越されていた');
});

test('年5日の取得義務', () => {
  const env = setup('2025-11-25T09:00');
  const employee = env.context.getEmployeeById_('EMP002');
  const ob = plain(env.context.getAnnualLeaveObligation_(employee, '2025/11/25'));
  assert.equal(ob.applicable, true);
  assert.equal(ob.grantDate, '2025/10/01');
  assert.equal(ob.deadline, '2026/09/30');
  assert.equal(ob.shortfallDays, 5);
});

test('年5日の取得義務: 付与日・期限をまたぐ休暇は期間内の勤務日だけ数える', () => {
  const env = setup('2025-11-25T09:00');
  const requests = env.sheet('休暇申請');
  // 付与日 2025/10/01 をまたぐ 9/29(月)〜10/3(金): 新しい期間に入るのは 10/1〜10/3 の3日
  requests.data.push(approvedLeaveRow('REQ-A', 'EMP002', '2025/09/29', '2025/10/03', 5));
  // 期限 2026/09/30 をまたぐ 9/29(火)〜10/2(金): 期間内は 9/29・9/30 の2日
  requests.data.push(approvedLeaveRow('REQ-B', 'EMP002', '2026/09/29', '2026/10/02', 4));

  const ob = plain(env.context.getAnnualLeaveObligation_(env.context.getEmployeeById_('EMP002'), '2025/11/25'));
  assert.equal(ob.takenDays, 5, '3日＋2日（修正前は開始日だけで判定して 0＋4 日になっていた）');
  assert.equal(ob.shortfallDays, 0);
});

// ========================================
// 36協定・月次集計
// ========================================

test('36協定: 法定時間外で判定し、同じ状態ではメールを再送しない', () => {
  const env = setup('2025-11-28T09:00', { activeUserEmail: 'owner@example.com' });
  const sheet = env.sheet('勤怠記録');
  // 11月の平日 18 日間、毎日 12 時間勤務（法定時間外 4h/日 = 72h）
  const days = ['04', '05', '06', '07', '10', '11', '12', '13', '14', '17', '18', '19', '20', '21', '25', '26', '27', '28'];
  days.forEach((d, i) => sheet.data.push(attendanceRow('ATT' + i, 'EMP003', '2025/11/' + d, '08:00', '21:00', '12:00', '4:00')));

  const check = plain(env.context.check36Agreement_(env.context.getEmployeeById_('EMP003'), '2025/11'));
  assert.equal(check.monthlyOvertime, '72:00');
  assert.equal(check.status, '警告');

  env.context.dailyCheck36Agreement();
  const sent = env.mails.filter((m) => m.subject.indexOf('36協定') !== -1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].to, /user3@example\.com/);
  env.context.dailyCheck36Agreement();
  assert.equal(env.mails.filter((m) => m.subject.indexOf('36協定') !== -1).length, 1);
});

test('36協定: 月次の端数処理を設定しても、判定は丸める前の時間で行う', () => {
  const env = setup('2025-11-28T09:00', { activeUserEmail: 'owner@example.com' });
  env.sheet('設定').data.push(['OVERTIME_MONTHLY_ROUND', '30分単位']);
  const sheet = env.sheet('勤怠記録');
  // 13 時間勤務 × 9 日（法定時間外 5h/日 = 45h）＋ 8:10 勤務 × 1 日（10分）= 45:10
  ['04', '05', '06', '07', '10', '11', '12', '13', '14'].forEach((d, i) =>
    sheet.data.push(attendanceRow('ATT' + i, 'EMP003', '2025/11/' + d, '08:00', '22:00', '13:00', '5:00')));
  sheet.data.push(attendanceRow('ATT9', 'EMP003', '2025/11/17', '09:00', '18:10', '8:10', '0:10'));
  env.context.clearMemo_();

  const check = plain(env.context.check36Agreement_(env.context.getEmployeeById_('EMP003'), '2025/11'));
  assert.equal(check.monthlyOvertime, '45:10');
  assert.equal(check.specialMonthCount, 1, '修正前は 45:00 に丸められて回数に数えられなかった');

  const summary = plain(env.context.apiGetOvertimeSummary(login(env, 'EMP003', 'user-pass-1'))).data;
  assert.equal(summary.monthly.overtime, '45:10');

  // 賃金計算用の月次集計の「月間法定時間外」だけは端数処理する
  env.context.aggregateMonth_('2025/11');
  const row = env.sheet('月次集計').rows().find((r) => r[0] === 'EMP003');
  assert.equal(row[15], '45:00');
  assert.equal(row[13], '45:10', '協定期間の累計は丸めない');
});

test('月次集計: 再実行しても行が重複しない', () => {
  const env = setup('2025-12-01T01:00', { activeUserEmail: 'owner@example.com' });
  env.sheet('勤怠記録').data.push(attendanceRow('ATT1', 'EMP003', '2025/11/25', '09:00', '19:00', '9:00', '1:00'));
  env.context.monthlyAggregation();
  env.context.monthlyAggregation();
  const rows = env.sheet('月次集計').rows();
  assert.equal(rows.length, 4, '在籍者4名分');
  const emp3 = rows.find((r) => r[0] === 'EMP003');
  assert.equal(emp3[1], '2025/11');
  assert.equal(emp3[2], 1);
  assert.equal(emp3[15], '1:00', '月間法定時間外');
});

// ========================================
// ドキュメント
// ========================================

test('ドキュメント: Google ドキュメント以外の URL は返さない', () => {
  const env = setup();
  const token = login(env, 'EMP003', 'user-pass-1');
  assert.equal(plain(env.context.apiGetDocument(token, 'work-rules')).data.url, 'https://docs.google.com/document/d/abc/edit');
  assert.equal(plain(env.context.apiGetDocument(token, 'bad')).errorCode, 'NOT_FOUND');
});

test('ドキュメント: 旧形式の本文と更新日を維持し、ログイン後に本文を返す', () => {
  const sheets = baseSheets();
  const html = '<h2>既存の就業規則</h2><p>保存済みの本文</p>';
  sheets['ドキュメント'] = [
    ['ID', 'タイトル', 'コンテンツ', '最終更新日'],
    ['work-rules', '就業規則', html, '']
  ];
  const env = setup(null, { sheets });
  env.sheet('ドキュメント').getRange(2, 4).setValue(new env.context.Date('2025-01-15T00:00:00+09:00'));
  const before = plain(env.sheet('ドキュメント').rows());
  assert.doesNotThrow(() => env.context.setupDocumentSheet_());
  assert.deepEqual(plain(env.sheet('ドキュメント').rows()), before);

  assert.equal(plain(env.context.apiGetDocument(null, 'work-rules')).errorCode, 'UNAUTHENTICATED');
  const token = login(env, 'EMP003', 'user-pass-1');
  const result = plain(env.context.apiGetDocument(token, 'work-rules'));
  assert.equal(result.success, true);
  assert.equal(result.data.content, html);
  assert.match(result.data.updatedAt, /^2025\/01\/15/);
});
