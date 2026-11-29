/**
 * 勤怠管理システム - 休暇サービス
 */

const LEAVE_REQUEST_COLUMN_COUNT_ = 14;
const LEAVE_BALANCE_COLUMN_COUNT_ = 8;
const LEAVE_MAX_RANGE_DAYS_ = 366;

// ========================================
// 休暇種類
// ========================================

function rowToLeaveType_(row) {
  const cols = COLUMNS.LEAVE_TYPES;
  return {
    id: normalizeId_(row[cols.ID]),
    name: String(row[cols.NAME] || ''),
    isPaid: String(row[cols.IS_PAID]).trim() === '有給',
    annualDays: toNumber_(row[cols.ANNUAL_DAYS], 0),
    canCarryOver: isYes_(row[cols.CAN_CARRY_OVER]),
    maxCarryOver: row[cols.MAX_CARRY_OVER] === '' ? '' : toNumber_(row[cols.MAX_CARRY_OVER], ''),
    allowHalfDay: isYes_(row[cols.ALLOW_HALF_DAY]),
    allowHourly: isYes_(row[cols.ALLOW_HOURLY]),
    advanceNotice: toNumber_(row[cols.ADVANCE_NOTICE], 0),
    note: String(row[cols.NOTE] || '')
  };
}

function getAllLeaveTypes_() {
  return memo_('derived:leave-types', function() {
    return getSheetRecords_(SHEET_NAMES.LEAVE_TYPES).map(function(r) { return rowToLeaveType_(r.row); });
  });
}

function getLeaveType_(leaveTypeId) {
  return getAllLeaveTypes_().filter(function(t) { return sameId_(t.id, leaveTypeId); })[0] || null;
}

function getPaidLeaveTypeId_() {
  return normalizeId_(getSetting_('PAID_LEAVE_TYPE_ID'));
}

function isPaidLeaveType_(leaveTypeId) {
  return sameId_(leaveTypeId, getPaidLeaveTypeId_());
}

// ========================================
// 休暇申請
// ========================================

function rowToLeaveRequest_(row, rowIndex) {
  const cols = COLUMNS.LEAVE_REQUESTS;
  return {
    rowIndex: rowIndex,
    row: row,
    requestId: normalizeId_(row[cols.REQUEST_ID]),
    employeeId: normalizeId_(row[cols.EMPLOYEE_ID]),
    leaveTypeId: normalizeId_(row[cols.LEAVE_TYPE_ID]),
    startDate: toYmd_(row[cols.START_DATE]),
    endDate: toYmd_(row[cols.END_DATE]),
    unit: String(row[cols.UNIT] || ''),
    hours: toNumber_(row[cols.HOURS], 0),
    requestedAt: formatDateTime_(row[cols.REQUESTED_AT]),
    reason: String(row[cols.REASON] || ''),
    status: String(row[cols.STATUS] || ''),
    approverId: normalizeId_(row[cols.APPROVER_ID]),
    approvedAt: formatDateTime_(row[cols.APPROVED_AT]),
    comment: String(row[cols.APPROVER_COMMENT] || ''),
    daysTaken: toNumber_(row[cols.DAYS_TAKEN], 0)
  };
}

function getAllLeaveRequests_() {
  return memo_('derived:leave-requests', function() {
    return getSheetRecords_(SHEET_NAMES.LEAVE_REQUESTS).map(function(r) {
      return rowToLeaveRequest_(r.row, r.rowIndex);
    });
  });
}

function getLeaveRequest_(requestId) {
  return getAllLeaveRequests_().filter(function(r) { return sameId_(r.requestId, requestId); })[0] || null;
}

function getEmployeeLeaveRequests_(employeeId, status) {
  return getAllLeaveRequests_().filter(function(r) {
    return sameId_(r.employeeId, employeeId) && (!status || r.status === status);
  });
}

