/*
 * 勤怠管理システム ブラウザ版デモ用の Apps Script 互換レイヤー。
 * 本番は Google スプレッドシートに保存するが、デモではこのブラウザの localStorage にだけ保存する。
 * サーバー側のコード（*.js）は書き換えずにそのまま動かす。
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'kintai-demo.v1';
  var TOKYO_OFFSET_MS = 9 * 60 * 60 * 1000;

  // ---------- SHA-256 / HMAC（Utilities.computeHmacSha256Signature 用。同期処理が必要なため自前実装） ----------
  var K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function sha256(bytes) {
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var len = bytes.length;
    var total = ((len + 9 + 63) >> 6) << 6;
    var msg = new Uint8Array(total);
    msg.set(bytes);
    msg[len] = 0x80;
    var bitLen = len * 8;
    msg[total - 4] = (bitLen >>> 24) & 0xff;
    msg[total - 3] = (bitLen >>> 16) & 0xff;
    msg[total - 2] = (bitLen >>> 8) & 0xff;
    msg[total - 1] = bitLen & 0xff;
    var w = new Array(64);
    for (var off = 0; off < total; off += 64) {
      for (var i = 0; i < 16; i++) {
        w[i] = (msg[off + i * 4] << 24) | (msg[off + i * 4 + 1] << 16) | (msg[off + i * 4 + 2] << 8) | msg[off + i * 4 + 3];
      }
      for (i = 16; i < 64; i++) {
        var a0 = w[i - 15], a1 = w[i - 2];
        var s0 = ((a0 >>> 7) | (a0 << 25)) ^ ((a0 >>> 18) | (a0 << 14)) ^ (a0 >>> 3);
        var s1 = ((a1 >>> 17) | (a1 << 15)) ^ ((a1 >>> 19) | (a1 << 13)) ^ (a1 >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (i = 0; i < 64; i++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (hh + S1 + ch + K[i] + w[i]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
      h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
    }
    var out = new Uint8Array(32);
    for (i = 0; i < 8; i++) {
      out[i * 4] = (h[i] >>> 24) & 0xff; out[i * 4 + 1] = (h[i] >>> 16) & 0xff;
      out[i * 4 + 2] = (h[i] >>> 8) & 0xff; out[i * 4 + 3] = h[i] & 0xff;
    }
    return out;
  }

  function hmacSha256(key, data) {
    if (key.length > 64) key = sha256(key);
    var k = new Uint8Array(64);
    k.set(key);
    var inner = new Uint8Array(64 + data.length);
    var outer = new Uint8Array(64 + 32);
    for (var i = 0; i < 64; i++) {
      inner[i] = k[i] ^ 0x36;
      outer[i] = k[i] ^ 0x5c;
    }
    inner.set(data, 64);
    outer.set(sha256(inner), 64);
    return sha256(outer);
  }

  function toBytes(value) {
    if (typeof value === 'string') return new TextEncoder().encode(value);
    var out = new Uint8Array(value.length);
    for (var i = 0; i < value.length; i++) out[i] = (value[i] + 256) % 256;
    return out;
  }

  function toSigned(bytes) {
    var out = [];
    for (var i = 0; i < bytes.length; i++) out.push(bytes[i] > 127 ? bytes[i] - 256 : bytes[i]);
    return out;
  }

  function uuid() {
    if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID();
    var b = new Uint8Array(16);
    global.crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var hex = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20);
  }

  // ---------- 保存 ----------
  var state = null;

  function load() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (raw) state = JSON.parse(raw);
    } catch (e) {
      state = null;
    }
    if (!state || !state.sheets) state = null;
    return state;
  }

  function save() {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      // 保存できなくても画面は動かす（プライベートブラウズなど）
    }
  }

  function freshState() {
    state = { sheets: {}, order: [], nextSheetId: 1, cache: {}, properties: { SPREADSHEET_ID: 'demo' } };
    return state;
  }

  // ---------- SpreadsheetApp ----------
  function FakeRange(sheet, row, col, numRows, numCols) {
    this.sheet = sheet;
    this.row = row;
    this.col = col;
    this.numRows = numRows || 1;
    this.numCols = numCols || 1;
  }
  FakeRange.prototype.getValues = function () {
    var data = this.sheet._data();
    var out = [];
    for (var r = 0; r < this.numRows; r++) {
      var src = data[this.row - 1 + r] || [];
      var line = [];
      for (var c = 0; c < this.numCols; c++) {
        var v = src[this.col - 1 + c];
        line.push(v === undefined || v === null ? '' : v);
      }
      out.push(line);
    }
    return out;
  };
  FakeRange.prototype.getValue = function () {
    return this.getValues()[0][0];
  };
  FakeRange.prototype.setValues = function (values) {
    var data = this.sheet._data();
    for (var r = 0; r < values.length; r++) {
      var index = this.row - 1 + r;
      while (data.length <= index) data.push([]);
      for (var c = 0; c < values[r].length; c++) {
        data[index][this.col - 1 + c] = convert(values[r][c]);
      }
    }
    return this;
  };
  FakeRange.prototype.setValue = function (value) {
    return this.setValues([[value]]);
  };
  ['setFontWeight', 'setBackground', 'setNumberFormat', 'setHorizontalAlignment'].forEach(function (name) {
    FakeRange.prototype[name] = function () { return this; };
  });

  /** スプレッドシートの「'」付き入力（文字列固定）を再現 */
  function convert(value) {
    if (typeof value === 'string' && value.charAt(0) === "'") return value.slice(1);
    if (value instanceof Date) return Utilities.formatDate(value, 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss');
    return value;
  }

  function FakeSheet(name) {
    this.name = name;
  }
  FakeSheet.prototype._data = function () {
    return state.sheets[this.name].data;
  };
  FakeSheet.prototype.getDataRange = function () {
    var data = this._data();
    var width = data.reduce(function (max, row) { return Math.max(max, row.length); }, 0);
    return new FakeRange(this, 1, 1, data.length, width);
  };
  FakeSheet.prototype.getRange = function (row, col, numRows, numCols) {
    return new FakeRange(this, row, col, numRows, numCols);
  };
  FakeSheet.prototype.appendRow = function (row) {
    this._data().push(row.map(convert));
    return this;
  };
  FakeSheet.prototype.getLastRow = function () { return this._data().length; };
  FakeSheet.prototype.getLastColumn = function () {
    return this._data().reduce(function (max, row) { return Math.max(max, row.length); }, 0);
  };
  FakeSheet.prototype.getName = function () { return this.name; };
  FakeSheet.prototype.getSheetId = function () { return state.sheets[this.name].id; };
  ['setFrozenRows', 'setColumnWidth', 'autoResizeColumns', 'hideSheet'].forEach(function (name) {
    FakeSheet.prototype[name] = function () { return this; };
  });

  var spreadsheet = {
    getSheetByName: function (name) {
      return state.sheets[name] ? new FakeSheet(name) : null;
    },
    insertSheet: function (name) {
      if (!state.sheets[name]) {
        state.sheets[name] = { id: state.nextSheetId++, data: [] };
        state.order.push(name);
      }
      return new FakeSheet(name);
    },
    getSheetById: function (id) {
      for (var name in state.sheets) {
        if (state.sheets[name].id === id) return new FakeSheet(name);
      }
      return null;
    },
    getId: function () { return 'demo'; },
    getName: function () { return 'デモ用データ'; },
    getSpreadsheetTimeZone: function () { return 'Asia/Tokyo'; }
  };

  function cellValue(cell) {
    var v = cell && cell.userEnteredValue;
    if (!v) return '';
    if (Object.prototype.hasOwnProperty.call(v, 'stringValue')) return v.stringValue;
    if (Object.prototype.hasOwnProperty.call(v, 'numberValue')) return v.numberValue;
    if (Object.prototype.hasOwnProperty.call(v, 'boolValue')) return v.boolValue;
    return '';
  }

  /** Sheets 拡張サービスの batchUpdate（すべての要求をまとめて反映、失敗時は何も書かない） */
  function batchUpdate(body) {
    var staged = {};
    function stage(sheetId) {
      var sheet = spreadsheet.getSheetById(sheetId);
      if (!sheet) throw new Error('シートが見つかりません: ' + sheetId);
      if (!staged[sheet.name]) staged[sheet.name] = sheet._data().map(function (row) { return row.slice(); });
      return staged[sheet.name];
    }
    (body.requests || []).forEach(function (request) {
      if (request.appendCells) {
        var target = stage(request.appendCells.sheetId);
        (request.appendCells.rows || []).forEach(function (rowData) {
          target.push((rowData.values || []).map(cellValue));
        });
      } else if (request.updateCells) {
        var spec = request.updateCells;
        var data = stage(spec.start.sheetId);
        (spec.rows || []).forEach(function (rowData, rowOffset) {
          var r = spec.start.rowIndex + rowOffset;
          while (data.length <= r) data.push([]);
          (rowData.values || []).forEach(function (cell, colOffset) {
            var c = spec.start.columnIndex + colOffset;
            while (data[r].length <= c) data[r].push('');
            data[r][c] = cellValue(cell);
          });
        });
      } else {
        throw new Error('デモでは対応していない更新です');
      }
    });
    Object.keys(staged).forEach(function (name) { state.sheets[name].data = staged[name]; });
    return { replies: (body.requests || []).map(function () { return {}; }) };
  }

  // ---------- Utilities ----------
  var Utilities = {
    DigestAlgorithm: { SHA_256: 'SHA_256' },
    formatDate: function (date, tz, format) {
      var d = new Date(new Date(date).getTime() + TOKYO_OFFSET_MS);
      function pad(n) { return String(n).padStart(2, '0'); }
      return format
        .replace('yyyy', d.getUTCFullYear())
        .replace('MM', pad(d.getUTCMonth() + 1))
        .replace('dd', pad(d.getUTCDate()))
        .replace('HH', pad(d.getUTCHours()))
        .replace('mm', pad(d.getUTCMinutes()))
        .replace('ss', pad(d.getUTCSeconds()));
    },
    getUuid: uuid,
    newBlob: function (str) {
      return { getBytes: function () { return toSigned(toBytes(String(str))); } };
    },
    computeHmacSha256Signature: function (value, key) {
      return toSigned(hmacSha256(toBytes(key), toBytes(value)));
    },
    computeDigest: function (alg, value) {
      return toSigned(sha256(toBytes(value)));
    },
    sleep: function () {}
  };

  var noop = function () {};
  var gas = {
    SpreadsheetApp: {
      openById: function () { return spreadsheet; },
      getActiveSpreadsheet: function () { return spreadsheet; },
      flush: noop
    },
    Sheets: { Spreadsheets: { batchUpdate: batchUpdate } },
    PropertiesService: {
      getScriptProperties: function () {
        return {
          getProperty: function (key) {
            return Object.prototype.hasOwnProperty.call(state.properties, key) ? state.properties[key] : null;
          },
          setProperty: function (key, value) { state.properties[key] = String(value); },
          deleteProperty: function (key) { delete state.properties[key]; }
        };
      }
    },
    CacheService: {
      getScriptCache: function () {
        return {
          get: function (key) {
            var item = state.cache[key];
            if (!item) return null;
            if (item.expires && item.expires < Date.now()) {
              delete state.cache[key];
              return null;
            }
            return item.value;
          },
          put: function (key, value, seconds) {
            state.cache[key] = { value: String(value), expires: Date.now() + (seconds || 600) * 1000 };
          },
          remove: function (key) { delete state.cache[key]; }
        };
      }
    },
    LockService: {
      getScriptLock: function () {
        return { tryLock: function () { return true; }, waitLock: noop, releaseLock: noop, hasLock: function () { return true; } };
      }
    },
    // デモでは Google アカウント連携を使わず、社員ID＋パスワードでログインする
    Session: {
      getActiveUser: function () { return { getEmail: function () { return ''; } }; },
      getEffectiveUser: function () { return { getEmail: function () { return 'demo-owner@example.com'; } }; }
    },
    // デモではメールを送らない
    MailApp: { sendEmail: noop, getRemainingDailyQuota: function () { return 0; } },
    ScriptApp: { getProjectTriggers: function () { return []; } },
    Logger: { log: noop },
    Utilities: Utilities,
    DocumentApp: { Heading: {} },
    HtmlService: {},
    ContentService: {},
    DriveApp: {},
    load: load,
    save: save,
    freshState: freshState,
    reset: function () {
      try { global.localStorage.removeItem(STORAGE_KEY); } catch (e) { /* noop */ }
      state = null;
    }
  };

  global.__GAS = gas;
})(window);
