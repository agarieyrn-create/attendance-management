/**
 * 勤怠管理システム - ユーティリティ関数（GAS 依存部分）
 *
 * パフォーマンス対策として、シートの読み込み結果は「1回の実行の間だけ」メモ化する。
 * （google.script.run の呼び出しやトリガー実行ごとにグローバルは初期化されるため、
 *   実行をまたいで古いデータが残ることはない）
 * 書き込み時は該当シートのメモを破棄する。
 */

const MEMO_ = {};

function memo_(key, factory) {
  if (!Object.prototype.hasOwnProperty.call(MEMO_, key)) {
    MEMO_[key] = factory();
  }
  return MEMO_[key];
}

/** prefix で始まるメモを破棄する（省略時はすべて） */
function clearMemo_(prefix) {
  Object.keys(MEMO_).forEach(function(key) {
    if (!prefix || key.indexOf(prefix) === 0) delete MEMO_[key];
  });
}

/** シートの書き込み後に呼ぶ。シートの値と、そこから派生したメモを破棄する */
function invalidateSheet_(sheetName) {
  clearMemo_('values:' + sheetName);
  clearMemo_('derived:');
}

// ========================================
// エラー・レスポンス
// ========================================

/** 利用者に見せてよいエラー（業務エラー） */
class AppError_ extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'AppError_';
    this.code = code || 'ERROR';
  }
}

function successResponse_(data, message) {
  return {
    success: true,
    message: message || 'Success',
    data: data === undefined ? null : data,
    timestamp: formatDateTime_(new Date())
  };
}

function errorResponse_(message, code) {
  return {
    success: false,
    message: message,
    errorCode: code || 'ERROR',
    timestamp: formatDateTime_(new Date())
  };
}

// ========================================
// スプレッドシート
// ========================================

function getSpreadsheet_() {
  return memo_('spreadsheet', function() {
    const id = PropertiesService.getScriptProperties().getProperty(SCRIPT_PROPERTY_KEYS.SPREADSHEET_ID);
    if (id) return SpreadsheetApp.openById(id);
    const active = SpreadsheetApp.getActiveSpreadsheet();
    if (active) return active;
    throw new Error('スクリプトプロパティ「SPREADSHEET_ID」にスプレッドシートIDを設定してください（README 参照）');
  });
}

function getTimeZone_() {
  return memo_('timezone', function() {
    try {
      return getSpreadsheet_().getSpreadsheetTimeZone() || DEFAULT_TIMEZONE;
    } catch (e) {
      return DEFAULT_TIMEZONE;
    }
  });
}

/** シートを取得する。存在しない場合、optional なら null、それ以外は例外 */
function getSheet_(sheetName, optional) {
  const sheet = memo_('sheet:' + sheetName, function() {
    return getSpreadsheet_().getSheetByName(sheetName);
  });
  if (!sheet && !optional) {
    throw new Error('シート「' + sheetName + '」が見つかりません');
  }
  return sheet;
}

/** シートの全値（ヘッダー含む） */
function getSheetValues_(sheetName, optional) {
  return memo_('values:' + sheetName, function() {
    const sheet = getSheet_(sheetName, optional);
    if (!sheet) return [];
    return sheet.getDataRange().getValues();
  });
}

/**
 * ヘッダーを除いた行を {row, rowIndex} で返す（rowIndex はシート上の行番号）。
 * 先頭列が空の行は除外する。
 */
function getSheetRecords_(sheetName, optional) {
  const values = getSheetValues_(sheetName, optional);
  const records = [];
  for (let i = 1; i < values.length; i++) {
    if (values[i][0] === '' || values[i][0] === null) continue;
    records.push({ row: values[i], rowIndex: i + 1 });
  }
  return records;
}

function appendRow_(sheetName, rowData) {
  getSheet_(sheetName).appendRow(rowData);
  invalidateSheet_(sheetName);
}

/** 1行をまとめて書き込む（セル単位の setValue を繰り返さない） */
function writeRow_(sheetName, rowIndex, rowData) {
  getSheet_(sheetName).getRange(rowIndex, 1, 1, rowData.length).setValues([rowData]);
  invalidateSheet_(sheetName);
}

