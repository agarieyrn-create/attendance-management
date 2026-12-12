'use strict';

/**
 * Apps Script のサーバーコードを Node.js 上で動かすための簡易フェイク環境。
 * リポジトリ直下の *.js をすべて同じ vm コンテキストに読み込む（GAS と同じく全ファイルでグローバルを共有）。
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

function toSignedBytes(buffer) {
  return Array.from(buffer, (b) => (b > 127 ? b - 256 : b));
}

function toBuffer(value) {
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  return Buffer.from(value.map((b) => (b + 256) % 256));
}

class FakeRange {
  constructor(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows || 1;
    this.numCols = numCols || 1;
  }

  getValues() {
    const out = [];
    for (let r = 0; r < this.numRows; r++) {
      const src = this.sheet.data[this.row - 1 + r] || [];
      const line = [];
      for (let c = 0; c < this.numCols; c++) {
        const v = src[this.col - 1 + c];
        line.push(v === undefined ? '' : v);
      }
      out.push(line);
    }
    return out;
  }

  setValues(values) {
    for (let r = 0; r < values.length; r++) {
      const index = this.row - 1 + r;
      while (this.sheet.data.length <= index) this.sheet.data.push([]);
      const line = this.sheet.data[index];
      for (let c = 0; c < values[r].length; c++) {
        line[this.col - 1 + c] = this.sheet.convert(values[r][c]);
      }
    }
    this.sheet.writes++;
    return this;
  }

  setValue(value) {
    return this.setValues([[value]]);
  }

  setFontWeight() {
    return this;
  }
}

class FakeSheet {
  constructor(name, data, sheetId) {
    this.name = name;
    this.sheetId = sheetId;
    this.data = (data || []).map((row) => row.slice());
    this.writes = 0;
  }

  /** Google スプレッドシートの「'」付き入力（テキスト固定）を再現する */
  convert(value) {
    if (typeof value === 'string' && value.charAt(0) === "'") return value.slice(1);
    return value;
  }

  getDataRange() {
    const width = this.data.reduce((max, row) => Math.max(max, row.length), 0);
    return new FakeRange(this, 1, 1, this.data.length, width);
  }

  getRange(row, col, numRows, numCols) {
    return new FakeRange(this, row, col, numRows, numCols);
  }

  appendRow(row) {
    this.data.push(row.map((v) => this.convert(v)));
    this.writes++;
  }

  getLastRow() {
    return this.data.length;
  }

  setFrozenRows() {}

  setColumnWidth() {}

  getName() {
    return this.name;
  }

  getSheetId() {
    return this.sheetId;
  }

  /** ヘッダーを除いた行 */
  rows() {
    return this.data.slice(1);
  }
}

class FakeSpreadsheet {
  constructor(sheets) {
    this.sheets = {};
    this.nextSheetId = 1;
    this.id = 'test-spreadsheet';
    Object.keys(sheets || {}).forEach((name) => {
      this.sheets[name] = new FakeSheet(name, sheets[name], this.nextSheetId++);
    });
  }

  getSheetByName(name) {
    return this.sheets[name] || null;
  }

  insertSheet(name) {
    this.sheets[name] = new FakeSheet(name, [], this.nextSheetId++);
    return this.sheets[name];
  }

  getSheetById(sheetId) {
    return Object.values(this.sheets).find((sheet) => sheet.getSheetId() === sheetId) || null;
  }

  getId() {
    return this.id;
  }

  getSpreadsheetTimeZone() {
    return 'Asia/Tokyo';
  }

  getName() {
    return 'test';
  }
}

/**
 * @param {Object} options
 * @param {Object<string, Array<Array>>} options.sheets シート名 → 2次元配列（1行目はヘッダー）
 * @param {string} options.now 現在日時（JST）'yyyy-MM-ddTHH:mm'
 * @param {string} [options.activeUserEmail] Session.getActiveUser() のメール
 */
