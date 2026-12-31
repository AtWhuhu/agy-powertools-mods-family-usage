import { modelDisplayName } from './pricing.mjs';

export const TEN_MIN_MS = 10 * 60 * 1000;
export const HOUR_MS = 3600 * 1000;
export const DAY_MS = 86400 * 1000;
export const SYNC_SCHEMA_VERSION = 1;
export const MAX_BUCKETS_PER_SYNC = 5000;
export const MEMBER_ID_RE = /^[a-z0-9][a-z0-9_-]{1,47}$/;
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const SOURCE_RE = /^[a-z0-9_-]{1,24}$/;
export const MODEL_ID_RE = /^[a-z0-9][a-z0-9._:/-]{0,127}$/;

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/gu;
const VALID_PRESETS = new Set(['cycle', 'cycle-5h', 'today', '24h', 'yesterday', 'week', '7d', 'month', '30d', 'all']);
const DEFAULT_MEMBER_COLOR = '#ec4899';

function roundCost(value, digits = 6) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function finiteNonNeg(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function sanitizeText(raw, maxLen = 32) {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, maxLen);
}

/**
 * 按指定时区偏移计算本地自然日/自然周/自然月时间边界（UTC 毫秒）
 * @param {string} [preset='week']
 * @param {object} [options]
 * @param {number} [options.now]
 * @param {number} [options.tzOffsetMinutes] - 本地时间相对 UTC 的分钟偏移（东八区为 +480）
 * @param {number} [options.oldestTimestampMs]
 * @returns {{ preset: string, startMs: number, endMs: number, tzOffsetMinutes: number }}
 */
export function resolveDateRange(preset = 'week', {
  now = Date.now(),
  tzOffsetMinutes = -new Date(now).getTimezoneOffset(),
  oldestTimestampMs = 0,
  cycleWindows = null
} = {}) {
  const safePreset = VALID_PRESETS.has(preset) ? preset : 'week';
  const offset = Number.isFinite(tzOffsetMinutes) ? tzOffsetMinutes : 0;
  const offsetMs = offset * 60 * 1000;

  if (safePreset === 'cycle-5h') {
    const win5h = cycleWindows?.['5h'];
    if (Number.isFinite(win5h?.startMs) && win5h.startMs > 0) {
      return {
        preset: 'cycle-5h',
        startMs: win5h.startMs,
        endMs: now,
        resetTimeMs: Number.isFinite(win5h.resetTimeMs) ? win5h.resetTimeMs : null,
        tzOffsetMinutes: offset,
        exactCycle: true
      };
    }
    return {
      preset: 'cycle-5h',
      startMs: now - 5 * HOUR_MS,
      endMs: now,
      resetTimeMs: null,
      tzOffsetMinutes: offset,
      exactCycle: false
    };
  }
  if (safePreset === '24h') {
    return { preset: safePreset, startMs: now - DAY_MS, endMs: now, tzOffsetMinutes: offset };
  }
  if (safePreset === '7d') {
    return { preset: safePreset, startMs: now - 7 * DAY_MS, endMs: now, tzOffsetMinutes: offset };
  }
  if (safePreset === 'all') {
    const startMs = Number.isFinite(oldestTimestampMs) && oldestTimestampMs > 0 ? oldestTimestampMs : 0;
    return { preset: safePreset, startMs, endMs: now, tzOffsetMinutes: offset };
  }

  // 把当前时间戳平移到目标时区后再用 UTC 方法取年月日，避免服务器 UTC 时区偏差
  const shifted = new Date(now + offsetMs);
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth();
  const day = shifted.getUTCDate();
  const dayOfWeek = shifted.getUTCDay(); // 0=周日
  const localMidnightUtc = Date.UTC(year, month, day) - offsetMs;

  if (safePreset === 'cycle') {
    const winWeekly = cycleWindows?.weekly;
    if (Number.isFinite(winWeekly?.startMs) && winWeekly.startMs > 0) {
      return {
        preset: 'cycle',
        startMs: winWeekly.startMs,
        endMs: now,
        resetTimeMs: Number.isFinite(winWeekly.resetTimeMs) ? winWeekly.resetTimeMs : null,
        tzOffsetMinutes: offset,
        exactCycle: true
      };
    }
    const mondayOffset = (dayOfWeek + 6) % 7;
    return {
      preset: 'cycle',
      startMs: localMidnightUtc - mondayOffset * DAY_MS,
      endMs: now,
      resetTimeMs: null,
      tzOffsetMinutes: offset,
      exactCycle: false
    };
  }

  if (safePreset === 'today') {
    return { preset: safePreset, startMs: localMidnightUtc, endMs: now, tzOffsetMinutes: offset };
  }
  if (safePreset === 'yesterday') {
    return { preset: safePreset, startMs: localMidnightUtc - DAY_MS, endMs: localMidnightUtc, tzOffsetMinutes: offset };
  }
  if (safePreset === 'week') {
    const mondayOffset = (dayOfWeek + 6) % 7;
    return { preset: safePreset, startMs: localMidnightUtc - mondayOffset * DAY_MS, endMs: now, tzOffsetMinutes: offset };
  }
  if (safePreset === 'month') {
    const monthStartUtc = Date.UTC(year, month, 1) - offsetMs;
    return { preset: safePreset, startMs: monthStartUtc, endMs: now, tzOffsetMinutes: offset };
  }
  // 30d: 含今日共 30 个自然日
  return { preset: '30d', startMs: localMidnightUtc - 29 * DAY_MS, endMs: now, tzOffsetMinutes: offset };
}

