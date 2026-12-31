import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { normalizeAccountEmail, readAccountTimeline, resolveAccountAt } from './account-filter.mjs';
import { readNativeAntigravityUsage } from './native-usage-reader.mjs';
import { getPowertoolsCliDataDir, getPowertoolsFiles } from './paths.mjs';
import { canonicalModelId, estimateRequestCost, loadPricingRates } from './pricing.mjs';

let DatabaseSync;
try {
  ({ DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
    || createRequire(import.meta.url)('node:sqlite'));
} catch {
  DatabaseSync = null;
}

export const hasSqliteSupport = typeof DatabaseSync === 'function';

const VALID_SOURCES = new Set(['app', 'cli', 'safety', 't3', 'orca', 'kettu', 'acp', 'cloud']);

/**
 * 归一化请求来源，与 Powertools normalizeUsageSource 保持一致
 * @param {unknown} source
 * @returns {string}
 */
export function normalizeUsageSource(source) {
  const value = typeof source === 'string' ? source.trim().toLowerCase() : '';
  return VALID_SOURCES.has(value) ? value : 'app';
}

function countRetryErrors(raw) {
  const retryErrors = Array.isArray(raw?.retryErrors)
    ? raw.retryErrors.filter(err => err && String(err).trim() && err !== raw?.error)
    : [];
  if (retryErrors.length > 0) return retryErrors.length;
  if (raw?.status !== 'error' && Number.isInteger(raw?.retries) && raw.retries > 0) {
    return raw.retries;
  }
  return 0;
}

function finiteNonNeg(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * 严格脱敏投影单条请求记录
 * 仅保留统计必需字段，绝不透传 projectName/projectPath/conversationId/error/retryErrors/accountEmail/deviceId
 * @param {object} raw
 * @param {Array<object>} rates
 * @returns {object | null}
 */
export function sanitizeUsageRecord(raw, rates) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Number.isFinite(raw.timestampMs) || raw.timestampMs <= 0) return null;

  const source = normalizeUsageSource(raw.source);
  const modelId = canonicalModelId(raw.model || raw.responseModel || '');
  const status = raw.status === 'success' || raw.status === 'error' || raw.status === 'recorded'
    ? raw.status
    : (finiteNonNeg(raw.outputTokens) > 0 ? 'success' : 'recorded');
  const retries = countRetryErrors(raw);
  const inputTokens = finiteNonNeg(raw.inputTokens);
  const cacheReadTokens = finiteNonNeg(raw.cacheReadTokens);
  const outputTokens = finiteNonNeg(raw.outputTokens);
  const thinkingTokens = finiteNonNeg(raw.thinkingTokens);
  const responseTokens = finiteNonNeg(raw.responseTokens);

  const costUsd = estimateRequestCost(
    {
      model: raw.model || raw.responseModel || modelId,
      modelId,
      role: raw.role,
      timestampMs: raw.timestampMs,
      inputTokens,
      cacheReadTokens,
      outputTokens
    },
    rates
  );

  return {
    timestampMs: raw.timestampMs,
    source,
    modelId,
    status,
    retries,
    inputTokens,
    cacheReadTokens,
    outputTokens,
    thinkingTokens,
    responseTokens,
    costUsd: costUsd == null ? 0 : costUsd,
    priced: costUsd != null
  };
}

function openReadOnlySqlite(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 150;');
  } catch {
    // 某些只读环境忽略 pragma，继续尝试查询
  }
  return db;
}

function waitSync(ms) {
  try {
    const sab = new SharedArrayBuffer(4);
    Atomics.wait(new Int32Array(sab), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* fallback */ }
  }
}

function readArchiveRows(dbPath, sinceMs) {
  let db;
  try {
    db = openReadOnlySqlite(dbPath);
    const stmt = sinceMs > 0
      ? db.prepare('SELECT conversation_id, id, payload FROM archive_events WHERE timestamp_ms >= ?')
      : db.prepare('SELECT conversation_id, id, payload FROM archive_events');
    const rows = sinceMs > 0 ? stmt.all(sinceMs) : stmt.all();
    return rows;
  } finally {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
  }
}

function readDbEventsRows(dbPath) {
  let db;
  try {
    db = openReadOnlySqlite(dbPath);
    return db.prepare('SELECT payload FROM cached_events').all();
  } finally {
    if (db) {
      try { db.close(); } catch { /* ignore */ }
    }
  }
}

function runWithSingleRetry(fn) {
  try {
    return fn();
  } catch {
    waitSync(120);
    return fn();
  }
}

function readLegacyJsonRecords(jsonPath, sinceMs) {
  const raw = JSON.parse(readFileSync(jsonPath, 'utf8'));
  const list = Array.isArray(raw)
    ? raw
    : (Array.isArray(raw?.records) ? raw.records : (Array.isArray(raw?.events) ? raw.events : []));
  return sinceMs > 0
    ? list.filter(r => Number.isFinite(r?.timestampMs) && r.timestampMs >= sinceMs)
    : list;
}

