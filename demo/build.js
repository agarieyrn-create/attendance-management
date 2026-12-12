'use strict';

/**
 * ブラウザだけで動く公開デモ（架空データ）を作る。
 *   node demo/build.js <出力先フォルダ>
 * 本番と同じサーバーコード（リポジトリ直下の *.js）と画面（index.html / css.html / javascript.html）を
 * そのまま使い、Apps Script のサービスだけを demo/gas-shim.js（localStorage 保存）に置き換える。
 */
const fs = require('node:fs');
const path = require('node:path');
const { createGasEnvironment, ROOT } = require('../tests/helpers/gas-env');

const COMPANY = '株式会社ひなた商事';
const outDir = path.resolve(process.argv[2] || path.join(ROOT, 'demo', 'dist'));
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const readDemo = (name) => fs.readFileSync(path.join(ROOT, 'demo', name), 'utf8');

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- 規程・マニュアル（DocumentService の build*_ をそのまま使って HTML にする) ----------
function buildDocuments() {
  const env = createGasEnvironment({ sheets: {}, now: '2026-04-01T09:00' });
  env.context.DocumentApp = { Heading: { HEADING1: 'h2', HEADING2: 'h3', HEADING3: 'h4' } };
  const docs = [
    ['work-rules', '就業規則', 'buildWorkRules_'],
    ['leave-rules', '休暇規程', 'buildLeaveRules_'],
    ['attendance-manual', '勤怠管理マニュアル', 'buildAttendanceManual_'],
    ['agreement-36', '36協定について', 'buildAgreement36_'],
    ['telework-rules', 'テレワーク規程', 'buildTeleworkRules_'],
    ['faq', 'よくある質問', 'buildFAQ_']
  ];
  return docs.map(([id, title, fn]) => {
    const blocks = [];
    const body = {
      appendParagraph(text) {
        const block = { text: String(text), tag: 'p' };
        blocks.push(block);
        const para = {
          setHeading(h) { block.tag = h; return para; },
          setBold() { block.tag = block.tag === 'p' ? 'h4' : block.tag; return para; },
          setFontSize() { return para; },
          setAlignment() { return para; }
        };
        return para;
      },
      getNumChildren: () => blocks.length,
      getChild: () => ({ asParagraph: () => null })
    };
    env.context[fn](body);
    const html = blocks
      .filter((b) => b.text.trim() !== '')
      .map((b) => {
        if (b.text.trim() === '---') return '<hr>';
        const text = escapeHtml(b.text.replace(/株式会社XXX/g, COMPANY)).replace(/\n/g, '<br>');
        return `<${b.tag}>${text}</${b.tag}>`;
      })
      .join('\n');
    return { id, title, html };
  });
}

// ---------- サーバーコード ----------
function buildServer(documents) {
  const files = fs.readdirSync(ROOT).filter((f) => f.endsWith('.js')).sort();
  const globals = ['SpreadsheetApp', 'Sheets', 'PropertiesService', 'CacheService', 'LockService', 'Session',
    'MailApp', 'ScriptApp', 'Logger', 'Utilities', 'DocumentApp', 'HtmlService', 'ContentService', 'DriveApp'];
  const source = files.map((f) => `// ---- ${f} ----\n${read(f)}`).join('\n\n');
  const apiNames = Array.from(source.matchAll(/^function (api[A-Za-z0-9]+)\(/gm)).map((m) => m[1]);
  return [
    '/* 自動生成ファイル（demo/build.js）。本番の Apps Script と同じサーバーコードです。 */',
    '(function (__gas) {',
    globals.map((g) => `var ${g} = __gas.${g};`).join('\n'),
    source,
    readDemo('seed.js'),
    'window.__SERVER = {',
    '  api: {' + apiNames.map((n) => ` ${n}: ${n}`).join(',') + ' },',
    '  clearMemo: clearMemo_,',
    '  accounts: DEMO_ACCOUNTS_,',
    `  seed: function () { seedDemo_(${JSON.stringify(documents)}); }`,
    '};',
    '})(window.__GAS);',
    ''
  ].join('\n');
}

// ---------- 画面 ----------
function buildIndex(v) {
  let html = read('index.html');
  const css = read('css.html');
  const js = read('javascript.html');
  html = html.replace("<?!= include_('css'); ?>", () => css + '\n  <link rel="stylesheet" href="demo.css?v=' + v['demo.css'] + '">');
  html = html.replace("<?!= include_('javascript'); ?>", () => [
    '<script src="gas-shim.js?v=' + v['gas-shim.js'] + '"></script>',
    '  <script src="server.js?v=' + v['server.js'] + '"></script>',
    '  <script src="demo.js?v=' + v['demo.js'] + '"></script>',
    '  ' + js
  ].join('\n'));
  html = html.replace('<title>勤怠管理システム</title>', [
    '<title>勤怠管理システム（デモ）｜架空の会社のサンプル</title>',
    '  <meta name="robots" content="noindex,nofollow">',
    '  <link rel="icon" href="data:,">',
    '  <meta name="description" content="Google Apps Script で作った勤怠管理システムのデモです。架空のデータで、打刻・勤怠修正・休暇申請と承認・36協定のチェックを試せます。">'
  ].join('\n'));
  if (html.includes('<?')) throw new Error('テンプレートの置き換え漏れがあります');
  return html;
}

fs.mkdirSync(outDir, { recursive: true });
const documents = buildDocuments();
fs.writeFileSync(path.join(outDir, 'server.js'), buildServer(documents));
['gas-shim.js', 'demo.js', 'demo.css'].forEach((f) => fs.copyFileSync(path.join(ROOT, 'demo', f), path.join(outDir, f)));
// 更新したときに古いファイルがブラウザに残らないよう、中身から作った版番号を付ける
const versions = {};
['gas-shim.js', 'server.js', 'demo.js', 'demo.css'].forEach((f) => {
  versions[f] = require('crypto').createHash('sha256').update(fs.readFileSync(path.join(outDir, f))).digest('hex').slice(0, 10);
});
fs.writeFileSync(path.join(outDir, 'index.html'), buildIndex(versions));
console.log('built demo to ' + outDir);
