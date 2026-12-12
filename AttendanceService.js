/**
 * 勤怠管理システム - 勤怠サービス
 */

const ATTENDANCE_COLUMN_COUNT_ = 16;

function rowToAttendance_(row, rowIndex) {
  const cols = COLUMNS.ATTENDANCE;
  return {
    rowIndex: rowIndex,
    row: row,
    recordId: normalizeId_(row[cols.RECORD_ID]),
    employeeId: normalizeId_(row[cols.EMPLOYEE_ID]),
    date: toYmd_(row[cols.DATE]),
    clockIn: toHm_(row[cols.CLOCK_IN]),
    clockOut: toHm_(row[cols.CLOCK_OUT]),
    breakMinutes: toNumber_(row[cols.BREAK_MINUTES], 0),
    workPatternId: normalizeId_(row[cols.WORK_PATTERN_ID]),
    workType: String(row[cols.WORK_TYPE] || ''),
    scheduledMinutes: toDurationMinutes_(row[cols.SCHEDULED_HOURS], 0),
    actualMinutes: toDurationMinutes_(row[cols.ACTUAL_HOURS], 0),
    overtimeMinutes: toDurationMinutes_(row[cols.OVERTIME_HOURS], 0),
    nightMinutes: toDurationMinutes_(row[cols.NIGHT_HOURS], 0),
    holidayMinutes: toDurationMinutes_(row[cols.HOLIDAY_HOURS], 0),
    note: String(row[cols.NOTE] || ''),
    punchMethod: String(row[cols.PUNCH_METHOD] || ''),
    updatedAt: formatDateTime_(row[cols.UPDATED_AT])
  };
}

/** ブラウザに返す形式（Date を含めない。google.script.run は Date を返せない） */
function toPublicAttendance_(record) {
  return {
    recordId: record.recordId,
    date: record.date,
    clockIn: record.clockIn,
    clockOut: record.clockOut,
    breakMinutes: record.breakMinutes,
    workType: record.workType,
    actualHours: record.clockOut ? formatHm_(record.actualMinutes) : '',
    overtimeHours: record.clockOut ? formatHm_(record.overtimeMinutes) : '',
    nightHours: record.clockOut ? formatHm_(record.nightMinutes) : '',
    holidayHours: record.clockOut ? formatHm_(record.holidayMinutes) : '',
    note: record.note
  };
}

/** 従業員ID → 勤怠記録（日付順）のマップ */
function getAttendanceByEmployee_() {
  return memo_('derived:attendance-by-employee', function() {
    const map = {};
    getSheetRecords_(SHEET_NAMES.ATTENDANCE).forEach(function(r) {
      const record = rowToAttendance_(r.row, r.rowIndex);
      if (!record.employeeId || !record.date) return;
      (map[record.employeeId] = map[record.employeeId] || []).push(record);
    });
    Object.keys(map).forEach(function(id) {
      map[id].sort(function(a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : a.rowIndex - b.rowIndex; });
    });
    return map;
  });
}

function getEmployeeAttendance_(employeeId) {
  return getAttendanceByEmployee_()[normalizeId_(employeeId)] || [];
}

function findAttendance_(employeeId, ymd) {
  return getEmployeeAttendance_(employeeId).filter(function(r) { return r.date === ymd; })[0] || null;
}

function getMonthlyAttendance_(employeeId, yearMonth) {
  return getEmployeeAttendance_(employeeId).filter(function(r) { return ymOf_(r.date) === yearMonth; });
}

/** 打刻・手修正の勤務時間を計算する */
function computeAttendanceTimes_(employee, clockIn, clockOut, breakMinutes, dayOffset, scheduledMinutes) {
  const start = parseHm_(clockIn);
  const end = parseHm_(clockOut) + (dayOffset || 0) * MINUTES_PER_DAY;
  return calcDailyWorkTimes_({
    startMinutes: start,
    endMinutes: end,
    breakMinutes: breakMinutes,
    scheduledMinutes: scheduledMinutes > 0 ? scheduledMinutes : getScheduledMinutes_(employee),
    nightStart: getSettingMinutes_('NIGHT_WORK_START'),
    nightEnd: getSettingMinutes_('NIGHT_WORK_END'),
    dailyRounding: getDailyRoundingMode_(),
    roundingUnit: getSettingNumber_('OVERTIME_UNIT', 15)
  });
}

