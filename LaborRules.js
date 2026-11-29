/**
 * 勤怠管理システム - 労務計算ロジック
 *
 * GAS の API（SpreadsheetApp / Utilities など）に依存しない純粋関数だけを置く。
 * Node.js からも読み込めるので tests/ でユニットテストしている。
 *
 * - 時刻は「その日の 0:00 からの分」の数値で扱う（翌日にまたがる場合は 1440 以上）
 * - 日付は 'yyyy/MM/dd' 形式の文字列で扱う（タイムゾーンの影響を受けないようにするため）
 */

const MINUTES_PER_DAY = 24 * 60;
const LEGAL_DAILY_LIMIT_MINUTES = 8 * 60;        // 法定労働時間（1日）
const LEGAL_WEEKLY_LIMIT_MINUTES = 40 * 60;      // 法定労働時間（1週）
const LEGAL_36_MONTHLY_TOTAL_MINUTES = 100 * 60; // 時間外＋休日労働：単月100時間未満
const LEGAL_36_AVERAGE_MINUTES = 80 * 60;        // 時間外＋休日労働：2〜6か月平均80時間以内
const LEGAL_36_YEARLY_MINUTES = 720 * 60;        // 時間外：特別条項でも年720時間以内
const LEGAL_36_SPECIAL_MONTH_COUNT = 6;          // 月45時間超は年6回まで
const LEGAL_PAID_LEAVE_TABLE = [10, 11, 12, 14, 16, 18, 20]; // 通常の労働者の付与日数
const ANNUAL_LEAVE_OBLIGATION_DAYS = 5;          // 年5日の時季指定義務
const HOURLY_LEAVE_MAX_DAYS = 5;                 // 時間単位年休は年5日分まで

// ========================================
// 時刻
// ========================================

/**
 * "H:mm" / "HH:mm" / "HH:mm:ss" を分に変換する（24時間超の "25:30" も可）。
 * 変換できない場合は NaN。
 */
function parseHm_(value) {
  if (value === null || value === undefined) return NaN;
  const m = String(value).trim().match(/^(\d{1,3}):([0-5]\d)(?::[0-5]\d)?$/);
  if (!m) return NaN;
  return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
}

/** 打刻時刻として妥当な "H:mm"（0:00〜23:59）か */
function isValidClockTime_(value) {
  return /^([01]?\d|2[0-3]):[0-5]\d$/.test(String(value === undefined || value === null ? '' : value).trim());
}

/** 分を "H:mm" に変換する（負数は 0 扱い） */
function formatHm_(minutes) {
  let m = Math.round(Number(minutes) || 0);
  if (m < 0) m = 0;
  return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
}

