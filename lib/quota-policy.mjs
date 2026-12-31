import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { MEMBER_ID_RE } from './aggregator.mjs';

const MAX_POLICY_MEMBERS = 64;
const BASE64URL_RE = /^[A-Za-z0-9_-]{32,256}$/;

function round(value, digits = 1) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * 归一化单条百分比上限：允许 1..100，其余（含 null/''/0）返回 null 表示不限
 * @param {unknown} raw
 * @returns {number | null}
 */
export function normalizeSharePercent(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n > 100) return 100;
  return round(n, 1);
}

/**
 * 归一化预警比例（默认 0.8，范围 0.5..0.99）
 * @param {unknown} raw
 * @returns {number}
 */
export function normalizeWarnRatio(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0.8;
  return round(Math.max(0.5, Math.min(0.99, n)), 2);
}

/**
 * 归一化并校验限额规则对象
 * @param {unknown} raw
 * @returns {{ defaultWeeklySharePercent: number | null, warnAtRatio: number, members: Record<string, { weeklySharePercent: number }> }}
 */
export function normalizeQuotaPolicyRules(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const defaultWeeklySharePercent = normalizeSharePercent(src.defaultWeeklySharePercent);
  const warnAtRatio = normalizeWarnRatio(src.warnAtRatio);
  const rawMembers = src.members && typeof src.members === 'object' && !Array.isArray(src.members)
    ? src.members
    : {};

  const members = {};
  const entries = Object.entries(rawMembers)
    .map(([id, cfg]) => [String(id || '').trim().toLowerCase(), cfg])
    .filter(([id]) => MEMBER_ID_RE.test(id))
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(0, MAX_POLICY_MEMBERS);

  for (const [id, cfg] of entries) {
    const rawPct = cfg && typeof cfg === 'object' ? cfg.weeklySharePercent : cfg;
    const pct = normalizeSharePercent(rawPct);
    if (pct !== null) {
      members[id] = { weeklySharePercent: pct };
    }
  }

  return {
    defaultWeeklySharePercent,
    warnAtRatio,
    members
  };
}

/**
 * 生成用于签名的规范化 JSON 字符串（字段顺序固定，确保跨节点验签一致）
 * @param {{ version: number, updatedAtMs: number, adminPublicKey: string, rules: object }} payload
 * @returns {string}
 */
export function canonicalizeQuotaPolicyPayload(payload) {
  const rules = normalizeQuotaPolicyRules(payload?.rules);
  const sortedMembers = {};
  for (const key of Object.keys(rules.members).sort()) {
    sortedMembers[key] = { weeklySharePercent: rules.members[key].weeklySharePercent };
  }
  const obj = {
    version: Math.floor(Number(payload?.version) || 0),
    updatedAtMs: Math.floor(Number(payload?.updatedAtMs) || 0),
    adminPublicKey: String(payload?.adminPublicKey || '').trim(),
    rules: {
      defaultWeeklySharePercent: rules.defaultWeeklySharePercent,
      warnAtRatio: rules.warnAtRatio,
      members: sortedMembers
    }
  };
  if (payload?.revoked === true) {
    obj.revoked = true;
  }
  return JSON.stringify(obj);
}

/**
 * 计算 Ed25519 公钥短指纹（便于成员肉眼核对管理员身份）
 * @param {string} publicKeyB64Url
 * @returns {string}
 */
export function fingerprintAdminPublicKey(publicKeyB64Url) {
  const clean = typeof publicKeyB64Url === 'string' ? publicKeyB64Url.trim() : '';
  if (!clean) return '';
  const digest = createHash('sha256').update(clean, 'utf8').digest('hex');
  return `ed25519:${digest.slice(0, 4)}…${digest.slice(-4)}`;
}

/**
 * 生成 Ed25519 管理员密钥对（DER -> base64url 编码，便于存入 config.json）
 * @returns {{ publicKey: string, privateKey: string, fingerprint: string }}
 */
export function generateAdminKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pubB64 = publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  const privB64 = privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url');
  return {
    publicKey: pubB64,
    privateKey: privB64,
    fingerprint: fingerprintAdminPublicKey(pubB64)
  };
}

