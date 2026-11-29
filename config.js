/**
 * 勤怠管理システム - 設定ファイル
 *
 * 注意: Apps Script では全ファイルが同じグローバルスコープを共有する。
 * 名前が「_」で終わらない関数はブラウザから google.script.run で呼び出せてしまうため、
 * 内部関数は必ず「_」で終わる名前にすること（公開 API は Api.js に集約）。
 * また、トップレベルで他ファイルの定数を参照しないこと（ファイルの読み込み順に依存するため）。
 */

// タイムゾーン（スプレッドシートのタイムゾーンが取得できない場合の既定値）
const DEFAULT_TIMEZONE = 'Asia/Tokyo';

// スクリプトプロパティのキー
const SCRIPT_PROPERTY_KEYS = {
  SPREADSHEET_ID: 'SPREADSHEET_ID'
};

// シート名定義
const SHEET_NAMES = {
  EMPLOYEES: '従業員マスタ',
  WORK_PATTERNS: '勤務形態マスタ',
  LEAVE_TYPES: '休暇種類マスタ',
  CALENDAR: 'カレンダーマスタ',
  AGREEMENT_36: '36協定設定',
  ATTENDANCE: '勤怠記録',
  LEAVE_REQUESTS: '休暇申請',
  LEAVE_BALANCE: '休暇残数',
  MONTHLY_SUMMARY: '月次集計',
  SETTINGS: '設定',
  DOCUMENTS: 'ドキュメント',
  // 以下は initialSetup() で自動作成される
  CREDENTIALS: '認証情報',
  AUDIT_LOG: '勤怠修正履歴'
};

// 自動作成シートのヘッダー
const SHEET_HEADERS = {
  CREDENTIALS: ['社員ID', 'ソルト', 'パスワードハッシュ', '更新日時', '要変更'],
  AUDIT_LOG: ['日時', '記録ID', '対象社員ID', '対象日', '修正者ID', '項目', '修正前', '修正後', '理由'],
  MONTHLY_SUMMARY: [
    '社員ID', '年月', '出勤日数', '所定労働時間', '実労働時間', '所定外残業時間', '深夜労働時間',
    '休日労働時間', '有給取得日数', '欠勤日数', '遅刻回数', '早退回数', '36協定ステータス',
    '年間法定時間外', '更新日時', '月間法定時間外', '月間法定休日労働'
  ]
};

// 列インデックス定義（0始まり）
const COLUMNS = {
  EMPLOYEES: {
    ID: 0,
    NAME: 1,
    EMAIL: 2,
    DEPARTMENT: 3,
    POSITION: 4,
    WORK_PATTERN_ID: 5,
    HIRE_DATE: 6,
    MANAGER_ID: 7,
    ROLE: 8,
    STATUS: 9
  },
  WORK_PATTERNS: {
    ID: 0,
    NAME: 1,
    START_TIME: 2,
    END_TIME: 3,
    BREAK_MINUTES: 4,
    SCHEDULED_HOURS: 5,
    IS_FLEX: 6,
    CORE_START: 7,
    CORE_END: 8,
    NOTE: 9
  },
  LEAVE_TYPES: {
    ID: 0,
    NAME: 1,
    IS_PAID: 2,
    ANNUAL_DAYS: 3,
    CAN_CARRY_OVER: 4,
    MAX_CARRY_OVER: 5,
    ALLOW_HALF_DAY: 6,
    ALLOW_HOURLY: 7,
    ADVANCE_NOTICE: 8,
    NOTE: 9
  },
  AGREEMENT_36: {
    ID: 0,
    NAME: 1,
    MONTHLY_LIMIT: 2,
    YEARLY_LIMIT: 3,
    SPECIAL_MONTHLY_LIMIT: 4,
    SPECIAL_YEARLY_LIMIT: 5,
    SPECIAL_MONTH_COUNT: 6,
    WARNING_THRESHOLD: 7,
    DEPARTMENT: 8,
    NOTE: 9
  },
  ATTENDANCE: {
    RECORD_ID: 0,
    EMPLOYEE_ID: 1,
    DATE: 2,
    CLOCK_IN: 3,
    CLOCK_OUT: 4,
    BREAK_MINUTES: 5,
    WORK_PATTERN_ID: 6,
    WORK_TYPE: 7,
    SCHEDULED_HOURS: 8,
    ACTUAL_HOURS: 9,
    OVERTIME_HOURS: 10,
    NIGHT_HOURS: 11,
    HOLIDAY_HOURS: 12,
    NOTE: 13,
    PUNCH_METHOD: 14,
    UPDATED_AT: 15
  },
  LEAVE_REQUESTS: {
    REQUEST_ID: 0,
    EMPLOYEE_ID: 1,
    LEAVE_TYPE_ID: 2,
    START_DATE: 3,
    END_DATE: 4,
    UNIT: 5,
    HOURS: 6,
    REQUESTED_AT: 7,
    REASON: 8,
    STATUS: 9,
    APPROVER_ID: 10,
    APPROVED_AT: 11,
    APPROVER_COMMENT: 12,
    DAYS_TAKEN: 13
  },
  LEAVE_BALANCE: {
    EMPLOYEE_ID: 0,
    LEAVE_TYPE_ID: 1,
    YEAR: 2,
    CARRIED_OVER: 3,
    GRANTED: 4,
    USED: 5,
    REMAINING: 6,
    UPDATED_AT: 7
  },
  MONTHLY_SUMMARY: {
    EMPLOYEE_ID: 0,
    YEAR_MONTH: 1
  },
  CREDENTIALS: {
    EMPLOYEE_ID: 0,
    SALT: 1,
    HASH: 2,
    UPDATED_AT: 3,
    MUST_CHANGE: 4
  }
};