/** 計算結果を行データに反映する */
function applyTimesToRow_(row, record, times, workType) {
  const cols = COLUMNS.ATTENDANCE;
  row[cols.ACTUAL_HOURS] = formatHm_(times.actualMinutes);
  row[cols.OVERTIME_HOURS] = formatHm_(times.overtimeMinutes);
  row[cols.NIGHT_HOURS] = formatHm_(times.nightMinutes);
  row[cols.HOLIDAY_HOURS] = workType === WORK_TYPES.HOLIDAY_WORK ? formatHm_(times.actualMinutes) : '0:00';
  return row;
}

function getMaxShiftMinutes_() {
  return getSettingNumber_('MAX_SHIFT_HOURS', 24) * 60;
}

/**
 * 退勤打刻の対象となる「勤務中」の記録を探す。
 * 当日の記録を優先し、なければ前日から日付をまたいで勤務中の記録を返す。
 * @return {{record:Object, dayOffset:number}|null}
 */
function findOpenShift_(employeeId, today, nowMinutes) {
  const todayRecord = findAttendance_(employeeId, today);
  if (todayRecord && todayRecord.clockIn && !todayRecord.clockOut) {
    return { record: todayRecord, dayOffset: 0 };
  }
  const yesterday = findAttendance_(employeeId, addDaysYmd_(today, -1));
  if (yesterday && yesterday.clockIn && !yesterday.clockOut) {
    const elapsed = nowMinutes + MINUTES_PER_DAY - parseHm_(yesterday.clockIn);
    if (elapsed <= getMaxShiftMinutes_()) return { record: yesterday, dayOffset: 1 };
  }
  return null;
}

// ========================================
// 打刻
// ========================================

function clockIn_(employee, punchMethod, note) {
  return withLock_(function() {
    const today = todayYmd_();
    const now = nowHm_();
    const existing = findAttendance_(employee.id, today);
    if (existing && existing.clockIn) {
      throw new AppError_('本日は既に出勤打刻済みです', 'ALREADY_CLOCKED_IN');
    }

    const pattern = getWorkPattern_(employee.workPatternId);
    const workType = isWorkingDay_(today) ? WORK_TYPES.NORMAL : WORK_TYPES.HOLIDAY_WORK;
    const cols = COLUMNS.ATTENDANCE;
    let recordId;

    if (existing) {
      // 出勤時刻が空の記録（事前登録など）がある場合はそれを使う
      recordId = existing.recordId;
      const row = copyRow_(existing.row, ATTENDANCE_COLUMN_COUNT_);
      row[cols.CLOCK_IN] = now;
      row[cols.PUNCH_METHOD] = punchMethod;
      row[cols.UPDATED_AT] = formatDateTime_(new Date());
      writeRow_(SHEET_NAMES.ATTENDANCE, existing.rowIndex, row);
    } else {
      recordId = generateId_('ATT');
      appendRow_(SHEET_NAMES.ATTENDANCE, [
        recordId,
        employee.id,
        today,
        now,
        '',
        pattern ? pattern.breakMinutes : 60,
        employee.workPatternId,
        workType,
        pattern ? pattern.scheduledHours : '8:00',
        '', '', '', '',
        sanitizeText_(note, 200),
        punchMethod,
        formatDateTime_(new Date())
      ]);
    }

    return {
      recordId: recordId,
      employeeName: employee.name,
      date: today,
      clockIn: now,
      workType: workType
    };
  });
}