/** 区間 [aStart, aEnd) と [bStart, bEnd) の重なり（分） */
function overlapMinutes_(aStart, aEnd, bStart, bEnd) {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/**
 * 深夜時間帯（既定 22:00〜翌5:00）に含まれる勤務時間（分）を求める。
 * 早朝（0:00〜5:00）の勤務や日付をまたぐ勤務にも対応する。
 */
function calcNightMinutes_(startMinutes, endMinutes, nightStart, nightEnd) {
  if (!(endMinutes > startMinutes)) return 0;
  const wraps = nightEnd <= nightStart;
  const firstDay = Math.floor(startMinutes / MINUTES_PER_DAY) - 1;
  const lastDay = Math.floor(endMinutes / MINUTES_PER_DAY);
  let total = 0;
  for (let d = firstDay; d <= lastDay; d++) {
    const windowStart = d * MINUTES_PER_DAY + nightStart;
    const windowEnd = (wraps ? (d + 1) * MINUTES_PER_DAY : d * MINUTES_PER_DAY) + nightEnd;
    total += overlapMinutes_(startMinutes, endMinutes, windowStart, windowEnd);
  }
  return total;
}

/**
 * 1日の勤務時間を計算する。
 * @param {Object} p
 * @param {number} p.startMinutes     出勤（分）
 * @param {number} p.endMinutes       退勤（分）。出勤より前の場合は翌日の時刻として扱う
 * @param {number} p.breakMinutes     休憩（分）
 * @param {number} p.scheduledMinutes 所定労働時間（分）。0以下なら8時間
 * @param {number} p.nightStart       深夜開始（分）
 * @param {number} p.nightEnd         深夜終了（分）
 * @param {string} [p.dailyRounding]  'none'（既定・分単位） | 'up'（労働者に有利な切り上げのみ許容）
 * @param {number} [p.roundingUnit]   切り上げ単位（分）
 * @return {{actualMinutes:number, overtimeMinutes:number, nightMinutes:number, endMinutes:number}}
 */
function calcDailyWorkTimes_(p) {
  const start = Number(p.startMinutes);
  let end = Number(p.endMinutes);
  if (end < start) end += MINUTES_PER_DAY;

  const breakMinutes = Math.max(0, Number(p.breakMinutes) || 0);
  const actual = Math.max(0, end - start - breakMinutes);
  const scheduled = Number(p.scheduledMinutes) > 0 ? Number(p.scheduledMinutes) : LEGAL_DAILY_LIMIT_MINUTES;

  let overtime = Math.max(0, actual - scheduled);
  const unit = Number(p.roundingUnit) || 0;
  if (p.dailyRounding === 'up' && unit > 0) {
    overtime = Math.ceil(overtime / unit) * unit;
  }

  // 休憩の取得時間帯は記録していないため、深夜時間は実労働時間を上限とする
  const night = Math.min(actual, calcNightMinutes_(start, end, Number(p.nightStart), Number(p.nightEnd)));

  return { actualMinutes: actual, overtimeMinutes: overtime, nightMinutes: night, endMinutes: end };
}

/**
 * 1か月の時間外合計の端数処理。
 * 通達（昭63.3.14 基発150号）で認められている
 * 「1時間未満の端数を30分未満切り捨て・30分以上切り上げ」のみ対応。
 * @param {number} minutes
 * @param {string} mode 'none' | 'half-hour'
 */
function roundMonthlyOvertime_(minutes, mode) {
  if (mode !== 'half-hour') return minutes;
  const remainder = minutes % 60;
  return remainder >= 30 ? minutes - remainder + 60 : minutes - remainder;
}

// ========================================
// 日付（'yyyy/MM/dd' 文字列）
// ========================================

function formatYmdParts_(y, m, d) {
  return y + '/' + String(m).padStart(2, '0') + '/' + String(d).padStart(2, '0');
}

/** 'yyyy/MM/dd' または 'yyyy-MM-dd' を解析する。存在しない日付は null */
function parseYmd_(value) {
  const m = String(value === undefined || value === null ? '' : value).trim()
    .match(/^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})$/);
  if (!m) return null;
  const y = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  const d = parseInt(m[3], 10);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return { y: y, m: mo, d: d };
}

/** 日付文字列を 'yyyy/MM/dd' に正規化する。不正なら '' */
function normalizeYmd_(value) {
  const p = parseYmd_(value);
  return p ? formatYmdParts_(p.y, p.m, p.d) : '';
}

function ymdToUtcMillis_(ymd) {
  const p = parseYmd_(ymd);
  if (!p) return NaN;
  return Date.UTC(p.y, p.m - 1, p.d);
}

