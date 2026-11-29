/**
 * 勤怠管理システム - エントリーポイント・バッチ処理
 *
 * 公開してよい（_ で終わらない）関数は次のものだけ:
 * - doGet / doPost
 * - Api.js の api* 関数
 * - エディタ実行用: initialSetup, generateInitialPasswords（オーナーのみ実行可）
 * - トリガー用: dailyCheck36Agreement, monthlyAggregation, dailyLeaveGrantCheck（トリガー／オーナーのみ実行可）
 */

const TRIGGER_HANDLERS_ = ['dailyCheck36Agreement', 'monthlyAggregation', 'dailyLeaveGrantCheck'];
const INCLUDABLE_FILES_ = ['css', 'javascript'];

// ========================================
// Web アプリ
// ========================================

function doGet(e) {
  const output = HtmlService.createTemplateFromFile('index')
    .evaluate()
    .setTitle('勤怠管理システム')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');

  // 既定では他サイトへの埋め込み（クリックジャッキング）を許可しない
  let allowEmbed = false;
  try {
    allowEmbed = isYes_(getSetting_('ALLOW_IFRAME_EMBED'));
  } catch (err) {
    console.error('設定の読み込みに失敗しました:', err);
  }
  if (allowEmbed) {
    output.setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  }
  return output;
}

/**
 * POST API（外部端末からの打刻など）。
 * body: {"action": "...", "token": "...", ...}
 * token は apiLogin で取得したもの（Google 認証の場合は不要）。
 */
