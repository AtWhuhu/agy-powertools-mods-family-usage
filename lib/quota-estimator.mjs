import { existsSync, readFileSync, statSync } from 'node:fs';
import { normalizeAccountEmail } from './account-filter.mjs';
import { HOUR_MS, TEN_MIN_MS } from './aggregator.mjs';
import { getPowertoolsFiles } from './paths.mjs';

export const FIVE_HOURS_MS = 5 * 3600 * 1000;
export const SEVEN_DAYS_MS = 7 * 86400 * 1000;
export const RESET_JITTER_MS = 60 * 1000;
export const BUCKET_ID_RE = /^[a-z0-9][a-z0-9._:-]{0,63}$/i;
export const VALID_POOL_KEYS = new Set(['gemini', 'claude', 'argon']);
export const VALID_WINDOWS = new Set(['5h', 'weekly']);

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/gu;
const POOL_ORDER = Object.freeze({ gemini: 0, claude: 1, argon: 2 });

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function round(value, digits = 2) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function sanitizeText(raw, maxLen = 40) {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, maxLen);
}

/**
 * 将 Powertools 额度组名/桶 ID 归一化到额度池 key（gemini / claude / argon）
 */
export function poolKeyFromQuota(displayName = '', bucketId = '') {
  const combined = `${displayName} ${bucketId}`;
  if (/argon/i.test(combined)) return 'argon';
  if (/claude|gpt|\b3p\b/i.test(combined)) return 'claude';
  if (/gemini/i.test(combined)) return 'gemini';
  return '';
}

/**
 * 将 canonical modelId 归一化到对应额度池 key
 */
export function poolKeyFromModelId(modelId = '', hasArgonPool = false) {
  const raw = String(modelId || '');
  if (/claude|gpt/i.test(raw)) return 'claude';
  if (hasArgonPool && /argon/i.test(raw)) return 'argon';
  if (/gemini|orchestrator/i.test(raw)) return 'gemini';
  return '';
}

/**
 * 额度池展示名（简短清晰，无敏感信息）
 */
export function poolDisplayName(poolKey, rawDisplayName = '') {
  const fallback = poolKey === 'claude'
    ? 'Claude / GPT'
    : (poolKey === 'argon' ? 'Argon' : (poolKey === 'gemini' ? 'Gemini' : '其他'));
  const clean = sanitizeText(rawDisplayName, 32);
  if (!clean) return fallback;
  if (/^gemini\s+models$/i.test(clean)) return 'Gemini';
  if (/^claude\s+and\s+gpt\s+models$/i.test(clean)) return 'Claude / GPT';
  return clean;
}

function parseSnapshotTimestamp(entry, fallbackMs) {
  for (const val of [entry?.observedAt, entry?.capturedAtMs, entry?.updatedAtMs]) {
    const n = Number(val);
    if (Number.isFinite(n) && n > Date.UTC(2020, 0, 1)) return Math.floor(n);
  }
  return fallbackMs;
}

function bucketOverlapWeight(bucketStart, stepMs, rangeStart, rangeEnd, nowMs) {
  const effectiveEnd = Math.min(bucketStart + stepMs, Math.max(nowMs, rangeEnd));
  const effectiveSpan = Math.max(1, effectiveEnd - bucketStart);
  const overlap = Math.max(0, Math.min(effectiveEnd, rangeEnd) - Math.max(bucketStart, rangeStart));
  return overlap / effectiveSpan;
}

/**
 * 从匿名额度池快照中解析主池（优先 gemini）的当前重置周期起点
 * @param {Array<object>} [quotaSnapshots]
 * @param {'weekly' | '5h'} [windowType='weekly']
 * @param {object} [options]
 * @param {number} [options.now]
 */
