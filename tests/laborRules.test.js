'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { loadPureRules } = require('./helpers/gas-env');

const R = loadPureRules();
const plain = (value) => JSON.parse(JSON.stringify(value));
const hm = (s) => R.parseHm_(s);

test('parseHm_ / formatHm_', () => {
  assert.equal(hm('9:05'), 545);
  assert.equal(hm('25:30'), 1530);
  assert.equal(hm('09:00:00'), 540);
  assert.ok(Number.isNaN(hm('abc')));
  assert.equal(R.formatHm_(0), '0:00');
  assert.equal(R.formatHm_(605), '10:05');
  assert.equal(R.formatHm_(-10), '0:00');
  assert.equal(R.isValidClockTime_('23:59'), true);
  assert.equal(R.isValidClockTime_('24:00'), false);
});

test('深夜時間: 22時以降・早朝・日付またぎ', () => {
  const night = (a, b) => R.calcNightMinutes_(a, b, hm('22:00'), hm('5:00'));
  assert.equal(night(hm('9:00'), hm('23:00')), 60);
  // 早朝出勤（旧実装では 0 になっていた）
  assert.equal(night(hm('4:00'), hm('13:00')), 60);
  assert.equal(night(hm('0:30'), hm('6:00')), 270);
  // 22:00〜翌6:00
  assert.equal(night(hm('22:00'), hm('6:00') + 1440), 420);
  assert.equal(night(hm('9:00'), hm('18:00')), 0);
});

test('1日の勤務時間: 分単位で計算し、日次の切り捨てをしない', () => {
  const base = { breakMinutes: 60, scheduledMinutes: 480, nightStart: 1320, nightEnd: 300 };
  const r = R.calcDailyWorkTimes_(Object.assign({ startMinutes: hm('9:00'), endMinutes: hm('19:14') }, base));
  assert.equal(r.actualMinutes, 554);
  assert.equal(r.overtimeMinutes, 74); // 旧実装（15分切り捨て）では 60

  const up = R.calcDailyWorkTimes_(Object.assign({ startMinutes: hm('9:00'), endMinutes: hm('19:14'), dailyRounding: 'up', roundingUnit: 15 }, base));
  assert.equal(up.overtimeMinutes, 75);

  // 退勤が出勤より前 → 翌日扱い
  const overnight = R.calcDailyWorkTimes_(Object.assign({ startMinutes: hm('22:00'), endMinutes: hm('7:00') }, base));
  assert.equal(overnight.actualMinutes, 480);
  assert.equal(overnight.nightMinutes, 420);

  // 同時刻の打刻は 0 時間（24時間扱いにしない）
  const zero = R.calcDailyWorkTimes_(Object.assign({ startMinutes: hm('9:00'), endMinutes: hm('9:00') }, base));
  assert.equal(zero.actualMinutes, 0);
});

test('月次の端数処理（30分未満切り捨て・30分以上切り上げ）', () => {
  assert.equal(R.roundMonthlyOvertime_(10 * 60 + 29, 'half-hour'), 600);
  assert.equal(R.roundMonthlyOvertime_(10 * 60 + 30, 'half-hour'), 660);
  assert.equal(R.roundMonthlyOvertime_(10 * 60 + 29, 'none'), 629);
});

test('日付ユーティリティ', () => {
  assert.equal(R.normalizeYmd_('2025-4-1'), '2025/04/01');
  assert.equal(R.normalizeYmd_('2025/02/30'), '');
  assert.equal(R.addMonthsYmd_('2025/08/31', 6), '2026/02/28');
  assert.equal(R.addMonthsYmd_('2023/08/31', 6), '2024/02/29');
  assert.equal(R.addDaysYmd_('2025/03/01', -1), '2025/02/28');
  assert.equal(R.weekdayYmd_('2025/11/30'), 0);
  assert.equal(R.fiscalYearOf_('2026/03/31', 4), 2025);
  assert.equal(R.fiscalYearOf_('2026/04/01', 4), 2026);
  assert.equal(R.addMonthsYm_('2025/12', 1), '2026/01');
  assert.equal(R.periodStartYm_('2026/02', 4), '2025/04');
  assert.deepEqual(plain(R.listYearMonths_('2025/11', '2026/02')), ['2025/11', '2025/12', '2026/01', '2026/02']);
});

test('法定時間外: 1日8時間超と週40時間超', () => {
  // 2025/11/24(月)〜11/29(土) に毎日9時間勤務 → 日 1h×6、週は 8h×6=48h → 土曜に 8h 計上
  const days = ['2025/11/24', '2025/11/25', '2025/11/26', '2025/11/27', '2025/11/28', '2025/11/29']
    .map((date) => ({ date, actualMinutes: 9 * 60 }));
  const r = plain(R.calcLegalOvertimeByDay_(days, { legalHolidayWeekday: 0, weekStartDay: 0 }));
  assert.equal(r['2025/11/24'].legalOvertime, 60);
  assert.equal(r['2025/11/28'].weeklyOvertime, 0);
  assert.equal(r['2025/11/29'].weeklyOvertime, 480);
  const total = Object.values(r).reduce((s, d) => s + d.legalOvertime, 0);
  assert.equal(total, 6 * 60 + 8 * 60);

  // 法定休日（日曜）の労働は時間外ではなく法定休日労働
  const sunday = plain(R.calcLegalOvertimeByDay_([{ date: '2025/11/30', actualMinutes: 600 }], {}));
  assert.equal(sunday['2025/11/30'].legalOvertime, 0);
  assert.equal(sunday['2025/11/30'].legalHolidayWork, 600);

  // 所定7時間の社員が8時間働いても法定時間外は0
  const r2 = plain(R.calcLegalOvertimeByDay_([{ date: '2025/11/25', actualMinutes: 480 }], {}));
  assert.equal(r2['2025/11/25'].legalOvertime, 0);
});

