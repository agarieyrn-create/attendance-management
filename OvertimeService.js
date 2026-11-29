/**
 * 勤怠管理システム - 残業・36協定サービス
 *
 * 用語
 * - 所定外残業: 実労働 − 所定労働時間（勤怠記録の「残業時間」列。賃金計算用）
 * - 法定時間外: 1日8時間・1週40時間を超えた労働（36協定の上限管理の対象）
 * - 法定休日労働: 法定休日（設定 LEGAL_HOLIDAY_WEEKDAY）の労働
 */

// ========================================
// 36協定設定
// ========================================

function rowTo36Agreement_(row) {
  const cols = COLUMNS.AGREEMENT_36;
  return {
    id: normalizeId_(row[cols.ID]),
    name: String(row[cols.NAME] || ''),
    monthlyLimit: toNumber_(row[cols.MONTHLY_LIMIT], 0),
    yearlyLimit: toNumber_(row[cols.YEARLY_LIMIT], 0),
    specialMonthlyLimit: toNumber_(row[cols.SPECIAL_MONTHLY_LIMIT], 0),
    specialYearlyLimit: toNumber_(row[cols.SPECIAL_YEARLY_LIMIT], 0),
    specialMonthCount: toNumber_(row[cols.SPECIAL_MONTH_COUNT], LEGAL_36_SPECIAL_MONTH_COUNT),
    warningThreshold: toNumber_(row[cols.WARNING_THRESHOLD], 80),
    department: String(row[cols.DEPARTMENT] || ''),
    note: String(row[cols.NOTE] || '')
  };
}

function getAll36Agreements_() {
  return memo_('derived:agreements', function() {
    return getSheetRecords_(SHEET_NAMES.AGREEMENT_36, true).map(function(r) { return rowTo36Agreement_(r.row); });
  });
}

/** 従業員に適用される36協定（部署別 → 管理監督者 → 既定の順） */
function get36Agreement_(employee) {
  if (!employee) return null;
  const agreements = getAll36Agreements_();
  const byDepartment = agreements.filter(function(a) { return a.department && a.department === employee.department; })[0];
  if (byDepartment) return byDepartment;
  if (employee.role === ROLES.ADMIN || employee.position === '部長') {
    const manager = agreements.filter(function(a) { return a.name === '管理監督者'; })[0];
    if (manager) return manager;
  }
  return agreements.filter(function(a) { return a.id === '36AGR001'; })[0] || null;
}

// ========================================
// 集計
// ========================================

/** 従業員の日別の法定時間外・法定休日労働（全期間を一度だけ計算してメモ化） */
function getLegalBreakdown_(employeeId) {
  return memo_('derived:legal:' + normalizeId_(employeeId), function() {
    const days = getEmployeeAttendance_(employeeId)
      .filter(function(r) { return r.clockIn && r.clockOut; })
      .map(function(r) { return { date: r.date, actualMinutes: r.actualMinutes }; });
    return calcLegalOvertimeByDay_(days, {
      legalHolidayWeekday: getSettingNumber_('LEGAL_HOLIDAY_WEEKDAY', 0),
      weekStartDay: getSettingNumber_('WEEK_START_DAY', 0)
    });
  });
}

/** 従業員の月別集計（メモ化） */
function getMonthlyTotalsMap_(employeeId) {
  return memo_('derived:monthly:' + normalizeId_(employeeId), function() {
    const map = {};
    const ensure = function(ym) {
      return map[ym] = map[ym] || {
        legalOvertimeMinutes: 0,
        legalHolidayMinutes: 0,
        scheduledOvertimeMinutes: 0,
        nightMinutes: 0,
        holidayMinutes: 0
      };
    };
    const legal = getLegalBreakdown_(employeeId);
    Object.keys(legal).forEach(function(date) {
      const m = ensure(ymOf_(date));
      m.legalOvertimeMinutes += legal[date].legalOvertime;
      m.legalHolidayMinutes += legal[date].legalHolidayWork;
    });
    getEmployeeAttendance_(employeeId).forEach(function(r) {
      if (!r.clockOut) return;
      const m = ensure(ymOf_(r.date));
      m.scheduledOvertimeMinutes += r.overtimeMinutes;
      m.nightMinutes += r.nightMinutes;
      m.holidayMinutes += r.holidayMinutes;
    });
    return map;
  });
}