function clockOut_(employee, punchMethod, note) {
  return withLock_(function() {
    const today = todayYmd_();
    const now = nowHm_();
    const shift = findOpenShift_(employee.id, today, parseHm_(now));

    if (!shift) {
      const todayRecord = findAttendance_(employee.id, today);
      if (todayRecord && todayRecord.clockOut) {
        throw new AppError_('本日は既に退勤打刻済みです', 'ALREADY_CLOCKED_OUT');
      }
      throw new AppError_('出勤打刻がありません', 'NOT_CLOCKED_IN');
    }

    const record = shift.record;
    const times = computeAttendanceTimes_(employee, record.clockIn, now, record.breakMinutes, shift.dayOffset, record.scheduledMinutes);
    const cols = COLUMNS.ATTENDANCE;
    const row = copyRow_(record.row, ATTENDANCE_COLUMN_COUNT_);
    row[cols.CLOCK_OUT] = now;
    applyTimesToRow_(row, record, times, record.workType);
    const extraNote = sanitizeText_(note, 200);
    row[cols.NOTE] = record.note && extraNote ? record.note + ' ' + extraNote : (record.note || extraNote);
    row[cols.PUNCH_METHOD] = punchMethod;
    row[cols.UPDATED_AT] = formatDateTime_(new Date());
    writeRow_(SHEET_NAMES.ATTENDANCE, record.rowIndex, row);

    return {
      recordId: record.recordId,
      employeeName: employee.name,
      date: record.date,
      clockIn: record.clockIn,
      clockOut: now,
      actualHours: formatHm_(times.actualMinutes),
      overtimeHours: formatHm_(times.overtimeMinutes)
    };
  });
}

function getTodayAttendanceStatus_(employeeId) {
  const today = todayYmd_();
  const shift = findOpenShift_(employeeId, today, parseHm_(nowHm_()));
  if (shift) {
    return {
      status: 'working',
      message: '勤務中',
      clockIn: (shift.dayOffset === 1 ? '前日 ' : '') + shift.record.clockIn
    };
  }
  const record = findAttendance_(employeeId, today);
  if (!record || !record.clockIn) {
    return { status: 'not_clocked_in', message: '未出勤' };
  }
  return {
    status: 'clocked_out',
    message: '退勤済み',
    clockIn: record.clockIn,
    clockOut: record.clockOut,
    actualHours: formatHm_(record.actualMinutes)
  };
}

// ========================================
// 手修正（変更履歴を残す）
// ========================================

/**
 * 勤怠記録を手動で作成・修正する。
 * @param {Object} editor ログイン者
 * @param {Object} data {employeeId?, date, clockIn, clockOut, breakMinutes?, note?, reason?}
 */