function utcMillisToYmd_(millis) {
  const dt = new Date(millis);
  return formatYmdParts_(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function addDaysYmd_(ymd, days) {
  return utcMillisToYmd_(ymdToUtcMillis_(ymd) + days * 86400000);
}

/** 月を加算する。月末を超える場合は月末日に丸める（8/31 + 6か月 → 2/28 or 2/29） */
function addMonthsYmd_(ymd, months) {
  const p = parseYmd_(ymd);
  const total = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(total / 12);
  const m = total % 12 + 1;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return formatYmdParts_(y, m, Math.min(p.d, lastDay));
}

/** 曜日（0=日曜） */
function weekdayYmd_(ymd) {
  return new Date(ymdToUtcMillis_(ymd)).getUTCDay();
}

/** b - a の日数 */
function diffDaysYmd_(a, b) {
  return Math.round((ymdToUtcMillis_(b) - ymdToUtcMillis_(a)) / 86400000);
}

/** 'yyyy/MM/dd' → 'yyyy/MM' */
function ymOf_(ymd) {
  return String(ymd).slice(0, 7);
}

/** 'yyyy/MM' に月を加算する */
function addMonthsYm_(ym, months) {
  const parts = String(ym).split('/');
  const total = parseInt(parts[0], 10) * 12 + (parseInt(parts[1], 10) - 1) + months;
  return Math.floor(total / 12) + '/' + String(total % 12 + 1).padStart(2, '0');
}

/** 年度（startMonth 月始まり）を返す */
function fiscalYearOf_(ymd, startMonth) {
  const p = parseYmd_(ymd);
  const start = Number(startMonth) || 4;
  return p.m < start ? p.y - 1 : p.y;
}

/** 年度の開始年月 'yyyy/MM' */
function fiscalYearStartYm_(fiscalYear, startMonth) {
  const start = Number(startMonth) || 4;
  return fiscalYear + '/' + String(start).padStart(2, '0');
}

/** 期間の開始年月から対象年月までの年月リスト（古い順） */
function listYearMonths_(fromYm, toYm) {
  const list = [];
  let ym = fromYm;
  while (ym <= toYm && list.length < 240) {
    list.push(ym);
    ym = addMonthsYm_(ym, 1);
  }
  return list;
}

/** 対象年月が属する協定期間（startMonth 月始まり）の開始年月 */
function periodStartYm_(ym, startMonth) {
  const start = Number(startMonth) || 4;
  const parts = String(ym).split('/');
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10);
  const startYear = m < start ? y - 1 : y;
  return startYear + '/' + String(start).padStart(2, '0');
}

// ========================================
// 法定時間外・法定休日労働
// ========================================

/**
 * 日別の実労働時間から、法定時間外（1日8時間・1週40時間超）と法定休日労働を求める。
 * 週の法定時間外は、週の累計が40時間を超えた日に計上する。
 * 日付をまたぐ勤務は始業日の労働として扱う。
 *
 * @param {Array<{date:string, actualMinutes:number}>} days 同一従業員の日別実労働（同日複数行は合算）
 * @param {{legalHolidayWeekday:number, weekStartDay:number}} options
 * @return {Object<string, {dailyOvertime:number, weeklyOvertime:number, legalOvertime:number, legalHolidayWork:number}>}
 */
function calcLegalOvertimeByDay_(days, options) {
  const opts = options || {};
  const legalHoliday = opts.legalHolidayWeekday === undefined ? 0 : Number(opts.legalHolidayWeekday);
  const weekStart = opts.weekStartDay === undefined ? 0 : Number(opts.weekStartDay);

  const merged = {};
  (days || []).forEach(function(day) {
    const date = normalizeYmd_(day.date);
    if (!date) return;
    merged[date] = (merged[date] || 0) + Math.max(0, Number(day.actualMinutes) || 0);
  });

  const weeklyTotals = {};
  const result = {};
  Object.keys(merged).sort().forEach(function(date) {
    const actual = merged[date];
    const weekday = weekdayYmd_(date);

    if (weekday === legalHoliday) {
      result[date] = { dailyOvertime: 0, weeklyOvertime: 0, legalOvertime: 0, legalHolidayWork: actual };
      return;
    }

    const dailyOvertime = Math.max(0, actual - LEGAL_DAILY_LIMIT_MINUTES);
    const withinDaily = actual - dailyOvertime;
    const weekKey = addDaysYmd_(date, -((weekday - weekStart + 7) % 7));
    const before = weeklyTotals[weekKey] || 0;
    const after = before + withinDaily;
    weeklyTotals[weekKey] = after;
    const weeklyOvertime = Math.max(0, after - LEGAL_WEEKLY_LIMIT_MINUTES) -
      Math.max(0, before - LEGAL_WEEKLY_LIMIT_MINUTES);

    result[date] = {
      dailyOvertime: dailyOvertime,
      weeklyOvertime: weeklyOvertime,
      legalOvertime: dailyOvertime + weeklyOvertime,
      legalHolidayWork: 0
    };
  });
  return result;
}

// ========================================
// 36協定
// ========================================

/**
 * 36協定の上限チェック。
 *
 * @param {Object} agreement 協定値（時間単位）
 *   {monthlyLimit, yearlyLimit, specialMonthlyLimit, specialYearlyLimit, specialMonthCount, warningThreshold}
 *   specialMonthlyLimit は「時間外＋休日労働」の月上限として扱う。
 * @param {Array<{yearMonth:string, overtimeMinutes:number, holidayMinutes:number}>} recentMonths
 *   対象月を末尾とする直近6か月（古い順・データがない月は0）
 * @param {Array<{yearMonth:string, overtimeMinutes:number}>} periodMonths
 *   協定の対象期間の開始月〜対象月（古い順）
 * @return {Object} level: 0=正常, 1=警告, 2=超過
 */
function evaluate36Agreement_(agreement, recentMonths, periodMonths) {
  const num = function(v) { return Number(v) || 0; };
  const h = formatHm_;
  const monthlyLimit = num(agreement.monthlyLimit) * 60;
  const yearlyLimit = num(agreement.yearlyLimit) * 60;
  const specialMonthly = num(agreement.specialMonthlyLimit) * 60;
  const specialYearly = num(agreement.specialYearlyLimit) * 60;
  const countLimit = Math.min(num(agreement.specialMonthCount) || LEGAL_36_SPECIAL_MONTH_COUNT, LEGAL_36_SPECIAL_MONTH_COUNT);
  const thresholdRate = (num(agreement.warningThreshold) || 80) / 100;

  const recent = recentMonths || [];
  const period = periodMonths || [];
  const target = recent.length > 0 ? recent[recent.length - 1] : { overtimeMinutes: 0, holidayMinutes: 0 };
  const monthlyOvertime = num(target.overtimeMinutes);
  const monthlyTotal = monthlyOvertime + num(target.holidayMinutes);
  const yearlyOvertime = period.reduce(function(sum, m) { return sum + num(m.overtimeMinutes); }, 0);
  const specialMonthCount = monthlyLimit > 0
    ? period.filter(function(m) { return num(m.overtimeMinutes) > monthlyLimit; }).length
    : 0;

  let level = 0;
  const warnings = [];
  const raise = function(lv, message) {
    level = Math.max(level, lv);
    warnings.push(message);
  };

  // 単月：時間外＋休日労働 100時間未満
  if (monthlyTotal >= LEGAL_36_MONTHLY_TOTAL_MINUTES) {
    raise(2, '時間外・休日労働の合計（' + h(monthlyTotal) + '）が法定上限（月100時間未満）に達しています');
  } else if (specialMonthly > 0 && monthlyTotal > specialMonthly) {
    raise(2, '時間外・休日労働の合計（' + h(monthlyTotal) + '）が特別条項の月上限（' + agreement.specialMonthlyLimit + '時間）を超過しています');
  } else if (monthlyTotal >= LEGAL_36_MONTHLY_TOTAL_MINUTES * thresholdRate) {
    raise(1, '時間外・休日労働の合計（' + h(monthlyTotal) + '）が法定上限（月100時間未満）に近づいています');
  }

  // 2〜6か月平均：時間外＋休日労働 80時間以内
  let maxAverage = 0;
  let maxAverageMonths = 0;
  for (let n = 2; n <= Math.min(6, recent.length); n++) {
    const slice = recent.slice(-n);
    const avg = slice.reduce(function(sum, m) { return sum + num(m.overtimeMinutes) + num(m.holidayMinutes); }, 0) / n;
    if (avg > maxAverage) {
      maxAverage = avg;
      maxAverageMonths = n;
    }
  }
  if (maxAverage > LEGAL_36_AVERAGE_MINUTES) {
    raise(2, '直近' + maxAverageMonths + 'か月の時間外・休日労働の平均（' + h(maxAverage) + '）が法定上限（80時間）を超過しています');
  } else if (maxAverage >= LEGAL_36_AVERAGE_MINUTES * thresholdRate) {
    raise(1, '直近' + maxAverageMonths + 'か月の時間外・休日労働の平均（' + h(maxAverage) + '）が法定上限（80時間）に近づいています');
  }

  // 月の時間外：原則の上限（通常45時間）
  if (monthlyLimit > 0) {
    if (monthlyOvertime > monthlyLimit) {
      raise(1, '月間の時間外労働（' + h(monthlyOvertime) + '）が原則の上限（' + agreement.monthlyLimit + '時間）を超えています（特別条項の適用月）');
    } else if (monthlyOvertime >= monthlyLimit * thresholdRate) {
      raise(1, '月間の時間外労働（' + h(monthlyOvertime) + '）が警告閾値（' + (agreement.monthlyLimit * thresholdRate) + '時間）に達しています');
    }
  }

  // 年の時間外
  const yearlyCap = specialYearly > 0 ? Math.min(specialYearly, LEGAL_36_YEARLY_MINUTES) : LEGAL_36_YEARLY_MINUTES;
  if (yearlyOvertime > yearlyCap) {
    raise(2, '年間の時間外労働（' + h(yearlyOvertime) + '）が特別条項の年上限（' + (yearlyCap / 60) + '時間）を超過しています');
  } else if (yearlyLimit > 0 && yearlyOvertime > yearlyLimit) {
    raise(1, '年間の時間外労働（' + h(yearlyOvertime) + '）が原則の上限（' + agreement.yearlyLimit + '時間）を超えています');
  } else if (yearlyLimit > 0 && yearlyOvertime >= yearlyLimit * thresholdRate) {
    raise(1, '年間の時間外労働（' + h(yearlyOvertime) + '）が警告閾値（' + (agreement.yearlyLimit * thresholdRate) + '時間）に達しています');
  }

  // 特別条項の適用回数（年6回まで）
  if (specialMonthCount > countLimit) {
    raise(2, '原則の上限を超えた月が' + specialMonthCount + '回あり、特別条項の上限（' + countLimit + '回）を超過しています');
  } else if (monthlyLimit > 0 && specialMonthCount === countLimit) {
    raise(1, '原則の上限を超えた月が上限の' + countLimit + '回に達しました。今期はこれ以上、月' + agreement.monthlyLimit + '時間を超えられません');
  }

  return {
    level: level,
    warnings: warnings,
    monthlyOvertimeMinutes: monthlyOvertime,
    monthlyTotalMinutes: monthlyTotal,
    yearlyOvertimeMinutes: yearlyOvertime,
    specialMonthCount: specialMonthCount,
    specialMonthCountLimit: countLimit,
    maxAverageMinutes: Math.round(maxAverage),
    maxAverageMonths: maxAverageMonths
  };
}

// ========================================
// 年次有給休暇
// ========================================

/**
 * 法定の付与スケジュール（雇入れ6か月後に10日、以後1年ごと）を返す。
 * @param {string} hireYmd 入社日
 * @param {string} untilYmd この日までの付与日を列挙する
 * @return {Array<{date:string, index:number, days:number}>}
 */
function getPaidLeaveGrantSchedule_(hireYmd, untilYmd) {
  const hire = normalizeYmd_(hireYmd);
  const until = normalizeYmd_(untilYmd);
  if (!hire || !until) return [];
  const list = [];
  for (let k = 0; k < 80; k++) {
    // 連続加算すると月末丸めがずれていくため、毎回入社日から計算する
    const date = addMonthsYmd_(hire, 6 + 12 * k);
    if (date > until) break;
    list.push({ date: date, index: k, days: LEGAL_PAID_LEAVE_TABLE[Math.min(k, LEGAL_PAID_LEAVE_TABLE.length - 1)] });
  }
  return list;
}

/** asOf 時点で直近の付与（なければ null） */
function getLatestPaidLeaveGrant_(hireYmd, asOfYmd) {
  const schedule = getPaidLeaveGrantSchedule_(hireYmd, asOfYmd);
  return schedule.length > 0 ? schedule[schedule.length - 1] : null;
}

/**
 * 次回付与時の繰越日数。
 * 時効は2年なので、繰り越せるのは前回付与分の未消化分のみ（それ以前の繰越分は消滅）。
 * 消化は古い付与分（繰越分）から充当する前提。
 * @param {{remaining:number, granted:number}|null} previous 前回付与期間の残数
 * @param {number|string} maxCarryOver 繰越上限（空欄なら上限なし）
 */
function calcPaidLeaveCarryOver_(previous, maxCarryOver) {
  if (!previous) return 0;
  const remaining = Math.max(0, Number(previous.remaining) || 0);
  const granted = Math.max(0, Number(previous.granted) || 0);
  let carry = Math.min(remaining, granted);
  if (maxCarryOver !== '' && maxCarryOver !== null && maxCarryOver !== undefined) {
    const cap = Number(maxCarryOver);
    if (!isNaN(cap) && cap >= 0) carry = Math.min(carry, cap);
  }
  return carry;
}

/**
 * 休暇の取得日数を計算する。
 * @param {string} unit LEAVE_UNITS の値
 * @param {string} startYmd
 * @param {string} endYmd
 * @param {number} hours 時間単位の場合の時間数
 * @param {number} scheduledMinutes 1日の所定労働時間（分）
 * @param {function(string):boolean} isWorkingDay
 * @return {number}
 */
function calcLeaveDays_(unit, startYmd, endYmd, hours, scheduledMinutes, isWorkingDay) {
  if (unit === LEAVE_UNITS.FULL_DAY) {
    let days = 0;
    for (let d = startYmd; d <= endYmd; d = addDaysYmd_(d, 1)) {
      if (isWorkingDay(d)) days++;
    }
    return days;
  }
  if (!isWorkingDay(startYmd)) return 0;
  if (unit === LEAVE_UNITS.AM || unit === LEAVE_UNITS.PM) return 0.5;
  if (unit === LEAVE_UNITS.HOURLY) {
    const daily = Number(scheduledMinutes) > 0 ? Number(scheduledMinutes) : LEGAL_DAILY_LIMIT_MINUTES;
    return Math.round((Number(hours) * 60 / daily) * 1000) / 1000;
  }
  return 0;
}

/**
 * 2つの休暇申請の期間が両立しないか。
 * 全日を含む重なりは不可。午前同士・午後同士も不可。午前＋午後、時間単位との組み合わせは可。
 */
function leaveRequestsConflict_(a, b) {
  if (a.endDate < b.startDate || b.endDate < a.startDate) return false;
  if (a.unit === LEAVE_UNITS.FULL_DAY || b.unit === LEAVE_UNITS.FULL_DAY) return true;
  if (a.unit === LEAVE_UNITS.HOURLY || b.unit === LEAVE_UNITS.HOURLY) return false;
  return a.unit === b.unit;
}