export function resolveResetCycleWindow(quotaSnapshots = [], windowType = 'weekly', { now = Date.now() } = {}) {
  const winType = windowType === '5h' ? '5h' : 'weekly';
  const windowMs = winType === 'weekly' ? SEVEN_DAYS_MS : FIVE_HOURS_MS;
  const candidates = [];

  for (const raw of Array.isArray(quotaSnapshots) ? quotaSnapshots : []) {
    if (!raw || typeof raw !== 'object') continue;
    const win = raw.window === 'weekly' || /weekly/i.test(raw.bucketId || '') ? 'weekly' : '5h';
    if (win !== winType) continue;
    const resetTimeMs = Number(raw.resetTimeMs);
    if (!Number.isFinite(resetTimeMs) || resetTimeMs <= now) continue;
    const poolKey = typeof raw.poolKey === 'string' && raw.poolKey
      ? raw.poolKey
      : poolKeyFromQuota(raw.displayName || '', raw.bucketId || '');
    const observedAtMs = Number(raw.observedAtMs) || 0;
    candidates.push({
      bucketId: String(raw.bucketId || ''),
      poolKey,
      resetTimeMs: Math.floor(resetTimeMs),
      observedAtMs: Math.floor(observedAtMs)
    });
  }

  if (!candidates.length) {
    return { found: false, poolKey: '', bucketId: '', startMs: null, endMs: now, resetTimeMs: null };
  }

  candidates.sort((a, b) => {
    const aGem = a.poolKey === 'gemini' ? 0 : 1;
    const bGem = b.poolKey === 'gemini' ? 0 : 1;
    if (aGem !== bGem) return aGem - bGem;
    return b.observedAtMs - a.observedAtMs;
  });

  const chosen = candidates[0];
  return {
    found: true,
    poolKey: chosen.poolKey,
    bucketId: chosen.bucketId,
    startMs: Math.floor(chosen.resetTimeMs - windowMs),
    endMs: now,
    resetTimeMs: chosen.resetTimeMs
  };
}

/**
 * 一次性解析本周重置周期与 5 小时重置周期窗口
 */
export function resolveResetCycleWindows(quotaSnapshots = [], { now = Date.now() } = {}) {
  return {
    weekly: resolveResetCycleWindow(quotaSnapshots, 'weekly', { now }),
    '5h': resolveResetCycleWindow(quotaSnapshots, '5h', { now })
  };
}

/**
 * 只读读取本机 Powertools 的额度快照，并彻底剥离 email/name/avatarUrl/tier 等账号信息。
 * 共享额度池统一使用服务端权威周期起点（resetTimeMs - windowMs），避免单机本地满额时间误切他人历史。
 * @param {object} [options]
 * @param {string} [options.powertoolsDataDir]
 * @param {string} [options.home]
 * @param {string} [options.trackedAccount=''] - 仅读取指定账号的额度快照；未匹配时返回 []
 * @returns {Array<object>}
 */
export function readLocalQuotaSnapshots({ powertoolsDataDir, home, trackedAccount = '' } = {}) {
  const files = getPowertoolsFiles({ powertoolsDataDir, home });
  if (!existsSync(files.quotaSnapshotsJson)) return [];
  const targetAccount = normalizeAccountEmail(trackedAccount);

  let rawDoc;
  let fallbackTs = Date.now();
  try {
    try {
      fallbackTs = Math.floor(statSync(files.quotaSnapshotsJson).mtimeMs) || fallbackTs;
    } catch { /* ignore */ }
    rawDoc = JSON.parse(readFileSync(files.quotaSnapshotsJson, 'utf8'));
  } catch {
    return [];
  }
  if (!rawDoc || typeof rawDoc !== 'object' || Array.isArray(rawDoc)) return [];

  const container = rawDoc.snapshots && typeof rawDoc.snapshots === 'object' && !Array.isArray(rawDoc.snapshots)
    ? rawDoc.snapshots
    : rawDoc;

  let chosen = null;
  let chosenTs = -1;
  for (const [key, val] of Object.entries(container)) {
    if (!val || typeof val !== 'object' || !Array.isArray(val.groups)) continue;
    if (targetAccount) {
      const entryEmail = normalizeAccountEmail(val.email || key);
      if (entryEmail !== targetAccount) continue;
    }
    const ts = parseSnapshotTimestamp(val, fallbackTs);
    if (ts >= chosenTs) {
      chosen = val;
      chosenTs = ts;
    }
  }
  if (!chosen || !Array.isArray(chosen.groups)) return [];

  const out = [];
  const seen = new Set();
  for (const group of chosen.groups) {
    if (!group || typeof group !== 'object' || !Array.isArray(group.buckets)) continue;
    const groupDisplay = sanitizeText(group.displayName || '', 40);
    for (const bucket of group.buckets) {
      if (!bucket || bucket.disabled === true || typeof bucket.bucketId !== 'string') continue;
      const bucketId = bucket.bucketId.trim();
      if (!BUCKET_ID_RE.test(bucketId) || seen.has(bucketId)) continue;
      const remainingFraction = Number(bucket.remainingFraction);
      if (!Number.isFinite(remainingFraction) || remainingFraction < 0 || remainingFraction > 1) continue;
      const poolKey = poolKeyFromQuota(groupDisplay, bucketId);
      if (!VALID_POOL_KEYS.has(poolKey)) continue;
      const win = bucket.window === 'weekly' || /weekly/i.test(bucketId) ? 'weekly' : '5h';
      const windowMs = win === 'weekly' ? SEVEN_DAYS_MS : FIVE_HOURS_MS;
      const rawReset = Number(bucket.resetTimeMs);
      const resetTimeMs = Number.isFinite(rawReset) && rawReset > 0 ? Math.floor(rawReset) : null;
      const cycleStartMs = resetTimeMs ? resetTimeMs - windowMs : null;

      seen.add(bucketId);
      out.push({
        bucketId,
        poolKey,
        displayName: poolDisplayName(poolKey, groupDisplay),
        window: win,
        remainingFraction: round(remainingFraction, 4),
        resetTimeMs,
        cycleStartMs,
        observedAtMs: chosenTs
      });
    }
  }
  return out;
}