const EMPTY_MONTH_TOTALS_ = {
  legalOvertimeMinutes: 0,
  legalHolidayMinutes: 0,
  scheduledOvertimeMinutes: 0,
  nightMinutes: 0,
  holidayMinutes: 0
};

function getMonthlyTotals_(employeeId, yearMonth) {
  return getMonthlyTotalsMap_(employeeId)[yearMonth] || EMPTY_MONTH_TOTALS_;
}

/** 月の法定時間外（分）。端数処理をしない実労働ベースの値で、36協定の判定に使う */
function getLegalOvertime_(employeeId, yearMonth) {
  return getMonthlyTotals_(employeeId, yearMonth).legalOvertimeMinutes;
}

/**
 * 月次の端数処理を適用した法定時間外（分）。賃金計算用（月次集計）にだけ使う。
 * 36協定の判定に使うと、丸めで上限超えを見逃したり誤検知したりするため使わないこと。
 */
function getRoundedLegalOvertime_(employeeId, yearMonth) {
  return roundMonthlyOvertime_(getLegalOvertime_(employeeId, yearMonth), getMonthlyRoundingMode_());
}

/** 協定期間（開始月〜対象月）の法定時間外合計（分・端数処理なし） */
function getPeriodLegalOvertime_(employeeId, yearMonth) {
  return listYearMonths_(periodStartYm_(yearMonth, getAgreementStartMonth_()), yearMonth)
    .reduce(function(sum, ym) { return sum + getLegalOvertime_(employeeId, ym); }, 0);
}

// ========================================
// 36協定チェック
// ========================================

function check36Agreement_(employee, yearMonth) {
  const ym = yearMonth || ymOf_(todayYmd_());
  const agreement = get36Agreement_(employee);
  if (!agreement || !agreement.monthlyLimit) {
    return {
      employeeId: employee ? employee.id : '',
      yearMonth: ym,
      status: STATUS.AGREEMENT_36.NORMAL,
      message: '労働時間規制対象外',
      isExempt: true,
      warnings: [],
      agreement: agreement
    };
  }

  const recentMonths = [];
  for (let i = 5; i >= 0; i--) {
    const m = addMonthsYm_(ym, -i);
    recentMonths.push({
      yearMonth: m,
      overtimeMinutes: getLegalOvertime_(employee.id, m),
      holidayMinutes: getMonthlyTotals_(employee.id, m).legalHolidayMinutes
    });
  }
  const periodMonths = listYearMonths_(periodStartYm_(ym, getAgreementStartMonth_()), ym).map(function(m) {
    return { yearMonth: m, overtimeMinutes: getLegalOvertime_(employee.id, m) };
  });

  const result = evaluate36Agreement_(agreement, recentMonths, periodMonths);
  const statuses = [STATUS.AGREEMENT_36.NORMAL, STATUS.AGREEMENT_36.WARNING, STATUS.AGREEMENT_36.EXCEEDED];
  return {
    employeeId: employee.id,
    yearMonth: ym,
    isExempt: false,
    status: statuses[result.level],
    warnings: result.warnings,
    agreement: agreement,
    monthlyOvertime: formatHm_(result.monthlyOvertimeMinutes),
    monthlyOvertimeMinutes: result.monthlyOvertimeMinutes,
    monthlyTotal: formatHm_(result.monthlyTotalMinutes),
    yearlyOvertime: formatHm_(result.yearlyOvertimeMinutes),
    yearlyOvertimeMinutes: result.yearlyOvertimeMinutes,
    specialMonthCount: result.specialMonthCount,
    specialMonthCountLimit: result.specialMonthCountLimit,
    maxAverage: formatHm_(result.maxAverageMinutes),
    maxAverageMonths: result.maxAverageMonths
  };
}

function checkAll36Agreements_(yearMonth) {
  return getActiveEmployees_()
    .map(function(employee) {
      const check = check36Agreement_(employee, yearMonth);
      if (check.isExempt) return null;
      return {
        employeeId: employee.id,
        employeeName: employee.name,
        department: employee.department,
        status: check.status,
        monthlyOvertime: check.monthlyOvertime,
        yearlyOvertime: check.yearlyOvertime,
        warnings: check.warnings
      };
    })
    .filter(function(r) { return r !== null; });
}