/**
 * 从管理员私钥推导对应的 Ed25519 公钥（同时校验私钥格式合法）
 * @param {string} privateKeyB64Url
 * @returns {string}
 */
export function deriveAdminPublicKey(privateKeyB64Url) {
  const clean = typeof privateKeyB64Url === 'string' ? privateKeyB64Url.trim() : '';
  if (!BASE64URL_RE.test(clean)) return '';
  try {
    const privObj = createPrivateKey({
      key: Buffer.from(clean, 'base64url'),
      format: 'der',
      type: 'pkcs8'
    });
    if (privObj.asymmetricKeyType !== 'ed25519') return '';
    return createPublicKey(privObj).export({ type: 'spki', format: 'der' }).toString('base64url');
  } catch {
    return '';
  }
}

/**
 * 校验管理员公钥字符串是否合法
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeAdminPublicKey(raw) {
  const clean = typeof raw === 'string' ? raw.trim() : '';
  if (!BASE64URL_RE.test(clean)) return '';
  try {
    const pubObj = createPublicKey({
      key: Buffer.from(clean, 'base64url'),
      format: 'der',
      type: 'spki'
    });
    return pubObj.asymmetricKeyType === 'ed25519' ? clean : '';
  } catch {
    return '';
  }
}

/**
 * 使用管理员私钥对限额策略进行 Ed25519 签名
 * @param {object} params
 * @param {string} params.privateKey
 * @param {number} params.version
 * @param {number} [params.updatedAtMs]
 * @param {object} params.rules
 * @returns {object}
 */
export function signQuotaPolicy({ privateKey, version, updatedAtMs = Date.now(), rules = {}, revoked = false } = {}) {
  const privClean = typeof privateKey === 'string' ? privateKey.trim() : '';
  const adminPublicKey = deriveAdminPublicKey(privClean);
  if (!adminPublicKey) {
    throw new Error('管理员私钥无效，无法签发限额策略');
  }
  const safeVersion = Math.floor(Number(version));
  if (!Number.isInteger(safeVersion) || safeVersion < 1) {
    throw new Error('限额策略版本号无效');
  }
  const safeUpdatedAtMs = Number.isFinite(Number(updatedAtMs)) && Number(updatedAtMs) > 0
    ? Math.floor(Number(updatedAtMs))
    : Date.now();
  const cleanRules = revoked === true
    ? { defaultWeeklySharePercent: null, warnAtRatio: 0.8, members: {} }
    : normalizeQuotaPolicyRules(rules);

  const unsigned = {
    version: safeVersion,
    updatedAtMs: safeUpdatedAtMs,
    adminPublicKey,
    rules: cleanRules,
    ...(revoked === true ? { revoked: true } : {})
  };
  const canonical = canonicalizeQuotaPolicyPayload(unsigned);
  const privObj = createPrivateKey({
    key: Buffer.from(privClean, 'base64url'),
    format: 'der',
    type: 'pkcs8'
  });
  const signature = sign(null, Buffer.from(canonical, 'utf8'), privObj).toString('base64url');
  return { ...unsigned, signature };
}

/**
 * 校验并验证限额策略的格式、Ed25519 签名、信任公钥及版本防回滚
 * @param {unknown} rawPolicy
 * @param {object} [options]
 * @param {string} [options.trustedAdminPublicKey='']
 * @param {number} [options.currentVersion=0]
 * @returns {{ ok: true, policy: object } | { ok: false, reason: string }}
 */