/**
 * 只读读取 Powertools settings.json 中的 includeCliUsage 开关（默认开启）
 * @param {string} powertoolsDataDir
 * @returns {boolean}
 */
export function readPowertoolsIncludeCli(powertoolsDataDir) {
  try {
    const files = getPowertoolsFiles({ powertoolsDataDir });
    const parsed = JSON.parse(readFileSync(files.settingsJson, 'utf8'));
    return parsed?.includeCliUsage !== false;
  } catch {
    return true;
  }
}

/**
 * 只读读取 Powertools 本机用量缓存，合并归档表与实时事件表并按 (conversationId, id) 去重；
 * 当开启 includeCliUsage 时同步只读合并 antigravity-cli 缓存；
 * 当未安装 Powertools 或缓存为空时，自动只读兜底解析 Antigravity 原生会话库（conversations/*.db）。
 * @param {object} [options]
 * @param {string} [options.home]
 * @param {string} [options.powertoolsDataDir]
 * @param {string} [options.antigravityDataDir]
 * @param {string} [options.antigravityCliDataDir]
 * @param {string} [options.nativeCacheDir]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {boolean} [options.allowNativeFallback=true]
 * @param {number} [options.sinceMs=0]
 * @param {string} [options.trackedAccount=''] - 仅统计该账号（按 Powertools account-timeline.json 归属，仅本机过滤）
 * @param {Array<object>} [options.rates]
 * @returns {{ available: boolean, source: string, reason: string, records: Array<object>, oldestTimestampMs: number | null, cliIncluded: boolean, cliRecordCount: number }}
 */
