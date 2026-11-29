/**
 * 勤怠管理システム - 従業員サービス
 */

function rowToEmployee_(row) {
  const cols = COLUMNS.EMPLOYEES;
  return {
    id: normalizeId_(row[cols.ID]),
    name: String(row[cols.NAME] || ''),
    email: String(row[cols.EMAIL] || '').trim().toLowerCase(),
    department: String(row[cols.DEPARTMENT] || ''),
    position: String(row[cols.POSITION] || ''),
    workPatternId: normalizeId_(row[cols.WORK_PATTERN_ID]),
    hireDate: toYmd_(row[cols.HIRE_DATE]),
    managerId: normalizeId_(row[cols.MANAGER_ID]),
    role: String(row[cols.ROLE] || ROLES.USER).trim(),
    status: String(row[cols.STATUS] || '').trim()
  };
}

/** 全従業員 */
function getAllEmployees_() {
  return memo_('derived:employees', function() {
    return getSheetRecords_(SHEET_NAMES.EMPLOYEES).map(function(record) {
      return rowToEmployee_(record.row);
    });
  });
}

function getEmployeeMap_() {
  return memo_('derived:employee-map', function() {
    const map = {};
    getAllEmployees_().forEach(function(emp) {
      if (emp.id && !map[emp.id]) map[emp.id] = emp;
    });
    return map;
  });
}

function isActiveEmployee_(employee) {
  return !!employee && employee.status === STATUS.EMPLOYEE.ACTIVE;
}

function getActiveEmployees_() {
  return getAllEmployees_().filter(isActiveEmployee_);
}

function getEmployeeById_(employeeId) {
  return getEmployeeMap_()[normalizeId_(employeeId)] || null;
}

function getEmployeeByEmail_(email) {
  const target = String(email || '').trim().toLowerCase();
  if (!target) return null;
  return getAllEmployees_().filter(function(emp) { return emp.email === target; })[0] || null;
}

function getSubordinates_(managerId) {
  return getActiveEmployees_().filter(function(emp) { return sameId_(emp.managerId, managerId); });
}

/** ブラウザに返してよい従業員情報 */
function toPublicEmployee_(employee, includeContact) {
  if (!employee) return null;
  const result = {
    id: employee.id,
    name: employee.name,
    department: employee.department,
    position: employee.position,
    workPatternId: employee.workPatternId,
    role: employee.role,
    status: employee.status
  };
  if (includeContact) {
    result.email = employee.email;
    result.hireDate = employee.hireDate;
    result.managerId = employee.managerId;
  }
  return result;
}

// ========================================
// 勤務形態
// ========================================

function rowToWorkPattern_(row) {
  const cols = COLUMNS.WORK_PATTERNS;
  const scheduledMinutes = toDurationMinutes_(row[cols.SCHEDULED_HOURS], LEGAL_DAILY_LIMIT_MINUTES);
  return {
    id: normalizeId_(row[cols.ID]),
    name: String(row[cols.NAME] || ''),
    startTime: toHm_(row[cols.START_TIME]),
    endTime: toHm_(row[cols.END_TIME]),
    breakMinutes: toNumber_(row[cols.BREAK_MINUTES], 60),
    scheduledMinutes: scheduledMinutes,
    scheduledHours: formatHm_(scheduledMinutes),
    isFlex: isYes_(row[cols.IS_FLEX]),
    coreStart: toHm_(row[cols.CORE_START]),
    coreEnd: toHm_(row[cols.CORE_END]),
    note: String(row[cols.NOTE] || '')
  };
}

function getAllWorkPatterns_() {
  return memo_('derived:work-patterns', function() {
    return getSheetRecords_(SHEET_NAMES.WORK_PATTERNS, true).map(function(record) {
      return rowToWorkPattern_(record.row);
    });
  });
}

function getWorkPattern_(workPatternId) {
  return getAllWorkPatterns_().filter(function(p) { return sameId_(p.id, workPatternId); })[0] || null;
}

/** 従業員の1日の所定労働時間（分） */
function getScheduledMinutes_(employee) {
  const pattern = employee ? getWorkPattern_(employee.workPatternId) : null;
  return pattern && pattern.scheduledMinutes > 0 ? pattern.scheduledMinutes : LEGAL_DAILY_LIMIT_MINUTES;
}

// ========================================
// 権限
// ========================================

const ROLE_LEVELS_ = { admin: 3, manager: 2, user: 1 };

function hasRole_(employee, requiredRole) {
  if (!employee) return false;
  return (ROLE_LEVELS_[employee.role] || 0) >= (ROLE_LEVELS_[requiredRole] || 0);
}

function isAdmin_(employee) {
  return hasRole_(employee, ROLES.ADMIN);
}

/** approver が applicant の申請を承認できるか（管理者、または直属の上長） */
function canApprove_(approver, applicantId) {
  if (!approver) return false;
  if (isAdmin_(approver)) return true;
  if (!hasRole_(approver, ROLES.MANAGER)) return false;
  const applicant = getEmployeeById_(applicantId);
  return !!applicant && sameId_(applicant.managerId, approver.id);
}

/** viewer が target の勤怠を閲覧できるか（本人・管理者・直属の上長） */
function canViewEmployee_(viewer, targetId) {
  if (!viewer) return false;
  if (sameId_(viewer.id, targetId)) return true;
  return canApprove_(viewer, targetId);
}