/**
 * 将脱敏后的单条请求聚合为按 (hourMs, source, modelId) 分组的小时级统计桶
 * @param {Array<object>} records
 * @param {object} [options]
 * @param {number} [options.sinceMs=0]
 * @returns {Array<object>}
 */
export function aggregateRecordsToHourlyBuckets(records, { sinceMs = 0 } = {}) {
  const map = new Map();
  const minHourMs = sinceMs > 0 ? Math.floor(sinceMs / HOUR_MS) * HOUR_MS : 0;

  for (const r of Array.isArray(records) ? records : []) {
    if (!r || !Number.isFinite(r.timestampMs) || r.timestampMs <= 0) continue;
    const hourMs = Math.floor(r.timestampMs / HOUR_MS) * HOUR_MS;
    if (minHourMs > 0 && hourMs < minHourMs) continue;

    const source = typeof r.source === 'string' && r.source.trim() ? r.source.trim().toLowerCase() : 'app';
    const modelId = typeof r.modelId === 'string' && r.modelId.trim() ? r.modelId.trim().toLowerCase() : 'unknown';
    const key = `${hourMs}\0${source}\0${modelId}`;

    let bucket = map.get(key);
    if (!bucket) {
      bucket = {
        hourMs,
        source,
        modelId,
        requests: 0,
        success: 0,
        errors: 0,
        recorded: 0,
        retries: 0,
        inputTokens: 0,
        cacheReadTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        costUsd: 0
      };
      map.set(key, bucket);
    }

    bucket.requests += 1;
    if (r.status === 'success') bucket.success += 1;
    else if (r.status === 'error') bucket.errors += 1;
    else bucket.recorded += 1;

    bucket.retries += finiteNonNeg(r.retries);
    bucket.inputTokens += finiteNonNeg(r.inputTokens);
    bucket.cacheReadTokens += finiteNonNeg(r.cacheReadTokens);
    bucket.outputTokens += finiteNonNeg(r.outputTokens);
    bucket.thinkingTokens += finiteNonNeg(r.thinkingTokens);
    bucket.costUsd += finiteNonNeg(r.costUsd);
  }

  return [...map.values()]
    .map(b => ({ ...b, costUsd: roundCost(b.costUsd, 6) }))
    .sort((a, b) => a.hourMs - b.hourMs || a.source.localeCompare(b.source) || a.modelId.localeCompare(b.modelId));
}

/**
 * 将脱敏后的单条请求聚合为按 (slotMs, modelId) 分组的 10 分钟细粒度统计桶（用于提升 5 小时额度池估算精度）
 * @param {Array<object>} records
 * @param {object} [options]
 * @param {number} [options.sinceMs=0]
 * @returns {Array<{ slotMs: number, modelId: string, requests: number, totalTokens: number, costUsd: number }>}
 */