function updateAttendanceManual_(editor, data) {
  const input = data || {};
  const targetId = input.employeeId ? normalizeId_(input.employeeId) : editor.id;
  const target = getEmployeeById_(targetId);
  if (!target) throw new AppError_('従業員が見つかりません', 'EMPLOYEE_NOT_FOUND');
  if (!sameId_(editor.id, target.id) && !isAdmin_(editor)) {
    throw new AppError_('他の従業員の勤怠を修正する権限がありません', 'NO_PERMISSION');
  }

  const date = normalizeYmd_(input.date);
  if (!date) throw new AppError_('日付が正しくありません', 'INVALID_INPUT');
  if (date > todayYmd_()) throw new AppError_('未来の日付の勤怠は登録できません', 'INVALID_INPUT');
  if (!isValidClockTime_(input.clockIn) || !isValidClockTime_(input.clockOut)) {
    throw new AppError_('出勤・退勤時刻は HH:mm 形式で入力してください', 'INVALID_INPUT');
  }
  const clockIn = toHm_(input.clockIn);
  const clockOut = toHm_(input.clockOut);
  const hasBreak = input.breakMinutes !== undefined && input.breakMinutes !== null && input.breakMinutes !== '';
  const breakInput = hasBreak ? Number(input.breakMinutes) : null;
  if (hasBreak && (!Number.isInteger(breakInput) || breakInput < 0 || breakInput > 1440)) {
    throw new AppError_('休憩時間は0〜1440の整数（分）で入力してください', 'INVALID_INPUT');
  }
  const reason = sanitizeText_(input.reason, 200);
  const note = input.note === undefined ? undefined : sanitizeText_(input.note, 200);

  return withLock_(function() {
    const cols = COLUMNS.ATTENDANCE;
    const existing = findAttendance_(target.id, date);
    const now = formatDateTime_(new Date());
    const sheetId = getSheet_(SHEET_NAMES.ATTENDANCE).getSheetId();
    const audit = { employeeId: target.id, date: date, editorId: editor.id, reason: reason, timestamp: now };

    if (existing) {
      const breakMinutes = hasBreak ? breakInput : existing.breakMinutes;
      const times = computeAttendanceTimes_(target, clockIn, clockOut, breakMinutes, 0, existing.scheduledMinutes);
      const row = copyRow_(existing.row, ATTENDANCE_COLUMN_COUNT_);
      row[cols.CLOCK_IN] = clockIn;
      row[cols.CLOCK_OUT] = clockOut;
      row[cols.BREAK_MINUTES] = breakMinutes;
      if (note !== undefined) row[cols.NOTE] = note;
      applyTimesToRow_(row, existing, times, existing.workType);
      row[cols.PUNCH_METHOD] = '手動';
      row[cols.UPDATED_AT] = now;

      const changes = [
        ['出勤', existing.clockIn, clockIn],
        ['退勤', existing.clockOut, clockOut],
        ['休憩(分)', existing.breakMinutes, breakMinutes],
        ['備考', existing.note, note === undefined ? existing.note : note]
      ].filter(function(c) { return String(c[1]) !== String(c[2]); });
      // 既存の識別子、日付、勤務形態や数式など、手修正の対象外のセルをそのまま残す。
      const columnsToUpdate = [
        [cols.CLOCK_IN, cols.BREAK_MINUTES],
        [cols.ACTUAL_HOURS, cols.HOLIDAY_HOURS],
        [note === undefined ? cols.PUNCH_METHOD : cols.NOTE, cols.UPDATED_AT]
      ];
      const requests = columnsToUpdate.map(function([firstColumn, lastColumn]) {
        return {
          updateCells: {
            start: { sheetId: sheetId, rowIndex: existing.rowIndex - 1, columnIndex: firstColumn },
            rows: [attendanceSheetRow_(row.slice(firstColumn, lastColumn + 1))],
            fields: 'userEnteredValue'
          }
        };
      });
      saveManualAttendance_(requests, audit, existing.recordId, changes);
      return { recordId: existing.recordId, created: false };
    }

    const pattern = getWorkPattern_(target.workPatternId);
    const breakMinutes = hasBreak ? breakInput : (pattern ? pattern.breakMinutes : 60);
    const times = computeAttendanceTimes_(target, clockIn, clockOut, breakMinutes, 0, 0);
    const workType = isWorkingDay_(date) ? WORK_TYPES.NORMAL : WORK_TYPES.HOLIDAY_WORK;
    const recordId = generateId_('ATT');
    const row = [
      recordId,
      target.id,
      date,
      clockIn,
      clockOut,
      breakMinutes,
      target.workPatternId,
      workType,
      pattern ? pattern.scheduledHours : '8:00',
      '', '', '', '',
      note || '',
      '手動',
      now
    ];
    applyTimesToRow_(row, null, times, workType);
    saveManualAttendance_(
      [appendAttendanceRowsRequest_(sheetId, [row])],
      audit,
      recordId,
      [['新規作成', '', clockIn + '-' + clockOut]]
    );
    return { recordId: recordId, created: true };
  });
}

/** 勤怠の書き込みと対応する変更履歴を同じ一括リクエストで確定する。 */
function saveManualAttendance_(requests, audit, recordId, changes) {
  if (changes.length > 0) {
    const auditSheet = ensureSheet_(SHEET_NAMES.AUDIT_LOG, SHEET_HEADERS.AUDIT_LOG);
    const rows = changes.map(function([field, before, after]) {
      return [
        audit.timestamp, recordId, audit.employeeId, audit.date, audit.editorId,
        field, String(before), String(after), audit.reason
      ];
    });
    requests.push(appendAttendanceRowsRequest_(auditSheet.getSheetId(), rows));
    // 履歴シートを新規作成した場合に、Sheets API からも参照できるようにする。
    SpreadsheetApp.flush();
  }
  Sheets.Spreadsheets.batchUpdate({ requests: requests }, getSpreadsheet_().getId());
  invalidateSheet_(SHEET_NAMES.ATTENDANCE);
  if (changes.length > 0) invalidateSheet_(SHEET_NAMES.AUDIT_LOG);
}

function appendAttendanceRowsRequest_(sheetId, rows) {
  return {
    appendCells: {
      sheetId: sheetId,
      rows: rows.map(attendanceSheetRow_),
      fields: 'userEnteredValue'
    }
  };
}

function attendanceSheetRow_(row) {
  return {
    values: row.map(function(value) {
      if (value === '' || value === undefined || value === null) return {};
      if (typeof value === 'number') return { userEnteredValue: { numberValue: value } };
      return { userEnteredValue: { stringValue: String(value) } };
    })
  };
}
