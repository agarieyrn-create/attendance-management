/*
 * デモ用の架空データ。サーバー側の関数と同じスコープで実行する（build.js が連結する）。
 * 会社名・氏名・メールはすべて架空。日付は「今日」を基準に毎回作る。
 */
var DEMO_ACCOUNTS_ = [
  { id: 'EMP001', password: 'demo-admin-01', label: '管理者' },
  { id: 'EMP002', password: 'demo-manager-01', label: '上長' },
  { id: 'EMP003', password: 'demo-staff-01', label: '一般社員' }
];

function seedDemo_(documents) {
  var today = todayYmd_();
  var fyStart = (function() {
    var fy = getFiscalYear_(today);
    return fy + '/04/01';
  })();

  function put(name, rows) {
    var sheet = getSpreadsheet_().insertSheet(name);
    sheet.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
  }

  put(SHEET_NAMES.EMPLOYEES, [
    ['社員ID', '氏名', 'メール', '部署', '役職', '勤務形態ID', '入社日', '上長ID', '権限', 'ステータス'],
    ['EMP001', '山本 美咲', 'yamamoto@example.com', '総務部', '部長', 'WP001', '2016/04/01', '', 'admin', '在籍'],
    ['EMP002', '中村 健太', 'nakamura@example.com', '営業部', '課長', 'WP001', '2018/04/01', 'EMP001', 'manager', '在籍'],
    ['EMP003', '佐藤 結衣', 'sato@example.com', '営業部', '一般', 'WP001', '2023/04/01', 'EMP002', 'user', '在籍'],
    ['EMP004', '高橋 大輔', 'takahashi@example.com', '営業部', '主任', 'WP001', '2020/10/01', 'EMP002', 'user', '在籍'],
    ['EMP005', '小林 彩', 'kobayashi@example.com', '総務部', '一般', 'WP001', '2024/04/01', 'EMP001', 'user', '在籍']
  ]);
  put(SHEET_NAMES.WORK_PATTERNS, [
    ['ID', '名称', '始業', '終業', '休憩', '所定労働時間', 'フレックス', 'コア開始', 'コア終了', '備考'],
    ['WP001', '通常勤務', '09:00', '18:00', 60, '8:00', 'なし', '', '', '']
  ]);
  put(SHEET_NAMES.LEAVE_TYPES, [
    ['ID', '名称', '有給/無給', '年間日数', '繰越', '繰越上限', '半日', '時間単位', '事前申請', '備考'],
    ['LEAVE001', '年次有給休暇', '有給', '', '可', 20, '可', '可', '', ''],
    ['LEAVE002', '慶弔休暇', '有給', 5, '不可', '', '不可', '不可', '', ''],
    ['LEAVE003', '夏季休暇', '有給', 3, '不可', '', '不可', '不可', '', '']
  ]);
  var holidays = [
    ['2026/01/01', '元日'], ['2026/01/12', '成人の日'], ['2026/02/11', '建国記念の日'], ['2026/02/23', '天皇誕生日'],
    ['2026/03/20', '春分の日'], ['2026/04/29', '昭和の日'], ['2026/05/04', 'みどりの日'], ['2026/05/05', 'こどもの日'],
    ['2026/05/06', '振替休日'], ['2026/07/20', '海の日'], ['2026/08/11', '山の日'], ['2026/09/21', '敬老の日'],
    ['2026/09/22', '国民の休日'], ['2026/09/23', '秋分の日'], ['2026/10/12', 'スポーツの日'], ['2026/11/03', '文化の日'],
    ['2026/11/23', '勤労感謝の日'], ['2026/12/29', '年末休暇'], ['2026/12/30', '年末休暇'], ['2026/12/31', '年末休暇'],
    ['2027/01/01', '元日'], ['2027/01/04', '年始休暇'], ['2027/01/11', '成人の日'], ['2027/02/11', '建国記念の日'],
    ['2027/02/23', '天皇誕生日'], ['2027/03/22', '振替休日'], ['2027/04/29', '昭和の日'], ['2027/05/03', '憲法記念日'],
    ['2027/05/04', 'みどりの日'], ['2027/05/05', 'こどもの日'], ['2027/07/19', '海の日'], ['2027/08/11', '山の日'],
    ['2027/09/20', '敬老の日'], ['2027/09/23', '秋分の日'], ['2027/10/11', 'スポーツの日'], ['2027/11/03', '文化の日'],
    ['2027/11/23', '勤労感謝の日']
  ];
  put(SHEET_NAMES.CALENDAR, [['日付', '名称']].concat(holidays));
  put(SHEET_NAMES.AGREEMENT_36, [
    ['ID', '名称', '月上限', '年上限', '特別月上限', '特別年上限', '特別回数', '警告閾値', '部署', '備考'],
    ['36AGR001', '一般', 45, 360, 100, 720, 6, 80, '', '']
  ]);
  put(SHEET_NAMES.ATTENDANCE, [
    ['記録ID', '社員ID', '日付', '出勤', '退勤', '休憩', '勤務形態ID', '勤務区分', '所定', '実働', '残業', '深夜', '休日', '備考', '打刻方法', '更新日時']
  ]);
  put(SHEET_NAMES.LEAVE_REQUESTS, [
    ['申請ID', '社員ID', '休暇種類ID', '開始日', '終了日', '単位', '時間数', '申請日時', '理由', 'ステータス', '承認者ID', '承認日時', 'コメント', '取得日数']
  ]);
  put(SHEET_NAMES.LEAVE_BALANCE, [['社員ID', '休暇種類ID', '年度', '繰越', '付与', '使用', '残数', '更新日']]);
  put(SHEET_NAMES.SETTINGS, [['キー', '値'], ['NOTIFICATION_EMAIL', '']]);
  put(SHEET_NAMES.DOCUMENTS, [['ID', 'タイトル', 'コンテンツ', '最終更新日']].concat(documents.map(function(d) {
    return [d.id, d.title, d.html, '2026/04/01'];
  })));
  ensureSheet_(SHEET_NAMES.CREDENTIALS, SHEET_HEADERS.CREDENTIALS);
  ensureSheet_(SHEET_NAMES.AUDIT_LOG, SHEET_HEADERS.AUDIT_LOG);
  ensureSheet_(SHEET_NAMES.MONTHLY_SUMMARY, SHEET_HEADERS.MONTHLY_SUMMARY);
  clearMemo_('');

  // 有給の残数（直近の付与日の年度で登録）
  var employees = getActiveEmployees_();
  var carried = { EMP001: 20, EMP002: 12, EMP003: 4, EMP004: 9, EMP005: 0 };
  employees.forEach(function(emp) {
    var grant = getLatestPaidLeaveGrant_(emp.hireDate, today);
    if (!grant) return;
    var c = carried[emp.id] || 0;
    appendRow_(SHEET_NAMES.LEAVE_BALANCE, [emp.id, 'LEAVE001', getFiscalYear_(grant.date), c, grant.days, 0, c + grant.days, grant.date]);
  });
  clearMemo_('');

  // 休暇申請（承認済み・申請中）
  var byId = {};
  employees.forEach(function(e) { byId[e.id] = e; });
  function nthWorkingDay(fromYmd, step, n) {
    var d = fromYmd;
    var count = 0;
    while (count < n) {
      d = addDaysYmd_(d, step);
      if (isWorkingDay_(d)) count++;
    }
    return d;
  }
  var leaveDays = {};
  function request(empId, typeId, start, end, unit, reason, decide) {
    try {
      var res = createLeaveRequest_(byId[empId], { leaveTypeId: typeId, startDate: start, endDate: end, unit: unit, reason: reason });
      clearMemo_('');
      if (decide) {
        decideLeaveRequest_(byId[byId[empId].managerId] || byId.EMP001, res.requestId || res.id, decide === 'approve', decide === 'approve' ? '承認します' : '');
        clearMemo_('');
        if (decide === 'approve' && unit === '全日') {
          for (var d = start; d <= end; d = addDaysYmd_(d, 1)) leaveDays[empId + d] = true;
        }
      }
    } catch (e) {
      if (typeof console !== 'undefined') console.warn('デモの休暇申請を作れませんでした', e);
    }
  }
  var past1 = nthWorkingDay(today, -1, 12);
  var past2 = nthWorkingDay(today, -1, 25);
  var next1 = nthWorkingDay(today, 1, 6);
  var next2 = nthWorkingDay(today, 1, 10);
  request('EMP003', 'LEAVE001', past2, past2, '全日', '私用のため', 'approve');
  request('EMP004', 'LEAVE001', past1, past1, '午前', '通院のため', 'approve');
  request('EMP003', 'LEAVE001', next1, next1, '全日', '家族の行事のため', null);
  request('EMP004', 'LEAVE001', next2, nthWorkingDay(next2, 1, 1), '全日', '帰省のため', null);
  request('EMP005', 'LEAVE001', next1, next1, '午後', '役所での手続きのため', null);

  // 勤怠記録（年度初めから昨日まで。同じ人・同じ日なら毎回同じ値になるよう疑似乱数を固定）
  function rand(key) {
    var h = 2166136261;
    for (var i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 10000) / 10000;
  }
  var profile = {
    EMP001: { inBase: 8 * 60 + 40, extra: 40 },
    EMP002: { inBase: 8 * 60 + 45, extra: 80 },
    EMP003: { inBase: 8 * 60 + 50, extra: 30 },
    EMP004: { inBase: 8 * 60 + 35, extra: 200 },
    EMP005: { inBase: 8 * 60 + 52, extra: 15 }
  };
  var forgot = nthWorkingDay(today, -1, 3); // 佐藤さんが退勤を押し忘れた日（修正機能の体験用）
  var rows = [];
  var start = fyStart < addMonthsYmd_(today, -3) ? fyStart : addMonthsYmd_(today, -3);
  for (var d = start; d < today; d = addDaysYmd_(d, 1)) {
    if (!isWorkingDay_(d)) continue;
    employees.forEach(function(emp) {
      if (leaveDays[emp.id + d]) return;
      var p = profile[emp.id];
      var r1 = rand(emp.id + d + 'in');
      var r2 = rand(emp.id + d + 'out');
      var inMin = p.inBase + Math.floor(r1 * 20);
      var outMin = 18 * 60 + Math.floor(r2 * p.extra);
      if (rand(emp.id + d + 'late') > 0.93) outMin += 60 + Math.floor(r2 * 60);
      var clockIn = formatHm_(inMin).padStart(5, '0');
      var clockOut = formatHm_(outMin).padStart(5, '0');
      var row = [
        generateId_('ATT'), emp.id, d, clockIn, clockOut, 60, 'WP001', WORK_TYPES.NORMAL, '8:00',
        '', '', '', '', '', 'Web', d + ' ' + clockOut + ':00'
      ];
      if (emp.id === 'EMP003' && d === forgot) {
        row[4] = '';
        row[13] = '';
      } else {
        applyTimesToRow_(row, null, computeAttendanceTimes_(emp, clockIn, clockOut, 60, 0, 480), WORK_TYPES.NORMAL);
      }
      rows.push(row);
    });
  }
  // 今日：佐藤さん（体験用）以外は出勤済みにしておく
  var nowHm = nowHm_();
  if (isWorkingDay_(today) && nowHm >= '09:00') {
    employees.forEach(function(emp) {
      if (emp.id === 'EMP003') return;
      var inMin = profile[emp.id].inBase + Math.floor(rand(emp.id + today + 'in') * 20);
      var clockIn = formatHm_(inMin).padStart(5, '0');
      rows.push([generateId_('ATT'), emp.id, today, clockIn, '', 60, 'WP001', WORK_TYPES.NORMAL, '8:00', '', '', '', '', '', 'Web', today + ' ' + clockIn + ':00']);
    });
  }
  var attendance = getSpreadsheet_().getSheetByName(SHEET_NAMES.ATTENDANCE);
  if (rows.length) attendance.getRange(2, 1, rows.length, rows[0].length).setValues(rows);
  clearMemo_('');

  DEMO_ACCOUNTS_.forEach(function(a) { saveCredential_(a.id, a.password, false); });
  clearMemo_('');
}