/** 36協定アラートメール（同じ月・同じステータスでは再送しない） */
function send36AgreementWarningEmail_(employee, check) {
  const props = PropertiesService.getScriptProperties();
  const key = 'mail36:' + employee.id + ':' + check.yearMonth;
  if (props.getProperty(key) === check.status) return;

  const recipients = [];
  if (employee.email) recipients.push(employee.email);
  const manager = getEmployeeById_(employee.managerId);
  if (manager && manager.email) recipients.push(manager.email);
  const adminEmail = getSetting_('NOTIFICATION_EMAIL');
  if (adminEmail) recipients.push(String(adminEmail));
  if (recipients.length === 0) return;

  const label = check.status === STATUS.AGREEMENT_36.EXCEEDED ? '【超過】' : '【警告】';
  const a = check.agreement;
  const body = [
    employee.name + 'さんの時間外労働について、36協定に関するアラートが発生しました。',
    '',
    '■現在の状況（' + check.yearMonth + '）',
    '・ステータス: ' + check.status,
    '・月間の法定時間外: ' + check.monthlyOvertime,
    '・月間の時間外＋休日労働: ' + check.monthlyTotal,
    '・直近' + check.maxAverageMonths + 'か月平均（時間外＋休日）: ' + check.maxAverage,
    '・協定期間の法定時間外累計: ' + check.yearlyOvertime,
    '・原則上限を超えた月数: ' + check.specialMonthCount + '回',
    '',
    '■警告内容',
    check.warnings.map(function(w) { return '・' + w; }).join('\n'),
    '',
    '■36協定上限',
    '・月間上限: ' + a.monthlyLimit + '時間',
    '・年間上限: ' + a.yearlyLimit + '時間',
    '・特別条項 月上限（時間外＋休日）: ' + a.specialMonthlyLimit + '時間',
    '・特別条項 年上限: ' + a.specialYearlyLimit + '時間',
    '',
    '早急に対応をお願いします。'
  ].join('\n');

  sendMail_(recipients, label + ' 36協定 時間外労働アラート - ' + employee.name, body);
  props.setProperty(key, check.status);
}

/** 残業状況（ダッシュボード・残業状況ページ用） */
function getOvertimeSummary_(employee) {
  const today = todayYmd_();
  const ym = ymOf_(today);
  const totals = getMonthlyTotals_(employee.id, ym);
  const check = check36Agreement_(employee, ym);
  const agreement = check.agreement;
  const monthlyLegal = getLegalOvertime_(employee.id, ym);
  const yearlyLegal = getPeriodLegalOvertime_(employee.id, ym);
  const percentage = function(minutes, limitHours) {
    return limitHours > 0 ? Math.round(minutes / 60 / limitHours * 100) : null;
  };

  return {
    yearMonth: ym,
    fiscalYear: getFiscalYear_(today),
    isExempt: check.isExempt,
    monthly: {
      overtime: formatHm_(monthlyLegal),
      scheduledOvertime: formatHm_(totals.scheduledOvertimeMinutes),
      legalHolidayWork: formatHm_(totals.legalHolidayMinutes),
      nightWork: formatHm_(totals.nightMinutes),
      holidayWork: formatHm_(totals.holidayMinutes),
      total: formatHm_(monthlyLegal + totals.legalHolidayMinutes),
      limit: agreement ? agreement.monthlyLimit : null,
      percentage: agreement ? percentage(monthlyLegal, agreement.monthlyLimit) : null
    },
    yearly: {
      overtime: formatHm_(yearlyLegal),
      limit: agreement ? agreement.yearlyLimit : null,
      percentage: agreement ? percentage(yearlyLegal, agreement.yearlyLimit) : null,
      specialMonthCount: check.specialMonthCount || 0,
      specialMonthLimit: check.specialMonthCountLimit || LEGAL_36_SPECIAL_MONTH_COUNT
    },
    maxAverage: check.maxAverage || '0:00',
    status: check.status,
    warnings: check.warnings
  };
}
