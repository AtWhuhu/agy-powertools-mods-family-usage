import { existsSync, readFileSync, statSync } from 'node:fs';
import { getPowertoolsFiles } from './paths.mjs';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/gu;

const MASKED_ACCOUNT_LABEL_RE = /^[^@\s]{1,2}\*\*\*@[^@\s]+$/;

/**
 * 归一化账号邮箱（小写、去首尾空白与控制字符）
 * 与 Powertools quota.mjs normalizeEmail 保持一致，并拒绝空白或多 @ 的异常字符串
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeAccountEmail(raw) {
  const value = typeof raw === 'string'
    ? raw.replace(CONTROL_CHARS_RE, '').trim().toLowerCase()
    : '';
  if (!value || value.length > 254 || /\s/.test(value)) return '';
  const at = value.indexOf('@');
  if (at <= 0 || at >= value.length - 1 || value.indexOf('@', at + 1) !== -1) return '';
  return value;
}

/**
 * 将邮箱脱敏为可安全在家庭组内展示的短标签（例如: alice@example.com -> al***@example.com）
 * @param {unknown} raw
 * @returns {string}
 */
export function maskAccountEmail(raw) {
  const normalized = normalizeAccountEmail(raw);
  if (!normalized) return '';
  const at = normalized.indexOf('@');
  if (at <= 0 || at >= normalized.length - 1) return '';
  const local = normalized.slice(0, at);
  const domain = normalized.slice(at + 1);
  if (!domain) return '';
  const prefix = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${prefix}***@${domain}`.slice(0, 64);
}

/**
 * 清洗要共享给家庭组的账号标签（严格白名单校验）
 * 仅允许 ''、'全部账号' 或严格匹配 /^[^@\s]{1,2}\*\*\*@[^@\s]+$/；
 * 其余含 @ 的字符串一律强制走 maskAccountEmail()，解析失败或其他异常字符串直接丢弃。
 * @param {unknown} raw
 * @returns {string}
 */
export function sanitizeAccountLabel(raw) {
  const clean = typeof raw === 'string' ? raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, 64) : '';
  if (!clean) return '';
  if (clean === '全部账号') return '全部账号';
  if (MASKED_ACCOUNT_LABEL_RE.test(clean)) return clean.toLowerCase();
  if (clean.includes('@')) {
    return maskAccountEmail(clean);
  }
  return '';
}

/**
 * 只读读取 Powertools account-timeline.json，返回按 sinceMs 升序排列的账号切换时间线
 * 连续相同账号会按 Powertools 口径折叠为最早起点
 * @param {string} powertoolsDataDir
 * @returns {Array<{ email: string, sinceMs: number }>}
 */
export function readAccountTimeline(powertoolsDataDir) {
  if (!powertoolsDataDir) return [];
  const { accountTimelineJson } = getPowertoolsFiles({ powertoolsDataDir });
  if (!existsSync(accountTimelineJson)) return [];

  let parsed;
  try {
    parsed = JSON.parse(readFileSync(accountTimelineJson, 'utf8'));
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];

  const sorted = parsed
    .map(entry => ({
      email: normalizeAccountEmail(entry?.email),
      sinceMs: Number(entry?.sinceMs)
    }))
    .filter(entry => entry.email && Number.isFinite(entry.sinceMs) && entry.sinceMs >= 0)
    .sort((a, b) => a.sinceMs - b.sinceMs);

  const timeline = [];
  for (const entry of sorted) {
    if (!timeline.length || timeline[timeline.length - 1].email !== entry.email) {
      timeline.push(entry);
    }
  }
  return timeline;
}

/**
 * 根据账号切换时间线，判断某条请求时间戳属于哪个账号
 * 与 Powertools quota.mjs emailAt 保持一致；早于首条记录返回 ''
 * @param {Array<{ email: string, sinceMs: number }>} timeline
 * @param {number} timestampMs
 * @returns {string}
 */
export function resolveAccountAt(timeline, timestampMs) {
  if (!Number.isFinite(timestampMs) || !Array.isArray(timeline) || !timeline.length) {
    return '';
  }
  for (let i = timeline.length - 1; i >= 0; i--) {
    if (timestampMs >= timeline[i].sinceMs) {
      return timeline[i].email;
    }
  }
  return '';
}

/**
 * 读取 Powertools account-timeline.json 最后一条记录，返回当前登录账号邮箱
 * 仅用于本机状态比对与提示，绝不上传或同步
 * @param {string} powertoolsDataDir
 * @returns {string}
 */
export function getCurrentAccountEmail(powertoolsDataDir) {
  const timeline = readAccountTimeline(powertoolsDataDir);
  return timeline.length ? timeline[timeline.length - 1].email : '';
}

function parseSnapshotObservedAt(entry, fallbackMs) {
  for (const val of [entry?.observedAt, entry?.capturedAtMs, entry?.updatedAtMs]) {
    const n = Number(val);
    if (Number.isFinite(n) && n > Date.UTC(2020, 0, 1)) return Math.floor(n);
  }
  return fallbackMs;
}

/**
 * 列出本机 Powertools 已知的账号列表（汇总 account-timeline.json 与 quota-snapshots.json）
 * 仅用于本机设置页筛选，严禁同步到局域网节点或中心汇总服务
 * @param {object} [options]
 * @param {string} [options.powertoolsDataDir]
 * @param {string} [options.home]
 * @returns {Array<{ email: string, lastSeenMs: number, timelineCount: number, hasSnapshot: boolean }>}
 */
export function listLocalAccounts({ powertoolsDataDir, home } = {}) {
  const files = getPowertoolsFiles({ powertoolsDataDir, home });
  const map = new Map();

  const ensure = email => {
    let item = map.get(email);
    if (!item) {
      item = { email, lastSeenMs: 0, timelineCount: 0, hasSnapshot: false };
      map.set(email, item);
    }
    return item;
  };

  const timeline = readAccountTimeline(files.dataDir);
  for (const entry of timeline) {
    const item = ensure(entry.email);
    item.timelineCount += 1;
    if (entry.sinceMs > item.lastSeenMs) item.lastSeenMs = entry.sinceMs;
  }

  if (existsSync(files.quotaSnapshotsJson)) {
    try {
      let fallbackMs = 0;
      try {
        fallbackMs = Math.floor(statSync(files.quotaSnapshotsJson).mtimeMs) || 0;
      } catch { /* ignore */ }
      const rawDoc = JSON.parse(readFileSync(files.quotaSnapshotsJson, 'utf8'));
      const container = rawDoc?.snapshots && typeof rawDoc.snapshots === 'object' && !Array.isArray(rawDoc.snapshots)
        ? rawDoc.snapshots
        : rawDoc;
      if (container && typeof container === 'object' && !Array.isArray(container)) {
        for (const [key, val] of Object.entries(container)) {
          const email = normalizeAccountEmail(val?.email || key);
          if (!email) continue;
          const item = ensure(email);
          item.hasSnapshot = true;
          const ts = parseSnapshotObservedAt(val, fallbackMs);
          if (ts > item.lastSeenMs) item.lastSeenMs = ts;
        }
      }
    } catch { /* ignore */ }
  }

  return [...map.values()].sort((a, b) => b.lastSeenMs - a.lastSeenMs || a.email.localeCompare(b.email));
}
