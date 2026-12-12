/*
 * デモ用の起動処理。
 * - 初回はこのブラウザに架空データを作る
 * - google.script.run をブラウザ内のサーバーコード呼び出しに置き換える
 * - デモの説明バーと、ワンクリックでログインできるボタンを出す
 */
(function () {
  'use strict';

  var gas = window.__GAS;
  var server = window.__SERVER;

  function ensureData() {
    if (gas.load()) return;
    gas.freshState();
    server.clearMemo('');
    server.seed();
    gas.save();
  }
  ensureData();

  function runner(onSuccess, onFailure) {
    return new Proxy({}, {
      get: function (_, name) {
        if (name === 'withSuccessHandler') return function (fn) { return runner(fn, onFailure); };
        if (name === 'withFailureHandler') return function (fn) { return runner(onSuccess, fn); };
        if (name === 'withUserObject') return function () { return runner(onSuccess, onFailure); };
        return function () {
          // 本番と同じく引数と戻り値は JSON で受け渡す（非同期）
          var args = JSON.parse(JSON.stringify(Array.prototype.slice.call(arguments)));
          setTimeout(function () {
            var result;
            try {
              var fn = server.api[name];
              if (typeof fn !== 'function') throw new Error('Script function not found: ' + name);
              ensureData();
              server.clearMemo('');
              result = fn.apply(null, args);
              result = result === undefined ? undefined : JSON.parse(JSON.stringify(result));
              gas.save();
            } catch (err) {
              if (onFailure) onFailure(err);
              return;
            }
            if (onSuccess) onSuccess(result);
          }, 120);
        };
      }
    });
  }

  window.google = { script: { run: runner(null, null) } };

  // ---------- 説明バーとクイックログイン ----------
  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function resetDemo() {
    if (!window.confirm('デモのデータを最初の状態に戻します。よろしいですか？')) return;
    try { window.localStorage.removeItem('attendance.sessionToken'); } catch (e) { /* noop */ }
    try { window.sessionStorage.removeItem('attendance.sessionToken'); } catch (e) { /* noop */ }
    gas.reset();
    window.location.reload();
  }

  function addBanner() {
    var bar = el('div', 'demo-bar');
    bar.setAttribute('role', 'note');
    var text = el('p', 'demo-bar-text');
    text.appendChild(el('strong', null, 'デモ版'));
    text.appendChild(document.createTextNode('　架空の会社「株式会社ひなた商事」のデータです。操作した内容はこのブラウザの中だけに保存されます。'));
    var reset = el('button', 'demo-bar-reset', '最初の状態に戻す');
    reset.type = 'button';
    reset.addEventListener('click', resetDemo);
    bar.appendChild(text);
    bar.appendChild(reset);
    document.body.insertBefore(bar, document.body.firstChild);
    document.body.classList.add('has-demo-bar');
    // スマホでは説明が2行になるので、高さに合わせてヘッダーとメニューをずらす
    function syncHeight() {
      document.documentElement.style.setProperty('--demo-bar-h', bar.offsetHeight + 'px');
    }
    syncHeight();
    window.addEventListener('resize', syncHeight);
  }

  function addQuickLogin() {
    var form = document.getElementById('login-form');
    var hint = document.querySelector('.login-hint');
    if (!form) return;
    if (hint) hint.textContent = 'デモ用のアカウントを選ぶと、そのままログインできます。';

    var box = el('div', 'demo-accounts');
    box.appendChild(el('p', 'demo-accounts-title', 'デモ用アカウントでログイン'));
    var names = { EMP001: '山本 美咲', EMP002: '中村 健太', EMP003: '佐藤 結衣' };
    var notes = {
      EMP001: '全員の勤怠・36協定アラート・パスワード再発行',
      EMP002: '部下の休暇申請を承認・却下',
      EMP003: '打刻・勤怠の修正・休暇申請'
    };
    server.accounts.forEach(function (a) {
      var btn = el('button', 'demo-account');
      btn.type = 'button';
      btn.appendChild(el('span', 'demo-account-role', a.label));
      btn.appendChild(el('span', 'demo-account-name', names[a.id] + '（' + a.id + '）'));
      btn.appendChild(el('span', 'demo-account-note', notes[a.id]));
      btn.addEventListener('click', function () {
        document.getElementById('login-employee-id').value = a.id;
        document.getElementById('login-password').value = a.password;
        if (form.requestSubmit) form.requestSubmit();
        else form.dispatchEvent(new Event('submit', { cancelable: true }));
        // 送信時に読み取り済みなので、入力欄には残さない
        document.getElementById('login-password').value = '';
      });
      box.appendChild(btn);
    });
    // 手入力用のパスワードは、開いたときだけ見せる
    var pw = el('details', 'demo-accounts-pw');
    pw.appendChild(el('summary', '', 'パスワードを手入力する場合'));
    pw.appendChild(el('p', '', server.accounts.map(function (a) { return a.id + ' / ' + a.password; }).join('、')));
    box.appendChild(pw);
    form.parentNode.insertBefore(box, form);
  }

  document.addEventListener('DOMContentLoaded', function () {
    addBanner();
    addQuickLogin();
  });
})();