export function aggregateRecordsToFineBuckets(records, { sinceMs = 0 } = {}) {
  const map = new Map();
  const minSlotMs = sinceMs > 0 ? Math.floor(sinceMs / TEN_MIN_MS) * TEN_MIN_MS : 0;

  for (const r of Array.isArray(records) ? records : []) {
    if (!r || !Number.isFinite(r.timestampMs) || r.timestampMs <= 0) continue;
    const slotMs = Math.floor(r.timestampMs / TEN_MIN_MS) * TEN_MIN_MS;
    if (minSlotMs > 0 && slotMs < minSlotMs) continue;

    const modelId = typeof r.modelId === 'string' && r.modelId.trim() ? r.modelId.trim().toLowerCase() : 'unknown';
    const key = `${slotMs}\0${modelId}`;

    let bucket = map.get(key);
    if (!bucket) {
      bucket = {
        slotMs,
        modelId,
        requests: 0,
        totalTokens: 0,
        costUsd: 0
      };
      map.set(key, bucket);
    }

    bucket.requests += 1;
    bucket.totalTokens += finiteNonNeg(r.inputTokens) + finiteNonNeg(r.cacheReadTokens) + finiteNonNeg(r.outputTokens);
    bucket.costUsd += finiteNonNeg(r.costUsd);
  }

  return [...map.values()]
    .map(b => ({ ...b, costUsd: roundCost(b.costUsd, 6) }))
    .sort((a, b) => a.slotMs - b.slotMs || a.modelId.localeCompare(b.modelId));
}

function exactHourWeight(hourMs, startMs, endMs, nowMs) {
  const effectiveEnd = Math.min(hourMs + HOUR_MS, Math.max(nowMs, endMs));
  const effectiveSpan = Math.max(1, effectiveEnd - hourMs);
  const overlap = Math.max(0, Math.min(effectiveEnd, endMs) - Math.max(hourMs, startMs));
  return overlap / effectiveSpan;
}

function finalizeStats(acc) {
  const success = Math.round(acc.success);
  const errors = Math.round(acc.errors);
  const recorded = Math.round(acc.recorded);
  const requests = success + errors + recorded;
  const retries = Math.round(acc.retries);
  const uncachedInputTokens = Math.round(acc.inputTokens);
  const cacheReadTokens = Math.round(acc.cacheReadTokens);
  const totalInputTokens = uncachedInputTokens + cacheReadTokens;
  const outputTokens = Math.round(acc.outputTokens);
  const thinkingTokens = Math.round(acc.thinkingTokens);
  const totalTokens = totalInputTokens + outputTokens;
  const cacheHitPercent = totalInputTokens > 0
    ? Number((cacheReadTokens / totalInputTokens * 100).toFixed(1))
    : null;
  const costUsd = roundCost(acc.costUsd, 4);
  const avgCostPerRequest = requests > 0 ? roundCost(acc.costUsd / requests, 4) : 0;
  return {
    requests,
    success,
    errors,
    recorded,
    retries,
    uncachedInputTokens,
    cacheReadTokens,
    totalInputTokens,
    outputTokens,
    thinkingTokens,
    totalTokens,
    cacheHitPercent,
    costUsd,
    avgCostPerRequest
  };
}

function createAccumulator() {
  return {
    requests: 0,
    success: 0,
    errors: 0,
    recorded: 0,
    retries: 0,
    inputTokens: 0,
    cacheReadTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    costUsd: 0
  };
}

function addBucketToAccumulator(acc, b, weight = 1) {
  acc.requests += finiteNonNeg(b.requests) * weight;
  acc.success += finiteNonNeg(b.success) * weight;
  acc.errors += finiteNonNeg(b.errors) * weight;
  acc.recorded += finiteNonNeg(b.recorded) * weight;
  acc.retries += finiteNonNeg(b.retries) * weight;
  acc.inputTokens += finiteNonNeg(b.inputTokens) * weight;
  acc.cacheReadTokens += finiteNonNeg(b.cacheReadTokens) * weight;
  acc.outputTokens += finiteNonNeg(b.outputTokens) * weight;
  acc.thinkingTokens += finiteNonNeg(b.thinkingTokens) * weight;
  acc.costUsd += finiteNonNeg(b.costUsd) * weight;
}