/** シートがなければヘッダー付きで作成する */
function ensureSheet_(sheetName, headers) {
  const ss = getSpreadsheet_();
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
    clearMemo_('sheet:' + sheetName);
    invalidateSheet_(sheetName);
  }
  return sheet;
}

/** 行データを列数に合わせて複製する（書き込み用） */
function copyRow_(row, length) {
  const copy = row.slice(0, length);
  while (copy.length < length) copy.push('');
  return copy;
}

// ========================================
// 排他制御
// ========================================

/**
 * スクリプトロックを取得して fn を実行する。
 * 同時打刻・二重承認などで読み込み〜書き込みの間に他の処理が割り込まないようにする。
 * ロック取得後にメモを破棄し、必ず最新の値で判定する。
 */
function withLock_(fn) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) {
    throw new AppError_('処理が混み合っています。しばらくしてから再度お試しください', 'LOCK_TIMEOUT');
  }
  try {
    clearMemo_('values:');
    clearMemo_('derived:');
    return fn();
  } finally {
    SpreadsheetApp.flush();
    lock.releaseLock();
  }
}

// ========================================
// 値の変換
// ========================================

/** シートの値（Date / 文字列）を 'yyyy/MM/dd' に変換する。不正なら '' */
function toYmd_(value) {
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    return Utilities.formatDate(value, getTimeZone_(), 'yyyy/MM/dd');
  }
  if (value === null || value === undefined || value === '') return '';
  return normalizeYmd_(String(value).trim().split(/[ T]/)[0]);
}

/** シートの値（Date / 文字列）を 'HH:mm' に変換する。不正なら '' */
function toHm_(value) {
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    return Utilities.formatDate(value, getTimeZone_(), 'HH:mm');
  }
  if (value === null || value === undefined || value === '') return '';
  const minutes = parseHm_(value);
  if (isNaN(minutes)) return '';
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0');
}

/**
 * 時間の長さ（"8:00" / Date / 数値の時間）を分に変換する。
 * 不正・空の場合は defaultMinutes（省略時 0）。
 */
function toDurationMinutes_(value, defaultMinutes) {
  const fallback = defaultMinutes === undefined ? 0 : defaultMinutes;
  if (value === null || value === undefined || value === '') return fallback;
  if (value instanceof Date) {
    const hm = toHm_(value);
    return hm ? parseHm_(hm) : fallback;
  }
  if (typeof value === 'number') {
    return isNaN(value) ? fallback : Math.round(value * 60);
  }
  const str = String(value).trim();
  const minutes = parseHm_(str);
  if (!isNaN(minutes)) return minutes;
  const hours = Number(str);
  return isNaN(hours) ? fallback : Math.round(hours * 60);
}

/** 日時を 'yyyy/MM/dd HH:mm:ss' に変換する */
function formatDateTime_(value) {
  if (!value) return '';
  if (value instanceof Date) {
    if (isNaN(value.getTime())) return '';
    return Utilities.formatDate(value, getTimeZone_(), 'yyyy/MM/dd HH:mm:ss');
  }
  return String(value);
}

/** 数値に変換する。不正なら defaultValue */
function toNumber_(value, defaultValue) {
  if (value === '' || value === null || value === undefined) return defaultValue;
  const n = Number(value);
  return isNaN(n) ? defaultValue : n;
}

/** ID 同士を比較する（シート上で数値になっていても一致させる） */
function sameId_(a, b) {
  const x = normalizeId_(a);
  return x !== '' && x === normalizeId_(b);
}

