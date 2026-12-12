/**
 * 勤怠管理システム - ブラウザ向け公開 API
 *
 * google.script.run から呼び出してよいのはこのファイルの api* 関数だけ。
 * - 第1引数は必ずセッショントークン（Google 認証の場合は null で可）
 * - ログイン者はサーバー側で決定する（ブラウザから送られる社員IDは使わない）
 * - 戻り値は {success, message, data, errorCode}。Date オブジェクトは含めない
 */

/** API 共通処理: 例外をエラーレスポンスに変換する */
function handleApi_(name, fn) {
  try {
    return successResponse_(fn());
  } catch (error) {
    if (error instanceof AppError_) {
      return errorResponse_(error.message, error.code);
    }
    console.error(name + ' error:', error && error.stack ? error.stack : error);
    return errorResponse_('サーバーでエラーが発生しました。時間をおいて再度お試しください', 'SERVER_ERROR');
  }
}

/** ログイン者情報（画面表示用） */
function buildSessionInfo_(employee, method, mustChangePassword, token) {
  return {
    employee: toPublicEmployee_(employee, false),
    authMethod: method,
    mustChangePassword: !!mustChangePassword,
    token: token || null
  };
}

// ========================================
// 認証
// ========================================

/** 現在のログイン状態。未ログインなら data は null */
function apiGetSession(token) {
  return handleApi_('apiGetSession', function() {
    const user = resolveUser_(token);
    if (!user) return null;
    return buildSessionInfo_(user.employee, user.method, user.mustChangePassword, user.method === 'password' ? token : null);
  });
}

function apiLogin(employeeId, password) {
  return handleApi_('apiLogin', function() {
    if (!employeeId || !password) throw new AppError_('社員IDとパスワードを入力してください', 'INVALID_INPUT');
    const result = login_(employeeId, String(password));
    return buildSessionInfo_(result.employee, 'password', result.mustChangePassword, result.token);
  });
}

function apiLogout(token) {
  return handleApi_('apiLogout', function() {
    destroySession_(token);
    return null;
  });
}

function apiChangePassword(token, currentPassword, newPassword) {
  return handleApi_('apiChangePassword', function() {
    const user = resolveUser_(token);
    if (!user) throw new AppError_('ログインしてください', 'UNAUTHENTICATED');
    const newToken = changePassword_(user, token, currentPassword, newPassword);
    return { token: newToken };
  });
}

/** 管理者: 一時パスワードを発行する */
function apiResetPassword(token, employeeId) {
  return handleApi_('apiResetPassword', function() {
    return resetPassword_(requireUser_(token), employeeId);
  });
}

// ========================================
// ダッシュボード・勤怠
// ========================================

function apiGetDashboard(token) {
  return handleApi_('apiGetDashboard', function() {
    const employee = requireUser_(token);
    const today = todayYmd_();
    const balances = getEmployeeLeaveBalances_(employee.id);
    const paid = balances.filter(function(b) { return isPaidLeaveType_(b.leaveTypeId); })[0] || null;
    return {
      employee: toPublicEmployee_(employee, false),
      today: {
        date: today,
        status: getTodayAttendanceStatus_(employee.id),
        isWorkingDay: isWorkingDay_(today)
      },
      paidLeave: paid,
      leaveObligation: getAnnualLeaveObligation_(employee, today),
      overtime: getOvertimeSummary_(employee),
      pendingCount: getPendingLeaveRequests_(employee).length,
      recentAttendance: getEmployeeAttendance_(employee.id).slice(-5).map(toPublicAttendance_)
    };
  });
}

function apiClockIn(token, note) {
  return handleApi_('apiClockIn', function() {
    return clockIn_(requireUser_(token), 'Web', note);
  });
}

function apiClockOut(token, note) {
  return handleApi_('apiClockOut', function() {
    return clockOut_(requireUser_(token), 'Web', note);
  });
}

/** 月間勤怠。employeeId を省略すると本人（他人は管理者・直属の上長のみ） */
function apiGetMonthlyAttendance(token, yearMonth, employeeId) {
  return handleApi_('apiGetMonthlyAttendance', function() {
    const viewer = requireUser_(token);
    const targetId = employeeId ? normalizeId_(employeeId) : viewer.id;
    if (!canViewEmployee_(viewer, targetId)) throw new AppError_('閲覧権限がありません', 'NO_PERMISSION');
    if (!/^\d{4}\/\d{2}$/.test(String(yearMonth))) throw new AppError_('年月が正しくありません', 'INVALID_INPUT');
    return getMonthlyAttendance_(targetId, yearMonth).map(toPublicAttendance_);
  });
}