export function readPowertoolsUsage({
  home,
  powertoolsDataDir,
  antigravityDataDir,
  antigravityCliDataDir,
  nativeCacheDir,
  env = process.env,
  allowNativeFallback = true,
  sinceMs = 0,
  trackedAccount = '',
  rates
} = {}) {
  const targetAccount = normalizeAccountEmail(trackedAccount);
  const files = getPowertoolsFiles({ home, powertoolsDataDir });
  const includeCli = readPowertoolsIncludeCli(files.dataDir);
  const cliDir = includeCli
    ? getPowertoolsCliDataDir({ powertoolsDataDir: files.dataDir, home, env, antigravityCliDataDir })
    : '';
  const effectiveRates = Array.isArray(rates) && rates.length ? rates : loadPricingRates(files.dataDir);
  const merged = new Map();
  let readAnySource = false;
  let sourceLabel = 'none';
  let lastError = '';
  let cliError = '';

  const putEvent = (record, fallbackKey) => {
    if (!record || typeof record !== 'object') return;
    if (sinceMs > 0 && (!Number.isFinite(record.timestampMs) || record.timestampMs < sinceMs)) return;
    const key = record.conversationId && record.id
      ? `${record.conversationId}\0${record.id}`
      : (record.id ? `\0${record.id}` : fallbackKey);
    merged.set(key, record);
  };

  if (hasSqliteSupport && existsSync(files.usageArchiveSqlite)) {
    try {
      const rows = runWithSingleRetry(() => readArchiveRows(files.usageArchiveSqlite, sinceMs));
      for (let i = 0; i < rows.length; i++) {
        try {
          const parsed = JSON.parse(rows[i].payload);
          putEvent(parsed, `archive:${rows[i].conversation_id}:${rows[i].id}`);
        } catch {
          // 跳过单条损坏 JSON，不影响其余记录
        }
      }
      readAnySource = true;
      sourceLabel = 'sqlite-archive';
    } catch (err) {
      lastError = err?.message || 'archive-sqlite-read-failed';
    }
  }

  if (hasSqliteSupport && existsSync(files.dbEventsSqlite)) {
    try {
      const rows = runWithSingleRetry(() => readDbEventsRows(files.dbEventsSqlite));
      for (let i = 0; i < rows.length; i++) {
        try {
          const parsed = JSON.parse(rows[i].payload);
          putEvent(parsed, `live:${i}`);
        } catch {
          // 跳过单条损坏 JSON
        }
      }
      readAnySource = true;
      sourceLabel = sourceLabel === 'sqlite-archive' ? 'sqlite-merged' : 'sqlite-live';
    } catch (err) {
      if (!readAnySource) lastError = err?.message || 'db-events-sqlite-read-failed';
    }
  }

  if (includeCli && cliDir && hasSqliteSupport) {
    const cliArchiveSqlite = join(cliDir, 'usage-history-cache.sqlite');
    if (existsSync(cliArchiveSqlite)) {
      try {
        const rows = runWithSingleRetry(() => readArchiveRows(cliArchiveSqlite, sinceMs));
        for (let i = 0; i < rows.length; i++) {
          try {
            const parsed = JSON.parse(rows[i].payload);
            if (parsed && typeof parsed === 'object' && !parsed.source) {
              parsed.source = 'cli';
            }
            putEvent(parsed, `cli-archive:${rows[i].conversation_id}:${rows[i].id}`);
          } catch {
            // 跳过单条损坏 JSON
          }
        }
        readAnySource = true;
        if (sourceLabel === 'none') {
          sourceLabel = 'sqlite-archive';
        } else if (sourceLabel === 'sqlite-live') {
          sourceLabel = 'sqlite-merged';
        }
      } catch (err) {
        cliError = err?.message || 'cli-archive-sqlite-read-failed';
      }
    }

    const cliDbEventsSqlite = join(cliDir, 'db-events-cache.sqlite');
    if (existsSync(cliDbEventsSqlite)) {
      try {
        const rows = runWithSingleRetry(() => readDbEventsRows(cliDbEventsSqlite));
        for (let i = 0; i < rows.length; i++) {
          try {
            const parsed = JSON.parse(rows[i].payload);
            if (parsed && typeof parsed === 'object' && !parsed.source) {
              parsed.source = 'cli';
            }
            putEvent(parsed, `cli-live:${i}`);
          } catch {
            // 跳过单条损坏 JSON
          }
        }
        readAnySource = true;
        sourceLabel = (sourceLabel === 'sqlite-archive' || sourceLabel === 'sqlite-merged')
          ? 'sqlite-merged'
          : 'sqlite-live';
      } catch (err) {
        if (!cliError) cliError = err?.message || 'cli-db-events-sqlite-read-failed';
      }
    }
  }

  if (!readAnySource && existsSync(files.usageArchiveJson)) {
    try {
      const list = readLegacyJsonRecords(files.usageArchiveJson, sinceMs);
      for (let i = 0; i < list.length; i++) {
        putEvent(list[i], `json:${i}`);
      }
      readAnySource = true;
      sourceLabel = 'json-fallback';
    } catch (err) {
      lastError = err?.message || 'json-read-failed';
    }
  }

  if ((!readAnySource || merged.size === 0) && allowNativeFallback && hasSqliteSupport) {
    const nativeRes = readNativeAntigravityUsage({
      home,
      antigravityDataDir,
      antigravityCliDataDir,
      nativeCacheDir,
      sinceMs
    });
    if (nativeRes.available && (nativeRes.events.length > 0 || !readAnySource)) {
      merged.clear();
      for (let i = 0; i < nativeRes.events.length; i++) {
        const ev = nativeRes.events[i];
        merged.set(ev.dedupeKey || `native:${i}`, ev);
      }
      readAnySource = true;
      sourceLabel = 'antigravity-native';
      lastError = '';
    }
  }

  if (!readAnySource) {
    return {
      available: false,
      source: 'none',
      reason: lastError || cliError || (hasSqliteSupport ? 'usage-source-not-found' : 'node-sqlite-unavailable'),
      records: [],
      oldestTimestampMs: null,
      cliIncluded: includeCli,
      cliRecordCount: 0
    };
  }

  const records = [];
  let oldestTimestampMs = null;
  let cliRecordCount = 0;
  let timeline = null;
  let missingTimeline = false;
  if (targetAccount) {
    timeline = readAccountTimeline(files.dataDir);
    if (!timeline.length) {
      missingTimeline = true;
    }
  }
  for (const raw of merged.values()) {
    if (targetAccount) {
      if (missingTimeline) continue;
      if (resolveAccountAt(timeline, raw.timestampMs) !== targetAccount) continue;
    }
    const clean = sanitizeUsageRecord(raw, effectiveRates);
    if (!clean) continue;
    if (clean.source === 'cli') cliRecordCount++;
    records.push(clean);
    if (oldestTimestampMs === null || clean.timestampMs < oldestTimestampMs) {
      oldestTimestampMs = clean.timestampMs;
    }
  }
  records.sort((a, b) => a.timestampMs - b.timestampMs);

  return {
    available: true,
    source: sourceLabel,
    reason: missingTimeline ? 'account-timeline-unavailable' : '',
    records,
    oldestTimestampMs,
    cliIncluded: includeCli,
    cliRecordCount
  };
}

/**
 * 仅只读读取 Powertools settings.json 中的 language 字段
 * @param {string} powertoolsDataDir
 * @returns {string}
 */
export function readPowertoolsLanguage(powertoolsDataDir) {
  try {
    const files = getPowertoolsFiles({ powertoolsDataDir });
    const parsed = JSON.parse(readFileSync(files.settingsJson, 'utf8'));
    const lang = typeof parsed?.language === 'string' ? parsed.language.trim() : '';
    return lang || 'zh-CN';
  } catch {
    return 'zh-CN';
  }
}