/**
 * 基于共享额度池快照 + 全组小时桶/10 分钟细粒度桶，反推各池 5 小时与本周的满额值、剩余可用与续航节奏。
 * @param {object} [options]
 * @param {Array<object>} [options.quotaSnapshots]
 * @param {Array<object>} [options.hourlyBuckets]
 * @param {Array<object>} [options.fineBuckets]
 * @param {Array<object>} [options.members]
 * @param {number} [options.now]
 */
export function estimateSharedQuotaPools({
  quotaSnapshots = [],
  hourlyBuckets = [],
  fineBuckets = [],
  members = [],
  now = Date.now()
} = {}) {
  const byBucket = new Map();
  let updatedAtMs = 0;

  for (const raw of Array.isArray(quotaSnapshots) ? quotaSnapshots : []) {
    if (!raw || typeof raw !== 'object') continue;
    const bucketId = typeof raw.bucketId === 'string' ? raw.bucketId.trim() : '';
    if (!BUCKET_ID_RE.test(bucketId)) continue;
    if (!VALID_POOL_KEYS.has(raw.poolKey) || !VALID_WINDOWS.has(raw.window)) continue;
    const observedAtMs = Number(raw.observedAtMs);
    const remainingFraction = Number(raw.remainingFraction);
    if (!Number.isFinite(observedAtMs) || observedAtMs <= 0) continue;
    if (!Number.isFinite(remainingFraction) || remainingFraction < 0 || remainingFraction > 1) continue;

    const prev = byBucket.get(bucketId);
    if (!prev || observedAtMs >= prev.observedAtMs) {
      byBucket.set(bucketId, {
        bucketId,
        poolKey: raw.poolKey,
        displayName: poolDisplayName(raw.poolKey, raw.displayName || ''),
        window: raw.window,
        remainingFraction: clamp(remainingFraction, 0, 1),
        resetTimeMs: Number.isFinite(Number(raw.resetTimeMs)) && Number(raw.resetTimeMs) > 0 ? Math.floor(Number(raw.resetTimeMs)) : null,
        cycleStartMs: Number.isFinite(Number(raw.cycleStartMs)) && Number(raw.cycleStartMs) > 0 ? Math.floor(Number(raw.cycleStartMs)) : null,
        observedAtMs: Math.floor(observedAtMs)
      });
      if (observedAtMs > updatedAtMs) updatedAtMs = Math.floor(observedAtMs);
    }
  }

  const snapshots = [...byBucket.values()].sort((a, b) => {
    const pDiff = (POOL_ORDER[a.poolKey] ?? 9) - (POOL_ORDER[b.poolKey] ?? 9);
    if (pDiff !== 0) return pDiff;
    if (a.window !== b.window) return a.window === '5h' ? -1 : 1;
    return a.bucketId.localeCompare(b.bucketId);
  });

  if (!snapshots.length) {
    return {
      available: false,
      mode: 'shared',
      updatedAtMs: 0,
      totalMembers: Array.isArray(members) ? members.length : 0,
      fineCoverageCount: 0,
      pools: []
    };
  }

  const hasArgonPool = snapshots.some(s => s.poolKey === 'argon');
  const memberMeta = new Map();
  for (const m of Array.isArray(members) ? members : []) {
    if (!m?.memberId) continue;
    memberMeta.set(m.memberId, {
      memberId: m.memberId,
      memberName: sanitizeText(m.memberName || m.memberId, 32) || m.memberId,
      memberColor: typeof m.memberColor === 'string' && m.memberColor ? m.memberColor : '#ec4899'
    });
  }

  const membersWithFine = new Set();
  for (const b of Array.isArray(fineBuckets) ? fineBuckets : []) {
    if (b?.memberId) membersWithFine.add(b.memberId);
  }

  const pools = snapshots.map(snap => {
    const windowMs = snap.window === 'weekly' ? SEVEN_DAYS_MS : FIVE_HOURS_MS;
    const observedAtMs = snap.observedAtMs;
    const expired = Boolean(snap.resetTimeMs && snap.resetTimeMs <= now);
    const cycleStartMs = snap.resetTimeMs ? snap.resetTimeMs - windowMs : observedAtMs - windowMs;

    const remainingFraction = clamp(snap.remainingFraction, 0, 1);
    const usedFraction = clamp(1 - remainingFraction, 0, 1);

    let totalReq = 0;
    let totalTok = 0;
    let totalUsd = 0;
    const byMember = new Map();

    const addUsage = (memberId, req, tok, usd) => {
      totalReq += req;
      totalTok += tok;
      totalUsd += usd;
      if (!memberId) return;
      let acc = byMember.get(memberId);
      if (!acc) {
        acc = { requests: 0, totalTokens: 0, costUsd: 0 };
        byMember.set(memberId, acc);
      }
      acc.requests += req;
      acc.totalTokens += tok;
      acc.costUsd += usd;
    };

    if (snap.window === '5h') {
      // 有 10 分钟细粒度桶的成员优先走细粒度桶，旧版 v1.0.x 成员回退到小时桶，避免重复计算
      for (const b of Array.isArray(fineBuckets) ? fineBuckets : []) {
        if (!b || !membersWithFine.has(b.memberId)) continue;
        if (poolKeyFromModelId(b.modelId, hasArgonPool) !== snap.poolKey) continue;
        const slotStart = Number(b.slotMs);
        if (!Number.isFinite(slotStart)) continue;
        const ov = bucketOverlapWeight(slotStart, TEN_MIN_MS, cycleStartMs, observedAtMs, now);
        if (ov <= 0) continue;
        addUsage(
          b.memberId,
          (Number(b.requests) || 0) * ov,
          (Number(b.totalTokens) || 0) * ov,
          (Number(b.costUsd) || 0) * ov
        );
      }
      for (const b of Array.isArray(hourlyBuckets) ? hourlyBuckets : []) {
        if (!b || membersWithFine.has(b.memberId)) continue;
        if (poolKeyFromModelId(b.modelId, hasArgonPool) !== snap.poolKey) continue;
        const hStart = Number(b.hourMs);
        if (!Number.isFinite(hStart)) continue;
        const ov = bucketOverlapWeight(hStart, HOUR_MS, cycleStartMs, observedAtMs, now);
        if (ov <= 0) continue;
        const tok = (Number(b.inputTokens) || 0) + (Number(b.cacheReadTokens) || 0) + (Number(b.outputTokens) || 0);
        addUsage(b.memberId, (Number(b.requests) || 0) * ov, tok * ov, (Number(b.costUsd) || 0) * ov);
      }
    } else {
      for (const b of Array.isArray(hourlyBuckets) ? hourlyBuckets : []) {
        if (!b) continue;
        if (poolKeyFromModelId(b.modelId, hasArgonPool) !== snap.poolKey) continue;
        const hStart = Number(b.hourMs);
        if (!Number.isFinite(hStart)) continue;
        const ov = bucketOverlapWeight(hStart, HOUR_MS, cycleStartMs, observedAtMs, now);
        if (ov <= 0) continue;
        const tok = (Number(b.inputTokens) || 0) + (Number(b.cacheReadTokens) || 0) + (Number(b.outputTokens) || 0);
        addUsage(b.memberId, (Number(b.requests) || 0) * ov, tok * ov, (Number(b.costUsd) || 0) * ov);
      }
    }

    const observedRequests = Math.round(totalReq);
    const observedTokens = Math.round(totalTok);
    const observedCostUsd = round(totalUsd, 2);

    const usedPercent = round(usedFraction * 100, 1);
    const remainingPercent = round(remainingFraction * 100, 1);

    const contributors = [...byMember.entries()]
      .map(([memberId, acc]) => {
        const meta = memberMeta.get(memberId) || { memberId, memberName: memberId, memberColor: '#ec4899' };
        const fractionOfUsed = totalUsd > 0
          ? (acc.costUsd / totalUsd)
          : (totalTok > 0 ? (acc.totalTokens / totalTok) : 0);
        const shareOfUsedPercent = round(fractionOfUsed * 100, 1);
        const shareOfTotalPercent = round(usedPercent * fractionOfUsed, 1);
        return {
          memberId,
          memberName: meta.memberName,
          memberColor: meta.memberColor,
          costUsd: round(acc.costUsd, 2),
          totalTokens: Math.round(acc.totalTokens),
          shareOfUsedPercent,
          shareOfTotalPercent
        };
      })
      .filter(c => c.totalTokens > 0 || c.costUsd > 0)
      .sort((a, b) => b.costUsd - a.costUsd || b.totalTokens - a.totalTokens);

    const topContributors = contributors.slice(0, 3).map(c => ({
      memberId: c.memberId,
      memberName: c.memberName,
      memberColor: c.memberColor,
      costUsd: c.costUsd,
      totalTokens: c.totalTokens,
      sharePercent: c.shareOfUsedPercent
    }));

    let status = 'estimated';
    let confidence = 'low';
    let estimatedFullUsd = null;
    let estimatedFullTokens = null;
    let estimatedRemainingUsd = null;
    let estimatedRemainingTokens = null;

    if (expired) {
      status = 'expired';
    } else if (usedFraction < 0.005) {
      status = 'full';
    } else if (observedRequests === 0 || observedTokens <= 0) {
      status = 'unobserved';
    } else if (usedFraction < 0.01 || observedRequests < 3) {
      status = 'insufficient';
    } else {
      status = 'estimated';
      confidence = (usedFraction >= 0.10 && observedRequests >= 8)
        ? 'high'
        : ((usedFraction >= 0.03 && observedRequests >= 5) ? 'medium' : 'low');
      estimatedFullUsd = observedCostUsd > 0 ? round(observedCostUsd / usedFraction, 2) : null;
      estimatedFullTokens = Math.round(observedTokens / usedFraction);
      estimatedRemainingUsd = estimatedFullUsd != null ? round(estimatedFullUsd * remainingFraction, 2) : null;
      estimatedRemainingTokens = Math.round(estimatedFullTokens * remainingFraction);
    }

    const msUntilReset = snap.resetTimeMs ? Math.max(0, snap.resetTimeMs - now) : null;
    const elapsedMs = Math.max(60_000, observedAtMs - cycleStartMs);
    let burnPercentPerHour = null;
    let estimatedRunwayMs = null;
    let willLastUntilReset = null;
    if (!expired && usedFraction >= 0.01 && remainingFraction > 0 && elapsedMs >= 5 * 60_000) {
      burnPercentPerHour = round((usedFraction * 100) / (elapsedMs / HOUR_MS), 2);
      estimatedRunwayMs = Math.round(remainingFraction / (usedFraction / elapsedMs));
      willLastUntilReset = msUntilReset != null ? estimatedRunwayMs >= msUntilReset : null;
    }

    return {
      bucketId: snap.bucketId,
      poolKey: snap.poolKey,
      displayName: snap.displayName,
      window: snap.window,
      remainingFraction: round(remainingFraction, 4),
      remainingPercent,
      usedPercent,
      resetTimeMs: snap.resetTimeMs,
      cycleStartMs,
      observedAtMs,
      msUntilReset,
      expired,
      status,
      confidence,
      contributingMemberCount: byMember.size,
      observedRequests,
      observedTokens,
      observedCostUsd,
      estimatedFullUsd,
      estimatedFullTokens,
      estimatedRemainingUsd,
      estimatedRemainingTokens,
      burnPercentPerHour,
      estimatedRunwayMs,
      willLastUntilReset,
      contributors,
      topContributors
    };
  });

  return {
    available: pools.length > 0,
    mode: 'shared',
    updatedAtMs,
    totalMembers: memberMeta.size || (Array.isArray(members) ? members.length : 0),
    fineCoverageCount: membersWithFine.size,
    pools
  };
}