export function verifyQuotaPolicy(rawPolicy, { trustedAdminPublicKey = '', currentVersion = 0 } = {}) {
  if (!rawPolicy || typeof rawPolicy !== 'object' || Array.isArray(rawPolicy)) {
    return { ok: false, reason: 'invalid-shape' };
  }
  const version = Math.floor(Number(rawPolicy.version));
  const updatedAtMs = Math.floor(Number(rawPolicy.updatedAtMs));
  const adminPublicKey = normalizeAdminPublicKey(rawPolicy.adminPublicKey);
  const signature = typeof rawPolicy.signature === 'string' ? rawPolicy.signature.trim() : '';

  if (!Number.isInteger(version) || version < 1) {
    return { ok: false, reason: 'invalid-version' };
  }
  if (!Number.isFinite(updatedAtMs) || updatedAtMs < Date.UTC(2020, 0, 1)) {
    return { ok: false, reason: 'invalid-timestamp' };
  }
  if (!adminPublicKey) {
    return { ok: false, reason: 'invalid-public-key' };
  }
  if (!BASE64URL_RE.test(signature)) {
    return { ok: false, reason: 'invalid-signature-format' };
  }

  const trusted = normalizeAdminPublicKey(trustedAdminPublicKey);
  if (trusted && adminPublicKey !== trusted) {
    return { ok: false, reason: 'untrusted-admin' };
  }
  if (Number.isFinite(currentVersion) && version < currentVersion) {
    return { ok: false, reason: 'stale-version' };
  }

  const revoked = rawPolicy.revoked === true;
  const cleanRules = revoked
    ? { defaultWeeklySharePercent: null, warnAtRatio: 0.8, members: {} }
    : normalizeQuotaPolicyRules(rawPolicy.rules);
  const canonical = canonicalizeQuotaPolicyPayload({
    version,
    updatedAtMs,
    adminPublicKey,
    rules: cleanRules,
    ...(revoked ? { revoked: true } : {})
  });

  try {
    const pubObj = createPublicKey({
      key: Buffer.from(adminPublicKey, 'base64url'),
      format: 'der',
      type: 'spki'
    });
    const valid = verify(null, Buffer.from(canonical, 'utf8'), pubObj, Buffer.from(signature, 'base64url'));
    if (!valid) return { ok: false, reason: 'signature-mismatch' };
  } catch {
    return { ok: false, reason: 'verify-error' };
  }

  return {
    ok: true,
    policy: {
      version,
      updatedAtMs,
      adminPublicKey,
      signature,
      rules: cleanRules,
      ...(revoked ? { revoked: true } : {})
    }
  };
}

/**
 * 解析某位成员的周额度百分比上限（成员单独覆盖 > 全局默认）
 * @param {object | null | undefined} policy
 * @param {string} memberId
 * @returns {number | null}
 */
export function resolveMemberWeeklyLimit(policy, memberId) {
  if (policy?.revoked === true) return null;
  const rules = policy?.rules;
  if (!rules || typeof rules !== 'object') return null;
  const id = typeof memberId === 'string' ? memberId.trim().toLowerCase() : '';
  const override = id && rules.members && rules.members[id]
    ? normalizeSharePercent(rules.members[id].weeklySharePercent)
    : null;
  if (override !== null) return override;
  return normalizeSharePercent(rules.defaultWeeklySharePercent);
}

/**
 * 根据成员当前占整周额度百分比与管理员限额策略，计算温和提醒状态
 * @param {object | null | undefined} policy
 * @param {string} memberId
 * @param {number} shareOfTotalPercent
 * @returns {{ limitPercent: number | null, warnAtPercent: number | null, usedPercent: number, state: 'none' | 'ok' | 'warn' | 'over' }}
 */
export function evaluateMemberQuotaStatus(policy, memberId, shareOfTotalPercent) {
  const usedPercent = Number.isFinite(shareOfTotalPercent) && shareOfTotalPercent > 0
    ? round(shareOfTotalPercent, 1)
    : 0;
  const limitPercent = resolveMemberWeeklyLimit(policy, memberId);
  if (limitPercent === null || limitPercent <= 0) {
    return { limitPercent: null, warnAtPercent: null, usedPercent, state: 'none' };
  }
  const warnRatio = normalizeWarnRatio(policy?.rules?.warnAtRatio);
  const warnAtPercent = round(limitPercent * warnRatio, 1);
  if (usedPercent >= limitPercent) {
    return { limitPercent, warnAtPercent, usedPercent, state: 'over' };
  }
  if (usedPercent >= warnAtPercent) {
    return { limitPercent, warnAtPercent, usedPercent, state: 'warn' };
  }
  return { limitPercent, warnAtPercent, usedPercent, state: 'ok' };
}