function toPublicLeaveRequest_(request) {
  const employee = getEmployeeById_(request.employeeId);
  const leaveType = getLeaveType_(request.leaveTypeId);
  return {
    requestId: request.requestId,
    employeeId: request.employeeId,
    employeeName: employee ? employee.name : request.employeeId,
    department: employee ? employee.department : '',
    leaveTypeId: request.leaveTypeId,
    leaveTypeName: leaveType ? leaveType.name : request.leaveTypeId,
    startDate: request.startDate,
    endDate: request.endDate,
    unit: request.unit,
    hours: request.hours,
    requestedAt: request.requestedAt,
    reason: request.reason,
    status: request.status,
    comment: request.comment,
    daysTaken: request.daysTaken
  };
}

function isActiveRequest_(request) {
  return request.status === STATUS.LEAVE_REQUEST.PENDING || request.status === STATUS.LEAVE_REQUEST.APPROVED;
}

/**
 * 休暇申請を作成する。
 * @param {Object} employee ログイン者
 * @param {Object} input {leaveTypeId, startDate, endDate, unit, hours, reason}
 */
function createLeaveRequest_(employee, input) {
  const data = input || {};
  const leaveType = getLeaveType_(data.leaveTypeId);
  if (!leaveType) throw new AppError_('休暇種類が見つかりません', 'LEAVE_TYPE_NOT_FOUND');

  const unit = String(data.unit || LEAVE_UNITS.FULL_DAY);
  const validUnits = Object.keys(LEAVE_UNITS).map(function(k) { return LEAVE_UNITS[k]; });
  if (validUnits.indexOf(unit) === -1) throw new AppError_('取得単位が正しくありません', 'INVALID_INPUT');
  if ((unit === LEAVE_UNITS.AM || unit === LEAVE_UNITS.PM) && !leaveType.allowHalfDay) {
    throw new AppError_(leaveType.name + 'は半日単位で取得できません', 'INVALID_INPUT');
  }
  if (unit === LEAVE_UNITS.HOURLY && !leaveType.allowHourly) {
    throw new AppError_(leaveType.name + 'は時間単位で取得できません', 'INVALID_INPUT');
  }

  const startDate = normalizeYmd_(data.startDate);
  let endDate = normalizeYmd_(data.endDate || data.startDate);
  if (!startDate || !endDate) throw new AppError_('日付が正しくありません', 'INVALID_INPUT');
  if (unit !== LEAVE_UNITS.FULL_DAY) endDate = startDate;
  if (endDate < startDate) throw new AppError_('終了日は開始日以降にしてください', 'INVALID_INPUT');
  if (diffDaysYmd_(startDate, endDate) >= LEAVE_MAX_RANGE_DAYS_) {
    throw new AppError_('一度に申請できる期間は1年以内です', 'INVALID_INPUT');
  }

  const scheduledMinutes = getScheduledMinutes_(employee);
  let hours = 0;
  if (unit === LEAVE_UNITS.HOURLY) {
    hours = Number(data.hours);
    if (!Number.isInteger(hours) || hours < 1 || hours * 60 >= scheduledMinutes) {
      throw new AppError_('時間数は1〜' + (Math.ceil(scheduledMinutes / 60) - 1) + 'の整数で入力してください', 'INVALID_INPUT');
    }
  }

  const reason = sanitizeText_(data.reason, 500);
  if (!reason) throw new AppError_('申請理由を入力してください', 'INVALID_INPUT');

  const daysTaken = calcLeaveDays_(unit, startDate, endDate, hours, scheduledMinutes, isWorkingDay_);
  if (daysTaken <= 0) throw new AppError_('指定した期間に勤務日が含まれていません', 'INVALID_INPUT');

  const result = withLock_(function() {
    const mine = getEmployeeLeaveRequests_(employee.id).filter(isActiveRequest_);

    // 期間の重複
    const conflict = mine.filter(function(r) {
      return leaveRequestsConflict_({ startDate: startDate, endDate: endDate, unit: unit }, r);
    })[0];
    if (conflict) {
      throw new AppError_('同じ期間に申請済みの休暇があります（' + conflict.startDate + '〜' + conflict.endDate + '）', 'DUPLICATE_REQUEST');
    }

    // 残数（申請中の分も差し引く）
    const balance = getCurrentLeaveBalance_(employee.id, leaveType.id, todayYmd_());
    if (isPaidLeaveType_(leaveType.id) && !balance) {
      throw new AppError_('有給休暇の残数が登録されていません。管理者に確認してください', 'NO_BALANCE');
    }
    if (balance) {
      const pendingDays = mine
        .filter(function(r) { return r.status === STATUS.LEAVE_REQUEST.PENDING && sameId_(r.leaveTypeId, leaveType.id); })
        .reduce(function(sum, r) { return sum + r.daysTaken; }, 0);
      const available = balance.remaining - pendingDays;
      if (available < daysTaken) {
        throw new AppError_('休暇残数が不足しています（残: ' + balance.remaining + '日、申請中: ' + pendingDays +
          '日、今回: ' + daysTaken + '日）', 'INSUFFICIENT_BALANCE');
      }
    }

    // 時間単位年休は年5日分まで（年度単位で管理）
    if (unit === LEAVE_UNITS.HOURLY && isPaidLeaveType_(leaveType.id)) {
      const fy = getFiscalYear_(startDate);
      const usedHours = mine
        .filter(function(r) {
          return r.unit === LEAVE_UNITS.HOURLY && sameId_(r.leaveTypeId, leaveType.id) && getFiscalYear_(r.startDate) === fy;
        })
        .reduce(function(sum, r) { return sum + r.hours; }, 0);
      const limitHours = HOURLY_LEAVE_MAX_DAYS * Math.ceil(scheduledMinutes / 60);
      if (usedHours + hours > limitHours) {
        throw new AppError_('時間単位の有給休暇は年' + limitHours + '時間（5日分）までです（取得・申請済み: ' + usedHours + '時間）', 'HOURLY_LIMIT');
      }
    }

    const requestId = generateId_('REQ');
    appendRow_(SHEET_NAMES.LEAVE_REQUESTS, [
      requestId,
      employee.id,
      leaveType.id,
      startDate,
      endDate,
      unit,
      unit === LEAVE_UNITS.HOURLY ? hours : '',
      formatDateTime_(new Date()),
      reason,
      STATUS.LEAVE_REQUEST.PENDING,
      '',
      '',
      '',
      daysTaken
    ]);
    return requestId;
  });

  if (employee.managerId) {
    sendLeaveRequestNotification_(result, employee, leaveType);
  }

  return {
    requestId: result,
    leaveType: leaveType.name,
    startDate: startDate,
    endDate: endDate,
    daysTaken: daysTaken,
    status: STATUS.LEAVE_REQUEST.PENDING
  };
}