// ステータス定義
const STATUS = {
  LEAVE_REQUEST: {
    PENDING: '申請中',
    APPROVED: '承認',
    REJECTED: '却下',
    CANCELLED: '取消'
  },
  EMPLOYEE: {
    ACTIVE: '在籍',
    LEAVE: '休職',
    RETIRED: '退職'
  },
  AGREEMENT_36: {
    NORMAL: '正常',
    WARNING: '警告',
    EXCEEDED: '超過'
  }
};

// 権限
const ROLES = {
  ADMIN: 'admin',
  MANAGER: 'manager',
  USER: 'user'
};

// 勤務区分
const WORK_TYPES = {
  NORMAL: '通常',
  HOLIDAY_WORK: '休日出勤',
  SUBSTITUTE: '代休',
  PAID_LEAVE: '有給'
};

// 取得単位
const LEAVE_UNITS = {
  FULL_DAY: '全日',
  AM: '午前',
  PM: '午後',
  HOURLY: '時間'
};

// 「設定」シートのキーと既定値
const SETTING_DEFAULTS = {
  FISCAL_YEAR_START: 4,              // 年度開始月
  AGREEMENT_36_START_MONTH: '',      // 36協定の対象期間の開始月（空なら年度開始月）
  LEGAL_HOLIDAY_WEEKDAY: 0,          // 法定休日の曜日（0=日曜 … 6=土曜）
  WEEK_START_DAY: 0,                 // 週の起算曜日（就業規則の定め。0=日曜）
  NIGHT_WORK_START: '22:00',
  NIGHT_WORK_END: '05:00',
  // 日次の残業端数処理: 'なし'（分単位）または '切り上げ'。
  // 日ごとの切り捨て・四捨五入は賃金全額払いの原則に反するため受け付けない（'なし' 扱い）。
  OVERTIME_ROUND: 'なし',
  OVERTIME_UNIT: 15,
  // 月次の残業端数処理: 'なし' または '30分単位'（1時間未満の端数を30分未満切り捨て・30分以上切り上げ）
  OVERTIME_MONTHLY_ROUND: 'なし',
  LATE_THRESHOLD: 0,                 // 遅刻判定の猶予（分）
  EARLY_LEAVE_THRESHOLD: 0,          // 早退判定の猶予（分）
  MAX_SHIFT_HOURS: 24,               // 日付をまたぐ退勤打刻を受け付ける最大勤務時間
  PAID_LEAVE_TYPE_ID: 'LEAVE001',    // 年次有給休暇の休暇種類ID
  ABSENCE_LEAVE_TYPE_ID: 'LEAVE010', // 欠勤の休暇種類ID
  NOTIFICATION_EMAIL: '',            // 管理者への通知先（カンマ区切り可）
  ALLOW_IFRAME_EMBED: 'いいえ',       // Googleサイト等への埋め込みを許可する場合は「はい」
  LEAVE_OBLIGATION_ALERT_MONTHS: 3   // 年5日取得義務の期限が何か月前になったら通知するか
};