function apiUpdateAttendance(token, data) {
  return handleApi_('apiUpdateAttendance', function() {
    return updateAttendanceManual_(requireUser_(token), data);
  });
}

// ========================================
// 休暇
// ========================================

function apiGetLeaveTypes(token) {
  return handleApi_('apiGetLeaveTypes', function() {
    requireUser_(token);
    return getAllLeaveTypes_().map(function(t) {
      return { id: t.id, name: t.name, isPaid: t.isPaid, allowHalfDay: t.allowHalfDay, allowHourly: t.allowHourly };
    });
  });
}

function apiGetMyLeaveRequests(token) {
  return handleApi_('apiGetMyLeaveRequests', function() {
    const employee = requireUser_(token);
    return getEmployeeLeaveRequests_(employee.id)
      .sort(function(a, b) { return a.requestedAt < b.requestedAt ? 1 : -1; })
      .map(toPublicLeaveRequest_);
  });
}

function apiCreateLeaveRequest(token, request) {
  return handleApi_('apiCreateLeaveRequest', function() {
    return createLeaveRequest_(requireUser_(token), request);
  });
}

function apiGetLeaveBalances(token) {
  return handleApi_('apiGetLeaveBalances', function() {
    const employee = requireUser_(token);
    return {
      balances: getEmployeeLeaveBalances_(employee.id),
      obligation: getAnnualLeaveObligation_(employee, todayYmd_())
    };
  });
}

function apiGetPendingRequests(token) {
  return handleApi_('apiGetPendingRequests', function() {
    const employee = requireUser_(token);
    requireRole_(employee, ROLES.MANAGER);
    return getPendingLeaveRequests_(employee);
  });
}

function apiApproveLeaveRequest(token, requestId, comment) {
  return handleApi_('apiApproveLeaveRequest', function() {
    return decideLeaveRequest_(requireUser_(token), requestId, true, comment);
  });
}

function apiRejectLeaveRequest(token, requestId, comment) {
  return handleApi_('apiRejectLeaveRequest', function() {
    return decideLeaveRequest_(requireUser_(token), requestId, false, comment);
  });
}

// ========================================
// 残業・36協定
// ========================================

function apiGetOvertimeSummary(token) {
  return handleApi_('apiGetOvertimeSummary', function() {
    return getOvertimeSummary_(requireUser_(token));
  });
}

// ========================================
// 管理者
// ========================================

function apiGetEmployees(token) {
  return handleApi_('apiGetEmployees', function() {
    requireRole_(requireUser_(token), ROLES.ADMIN);
    return getAllEmployees_().map(function(emp) {
      const result = toPublicEmployee_(emp, true);
      result.hasPassword = !!getCredential_(emp.id);
      return result;
    });
  });
}

function apiGet36Alerts(token) {
  return handleApi_('apiGet36Alerts', function() {
    requireRole_(requireUser_(token), ROLES.ADMIN);
    return checkAll36Agreements_(ymOf_(todayYmd_())).filter(function(r) {
      return r.status !== STATUS.AGREEMENT_36.NORMAL;
    });
  });
}

// ========================================
// 規程・マニュアル
// ========================================

function apiGetDocument(token, docId) {
  return handleApi_('apiGetDocument', function() {
    requireUser_(token);
    const doc = getDocumentById_(docId);
    if (!doc) throw new AppError_('ドキュメントが見つかりません', 'NOT_FOUND');
    if (typeof doc.content === 'string') {
      return {
        id: doc.id,
        title: doc.title,
        description: doc.description || '',
        content: doc.content,
        updatedAt: formatDateTime_(doc.updatedAt)
      };
    }
    if (!/^https:\/\/docs\.google\.com\//.test(doc.url)) {
      throw new AppError_('ドキュメントのURLが未設定です', 'NOT_FOUND');
    }
    return { id: doc.id, title: doc.title, description: doc.description, url: doc.url, updatedAt: formatDateTime_(doc.updatedAt) };
  });
}