/** 承認・却下の共通処理 */
function decideLeaveRequest_(approver, requestId, approve, comment) {
  const result = withLock_(function() {
    const request = getLeaveRequest_(requestId);
    if (!request) throw new AppError_('申請が見つかりません', 'REQUEST_NOT_FOUND');
    if (request.status !== STATUS.LEAVE_REQUEST.PENDING) {
      throw new AppError_('この申請は既に処理済みです', 'ALREADY_PROCESSED');
    }
    if (!canApprove_(approver, request.employeeId)) {
      throw new AppError_('承認権限がありません', 'NO_PERMISSION');
    }

    if (approve) {
      const balance = getCurrentLeaveBalance_(request.employeeId, request.leaveTypeId, todayYmd_());
      if (isPaidLeaveType_(request.leaveTypeId) && !balance) {
        throw new AppError_('有給休暇の残数が登録されていないため承認できません', 'NO_BALANCE');
      }
      if (balance) {
        if (balance.remaining < request.daysTaken) {
          throw new AppError_('休暇残数が不足しているため承認できません（残: ' + balance.remaining + '日）', 'INSUFFICIENT_BALANCE');
        }
        const cols = COLUMNS.LEAVE_BALANCE;
        const row = copyRow_(balance.row, LEAVE_BALANCE_COLUMN_COUNT_);
        const used = balance.used + request.daysTaken;
        row[cols.USED] = used;
        row[cols.REMAINING] = balance.carriedOver + balance.granted - used;
        row[cols.UPDATED_AT] = todayYmd_();
        writeRow_(SHEET_NAMES.LEAVE_BALANCE, balance.rowIndex, row);
      }
    }

    const cols = COLUMNS.LEAVE_REQUESTS;
    const row = copyRow_(request.row, LEAVE_REQUEST_COLUMN_COUNT_);
    row[cols.STATUS] = approve ? STATUS.LEAVE_REQUEST.APPROVED : STATUS.LEAVE_REQUEST.REJECTED;
    row[cols.APPROVER_ID] = approver.id;
    row[cols.APPROVED_AT] = formatDateTime_(new Date());
    row[cols.APPROVER_COMMENT] = sanitizeText_(comment, 500);
    writeRow_(SHEET_NAMES.LEAVE_REQUESTS, request.rowIndex, row);
    return request;
  });

  sendLeaveDecisionNotification_(result, approve, comment);
  return {
    requestId: result.requestId,
    status: approve ? STATUS.LEAVE_REQUEST.APPROVED : STATUS.LEAVE_REQUEST.REJECTED
  };
}

