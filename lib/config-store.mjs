import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { HEX_COLOR_RE, MEMBER_ID_RE } from './aggregator.mjs';
import { normalizeAccountEmail } from './account-filter.mjs';
import { deriveAdminPublicKey, fingerprintAdminPublicKey, normalizeAdminPublicKey } from './quota-policy.mjs';
import {
  DEFAULT_DISCOVERY_PORT,
  DEFAULT_PEER_PORT,
  LEGACY_WEAK_TOKEN,
  MIN_CUSTOM_TOKEN_LEN,
  isWeakDefaultToken,
  parseManualPeers
} from './lan-p2p.mjs';
import { getPluginDataDir } from './paths.mjs';

export { LEGACY_WEAK_TOKEN, MIN_CUSTOM_TOKEN_LEN, isWeakDefaultToken };

/**
 * 生成高熵随机家庭口令（格式：fu-xxxx-xxxx-xxxx，避免使用旧版公开默认口令 token）
 * @returns {string}
 */
export function generateRandomFamilyToken() {
  const hex = randomBytes(6).toString('hex');
  return `fu-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

export const MEMBER_COLOR_PALETTE = Object.freeze([
  '#ec4899',
  '#8b5cf6',
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#06b6d4',
  '#f97316'
]);

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/gu;

function sanitizeMemberName(raw) {
  const clean = String(raw || '').replace(CONTROL_CHARS_RE, '').trim().slice(0, 32);
  return clean || '匿名成员';
}

/**
 * 生成匿名成员默认代号（绝不读取操作系统用户名或计算机名）
 * @param {string} [memberId='']
 * @returns {string}
 */
export function generateAnonymousName(memberId = '') {
  const matched = String(memberId || '').match(/^member-([0-9a-f]{4})/i);
  const suffix = matched ? matched[1].toLowerCase() : randomBytes(2).toString('hex');
  return `匿名-${suffix}`;
}

// 仅用于一次性迁移 v1.0.5 之前默认写入的操作系统用户名/计算机名
function isLegacySystemIdentity(name) {
  const candidate = String(name || '').trim().toLowerCase();
  if (!candidate) return false;
  try {
    const info = userInfo();
    if (info?.username && candidate === info.username.trim().toLowerCase()) return true;
  } catch { /* ignore */ }
  try {
    const host = hostname();
    if (host && candidate === host.trim().toLowerCase()) return true;
  } catch { /* ignore */ }
  return false;
}

function generateMemberId() {
  return `member-${randomBytes(4).toString('hex')}`;
}

function pickDefaultColor() {
  return MEMBER_COLOR_PALETTE[randomBytes(1)[0] % MEMBER_COLOR_PALETTE.length];
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

function maskToken(token) {
  if (!token || typeof token !== 'string') return '';
  if (token.length <= 4) return '••••';
  return `••••${token.slice(-4)}`;
}

/**
 * 创建插件私有配置存储，持久化在 plugin_data/agy-powertools-mods-family-usage/config.json
 * @param {object} [options]
 * @param {string} [options.dataDir]
 * @param {string} [options.home]
 */
export function createConfigStore({ dataDir, home } = {}) {
  const resolvedDir = dataDir || getPluginDataDir({ home });
  const configPath = join(resolvedDir, 'config.json');

  const createDefaults = () => {
    const memberId = generateMemberId();
    return {
      memberId,
      memberName: generateAnonymousName(memberId),
      nameCustomized: false,
      memberColor: pickDefaultColor(),
      syncMode: 'lan',
      hubUrl: '',
      familyToken: '',
      allowLanBundleUpdate: false,
      lanPeerPort: DEFAULT_PEER_PORT,
      lanDiscoveryPort: DEFAULT_DISCOVERY_PORT,
      manualPeers: [],
      autoSync: true,
      syncIntervalMinutes: 5,
      syncLookbackDays: 30,
      trackedAccount: '',
      accountSelection: 'unset',
      shareAccountLabel: false,
      dataEpoch: 0,
      adminPrivateKey: '',
      trustedAdminPublicKey: '',
      dismissedQuotaWarnKey: '',
      lastSyncAtMs: null,
      lastSyncStatus: 'idle',
      lastSyncError: '',
      lastSyncBuckets: 0
    };
  };

  const normalize = (raw, fallback) => {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const memberId = typeof src.memberId === 'string' && MEMBER_ID_RE.test(src.memberId.trim().toLowerCase())
      ? src.memberId.trim().toLowerCase()
      : fallback.memberId;
    const memberName = typeof src.memberName === 'string' && src.memberName.trim()
      ? sanitizeMemberName(src.memberName)
      : fallback.memberName;
    const nameCustomized = typeof src.nameCustomized === 'boolean'
      ? src.nameCustomized
      : fallback.nameCustomized;
    const memberColor = typeof src.memberColor === 'string' && HEX_COLOR_RE.test(src.memberColor.trim())
      ? src.memberColor.trim().toLowerCase()
      : fallback.memberColor;
    const hubUrl = typeof src.hubUrl === 'string'
      ? src.hubUrl.replace(CONTROL_CHARS_RE, '').trim().replace(/\/+$/, '')
      : fallback.hubUrl;
    const rawMode = typeof src.syncMode === 'string' ? src.syncMode.trim().toLowerCase() : '';
    const syncMode = rawMode === 'lan' || rawMode === 'hub' || rawMode === 'both'
      ? rawMode
      : (hubUrl ? 'hub' : 'lan');
    const lanPeerPort = clampInt(src.lanPeerPort, 0, 65535, fallback.lanPeerPort);
    const lanDiscoveryPort = clampInt(src.lanDiscoveryPort, 1024, 65535, fallback.lanDiscoveryPort);
    const manualPeers = parseManualPeers(src.manualPeers);
    const familyToken = typeof src.familyToken === 'string'
      ? src.familyToken.replace(CONTROL_CHARS_RE, '').trim()
      : fallback.familyToken;
    const allowLanBundleUpdate = src.allowLanBundleUpdate === true && !isWeakDefaultToken(familyToken);
    const autoSync = typeof src.autoSync === 'boolean' ? src.autoSync : fallback.autoSync;
    const syncIntervalMinutes = clampInt(src.syncIntervalMinutes, 1, 1440, fallback.syncIntervalMinutes);
    const syncLookbackDays = clampInt(src.syncLookbackDays, 1, 365, fallback.syncLookbackDays);
    const trackedAccount = normalizeAccountEmail(src.trackedAccount);
    const accountSelection = ['unset', 'legacy', 'confirmed'].includes(src.accountSelection)
      ? src.accountSelection
      : fallback.accountSelection;
    const shareAccountLabel = src.shareAccountLabel === true;
    const dataEpoch = clampInt(src.dataEpoch, 0, 1_000_000_000, fallback.dataEpoch);
    const rawAdminPriv = typeof src.adminPrivateKey === 'string' ? src.adminPrivateKey.trim() : '';
    const adminPrivateKey = deriveAdminPublicKey(rawAdminPriv) ? rawAdminPriv : '';
    const derivedPub = adminPrivateKey ? deriveAdminPublicKey(adminPrivateKey) : '';
    const trustedAdminPublicKey = derivedPub || normalizeAdminPublicKey(src.trustedAdminPublicKey);
    const dismissedQuotaWarnKey = typeof src.dismissedQuotaWarnKey === 'string'
      ? src.dismissedQuotaWarnKey.replace(CONTROL_CHARS_RE, '').trim().slice(0, 128)
      : '';
    const lastSyncAtMs = Number.isFinite(src.lastSyncAtMs) && src.lastSyncAtMs > 0 ? src.lastSyncAtMs : null;
    const lastSyncStatus = src.lastSyncStatus === 'ok' || src.lastSyncStatus === 'error' || src.lastSyncStatus === 'syncing'
      ? src.lastSyncStatus
      : 'idle';
    const lastSyncError = typeof src.lastSyncError === 'string' ? src.lastSyncError.slice(0, 300) : '';
    const lastSyncBuckets = Number.isFinite(src.lastSyncBuckets) && src.lastSyncBuckets >= 0
      ? Math.floor(src.lastSyncBuckets)
      : 0;

    return {
      memberId,
      memberName,
      nameCustomized,
      memberColor,
      syncMode,
      hubUrl,
      familyToken,
      allowLanBundleUpdate,
      lanPeerPort,
      lanDiscoveryPort,
      manualPeers,
      autoSync,
      syncIntervalMinutes,
      syncLookbackDays,
      trackedAccount,
      accountSelection,
      shareAccountLabel,
      dataEpoch,
      adminPrivateKey,
      trustedAdminPublicKey,
      dismissedQuotaWarnKey,
      lastSyncAtMs,
      lastSyncStatus,
      lastSyncError,
      lastSyncBuckets
    };
  };

  let state;
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
      const defaults = createDefaults();
      state = normalize(parsed, defaults);
      let needsWrite = false;
      if (!parsed || typeof parsed !== 'object' || typeof parsed.nameCustomized !== 'boolean') {
        if (isLegacySystemIdentity(state.memberName)) {
          state.memberName = generateAnonymousName(state.memberId);
          state.nameCustomized = false;
        } else {
          state.nameCustomized = true;
        }
        needsWrite = true;
      }
      if (!parsed || typeof parsed !== 'object' || !['unset', 'legacy', 'confirmed'].includes(parsed.accountSelection)) {
        state.accountSelection = 'legacy';
        needsWrite = true;
      }
      if (needsWrite) {
        try {
          atomicWriteJson(configPath, state);
        } catch {
          // 只读环境忽略迁移回写失败
        }
      }
    } catch {
      state = createDefaults();
    }
  } else {
    state = createDefaults();
    try {
      atomicWriteJson(configPath, state);
    } catch {
      // 只读目录环境暂存内存，不崩溃
    }
  }

  return {
    configPath,
    dataDir: resolvedDir,
    get() {
      return { ...state };
    },
    getPublicConfig() {
      return {
        memberId: state.memberId,
        memberName: state.memberName,
        nameCustomized: Boolean(state.nameCustomized),
        memberColor: state.memberColor,
        syncMode: state.syncMode,
        hubUrl: state.hubUrl,
        lanPeerPort: state.lanPeerPort,
        lanDiscoveryPort: state.lanDiscoveryPort,
        manualPeers: [...state.manualPeers],
        hasFamilyToken: Boolean(state.familyToken),
        familyTokenHint: maskToken(state.familyToken),
        usingWeakDefaultToken: Boolean(state.familyToken) && isWeakDefaultToken(state.familyToken),
        allowLanBundleUpdate: Boolean(state.allowLanBundleUpdate && !isWeakDefaultToken(state.familyToken)),
        autoSync: state.autoSync,
        syncIntervalMinutes: state.syncIntervalMinutes,
        syncLookbackDays: state.syncLookbackDays,
        trackedAccount: state.trackedAccount,
        accountSelection: state.accountSelection,
        shareAccountLabel: Boolean(state.shareAccountLabel),
        dataEpoch: state.dataEpoch || 0,
        isQuotaAdmin: Boolean(state.adminPrivateKey && deriveAdminPublicKey(state.adminPrivateKey)),
        trustedAdminPublicKey: state.trustedAdminPublicKey,
        trustedAdminFingerprint: fingerprintAdminPublicKey(state.trustedAdminPublicKey),
        dismissedQuotaWarnKey: state.dismissedQuotaWarnKey,
        lastSyncAtMs: state.lastSyncAtMs,
        lastSyncStatus: state.lastSyncStatus,
        lastSyncError: state.lastSyncError,
        lastSyncBuckets: state.lastSyncBuckets,
        palette: [...MEMBER_COLOR_PALETTE]
      };
    },
    update(patch = {}) {
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return this.get();
      }
      const next = { ...state };
      if (Object.hasOwn(patch, 'memberId')) {
        const cleanId = typeof patch.memberId === 'string' ? patch.memberId.trim().toLowerCase() : '';
        if (!MEMBER_ID_RE.test(cleanId)) {
          throw new Error('成员 ID 格式无效（仅允许小写字母、数字、-、_，长度 2-48）');
        }
        next.memberId = cleanId;
      }
      if (Object.hasOwn(patch, 'memberName')) {
        const cleanName = typeof patch.memberName === 'string' ? patch.memberName.replace(CONTROL_CHARS_RE, '').trim().slice(0, 32) : '';
        if (!cleanName) throw new Error('成员昵称不能为空');
        next.memberName = cleanName;
        next.nameCustomized = patch.nameCustomized === false ? false : true;
      }
      if (patch.randomizeAnonymousName === true) {
        next.memberName = generateAnonymousName();
        next.nameCustomized = false;
      }
      if (Object.hasOwn(patch, 'memberColor')) {
        const cleanColor = typeof patch.memberColor === 'string' ? patch.memberColor.trim() : '';
        if (!HEX_COLOR_RE.test(cleanColor)) throw new Error('颜色格式无效（需要 #RRGGBB）');
        next.memberColor = cleanColor.toLowerCase();
      }
      if (Object.hasOwn(patch, 'syncMode')) {
        const mode = typeof patch.syncMode === 'string' ? patch.syncMode.trim().toLowerCase() : '';
        if (mode !== 'lan' && mode !== 'hub' && mode !== 'both') {
          throw new Error('同步模式无效（仅支持 lan / hub / both）');
        }
        next.syncMode = mode;
      }
      if (Object.hasOwn(patch, 'lanPeerPort')) {
        next.lanPeerPort = clampInt(patch.lanPeerPort, 0, 65535, next.lanPeerPort);
      }
      if (Object.hasOwn(patch, 'lanDiscoveryPort')) {
        next.lanDiscoveryPort = clampInt(patch.lanDiscoveryPort, 1024, 65535, next.lanDiscoveryPort);
      }
      if (Object.hasOwn(patch, 'manualPeers')) {
        next.manualPeers = parseManualPeers(patch.manualPeers);
      }
      if (Object.hasOwn(patch, 'hubUrl')) {
        next.hubUrl = typeof patch.hubUrl === 'string'
          ? patch.hubUrl.replace(CONTROL_CHARS_RE, '').trim().replace(/\/+$/, '')
          : '';
      }
      if (Object.hasOwn(patch, 'familyToken')) {
        // 留空字符串时保留原口令，显式传 clearFamilyToken: true 才清空
        if (typeof patch.familyToken === 'string' && patch.familyToken.trim()) {
          next.familyToken = patch.familyToken.replace(CONTROL_CHARS_RE, '').trim();
        }
      }
      if (patch.clearFamilyToken === true) {
        next.familyToken = '';
      }
      if (Object.hasOwn(patch, 'allowLanBundleUpdate')) {
        next.allowLanBundleUpdate = Boolean(patch.allowLanBundleUpdate);
      }
      if (patch.allowLanBundleUpdate === true && isWeakDefaultToken(next.familyToken)) {
        throw new Error('开启局域网直传热更新前，请先设置至少 6 位的自定义家庭口令（不可使用公开默认口令 token）');
      }
      if (isWeakDefaultToken(next.familyToken)) {
        next.allowLanBundleUpdate = false;
      }
      if (Object.hasOwn(patch, 'autoSync')) {
        next.autoSync = Boolean(patch.autoSync);
      }
      if (Object.hasOwn(patch, 'syncIntervalMinutes')) {
        next.syncIntervalMinutes = clampInt(patch.syncIntervalMinutes, 1, 1440, next.syncIntervalMinutes);
      }
      if (Object.hasOwn(patch, 'syncLookbackDays')) {
        next.syncLookbackDays = clampInt(patch.syncLookbackDays, 1, 365, next.syncLookbackDays);
      }
      if (['unset', 'legacy', 'confirmed'].includes(patch.accountSelection)) {
        next.accountSelection = patch.accountSelection;
      }
      if (Object.hasOwn(patch, 'trackedAccount')) {
        const rawAcct = typeof patch.trackedAccount === 'string' ? patch.trackedAccount.trim() : '';
        next.trackedAccount = rawAcct ? normalizeAccountEmail(rawAcct) : '';
        if (rawAcct && !next.trackedAccount) {
          throw new Error('统计账号格式无效（需要有效邮箱地址，或留空表示全部账号）');
        }
        next.accountSelection = 'confirmed';
        if (next.trackedAccount !== state.trackedAccount) {
          next.dataEpoch = (state.dataEpoch || 0) + 1;
        }
      }
      if (patch.bumpDataEpoch === true) {
        next.dataEpoch = Math.max(next.dataEpoch || 0, (state.dataEpoch || 0) + 1);
      }
      if (Object.hasOwn(patch, 'shareAccountLabel')) {
        next.shareAccountLabel = Boolean(patch.shareAccountLabel);
        // 主动关闭账号标签共享时递增 dataEpoch，让队友端能区分于旧版空标签并同步清空
        if (state.shareAccountLabel === true && next.shareAccountLabel === false) {
          next.dataEpoch = Math.max(next.dataEpoch || 0, (state.dataEpoch || 0) + 1);
        }
      }
      if (Object.hasOwn(patch, 'adminPrivateKey')) {
        const rawPriv = typeof patch.adminPrivateKey === 'string' ? patch.adminPrivateKey.trim() : '';
        if (!rawPriv) {
          next.adminPrivateKey = '';
        } else {
          const pub = deriveAdminPublicKey(rawPriv);
          if (!pub) throw new Error('管理员私钥格式无效');
          next.adminPrivateKey = rawPriv;
          next.trustedAdminPublicKey = pub;
        }
      }
      if (Object.hasOwn(patch, 'trustedAdminPublicKey')) {
        const rawPub = typeof patch.trustedAdminPublicKey === 'string' ? patch.trustedAdminPublicKey.trim() : '';
        if (!rawPub) {
          next.trustedAdminPublicKey = '';
        } else {
          const pub = normalizeAdminPublicKey(rawPub);
          if (!pub) throw new Error('管理员公钥格式无效');
          next.trustedAdminPublicKey = pub;
        }
      }
      if (Object.hasOwn(patch, 'dismissedQuotaWarnKey')) {
        next.dismissedQuotaWarnKey = typeof patch.dismissedQuotaWarnKey === 'string'
          ? patch.dismissedQuotaWarnKey.replace(CONTROL_CHARS_RE, '').trim().slice(0, 128)
          : '';
      }
      if (Object.hasOwn(patch, 'lastSyncAtMs')) {
        next.lastSyncAtMs = Number.isFinite(patch.lastSyncAtMs) && patch.lastSyncAtMs > 0 ? patch.lastSyncAtMs : null;
      }
      if (Object.hasOwn(patch, 'lastSyncStatus')) {
        if (['idle', 'syncing', 'ok', 'error'].includes(patch.lastSyncStatus)) {
          next.lastSyncStatus = patch.lastSyncStatus;
        }
      }
      if (Object.hasOwn(patch, 'lastSyncError')) {
        next.lastSyncError = typeof patch.lastSyncError === 'string' ? patch.lastSyncError.slice(0, 300) : '';
      }
      if (Object.hasOwn(patch, 'lastSyncBuckets')) {
        next.lastSyncBuckets = Number.isFinite(patch.lastSyncBuckets) && patch.lastSyncBuckets >= 0
          ? Math.floor(patch.lastSyncBuckets)
          : 0;
      }

      state = next;
      atomicWriteJson(configPath, state);
      return this.get();
    }
  };
}