function createGasEnvironment(options) {
  const opts = options || {};
  const spreadsheet = new FakeSpreadsheet(opts.sheets);
  const scriptProperties = { SPREADSHEET_ID: 'test-spreadsheet' };
  const cache = new Map();
  const mails = [];
  const state = {
    nowMillis: Date.parse(opts.now + ':00+09:00'),
    activeUserEmail: opts.activeUserEmail || '',
    effectiveUserEmail: opts.effectiveUserEmail || 'owner@example.com'
  };
  let failNextBatchUpdateForSheetName = null;

  function cellValue(cell) {
    const userValue = cell && cell.userEnteredValue;
    if (!userValue) return '';
    if (Object.prototype.hasOwnProperty.call(userValue, 'stringValue')) return userValue.stringValue;
    if (Object.prototype.hasOwnProperty.call(userValue, 'numberValue')) return userValue.numberValue;
    throw new Error('Unsupported fake Sheets userEnteredValue');
  }

  function batchUpdate(body, spreadsheetId) {
    if (spreadsheetId !== spreadsheet.getId()) throw new Error('Unknown fake spreadsheet ID');
    const requests = body && body.requests;
    if (!Array.isArray(requests)) throw new Error('Invalid fake Sheets batchUpdate body');

    const staged = new Map();
    const getStaged = (sheetId) => {
      const sheet = spreadsheet.getSheetById(sheetId);
      if (!sheet) throw new Error('Unknown fake sheet ID');
      if (!staged.has(sheetId)) staged.set(sheetId, { sheet, data: sheet.data.map((row) => row.slice()) });
      return staged.get(sheetId);
    };

    requests.forEach((request) => {
      if (request.appendCells) {
        const spec = request.appendCells;
        const target = getStaged(spec.sheetId);
        (spec.rows || []).forEach((rowData) => {
          target.data.push((rowData.values || []).map(cellValue));
        });
        return;
      }
      if (request.updateCells) {
        const spec = request.updateCells;
        const target = getStaged(spec.start.sheetId);
        (spec.rows || []).forEach((rowData, rowOffset) => {
          const rowIndex = spec.start.rowIndex + rowOffset;
          while (target.data.length <= rowIndex) target.data.push([]);
          (rowData.values || []).forEach((cell, colOffset) => {
            const colIndex = spec.start.columnIndex + colOffset;
            while (target.data[rowIndex].length <= colIndex) target.data[rowIndex].push('');
            target.data[rowIndex][colIndex] = cellValue(cell);
          });
        });
        return;
      }
      throw new Error('Unsupported fake Sheets batchUpdate request');
    });

    const failingSheet = spreadsheet.getSheetByName(failNextBatchUpdateForSheetName);
    if (failingSheet && staged.has(failingSheet.getSheetId())) {
      failNextBatchUpdateForSheetName = null;
      throw new Error('Injected fake Sheets batchUpdate failure');
    }

    staged.forEach(({ sheet, data }) => {
      sheet.data = data;
      sheet.writes++;
    });
    return { replies: requests.map(() => ({})) };
  }

  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {} },
    __state: state,
    SpreadsheetApp: {
      openById: () => spreadsheet,
      getActiveSpreadsheet: () => null,
      flush() {}
    },
    Sheets: {
      Spreadsheets: { batchUpdate }
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key) => (key in scriptProperties ? scriptProperties[key] : null),
        setProperty: (key, value) => {
          scriptProperties[key] = String(value);
        }
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (key) => (cache.has(key) ? cache.get(key) : null),
        put: (key, value) => {
          cache.set(key, String(value));
        },
        remove: (key) => {
          cache.delete(key);
        }
      })
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, waitLock() {}, releaseLock() {} })
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => state.activeUserEmail }),
      getEffectiveUser: () => ({ getEmail: () => state.effectiveUserEmail })
    },
    MailApp: {
      sendEmail: (to, subject, body) => mails.push({ to, subject, body })
    },
    ScriptApp: {
      getProjectTriggers: () => []
    },
    Logger: { log() {} },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      formatDate(date, tz, format) {
        const d = new Date(date.getTime() + TOKYO_OFFSET_MS);
        const pad = (n, w) => String(n).padStart(w || 2, '0');
        return format
          .replace('yyyy', d.getUTCFullYear())
          .replace('MM', pad(d.getUTCMonth() + 1))
          .replace('dd', pad(d.getUTCDate()))
          .replace('HH', pad(d.getUTCHours()))
          .replace('mm', pad(d.getUTCMinutes()))
          .replace('ss', pad(d.getUTCSeconds()));
      },
      getUuid: () => crypto.randomUUID(),
      newBlob: (str) => ({ getBytes: () => toSignedBytes(Buffer.from(String(str), 'utf8')) }),
      computeHmacSha256Signature: (value, key) =>
        toSignedBytes(crypto.createHmac('sha256', toBuffer(key)).update(toBuffer(value)).digest()),
      computeDigest: (alg, value) => toSignedBytes(crypto.createHash('sha256').update(toBuffer(value)).digest())
    }
  };

  const context = vm.createContext(sandbox);

  // new Date()（引数なし）と Date.now() を固定時刻にする
  vm.runInContext(`
    (function() {
      const RealDate = Date;
      class FakeDate extends RealDate {
        constructor(...args) {
          if (args.length === 0) super(__state.nowMillis); else super(...args);
        }
        static now() { return __state.nowMillis; }
      }
      globalThis.Date = FakeDate;
    })();
  `, context);

  const files = fs.readdirSync(ROOT).filter((f) => f.endsWith('.js')).sort();
  files.forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  });

  return {
    context,
    spreadsheet,
    mails,
    cache,
    scriptProperties,
    files,
    setNow(value) {
      state.nowMillis = Date.parse(value + ':00+09:00');
    },
    setActiveUser(email) {
      state.activeUserEmail = email || '';
    },
    failNextBatchUpdateForSheet(name) {
      failNextBatchUpdateForSheetName = name;
    },
    sheet(name) {
      return spreadsheet.getSheetByName(name);
    },
    /** コンテキスト内で式を評価する（const で宣言された定数の参照用） */
    evaluate(code) {
      return vm.runInContext(code, context);
    }
  };
}

/** LaborRules.js と config.js だけを読み込む（純粋関数のテスト用） */
function loadPureRules() {
  const context = vm.createContext({ console });
  ['config.js', 'LaborRules.js'].forEach((file) => {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), context, { filename: file });
  });
  return context;
}

module.exports = { createGasEnvironment, loadPureRules, ROOT };