/** 承認待ち申請（管理者は全件、上長は直属の部下のみ） */
function getPendingLeaveRequests_(approver) {
  if (!hasRole_(approver, ROLES.MANAGER)) return [];
  return getAllLeaveRequests_()
    .filter(function(r) { return r.status === STATUS.LEAVE_REQUEST.PENDING && canApprove_(approver, r.employeeId); })
    .sort(function(a, b) { return a.requestedAt < b.requestedAt ? -1 : 1; })
    .map(toPublicLeaveRequest_);
}

// ========================================
// 休暇残数
// ========================================

function rowToLeaveBalance_(row, rowIndex) {
  const cols = COLUMNS.LEAVE_BALANCE;
  return {
    rowIndex: rowIndex,
    row: row,
    employeeId: normalizeId_(row[cols.EMPLOYEE_ID]),
    leaveTypeId: normalizeId_(row[cols.LEAVE_TYPE_ID]),
    year: toNumber_(row[cols.YEAR], 0),
    carriedOver: toNumber_(row[cols.CARRIED_OVER], 0),
    granted: toNumber_(row[cols.GRANTED], 0),
    used: toNumber_(row[cols.USED], 0),
    remaining: toNumber_(row[cols.REMAINING], 0)
  };
}

function getAllLeaveBalances_() {
  return memo_('derived:leave-balances', function() {
    return getSheetRecords_(SHEET_NAMES.LEAVE_BALANCE).map(function(r) { return rowToLeaveBalance_(r.row, r.rowIndex); });
  });
}

/**
 * 現在有効な残数行（その時点の年度以前で最新の年度の行）。
 * 有給は入社日基準で付与するため、付与年度の行が翌付与日まで有効になる。
 */
function getCurrentLeaveBalance_(employeeId, leaveTypeId, asOfYmd) {
  const fy = getFiscalYear_(asOfYmd);
  let current = null;
  getAllLeaveBalances_().forEach(function(b) {
    if (!sameId_(b.employeeId, employeeId) || !sameId_(b.leaveTypeId, leaveTypeId) || b.year > fy) return;
    if (!current || b.year > current.year) current = b;
  });
  return current;
}

function getLeaveBalanceByYear_(employeeId, leaveTypeId, year) {
  return getAllLeaveBalances_().filter(function(b) {
    return sameId_(b.employeeId, employeeId) && sameId_(b.leaveTypeId, leaveTypeId) && b.year === year;
  })[0] || null;
}

/** 従業員の現在有効な休暇残数（休暇種類ごと） */
function getEmployeeLeaveBalances_(employeeId) {
  const today = todayYmd_();
  return getAllLeaveTypes_()
    .map(function(type) {
      const balance = getCurrentLeaveBalance_(employeeId, type.id, today);
      if (!balance) return null;
      return {
        leaveTypeId: type.id,
        leaveTypeName: type.name,
        year: balance.year,
        carriedOver: balance.carriedOver,
        granted: balance.granted,
        used: balance.used,
        remaining: balance.remaining
      };
    })
    .filter(function(b) { return b !== null; });
}

/**
 * 年5日の年次有給休暇の取得義務（労基法39条7項）の状況。
 * 付与日数が10日以上の場合、付与日から1年以内に5日取得させる必要がある。
 * 時間単位の取得は5日に含めない。
 */