test('36協定: 単月100時間・複数月平均80時間・年720時間・回数', () => {
  const agreement = { monthlyLimit: 45, yearlyLimit: 360, specialMonthlyLimit: 100, specialYearlyLimit: 720, specialMonthCount: 6, warningThreshold: 80 };
  const month = (ym, ot, hol) => ({ yearMonth: ym, overtimeMinutes: ot * 60, holidayMinutes: (hol || 0) * 60 });

  const normal = R.evaluate36Agreement_(agreement, [month('2025/11', 10)], [month('2025/11', 10)]);
  assert.equal(normal.level, 0);

  // 時間外 90h + 休日 10h = 100h → 超過（100時間「未満」）
  const over100 = R.evaluate36Agreement_(agreement, [month('2025/11', 90, 10)], [month('2025/11', 90)]);
  assert.equal(over100.level, 2);

  // 2か月平均 85h → 超過
  const avg = R.evaluate36Agreement_(agreement, [month('2025/10', 85), month('2025/11', 85)], [month('2025/10', 85), month('2025/11', 85)]);
  assert.equal(avg.level, 2);
  assert.equal(avg.maxAverageMonths, 2);

  // 45h 超が 6 回 → 警告（上限到達）、7 回 → 超過
  const six = Array.from({ length: 6 }, (_, i) => month('2025/' + String(4 + i).padStart(2, '0'), 50));
  assert.equal(R.evaluate36Agreement_(agreement, six.slice(-6), six).level >= 1, true);
  assert.equal(R.evaluate36Agreement_(agreement, six.slice(-6), six).specialMonthCount, 6);
  const seven = six.concat([month('2025/10', 46)]);
  const r7 = R.evaluate36Agreement_(agreement, seven.slice(-6), seven);
  assert.equal(r7.level, 2);

  // 月の上限（月45時間）は「超えたら」特別条項扱い。ちょうど 45h は回数に数えない
  const exactly45 = R.evaluate36Agreement_(agreement, [month('2025/11', 45)], [month('2025/11', 45)]);
  assert.equal(exactly45.specialMonthCount, 0);
});

test('有給休暇: 入社6か月後に10日、以後1年ごと', () => {
  const schedule = plain(R.getPaidLeaveGrantSchedule_('2024/04/01', '2027/10/01'));
  assert.deepEqual(schedule.map((g) => [g.date, g.days]), [
    ['2024/10/01', 10],
    ['2025/10/01', 11],
    ['2026/10/01', 12],
    ['2027/10/01', 14]
  ]);
  // 8/31 入社 → 2/28（うるう年は 2/29）
  assert.equal(R.getPaidLeaveGrantSchedule_('2023/08/31', '2024/03/01')[0].date, '2024/02/29');
  // 2/29 入社でも毎年付与される（旧実装は入社記念日で判定していたため平年に付与されなかった）
  assert.deepEqual(plain(R.getPaidLeaveGrantSchedule_('2024/02/29', '2026/09/01')).map((g) => g.date),
    ['2024/08/29', '2025/08/29', '2026/08/29']);
  // 6.5年以上は20日
  const long = R.getPaidLeaveGrantSchedule_('2010/04/01', '2025/12/31');
  assert.equal(long[long.length - 1].days, 20);
  assert.equal(R.getLatestPaidLeaveGrant_('2025/09/01', '2025/12/31'), null);
});

test('有給休暇の繰越: 前回付与分の残りのみ（2年で時効）', () => {
  assert.equal(R.calcPaidLeaveCarryOver_({ remaining: 15, granted: 11 }, 20), 11);
  assert.equal(R.calcPaidLeaveCarryOver_({ remaining: 4, granted: 11 }, 20), 4);
  assert.equal(R.calcPaidLeaveCarryOver_({ remaining: 15, granted: 11 }, 5), 5);
  assert.equal(R.calcPaidLeaveCarryOver_({ remaining: -1, granted: 11 }, ''), 0);
  assert.equal(R.calcPaidLeaveCarryOver_(null, 20), 0);
});

test('休暇日数: 勤務日のみ数え、時間単位は所定労働時間で換算', () => {
  const isWorkingDay = (ymd) => {
    const w = R.weekdayYmd_(ymd);
    return w !== 0 && w !== 6 && ymd !== '2025/11/03';
  };
  assert.equal(R.calcLeaveDays_('全日', '2025/11/01', '2025/11/09', 0, 480, isWorkingDay), 4);
  assert.equal(R.calcLeaveDays_('午前', '2025/11/04', '2025/11/04', 0, 480, isWorkingDay), 0.5);
  assert.equal(R.calcLeaveDays_('時間', '2025/11/04', '2025/11/04', 3, 420, isWorkingDay), 0.429);
  assert.equal(R.calcLeaveDays_('全日', '2025/11/01', '2025/11/02', 0, 480, isWorkingDay), 0);
});

test('休暇申請の重複判定', () => {
  const req = (s, e, unit) => ({ startDate: s, endDate: e, unit });
  assert.equal(R.leaveRequestsConflict_(req('2025/11/04', '2025/11/06', '全日'), req('2025/11/06', '2025/11/06', '午前')), true);
  assert.equal(R.leaveRequestsConflict_(req('2025/11/04', '2025/11/04', '午前'), req('2025/11/04', '2025/11/04', '午後')), false);
  assert.equal(R.leaveRequestsConflict_(req('2025/11/04', '2025/11/04', '午前'), req('2025/11/04', '2025/11/04', '午前')), true);
  assert.equal(R.leaveRequestsConflict_(req('2025/11/04', '2025/11/05', '全日'), req('2025/11/06', '2025/11/06', '全日')), false);
});