function normalizeId_(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/** 衝突しない一意IDを生成する */
function generateId_(prefix) {
  const date = Utilities.formatDate(new Date(), getTimeZone_(), 'yyyyMMdd');
  const random = Utilities.getUuid().replace(/-/g, '').slice(0, 12).toUpperCase();
  return prefix + date + '-' + random;
}

/** 今日の日付 'yyyy/MM/dd' */
function todayYmd_() {
  return Utilities.formatDate(new Date(), getTimeZone_(), 'yyyy/MM/dd');
}

/** 現在時刻 'HH:mm' */
function nowHm_() {
  return Utilities.formatDate(new Date(), getTimeZone_(), 'HH:mm');
}

/** 文字列入力の長さ制限 */
function sanitizeText_(value, maxLength) {
  const str = value === null || value === undefined ? '' : String(value);
  return str.trim().slice(0, maxLength || 500);
}

// ========================================
// 設定
// ========================================

function getSystemSettings_() {
  return memo_('values:settings-map', function() {
    const settings = {};
    getSheetRecords_(SHEET_NAMES.SETTINGS, true).forEach(function(record) {
      settings[String(record.row[0]).trim()] = record.row[1];
    });
    return settings;
  });
}

/** 設定値（未設定なら SETTING_DEFAULTS、さらに defaultValue） */
function getSetting_(key, defaultValue) {
  const settings = getSystemSettings_();
  const value = settings[key];
  if (value !== undefined && value !== null && value !== '') return value;
  if (Object.prototype.hasOwnProperty.call(SETTING_DEFAULTS, key) && SETTING_DEFAULTS[key] !== '') {
    return SETTING_DEFAULTS[key];
  }
  return defaultValue === undefined ? null : defaultValue;
}

function getSettingNumber_(key, defaultValue) {
  return toNumber_(getSetting_(key, defaultValue), defaultValue);
}

/** 時刻設定（"22:00" や Date）を分で取得 */
function getSettingMinutes_(key) {
  const hm = toHm_(getSetting_(key));
  const fallback = parseHm_(SETTING_DEFAULTS[key]);
  return hm ? parseHm_(hm) : fallback;
}

function getFiscalYearStartMonth_() {
  return getSettingNumber_('FISCAL_YEAR_START', 4);
}

function getAgreementStartMonth_() {
  return getSettingNumber_('AGREEMENT_36_START_MONTH', getFiscalYearStartMonth_());
}

function getFiscalYear_(ymd) {
  return fiscalYearOf_(ymd, getFiscalYearStartMonth_());
}

/** 日次の残業端数処理モード（'none' | 'up'） */
function getDailyRoundingMode_() {
  const value = String(getSetting_('OVERTIME_ROUND'));
  if (value === '切り上げ') return 'up';
  if (value !== 'なし' && value !== '') {
    console.warn('OVERTIME_ROUND「' + value + '」は日次の端数処理として認められないため、分単位で計算します');
  }
  return 'none';
}

function getMonthlyRoundingMode_() {
  return String(getSetting_('OVERTIME_MONTHLY_ROUND')) === '30分単位' ? 'half-hour' : 'none';
}

function isYes_(value) {
  return value === true || ['はい', 'あり', '可', 'TRUE', 'true', '1', 'yes', 'YES'].indexOf(String(value).trim()) !== -1;
}

// ========================================
// カレンダー
// ========================================

function getHolidaySet_() {
  return memo_('values:holiday-set', function() {
    const set = {};
    getSheetRecords_(SHEET_NAMES.CALENDAR, true).forEach(function(record) {
      const ymd = toYmd_(record.row[0]);
      if (ymd) set[ymd] = true;
    });
    return set;
  });
}

function isHoliday_(ymd) {
  return getHolidaySet_()[ymd] === true;
}

function isWeekend_(ymd) {
  const day = weekdayYmd_(ymd);
  return day === 0 || day === 6;
}

function isWorkingDay_(ymd) {
  return !isWeekend_(ymd) && !isHoliday_(ymd);
}

// ========================================
// メール
// ========================================

function sendMail_(recipients, subject, body) {
  const list = (Array.isArray(recipients) ? recipients : [recipients])
    .join(',')
    .split(',')
    .map(function(s) { return s.trim(); })
    .filter(function(s, i, arr) { return s && arr.indexOf(s) === i; });
  if (list.length === 0) return;
  try {
    MailApp.sendEmail(list.join(','), subject, body);
  } catch (e) {
    console.error('メール送信エラー:', e);
  }
}