function getAnnualLeaveObligation_(employee, asOfYmd) {
  const asOf = asOfYmd || todayYmd_();
  if (!employee || !employee.hireDate) return { applicable: false };
  const grant = getLatestPaidLeaveGrant_(employee.hireDate, asOf);
  if (!grant) return { applicable: false };
  const balance = getLeaveBalanceByYear_(employee.id, getPaidLeaveTypeId_(), getFiscalYear_(grant.date));
  const grantedDays = balance ? balance.granted : grant.days;
  if (grantedDays < 10) return { applicable: false };

  const deadline = addDaysYmd_(addMonthsYmd_(grant.date, 12), -1);
  const taken = getEmployeeLeaveRequests_(employee.id, STATUS.LEAVE_REQUEST.APPROVED)
    .filter(function(r) {
      return isPaidLeaveType_(r.leaveTypeId) && r.unit !== LEAVE_UNITS.HOURLY &&
        r.startDate <= deadline && r.endDate >= grant.date;
    })
    .reduce(function(sum, r) {
      return sum + countLeaveDaysWithin_(r, grant.date, deadline);
    }, 0);

  return {
    applicable: true,
    grantDate: grant.date,
    deadline: deadline,
    requiredDays: ANNUAL_LEAVE_OBLIGATION_DAYS,
    takenDays: taken,
    shortfallDays: Math.max(0, ANNUAL_LEAVE_OBLIGATION_DAYS - taken)
  };
}

/**
 * 申請のうち、期間 [fromYmd, toYmd] に含まれる取得日数。
 * 全日の申請は期間と重なる部分の勤務日数だけを数える（期間をまたぐ申請に対応）。
 * 半日・時間単位は取得日が期間内なら申請の日数をそのまま数える。
 */
function countLeaveDaysWithin_(request, fromYmd, toYmd) {
  if (request.endDate < fromYmd || request.startDate > toYmd) return 0;
  if (request.unit !== LEAVE_UNITS.FULL_DAY) {
    return request.startDate >= fromYmd && request.startDate <= toYmd ? request.daysTaken : 0;
  }
  const from = request.startDate > fromYmd ? request.startDate : fromYmd;
  const to = request.endDate < toYmd ? request.endDate : toYmd;
  return calcLeaveDays_(LEAVE_UNITS.FULL_DAY, from, to, 0, 0, isWorkingDay_);
}

// ========================================
// 通知
// ========================================

function sendLeaveRequestNotification_(requestId, employee, leaveType) {
  const manager = getEmployeeById_(employee.managerId);
  if (!manager || !manager.email) return;
  const request = getLeaveRequest_(requestId);
  if (!request) return;

  const subject = '【休暇申請】' + employee.name + 'さんから休暇申請があります';
  const body = [
    manager.name + '様',
    '',
    employee.name + 'さんから以下の休暇申請がありました。',
    '',
    '■申請内容',
    '・休暇種類: ' + leaveType.name,
    '・期間: ' + request.startDate + ' ～ ' + request.endDate,
    '・取得単位: ' + request.unit + (request.unit === LEAVE_UNITS.HOURLY ? '（' + request.hours + '時間）' : ''),
    '・日数: ' + request.daysTaken + '日',
    '・理由: ' + request.reason,
    '',
    '勤怠管理システムにログインして承認処理をお願いします。'
  ].join('\n');
  sendMail_(manager.email, subject, body);
}

function sendLeaveDecisionNotification_(request, approved, comment) {
  const employee = getEmployeeById_(request.employeeId);
  if (!employee || !employee.email) return;
  const leaveType = getLeaveType_(request.leaveTypeId);
  const label = approved ? '承認' : '却下';
  const body = [
    employee.name + '様',
    '',
    '以下の休暇申請が' + label + 'されました。',
    '',
    '・休暇種類: ' + (leaveType ? leaveType.name : request.leaveTypeId),
    '・期間: ' + request.startDate + ' ～ ' + request.endDate,
    '・日数: ' + request.daysTaken + '日',
    comment ? '・コメント: ' + sanitizeText_(comment, 500) : ''
  ].join('\n');
  sendMail_(employee.email, '【休暇申請】' + label + 'されました', body);
}