function doPost(e) {
  let result;
  try {
    const data = JSON.parse(e && e.postData ? e.postData.contents : '{}');
    const token = data.token;
    switch (data.action) {
      case 'login':
        result = apiLogin(data.employeeId, data.password);
        break;
      case 'clockIn':
        result = apiClockIn(token, data.note);
        break;
      case 'clockOut':
        result = apiClockOut(token, data.note);
        break;
      case 'createLeaveRequest':
        result = apiCreateLeaveRequest(token, data);
        break;
      case 'approveLeaveRequest':
        result = apiApproveLeaveRequest(token, data.requestId, data.comment);
        break;
      case 'rejectLeaveRequest':
        result = apiRejectLeaveRequest(token, data.requestId, data.comment);
        break;
      case 'updateAttendance':
        result = apiUpdateAttendance(token, data);
        break;
      default:
        result = errorResponse_('不明なアクションです', 'UNKNOWN_ACTION');
    }
  } catch (error) {
    console.error('doPost error:', error);
    result = errorResponse_('リクエストを処理できませんでした', 'BAD_REQUEST');
  }
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

/** テンプレートからのみ使う（index.html の <?!= include_('css') ?>） */
function include_(filename) {
  if (INCLUDABLE_FILES_.indexOf(filename) === -1) throw new Error('include できないファイルです: ' + filename);
  return HtmlService.createHtmlOutputFromFile(filename).getContent();
}

// ========================================
// セットアップ（スクリプトエディタから実行）
// ========================================

/** 初期セットアップ: 補助シートの作成・トリガー設定・規程ドキュメントの作成 */
function initialSetup() {
  assertOwner_();
  ensureSheet_(SHEET_NAMES.CREDENTIALS, SHEET_HEADERS.CREDENTIALS);
  ensureSheet_(SHEET_NAMES.AUDIT_LOG, SHEET_HEADERS.AUDIT_LOG);
  ensureSheet_(SHEET_NAMES.MONTHLY_SUMMARY, SHEET_HEADERS.MONTHLY_SUMMARY);
  setupTriggers_();
  setupDocumentSheet_();
  console.log('初期セットアップが完了しました');
}

/**
 * パスワード未設定の在籍者に一時パスワードを発行し、実行ログに出力する。
 * 本人に安全な方法で伝え、初回ログイン後に変更してもらうこと。
 */
function generateInitialPasswords() {
  assertOwner_();
  const issued = withLock_(function() {
    return getActiveEmployees_()
      .filter(function(emp) { return !getCredential_(emp.id); })
      .map(function(emp) {
        const temporary = generateTemporaryPassword_();
        saveCredential_(emp.id, temporary, true);
        return emp.id + '\t' + emp.name + '\t' + temporary;
      });
  });
  if (issued.length === 0) {
    console.log('パスワード未設定の従業員はいません');
    return;
  }
  Logger.log('社員ID\t氏名\t一時パスワード\n' + issued.join('\n'));
}

/** このプロジェクトのトリガーだけを作り直す（他のトリガーは消さない） */
function setupTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function(trigger) {
    if (TRIGGER_HANDLERS_.indexOf(trigger.getHandlerFunction()) !== -1) {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  ScriptApp.newTrigger('dailyCheck36Agreement').timeBased().atHour(9).everyDays(1).create();
  ScriptApp.newTrigger('monthlyAggregation').timeBased().onMonthDay(1).atHour(1).create();
  ScriptApp.newTrigger('dailyLeaveGrantCheck').timeBased().atHour(0).everyDays(1).create();
  console.log('トリガーを設定しました');
}

// ========================================
// トリガー
// ========================================

/** 毎日: 36協定チェック・年5日取得義務のアラート */
function dailyCheck36Agreement(e) {
  assertTriggerOrOwner_(e);
  const ym = ymOf_(todayYmd_());
  let alertCount = 0;
  getActiveEmployees_().forEach(function(employee) {
    const check = check36Agreement_(employee, ym);
    if (!check.isExempt && check.status !== STATUS.AGREEMENT_36.NORMAL) {
      send36AgreementWarningEmail_(employee, check);
      alertCount++;
    }
  });
  console.log('36協定チェック完了: アラート ' + alertCount + '名');

  if (Number(todayYmd_().slice(8, 10)) === 1) {
    notifyAnnualLeaveObligations_();
  }
}

/** 毎月1日: 前月の月次集計（再実行しても同じ行を上書きする） */
function monthlyAggregation(e) {
  assertTriggerOrOwner_(e);
  const ym = addMonthsYm_(ymOf_(todayYmd_()), -1);
  const count = aggregateMonth_(ym);
  console.log('月次集計完了: ' + ym + ', ' + count + '名');
}

/** 毎日: 入社日基準の有給休暇の自動付与 */
function dailyLeaveGrantCheck(e) {
  assertTriggerOrOwner_(e);
  const granted = grantPaidLeaves_(todayYmd_());
  granted.forEach(function(g) {
    console.log('有給付与: ' + g.employeeName + ' ' + g.date + ' ' + g.days + '日（繰越 ' + g.carriedOver + '日）');
  });
}

// ========================================
// 月次集計
// ========================================

/** 月次集計を作成・更新する。集計した人数を返す */
function aggregateMonth_(yearMonth) {
  return withLock_(function() {
    ensureSheet_(SHEET_NAMES.MONTHLY_SUMMARY, SHEET_HEADERS.MONTHLY_SUMMARY);
    const employees = getActiveEmployees_();
    const paidTypeId = getPaidLeaveTypeId_();
    const absenceTypeId = normalizeId_(getSetting_('ABSENCE_LEAVE_TYPE_ID'));
    const lateThreshold = getSettingNumber_('LATE_THRESHOLD', 0);
    const earlyThreshold = getSettingNumber_('EARLY_LEAVE_THRESHOLD', 0);
    const lastDay = addDaysYmd_(addMonthsYm_(yearMonth, 1) + '/01', -1);
    const firstDay = yearMonth + '/01';

    // 既存行（社員ID＋年月）の位置
    const existingRows = {};
    getSheetRecords_(SHEET_NAMES.MONTHLY_SUMMARY).forEach(function(r) {
      const key = normalizeId_(r.row[COLUMNS.MONTHLY_SUMMARY.EMPLOYEE_ID]) + '|' + toYmOfCell_(r.row[COLUMNS.MONTHLY_SUMMARY.YEAR_MONTH]);
      if (!existingRows[key]) existingRows[key] = r.rowIndex;
    });

    const rows = employees.map(function(employee) {
      const attendance = getMonthlyAttendance_(employee.id, yearMonth);
      const pattern = getWorkPattern_(employee.workPatternId);
      const totals = getMonthlyTotals_(employee.id, yearMonth);
      const check = check36Agreement_(employee, yearMonth);

      let workDays = 0;
      let scheduledMinutes = 0;
      let actualMinutes = 0;
      let lateCount = 0;
      let earlyLeaveCount = 0;

      attendance.forEach(function(record) {
        if (!record.clockIn) return;
        if (record.workType !== WORK_TYPES.NORMAL && record.workType !== WORK_TYPES.HOLIDAY_WORK) return;
        workDays++;
        actualMinutes += record.actualMinutes;
        if (record.workType !== WORK_TYPES.NORMAL || !pattern) return;
        scheduledMinutes += record.scheduledMinutes || pattern.scheduledMinutes;

        // フレックスはコアタイム、それ以外は始業・終業時刻で判定
        const startRef = pattern.isFlex ? pattern.coreStart : pattern.startTime;
        const endRef = pattern.isFlex ? pattern.coreEnd : pattern.endTime;
        if (startRef && parseHm_(record.clockIn) > parseHm_(startRef) + lateThreshold) lateCount++;
        if (endRef && record.clockOut) {
          const out = parseHm_(record.clockOut);
          const overnight = out < parseHm_(record.clockIn);
          if (!overnight && out < parseHm_(endRef) - earlyThreshold) earlyLeaveCount++;
        }
      });

      // 休暇日数は対象月に含まれる日数で按分（月をまたぐ申請に対応）
      let paidLeaveDays = 0;
      let absentDays = 0;
      getEmployeeLeaveRequests_(employee.id, STATUS.LEAVE_REQUEST.APPROVED).forEach(function(request) {
        const isPaid = sameId_(request.leaveTypeId, paidTypeId);
        const isAbsence = sameId_(request.leaveTypeId, absenceTypeId);
        if (!isPaid && !isAbsence) return;
        if (request.endDate < firstDay || request.startDate > lastDay) return;
        let days;
        if (request.unit === LEAVE_UNITS.FULL_DAY) {
          const from = request.startDate > firstDay ? request.startDate : firstDay;
          const to = request.endDate < lastDay ? request.endDate : lastDay;
          days = calcLeaveDays_(LEAVE_UNITS.FULL_DAY, from, to, 0, 0, isWorkingDay_);
        } else {
          days = request.daysTaken;
        }
        if (isPaid) paidLeaveDays += days;
        if (isAbsence) absentDays += days;
      });

      return {
        key: employee.id + '|' + yearMonth,
        row: [
          employee.id,
          yearMonth,
          workDays,
          formatHm_(scheduledMinutes),
          formatHm_(actualMinutes),
          formatHm_(totals.scheduledOvertimeMinutes),
          formatHm_(totals.nightMinutes),
          formatHm_(totals.holidayMinutes),
          paidLeaveDays,
          absentDays,
          lateCount,
          earlyLeaveCount,
          check.status,
          formatHm_(getPeriodLegalOvertime_(employee.id, yearMonth)),
          formatDateTime_(new Date()),
          formatHm_(getRoundedLegalOvertime_(employee.id, yearMonth)),
          formatHm_(totals.legalHolidayMinutes)
        ]
      };
    });

    const sheet = getSheet_(SHEET_NAMES.MONTHLY_SUMMARY);
    const toAppend = [];
    rows.forEach(function(item) {
      // '2025/04' が日付に自動変換されないよう、年月はテキストとして書き込む
      item.row[1] = "'" + yearMonth;
      if (existingRows[item.key]) {
        sheet.getRange(existingRows[item.key], 1, 1, item.row.length).setValues([item.row]);
      } else {
        toAppend.push(item.row);
      }
    });
    if (toAppend.length > 0) {
      sheet.getRange(sheet.getLastRow() + 1, 1, toAppend.length, toAppend[0].length).setValues(toAppend);
    }
    invalidateSheet_(SHEET_NAMES.MONTHLY_SUMMARY);
    return rows.length;
  });
}

/** 月次集計シートの「年月」セル（Date または文字列）を 'yyyy/MM' に */
function toYmOfCell_(value) {
  if (value instanceof Date) return Utilities.formatDate(value, getTimeZone_(), 'yyyy/MM');
  const m = String(value || '').match(/^(\d{4})[\/-](\d{1,2})/);
  return m ? m[1] + '/' + String(m[2]).padStart(2, '0') : '';
}

// ========================================
// 有給休暇の付与
// ========================================

const GRANT_LOOKBACK_DAYS_ = 7; // トリガーが失敗した日があっても後日付与できるようにする

/**
 * 入社日基準（6か月後に10日、以後1年ごと）で有給休暇を付与する。
 * 付与日の年度の残数行がすでにあれば付与済みとみなす（何度実行しても二重付与しない）。
 * ※ 出勤率8割の要件、所定労働日数が少ない労働者の比例付与には対応していない。
 */
function grantPaidLeaves_(asOfYmd) {
  return withLock_(function() {
    const paidTypeId = getPaidLeaveTypeId_();
    const leaveType = getLeaveType_(paidTypeId);
    const maxCarryOver = leaveType ? leaveType.maxCarryOver : '';
    const from = addDaysYmd_(asOfYmd, -GRANT_LOOKBACK_DAYS_);
    const granted = [];

    getActiveEmployees_().forEach(function(employee) {
      if (!employee.hireDate) return;
      getPaidLeaveGrantSchedule_(employee.hireDate, asOfYmd)
        .filter(function(g) { return g.date > from; })
        .forEach(function(grant) {
          const year = getFiscalYear_(grant.date);
          if (getLeaveBalanceByYear_(employee.id, paidTypeId, year)) return;

          const previous = getCurrentLeaveBalance_(employee.id, paidTypeId, addDaysYmd_(grant.date, -1));
          const carriedOver = previous && previous.year < year ? calcPaidLeaveCarryOver_(previous, maxCarryOver) : 0;
          appendRow_(SHEET_NAMES.LEAVE_BALANCE, [
            employee.id,
            paidTypeId,
            year,
            carriedOver,
            grant.days,
            0,
            carriedOver + grant.days,
            grant.date
          ]);
          granted.push({ employeeName: employee.name, date: grant.date, days: grant.days, carriedOver: carriedOver });
        });
    });
    return granted;
  });
}

/** 年5日の取得義務の期限が近い従業員を管理者へ通知する */
function notifyAnnualLeaveObligations_() {
  const adminEmail = getSetting_('NOTIFICATION_EMAIL');
  if (!adminEmail) return;
  const today = todayYmd_();
  const alertBefore = addMonthsYmd_(today, getSettingNumber_('LEAVE_OBLIGATION_ALERT_MONTHS', 3));
  const lines = [];
  getActiveEmployees_().forEach(function(employee) {
    const ob = getAnnualLeaveObligation_(employee, today);
    if (ob.applicable && ob.shortfallDays > 0 && ob.deadline <= alertBefore) {
      lines.push('・' + employee.name + '（' + employee.department + '）: 取得 ' + ob.takenDays + '日 / 5日、期限 ' + ob.deadline);
    }
  });
  if (lines.length === 0) return;
  sendMail_(String(adminEmail), '【有給休暇】年5日の取得義務の期限が近い従業員がいます', [
    '年次有給休暇の年5日の取得義務（労働基準法第39条第7項）について、期限が近い従業員がいます。',
    '',
    lines.join('\n'),
    '',
    '時季指定などの対応をお願いします。'
  ].join('\n'));
}