/**
 * 汇总小时级统计桶，产出与 Powertools 仪表盘对齐的 KPI、sparkline、模型明细与来源列表
 * @param {Array<object>} buckets
 * @param {object} [options]
 * @param {number} [options.startMs]
 * @param {number} [options.endMs]
 * @param {string} [options.source='all']
 * @param {boolean} [options.exactWindow=false] - 为 true 时对跨整点边界的小时桶按重叠比例精确折算
 * @param {number} [options.now]
 * @returns {object}
 */
export function summarizeBuckets(buckets, { startMs, endMs, source = 'all', exactWindow = false, now = Date.now() } = {}) {
  const list = Array.isArray(buckets) ? buckets : [];
  const hasStart = Number.isFinite(startMs);
  const hasEnd = Number.isFinite(endMs);
  const useExactWeight = Boolean(exactWindow && hasStart && hasEnd);
  const filterSource = typeof source === 'string' && source && source !== 'all'
    ? source.trim().toLowerCase()
    : '';

  const sourcesSet = new Set();
  const inRange = [];
  let minHour = Infinity;
  let maxHour = -Infinity;

  for (const b of list) {
    if (!b || !Number.isFinite(b.hourMs)) continue;
    // 小时桶按桶起始时间命中，或范围落在桶覆盖期内（如“今天”/“本周”）
    if (hasStart && b.hourMs + HOUR_MS <= startMs) continue;
    if (hasEnd && b.hourMs >= endMs) continue;
    const weight = useExactWeight ? exactHourWeight(b.hourMs, startMs, endMs, now) : 1;
    if (weight <= 0) continue;
    const bSource = typeof b.source === 'string' && b.source ? b.source.toLowerCase() : 'app';
    sourcesSet.add(bSource);
    if (filterSource && bSource !== filterSource) continue;
    inRange.push({ b, weight });
    if (b.hourMs < minHour) minHour = b.hourMs;
    if (b.hourMs > maxHour) maxHour = b.hourMs;
  }

  const sparkStart = hasStart && startMs > 0 ? startMs : (Number.isFinite(minHour) ? minHour : Date.now() - DAY_MS);
  const sparkEnd = hasEnd ? endMs : (Number.isFinite(maxHour) ? maxHour + HOUR_MS : Date.now());
  const width = Math.max(1, sparkEnd - sparkStart);

  const totalAcc = createAccumulator();
  const modelAccs = new Map();
  const sparkline = Array.from({ length: 32 }, () => ({ requests: 0, tokens: 0, costUsd: 0 }));

  for (const { b, weight } of inRange) {
    addBucketToAccumulator(totalAcc, b, weight);
    const modelId = b.modelId || 'unknown';
    let mAcc = modelAccs.get(modelId);
    if (!mAcc) {
      mAcc = createAccumulator();
      modelAccs.set(modelId, mAcc);
    }
    addBucketToAccumulator(mAcc, b, weight);

    const sampleTime = Math.max(sparkStart, Math.min(sparkEnd - 1, b.hourMs + HOUR_MS / 2));
    const idx = Math.min(31, Math.max(0, Math.floor((sampleTime - sparkStart) / width * 32)));
    const bucketTokens = (finiteNonNeg(b.inputTokens) + finiteNonNeg(b.cacheReadTokens) + finiteNonNeg(b.outputTokens)) * weight;
    sparkline[idx].requests += finiteNonNeg(b.requests) * weight;
    sparkline[idx].tokens += bucketTokens;
    sparkline[idx].costUsd = roundCost(sparkline[idx].costUsd + finiteNonNeg(b.costUsd) * weight, 6);
  }

  const totals = finalizeStats(totalAcc);
  const models = [...modelAccs.entries()]
    .map(([modelId, acc]) => {
      const stats = finalizeStats(acc);
      return {
        modelId,
        displayName: modelDisplayName(modelId),
        ...stats,
        tokenSharePercent: totals.totalTokens > 0
          ? Number((stats.totalTokens / totals.totalTokens * 100).toFixed(1))
          : 0
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens || b.requests - a.requests || a.modelId.localeCompare(b.modelId));

  return {
    range: { startMs: sparkStart, endMs: sparkEnd },
    source: filterSource || 'all',
    sources: [...sourcesSet].sort(),
    ...totals,
    sparkline,
    models
  };
}

/**
 * 汇总整个家庭组所有成员的统计数据与排行榜
 * @param {Array<object>} members
 * @param {Array<object>} bucketRows - 每行含 memberId 与小时桶字段
 * @param {object} [options]
 * @param {number} [options.startMs]
 * @param {number} [options.endMs]
 * @param {string} [options.source='all']
 * @returns {object}
 */
export function summarizeFamily(members, bucketRows, { startMs, endMs, source = 'all', exactWindow = false, now = Date.now() } = {}) {
  const memberMeta = new Map();
  for (const m of Array.isArray(members) ? members : []) {
    if (!m?.memberId) continue;
    memberMeta.set(m.memberId, {
      memberId: m.memberId,
      memberName: sanitizeText(m.memberName || m.memberId, 32) || m.memberId,
      memberColor: HEX_COLOR_RE.test(m.memberColor || '') ? m.memberColor : DEFAULT_MEMBER_COLOR,
      pluginVersion: sanitizeText(m.pluginVersion || '', 24),
      accountLabel: sanitizeText(m.accountLabel || '', 64),
      lastSyncedAtMs: Number.isFinite(m.lastSyncedAtMs) ? m.lastSyncedAtMs : null
    });
  }

  const rows = Array.isArray(bucketRows) ? bucketRows : [];
  const overall = summarizeBuckets(rows, { startMs, endMs, source, exactWindow, now });

  const hasStart = Number.isFinite(startMs);
  const hasEnd = Number.isFinite(endMs);
  const useExactWeight = Boolean(exactWindow && hasStart && hasEnd);
  const filterSource = typeof source === 'string' && source && source !== 'all'
    ? source.trim().toLowerCase()
    : '';

  const byMember = new Map();
  for (const [id, meta] of memberMeta.entries()) {
    byMember.set(id, {
      meta,
      acc: createAccumulator(),
      models: new Map()
    });
  }

  for (const row of rows) {
    if (!row || !row.memberId || !Number.isFinite(row.hourMs)) continue;
    if (hasStart && row.hourMs + HOUR_MS <= startMs) continue;
    if (hasEnd && row.hourMs >= endMs) continue;
    const weight = useExactWeight ? exactHourWeight(row.hourMs, startMs, endMs, now) : 1;
    if (weight <= 0) continue;
    const rowSource = typeof row.source === 'string' && row.source ? row.source.toLowerCase() : 'app';
    if (filterSource && rowSource !== filterSource) continue;

    let entry = byMember.get(row.memberId);
    if (!entry) {
      entry = {
        meta: {
          memberId: row.memberId,
          memberName: sanitizeText(row.memberName || row.memberId, 32) || row.memberId,
          memberColor: DEFAULT_MEMBER_COLOR,
          pluginVersion: '',
          accountLabel: '',
          lastSyncedAtMs: null
        },
        acc: createAccumulator(),
        models: new Map()
      };
      byMember.set(row.memberId, entry);
    }

    addBucketToAccumulator(entry.acc, row, weight);
    const modelId = row.modelId || 'unknown';
    const tok = (finiteNonNeg(row.inputTokens) + finiteNonNeg(row.cacheReadTokens) + finiteNonNeg(row.outputTokens)) * weight;
    entry.models.set(modelId, (entry.models.get(modelId) || 0) + tok);
  }

  const memberList = [...byMember.values()]
    .map(({ meta, acc, models }) => {
      const stats = finalizeStats(acc);
      let topModel = '';
      let topTokens = -1;
      for (const [mId, mTok] of models.entries()) {
        if (mTok > topTokens) {
          topTokens = mTok;
          topModel = mId;
        }
      }
      return {
        ...meta,
        ...stats,
        tokenSharePercent: overall.totalTokens > 0
          ? Number((stats.totalTokens / overall.totalTokens * 100).toFixed(1))
          : 0,
        requestSharePercent: overall.requests > 0
          ? Number((stats.requests / overall.requests * 100).toFixed(1))
          : 0,
        costSharePercent: overall.costUsd > 0
          ? Number((stats.costUsd / overall.costUsd * 100).toFixed(1))
          : 0,
        topModel,
        topModelName: topModel ? modelDisplayName(topModel) : ''
      };
    })
    .sort((a, b) =>
      b.totalTokens - a.totalTokens ||
      b.requests - a.requests ||
      a.memberName.localeCompare(b.memberName)
    );

  return {
    range: overall.range,
    source: overall.source,
    sources: overall.sources,
    totals: {
      requests: overall.requests,
      success: overall.success,
      errors: overall.errors,
      recorded: overall.recorded,
      retries: overall.retries,
      uncachedInputTokens: overall.uncachedInputTokens,
      cacheReadTokens: overall.cacheReadTokens,
      totalInputTokens: overall.totalInputTokens,
      outputTokens: overall.outputTokens,
      thinkingTokens: overall.thinkingTokens,
      totalTokens: overall.totalTokens,
      cacheHitPercent: overall.cacheHitPercent,
      costUsd: overall.costUsd,
      avgCostPerRequest: overall.avgCostPerRequest,
      memberCount: memberList.length
    },
    sparkline: overall.sparkline,
    models: overall.models,
    members: memberList
  };
}

/**
 * 校验并标准化成员上报的 /api/sync 请求体（供 Node 服务端与 Cloudflare Worker 共用）
 * @param {unknown} body
 * @returns {{ ok: true, value: object } | { ok: false, error: string }}
 */
export function validateSyncPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: '请求体必须为 JSON 对象' };
  }
  if (body.schemaVersion !== SYNC_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的 schemaVersion，需要 ${SYNC_SCHEMA_VERSION}` };
  }

  const memberId = typeof body.memberId === 'string' ? body.memberId.trim().toLowerCase() : '';
  if (!MEMBER_ID_RE.test(memberId)) {
    return { ok: false, error: 'memberId 格式无效（仅允许小写字母、数字、-、_，长度 2-48）' };
  }

  const memberName = sanitizeText(body.memberName, 32);
  if (!memberName) {
    return { ok: false, error: 'memberName 不能为空' };
  }

  const rawColor = typeof body.memberColor === 'string' ? body.memberColor.trim() : '';
  const memberColor = HEX_COLOR_RE.test(rawColor) ? rawColor.toLowerCase() : DEFAULT_MEMBER_COLOR;
  const pluginVersion = sanitizeText(body.pluginVersion || '', 24);

  if (!Array.isArray(body.buckets)) {
    return { ok: false, error: 'buckets 必须为数组' };
  }
  if (body.buckets.length > MAX_BUCKETS_PER_SYNC) {
    return { ok: false, error: `单次上报桶数量超出上限（最多 ${MAX_BUCKETS_PER_SYNC}）` };
  }

  const maxFutureMs = Date.now() + DAY_MS;
  const minValidMs = Date.UTC(2020, 0, 1);
  const buckets = [];
  const dedup = new Map();

  for (let i = 0; i < body.buckets.length; i++) {
    const raw = body.buckets[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: `buckets[${i}] 格式无效` };
    }
    const rawHour = Number(raw.hourMs);
    if (!Number.isFinite(rawHour) || rawHour < minValidMs || rawHour > maxFutureMs) {
      return { ok: false, error: `buckets[${i}].hourMs 超出有效时间范围` };
    }
    const hourMs = Math.floor(rawHour / HOUR_MS) * HOUR_MS;
    const source = typeof raw.source === 'string' ? raw.source.trim().toLowerCase() : 'app';
    if (!SOURCE_RE.test(source)) {
      return { ok: false, error: `buckets[${i}].source 格式无效` };
    }
    const modelId = typeof raw.modelId === 'string' ? raw.modelId.trim().toLowerCase() : '';
    if (!MODEL_ID_RE.test(modelId)) {
      return { ok: false, error: `buckets[${i}].modelId 格式无效` };
    }

    const toInt = v => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    };
    const toCost = v => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? roundCost(n, 6) : 0;
    };

    const clean = {
      hourMs,
      source,
      modelId,
      requests: toInt(raw.requests),
      success: toInt(raw.success),
      errors: toInt(raw.errors),
      recorded: toInt(raw.recorded),
      retries: toInt(raw.retries),
      inputTokens: toInt(raw.inputTokens),
      cacheReadTokens: toInt(raw.cacheReadTokens),
      outputTokens: toInt(raw.outputTokens),
      thinkingTokens: toInt(raw.thinkingTokens),
      costUsd: toCost(raw.costUsd)
    };

    const key = `${hourMs}\0${source}\0${modelId}`;
    dedup.set(key, clean);
  }

  for (const item of dedup.values()) {
    buckets.push(item);
  }

  return {
    ok: true,
    value: {
      schemaVersion: SYNC_SCHEMA_VERSION,
      memberId,
      memberName,
      memberColor,
      pluginVersion,
      buckets
    }
  };
}

export const DEFAULT_REPO_URL = 'https://github.com/AtWhuhu/agy-powertools-mods-family-usage';

/**
 * 比较两个语义化版本号（v?major.minor.patch），非法格式返回 null
 * @param {string} a
 * @param {string} b
 * @returns {-1 | 0 | 1 | null}
 */
export function compareSemver(a, b) {
  const parse = raw => {
    if (typeof raw !== 'string') return null;
    const match = raw.trim().match(/^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:[-+].*)?$/i);
    if (!match) return null;
    return [Number(match[1]), Number(match[2]), Number(match[3])];
  };
  const pa = parse(a);
  const pb = parse(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

/**
 * 根据已同步成员的 pluginVersion 检测组内是否存在比当前设备更高的插件版本（零外网请求）
 * @param {string} currentVersion
 * @param {Array<object>} [members=[]]
 * @param {object} [options]
 * @param {string} [options.repoUrl]
 */
export function detectNewerPeerVersion(currentVersion, members = [], { repoUrl = DEFAULT_REPO_URL } = {}) {
  const safeCurrent = typeof currentVersion === 'string' && currentVersion.trim() ? currentVersion.trim() : '0.0.0';
  let latestVersion = safeCurrent;
  const latestMembers = new Set();

  for (const m of Array.isArray(members) ? members : []) {
    const pv = typeof m?.pluginVersion === 'string' ? m.pluginVersion.trim() : '';
    if (!pv) continue;
    const cmpCurrent = compareSemver(pv, safeCurrent);
    if (cmpCurrent === null || cmpCurrent <= 0) continue;

    const cmpLatest = compareSemver(pv, latestVersion);
    if (cmpLatest === 1) {
      latestVersion = pv.replace(/^v/i, '');
      latestMembers.clear();
      const label = sanitizeText(m.memberName || m.memberId || '', 32);
      if (label) latestMembers.add(label);
    } else if (cmpLatest === 0) {
      const label = sanitizeText(m.memberName || m.memberId || '', 32);
      if (label && latestMembers.size < 5) latestMembers.add(label);
    }
  }

  const available = compareSemver(latestVersion, safeCurrent) === 1;
  const safeRepoUrl = typeof repoUrl === 'string' && /^https:\/\//i.test(repoUrl.trim())
    ? repoUrl.trim()
    : DEFAULT_REPO_URL;

  return {
    available,
    currentVersion: safeCurrent.replace(/^v/i, ''),
    latestVersion: latestVersion.replace(/^v/i, ''),
    fromMembers: available ? [...latestMembers] : [],
    repoUrl: safeRepoUrl,
    upgradePrompt: available
      ? `请帮我把 Antigravity 伴生插件 ${safeRepoUrl} 更新到最新版 v${latestVersion.replace(/^v/i, '')}，拉取代码后执行安装脚本覆盖安装到 ~/.gemini/config/plugins/agy-powertools-mods-family-usage（保留现有配置和所有其他插件）。`
      : ''
  };
}
