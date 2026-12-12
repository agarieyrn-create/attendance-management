/**
 * 勤怠管理システム - 認証
 *
 * ログイン者はサーバー側で決定し、ブラウザから送られてくる社員IDは信用しない。
 *
 * 1. Google アカウント: Session.getActiveUser() のメールアドレスが従業員マスタと一致すればログイン扱い
 *    （Google Workspace で同一ドメインのユーザーがアクセスする場合に利用可能）
 * 2. 社員ID＋パスワード: 「認証情報」シートのハッシュと照合し、セッショントークンを発行する
 *    （個人の Gmail アカウントでデプロイしている場合など、メールアドレスを取得できない環境向け）
 */

const AUTH_SESSION_TTL_SECONDS_ = 6 * 60 * 60; // CacheService の上限（6時間）
const AUTH_MAX_FAILURES_ = 5;
const AUTH_LOCK_SECONDS_ = 15 * 60;
const AUTH_HASH_ITERATIONS_ = 1000;
const AUTH_MIN_PASSWORD_LENGTH_ = 8;

// ========================================
// ログイン者の解決
// ========================================

function getGoogleUserEmail_() {
  try {
    return String(Session.getActiveUser().getEmail() || '').trim().toLowerCase();
  } catch (e) {
    return '';
  }
}

/**
 * 現在のリクエストのログイン者を返す。未ログインなら null。
 * @return {{employee:Object, method:string}|null}
 */
function resolveUser_(token) {
  const email = getGoogleUserEmail_();
  if (email) {
    const byEmail = getEmployeeByEmail_(email);
    if (isActiveEmployee_(byEmail)) return { employee: byEmail, method: 'google' };
  }

  const session = readSession_(token);
  if (session) {
    const employee = getEmployeeById_(session.employeeId);
    const credential = getCredential_(session.employeeId);
    // パスワード変更・リセット後は古いセッションを無効にする
    if (isActiveEmployee_(employee) && credential && credential.updatedAt === session.version) {
      return { employee: employee, method: 'password', mustChangePassword: credential.mustChange };
    }
  }
  return null;
}

/** ログイン必須。ログイン者の従業員オブジェクトを返す */
function requireUser_(token) {
  const user = resolveUser_(token);
  if (!user) throw new AppError_('ログインしてください', 'UNAUTHENTICATED');
  if (user.method === 'password' && user.mustChangePassword) {
    throw new AppError_('新しいパスワードを設定してください', 'PASSWORD_CHANGE_REQUIRED');
  }
  return user.employee;
}

function requireRole_(employee, role) {
  if (!hasRole_(employee, role)) throw new AppError_('この操作を行う権限がありません', 'NO_PERMISSION');
}

// ========================================
// セッション
// ========================================

function isValidTokenFormat_(token) {
  return typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
}

function readSession_(token) {
  if (!isValidTokenFormat_(token)) return null;
  const raw = CacheService.getScriptCache().get('session:' + token);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

function createSession_(employeeId, version) {
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase();
  CacheService.getScriptCache().put(
    'session:' + token,
    JSON.stringify({ employeeId: employeeId, version: version }),
    AUTH_SESSION_TTL_SECONDS_
  );
  return token;
}

function destroySession_(token) {
  if (isValidTokenFormat_(token)) CacheService.getScriptCache().remove('session:' + token);
}

// ========================================
// パスワード
// ========================================

function bytesToHex_(bytes) {
  return bytes.map(function(b) { return ((b + 256) % 256).toString(16).padStart(2, '0'); }).join('');
}

function hashPassword_(password, salt) {
  const saltBytes = Utilities.newBlob(salt).getBytes();
  let digest = Utilities.computeHmacSha256Signature(Utilities.newBlob(String(password)).getBytes(), saltBytes);
  for (let i = 1; i < AUTH_HASH_ITERATIONS_; i++) {
    digest = Utilities.computeHmacSha256Signature(digest, saltBytes);
  }
  return bytesToHex_(digest);
}

/** 長さを揃えて比較する（タイミング差を小さくする） */
function constantTimeEquals_(a, b) {
  const x = String(a);
  const y = String(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/** 紛らわしい文字（0/O, 1/l/I）を除いた一時パスワード */
function generateTemporaryPassword_() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const random = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Utilities.getUuid());
  let result = '';
  for (let i = 0; i < 12; i++) {
    result += alphabet.charAt(((random[i] + 256) % 256) % alphabet.length);
  }
  return result;
}

function validateNewPassword_(password) {
  const value = String(password || '');
  if (value.length < AUTH_MIN_PASSWORD_LENGTH_) {
    throw new AppError_('パスワードは' + AUTH_MIN_PASSWORD_LENGTH_ + '文字以上にしてください', 'WEAK_PASSWORD');
  }
  if (value.length > 128) {
    throw new AppError_('パスワードが長すぎます', 'WEAK_PASSWORD');
  }
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    throw new AppError_('パスワードには英字と数字の両方を含めてください', 'WEAK_PASSWORD');
  }
}

// ========================================
// 認証情報シート
// ========================================

function getCredentialSheet_() {
  return ensureSheet_(SHEET_NAMES.CREDENTIALS, SHEET_HEADERS.CREDENTIALS);
}

function getCredential_(employeeId) {
  const map = memo_('derived:credentials', function() {
    const result = {};
    const cols = COLUMNS.CREDENTIALS;
    getSheetRecords_(SHEET_NAMES.CREDENTIALS, true).forEach(function(record) {
      const id = normalizeId_(record.row[cols.EMPLOYEE_ID]);
      if (!id || result[id]) return;
      result[id] = {
        employeeId: id,
        salt: String(record.row[cols.SALT]),
        hash: String(record.row[cols.HASH]),
        updatedAt: formatDateTime_(record.row[cols.UPDATED_AT]) + '|' + String(record.row[cols.SALT]).slice(0, 8),
        mustChange: isYes_(record.row[cols.MUST_CHANGE]),
        rowIndex: record.rowIndex
      };
    });
    return result;
  });
  return map[normalizeId_(employeeId)] || null;
}

/** パスワードを保存する（ロック内で呼ぶこと）。保存後のバージョン文字列を返す */
function saveCredential_(employeeId, password, mustChange) {
  getCredentialSheet_();
  const salt = Utilities.getUuid().replace(/-/g, '');
  const row = [
    normalizeId_(employeeId),
    salt,
    hashPassword_(password, salt),
    formatDateTime_(new Date()),
    mustChange ? 'はい' : ''
  ];
  const existing = getCredential_(employeeId);
  if (existing) {
    writeRow_(SHEET_NAMES.CREDENTIALS, existing.rowIndex, row);
  } else {
    appendRow_(SHEET_NAMES.CREDENTIALS, row);
  }
  clearMemo_('derived:credentials');
  return getCredential_(employeeId);
}

// ========================================
// ログイン・パスワード操作
// ========================================

function login_(employeeId, password) {
  const id = sanitizeText_(employeeId, 64);
  const cache = CacheService.getScriptCache();
  const failKey = 'authfail:' + id;
  const failures = parseInt(cache.get(failKey) || '0', 10);
  if (failures >= AUTH_MAX_FAILURES_) {
    throw new AppError_('ログイン失敗が続いたため一時的にロックしています。15分ほどしてから再度お試しください', 'LOCKED');
  }

  const employee = getEmployeeById_(id);
  const credential = getCredential_(id);
  const ok = !!employee && isActiveEmployee_(employee) && !!credential &&
    constantTimeEquals_(hashPassword_(password, credential.salt), credential.hash);

  if (!ok) {
    cache.put(failKey, String(failures + 1), AUTH_LOCK_SECONDS_);
    // ID の存在有無が分からないよう、同じメッセージを返す
    throw new AppError_('社員IDまたはパスワードが正しくありません', 'INVALID_CREDENTIALS');
  }

  cache.remove(failKey);
  return {
    token: createSession_(employee.id, credential.updatedAt),
    employee: employee,
    mustChangePassword: credential.mustChange
  };
}

function changePassword_(user, token, currentPassword, newPassword) {
  validateNewPassword_(newPassword);
  return withLock_(function() {
    const credential = getCredential_(user.employee.id);
    // Google アカウントで本人確認済みの場合は現在のパスワード不要
    const needsCurrent = user.method === 'password' && !!credential;
    if (needsCurrent && !constantTimeEquals_(hashPassword_(currentPassword || '', credential.salt), credential.hash)) {
      throw new AppError_('現在のパスワードが正しくありません', 'INVALID_CREDENTIALS');
    }
    const saved = saveCredential_(user.employee.id, newPassword, false);
    destroySession_(token);
    return user.method === 'password' ? createSession_(user.employee.id, saved.updatedAt) : null;
  });
}

function resetPassword_(admin, targetEmployeeId) {
  requireRole_(admin, ROLES.ADMIN);
  const target = getEmployeeById_(targetEmployeeId);
  if (!target) throw new AppError_('従業員が見つかりません', 'EMPLOYEE_NOT_FOUND');
  const temporary = generateTemporaryPassword_();
  withLock_(function() {
    saveCredential_(target.id, temporary, true);
  });
  return { employeeId: target.id, employeeName: target.name, temporaryPassword: temporary };
}

// ========================================
// 実行元の確認（エディタ実行・トリガー専用関数のガード）
// ========================================

/** スクリプトエディタからオーナーが実行しているか */
function isScriptOwner_() {
  try {
    const active = Session.getActiveUser().getEmail();
    const effective = Session.getEffectiveUser().getEmail();
    return !!active && active === effective;
  } catch (e) {
    return false;
  }
}

/** 本プロジェクトのトリガーから起動されたか */
function isTriggerInvocation_(e) {
  if (!e || typeof e !== 'object' || !e.triggerUid) return false;
  const uid = String(e.triggerUid);
  return ScriptApp.getProjectTriggers().some(function(trigger) {
    return trigger.getUniqueId() === uid;
  });
}

function assertOwner_() {
  if (!isScriptOwner_()) {
    throw new Error('この関数はスクリプトエディタからオーナーのみ実行できます');
  }
}

function assertTriggerOrOwner_(e) {
  if (!isTriggerInvocation_(e) && !isScriptOwner_()) {
    throw new Error('この関数はトリガーまたはスクリプトオーナーのみ実行できます');
  }
}
