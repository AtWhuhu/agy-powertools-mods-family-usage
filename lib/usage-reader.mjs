import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { normalizeAccountEmail, readAccountTimeline, resolveAccountAt } from './account-filter.mjs';
import { readNativeAntigravityUsage, readNativeUsageFromRoots } from './native-usage-reader.mjs';
import { discoverOrcaDataDirs, expandOrcaSessionDirs, getOrcaBaseDir, getPowertoolsCliDataDir, getPowertoolsFiles } from './paths.mjs';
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
export const EXTERNAL_ACP_SOURCES = new Set(['t3', 'orca', 'kettu', 'acp']);
const EXTERNAL_DIR_RE = /^[0-9a-f]{16}$/i;
const MAX_EXTERNAL_DIRS = 64;
const MAX_EXTERNAL_JSON_BYTES = 64 * 1024 * 1024;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const WIN_DEV_NS_RE = /^\\\\[?.]\\/;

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

function safeMtimeMs(filePath) {
  try {
    return statSync(filePath).mtimeMs;
  } catch {
    return -1;
  }
}

function normalizePathKey(p, platform = process.platform) {
  const clean = typeof p === 'string' ? p : '';
  return platform === 'win32' ? clean.toLowerCase() : clean;
}

function canonicalRealPath(targetPath, platform = process.platform) {
  try {
    const resolvedReal = typeof realpathSync.native === 'function'
      ? realpathSync.native(targetPath)
      : realpathSync(targetPath);
    return normalizePathKey(resolvedReal, platform);
  } catch {
    return normalizePathKey(resolve(targetPath), platform);
  }
}

function stableAcpSourceIdForDir(dirPath, platform = process.platform) {
  const canon = canonicalRealPath(dirPath, platform);
  return `acp-${createHash('sha256').update(canon).digest('hex').slice(0, 12)}`;
}

function isUnderAntigravityDir(ptDir) {
  try {
    const appDir = dirname(dirname(ptDir));
    return basename(appDir).toLowerCase() === 'antigravity';
  } catch {
    return false;
  }
}

function normalizeFallbackEventId(id) {
  if (typeof id !== 'string' || !id) return '';
  return id.replace(/^((?:checkpoint:)?[^:]+:[^:]+:(?:[^:]+:)?)(\d+)\.\d+(:.*)?$/, '$1$2$3');
}

function readSafeJsonFile(filePath) {
  const st = lstatSync(filePath);
  if (!st.isFile() || st.isSymbolicLink() || st.size <= 0 || st.size > MAX_EXTERNAL_JSON_BYTES) {
    return null;
  }
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

function readArchiveJsonRecords(jsonPath, sinceMs) {
  const raw = readSafeJsonFile(jsonPath);
  if (!raw) return null;
  const list = Array.isArray(raw)
    ? raw
    : (Array.isArray(raw?.records) ? raw.records : (Array.isArray(raw?.events) ? raw.events : null));
  if (!list) return null;
  return sinceMs > 0
    ? list.filter(r => Number.isFinite(r?.timestampMs) && r.timestampMs >= sinceMs)
    : list;
}

function readDbEventsJsonRecords(jsonPath, sinceMs) {
  const raw = readSafeJsonFile(jsonPath);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (!Number.isInteger(raw.version) || raw.version < 1 || !raw.files || typeof raw.files !== 'object') {
    return null;
  }
  const list = [];
  for (const fileEntry of Object.values(raw.files)) {
    if (!Array.isArray(fileEntry?.events)) continue;
    for (let i = 0; i < fileEntry.events.length; i++) {
      const ev = fileEntry.events[i];
      if (!ev || typeof ev !== 'object') continue;
      if (sinceMs > 0 && (!Number.isFinite(ev.timestampMs) || ev.timestampMs < sinceMs)) continue;
      list.push(ev);
    }
  }
  return list;
}

function readDiscoveredOrcaDirs(discoveredJsonPath, platform = process.platform) {
  const result = { dirs: [], parentSessionDirs: [] };
  if (!discoveredJsonPath || !existsSync(discoveredJsonPath)) return result;
  try {
    const parsed = readSafeJsonFile(discoveredJsonPath);
    const entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
    const seenParents = new Set();
    const addParent = p => {
      const canon = canonicalRealPath(p, platform);
      if (seenParents.has(canon)) return;
      seenParents.add(canon);
      result.parentSessionDirs.push(p);
    };
    for (const entry of entries) {
      if (!entry || typeof entry.dataDir !== 'string') continue;
      if (normalizeUsageSource(entry.source) !== 'orca') continue;
      const raw = entry.dataDir.trim();
      if (!raw || raw.length > 512 || CONTROL_CHARS_RE.test(raw) || WIN_DEV_NS_RE.test(raw)) continue;
      if (!isAbsolute(raw)) continue;
      const dir = resolve(raw);
      let st;
      try {
        st = lstatSync(dir);
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
      } catch {
        continue;
      }
      let hasDirectConvs = false;
      try {
        const cSt = lstatSync(join(dir, 'conversations'));
        hasDirectConvs = cSt.isDirectory() && !cSt.isSymbolicLink();
      } catch {
        hasDirectConvs = false;
      }
      if (hasDirectConvs) {
        result.dirs.push(dir);
        if (basename(dirname(dir)).toLowerCase() === 'agy-sessions') {
          addParent(dirname(dir));
        }
      } else if (basename(dir).toLowerCase() === 'agy-sessions') {
        addParent(dir);
        result.dirs.push(...expandOrcaSessionDirs(dir, platform));
      }
    }
    return result;
  } catch {
    return result;
  }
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
 * 只读读取 Powertools settings.json 中的外部 ACP 开关（默认全部关闭）
 * @param {string} powertoolsDataDir
 * @returns {{ t3: boolean, orca: boolean, kettu: boolean, acp: boolean }}
 */
export function readPowertoolsExternalAcpOptions(powertoolsDataDir) {
  try {
    const files = getPowertoolsFiles({ powertoolsDataDir });
    const parsed = JSON.parse(readFileSync(files.settingsJson, 'utf8'));
    const all = parsed?.includeExternalAcp === true;
    return {
      t3: all || parsed?.includeT3Acp === true,
      orca: all || parsed?.includeOrcaAcp === true,
      kettu: all || parsed?.includeKettuAcp === true,
      acp: all
    };
  } catch {
    return { t3: false, orca: false, kettu: false, acp: false };
  }
}

/**
 * 只读读取 Powertools settings.json 中的 disabledAcpSourceIds 禁用列表
 * @param {string} powertoolsDataDir
 * @returns {Set<string>}
 */
export function readPowertoolsDisabledAcpSourceIds(powertoolsDataDir) {
  try {
    const files = getPowertoolsFiles({ powertoolsDataDir });
    const parsed = JSON.parse(readFileSync(files.settingsJson, 'utf8'));
    if (!Array.isArray(parsed?.disabledAcpSourceIds)) return new Set();
    return new Set(
      parsed.disabledAcpSourceIds
        .map(id => (typeof id === 'string' ? id.trim().toLowerCase() : ''))
        .filter(Boolean)
    );
  } catch {
    return new Set();
  }
}

/**
 * 判断外部 ACP 来源是否被对应开关启用
 * @param {unknown} source
 * @param {{ t3?: boolean, orca?: boolean, kettu?: boolean, acp?: boolean }} opts
 * @returns {boolean}
 */
export function isExternalSourceEnabled(source, opts) {
  if (!opts || typeof opts !== 'object') return false;
  const norm = typeof source === 'string' ? source.trim().toLowerCase() : '';
  if (norm === 't3') return opts.t3 === true;
  if (norm === 'orca') return opts.orca === true;
  if (norm === 'kettu') return opts.kettu === true;
  if (norm === 'acp') return opts.acp === true;
  return false;
}

function readPowertoolsCacheDir({
  dir,
  sinceMs = 0,
  prefix = '',
  emitRecord
}) {
  const archiveSqlite = join(dir, 'usage-history-cache.sqlite');
  const archiveJson = join(dir, 'usage-history-cache.json');
  const liveSqlite = join(dir, 'db-events-cache.sqlite');
  const liveJson = join(dir, 'db-events-cache.json');

  const status = {
    readAny: false,
    readArchiveSqlite: false,
    readLiveSqlite: false,
    readArchiveJson: false,
    readLiveJson: false,
    lastError: ''
  };

  const readArchiveSqlite = () => {
    if (!hasSqliteSupport || !existsSync(archiveSqlite)) return;
    try {
      const rows = runWithSingleRetry(() => readArchiveRows(archiveSqlite, sinceMs));
      for (let i = 0; i < rows.length; i++) {
        try {
          const parsed = JSON.parse(rows[i].payload);
          emitRecord(parsed, `${prefix}archive:${rows[i].conversation_id}:${rows[i].id}`);
        } catch {
          // 跳过单条损坏 JSON，不影响其余记录
        }
      }
      status.readAny = true;
      status.readArchiveSqlite = true;
    } catch (err) {
      if (!status.lastError) status.lastError = err?.message || 'archive-sqlite-read-failed';
    }
  };

  const readArchiveJson = () => {
    if (!existsSync(archiveJson)) return;
    try {
      const list = readArchiveJsonRecords(archiveJson, sinceMs);
      if (list) {
        for (let i = 0; i < list.length; i++) {
          emitRecord(list[i], `${prefix}json:${i}`);
        }
        status.readAny = true;
        status.readArchiveJson = true;
      }
    } catch (err) {
      if (!status.lastError) status.lastError = err?.message || 'json-read-failed';
    }
  };

  const readLiveSqlite = () => {
    if (!hasSqliteSupport || !existsSync(liveSqlite)) return;
    try {
      const rows = runWithSingleRetry(() => readDbEventsRows(liveSqlite));
      for (let i = 0; i < rows.length; i++) {
        try {
          const parsed = JSON.parse(rows[i].payload);
          emitRecord(parsed, `${prefix}live:${i}`);
        } catch {
          // 跳过单条损坏 JSON
        }
      }
      status.readAny = true;
      status.readLiveSqlite = true;
    } catch (err) {
      if (!status.lastError) status.lastError = err?.message || 'db-events-sqlite-read-failed';
    }
  };

  const readLiveJson = () => {
    if (!existsSync(liveJson)) return;
    try {
      const list = readDbEventsJsonRecords(liveJson, sinceMs);
      if (list) {
        for (let i = 0; i < list.length; i++) {
          emitRecord(list[i], `${prefix}djson:${i}`);
        }
        status.readAny = true;
        status.readLiveJson = true;
      }
    } catch (err) {
      if (!status.lastError) status.lastError = err?.message || 'db-events-json-read-failed';
    }
  };

  // 若 .sqlite 与 .json 同时存在，按修改时间从旧到新读取，保证更新的缓存覆盖旧记录
  if (safeMtimeMs(archiveSqlite) > safeMtimeMs(archiveJson)) {
    readArchiveJson();
    readArchiveSqlite();
  } else {
    readArchiveSqlite();
    readArchiveJson();
  }

  if (safeMtimeMs(liveSqlite) > safeMtimeMs(liveJson)) {
    readLiveJson();
    readLiveSqlite();
  } else {
    readLiveSqlite();
    readLiveJson();
  }

  return status;
}

/**
 * 只读读取 Powertools 本机用量缓存（兼容 .sqlite 与新版 .json 归档/实时缓存），并按 (conversationId, id) 去重；
 * 当开启 includeCliUsage 时同步只读合并 antigravity-cli 缓存；
 * 当开启外部 ACP 开关时同步只读合并 external/<hash>/ 缓存（遵循 disabledAcpSourceIds），
 * 并在启用 Orca 时实时只读补充 Orca 原生会话库中尚未刷新到缓存的新记录；
 * 当未安装 Powertools 或缓存为空时，自动只读兜底解析 Antigravity 原生会话库（conversations/*.db）。
 * @param {object} [options]
 * @param {string} [options.home]
 * @param {string} [options.powertoolsDataDir]
 * @param {string} [options.antigravityDataDir]
 * @param {string} [options.antigravityCliDataDir]
 * @param {string | false | null} [options.orcaDataDir]
 * @param {string} [options.platform]
 * @param {string} [options.nativeCacheDir]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {boolean} [options.allowNativeFallback=true]
 * @param {number} [options.sinceMs=0]
 * @param {string} [options.trackedAccount=''] - 仅统计该账号（按 Powertools account-timeline.json 归属，仅本机过滤）
 * @param {Array<object>} [options.rates]
 * @returns {{ available: boolean, source: string, reason: string, records: Array<object>, oldestTimestampMs: number | null, cliIncluded: boolean, cliRecordCount: number, externalIncluded: boolean, externalRecordCount: number }}
 */
export function readPowertoolsUsage({
  home,
  powertoolsDataDir,
  antigravityDataDir,
  antigravityCliDataDir,
  orcaDataDir,
  platform = process.platform,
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
  const externalOpts = readPowertoolsExternalAcpOptions(files.dataDir);
  const disabledAcpSourceIds = readPowertoolsDisabledAcpSourceIds(files.dataDir);
  const explicitOrcaDir = typeof orcaDataDir === 'string' && orcaDataDir.trim() ? orcaDataDir.trim() : '';
  const orcaEnabled = orcaDataDir !== false && orcaDataDir !== null && (Boolean(explicitOrcaDir) || externalOpts.orca);
  const externalIncluded = externalOpts.t3 || orcaEnabled || externalOpts.kettu || externalOpts.acp;
  const effectiveRates = Array.isArray(rates) && rates.length ? rates : loadPricingRates(files.dataDir);
  const merged = new Map();
  const seenEventIds = new Set();
  let readAnySource = false;
  let readAnySqliteArchive = false;
  let readAnySqliteLive = false;
  let readAnyJsonArchive = false;
  let readAnyJsonLive = false;
  let lastError = '';
  let cliError = '';
  let externalError = '';

  const trackEventId = rawId => {
    if (typeof rawId !== 'string' || !rawId) return;
    seenEventIds.add(rawId);
    const norm = normalizeFallbackEventId(rawId);
    if (norm && norm !== rawId) seenEventIds.add(norm);
  };

  const putEvent = (record, fallbackKey) => {
    if (!record || typeof record !== 'object') return;
    if (sinceMs > 0 && (!Number.isFinite(record.timestampMs) || record.timestampMs < sinceMs)) return;
    const key = record.conversationId && record.id
      ? `${record.conversationId}\0${record.id}`
      : (record.id ? `\0${record.id}` : fallbackKey);
    merged.set(key, record);
    trackEventId(record.id);
  };

  const recordCacheFlags = st => {
    if (st.readAny) readAnySource = true;
    if (st.readArchiveSqlite) readAnySqliteArchive = true;
    if (st.readLiveSqlite) readAnySqliteLive = true;
    if (st.readArchiveJson) readAnyJsonArchive = true;
    if (st.readLiveJson) readAnyJsonLive = true;
  };

  // 1. 主目录 Powertools 缓存（同时兼容 .sqlite 与新版 .json 归档/实时缓存）
  const mainStatus = readPowertoolsCacheDir({
    dir: files.dataDir,
    sinceMs,
    prefix: '',
    emitRecord: putEvent
  });
  recordCacheFlags(mainStatus);
  if (mainStatus.lastError) lastError = mainStatus.lastError;

  // 2. CLI Powertools 缓存（同时兼容 .sqlite 与新版 .json 归档/实时缓存）
  if (includeCli && cliDir) {
    const cliStatus = readPowertoolsCacheDir({
      dir: cliDir,
      sinceMs,
      prefix: 'cli-',
      emitRecord: (record, fallbackKey) => {
        if (!record || typeof record !== 'object' || Array.isArray(record)) return;
        putEvent(record.source ? record : { ...record, source: 'cli' }, fallbackKey);
      }
    });
    recordCacheFlags(cliStatus);
    if (cliStatus.lastError) cliError = cliStatus.lastError;
  }

  // 计算已知的 Orca agy-sessions 父目录及有效禁用集合（禁用父目录 ID 时连带跳过其所有 <32hex> 子会话）
  const canDiscoverHostOrca = Boolean(
    explicitOrcaDir ||
    (typeof env?.ORCA_ANTIGRAVITY_DATA_DIR === 'string' && env.ORCA_ANTIGRAVITY_DATA_DIR.trim()) ||
    !powertoolsDataDir ||
    isUnderAntigravityDir(files.dataDir)
  );
  const discoveredOrca = (externalIncluded || orcaEnabled)
    ? readDiscoveredOrcaDirs(files.discoveredAcpDirsJson, platform)
    : { dirs: [], parentSessionDirs: [] };
  const effectiveDisabledAcpSourceIds = new Set(disabledAcpSourceIds);
  if (disabledAcpSourceIds.size > 0 && (externalIncluded || orcaEnabled)) {
    const knownParentSessionDirs = [...discoveredOrca.parentSessionDirs];
    if (canDiscoverHostOrca) {
      knownParentSessionDirs.push(join(getOrcaBaseDir({ home, env, platform }), 'agy-sessions'));
    }
    const checkedParents = new Set();
    for (const pDir of knownParentSessionDirs) {
      const pCanon = canonicalRealPath(pDir, platform);
      if (checkedParents.has(pCanon)) continue;
      checkedParents.add(pCanon);
      const pId = stableAcpSourceIdForDir(pDir, platform);
      if (!disabledAcpSourceIds.has(pId)) continue;
      for (const childDir of expandOrcaSessionDirs(pDir, platform)) {
        effectiveDisabledAcpSourceIds.add(stableAcpSourceIdForDir(childDir, platform));
      }
    }
  }

  // 3. 外部 ACP（Orca/T3/Kettu/ACP）缓存目录（external/<16hex>/，遵循 disabledAcpSourceIds，含 Orca 父目录级联）
  if (externalIncluded) {
    const externalRoot = join(files.dataDir, 'external');
    let dirNames = [];
    try {
      dirNames = readdirSync(externalRoot, { withFileTypes: true })
        .filter(e => e.isDirectory() && EXTERNAL_DIR_RE.test(e.name))
        .map(e => e.name)
        .sort((a, b) => a.localeCompare(b))
        .slice(0, MAX_EXTERNAL_DIRS);
    } catch {
      dirNames = [];
    }

    const effectiveExtOpts = { ...externalOpts, orca: orcaEnabled };
    const putExternalRecord = (rec, fallbackKey) => {
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return;
      const normSource = normalizeUsageSource(rec.source);
      const extSource = EXTERNAL_ACP_SOURCES.has(normSource) ? normSource : 't3';
      if (!isExternalSourceEnabled(extSource, effectiveExtOpts)) return;
      putEvent(rec.source === extSource ? rec : { ...rec, source: extSource }, fallbackKey);
    };

    for (const dirName of dirNames) {
      const acpId = `acp-${dirName.slice(0, 12).toLowerCase()}`;
      if (effectiveDisabledAcpSourceIds.has(acpId)) continue;
      const extDir = join(externalRoot, dirName);
      try {
        const st = lstatSync(extDir);
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
      } catch {
        continue;
      }

      const extStatus = readPowertoolsCacheDir({
        dir: extDir,
        sinceMs,
        prefix: `ext:${dirName}:`,
        emitRecord: putExternalRecord
      });
      recordCacheFlags(extStatus);
      if (extStatus.lastError && !externalError) externalError = extStatus.lastError;
    }
  }

  let sourceLabel = 'none';
  if (readAnySqliteArchive || readAnySqliteLive) {
    sourceLabel = (readAnySqliteArchive && readAnySqliteLive)
      ? 'sqlite-merged'
      : (readAnySqliteArchive ? 'sqlite-archive' : 'sqlite-live');
  } else if (readAnyJsonArchive || readAnyJsonLive) {
    sourceLabel = (readAnyJsonArchive && readAnyJsonLive)
      ? 'json-merged'
      : 'json-fallback';
  }

  // 4. 启用 Orca 时，实时只读补充本地 Orca 会话库中尚未刷新到 Powertools external/ 的新记录并严格去重
  if (allowNativeFallback && hasSqliteSupport && orcaEnabled) {
    const orcaDirCandidates = [];
    if (canDiscoverHostOrca) {
      orcaDirCandidates.push(...discoverOrcaDataDirs({ home, env, platform, orcaDataDir }));
    }
    orcaDirCandidates.push(...discoveredOrca.dirs);

    const seenOrcaCanon = new Set();
    const orcaRoots = [];
    for (const dir of orcaDirCandidates) {
      const canon = canonicalRealPath(dir, platform);
      if (seenOrcaCanon.has(canon)) continue;
      seenOrcaCanon.add(canon);
      const acpId = stableAcpSourceIdForDir(dir, platform);
      if (effectiveDisabledAcpSourceIds.has(acpId)) continue;
      if (basename(dirname(dir)).toLowerCase() === 'agy-sessions') {
        const parentAcpId = stableAcpSourceIdForDir(dirname(dir), platform);
        if (effectiveDisabledAcpSourceIds.has(parentAcpId)) continue;
      }
      orcaRoots.push({ dir, source: 'orca' });
    }

    if (orcaRoots.length > 0) {
      const orcaNative = readNativeUsageFromRoots({
        roots: orcaRoots,
        nativeCacheDir,
        sinceMs,
        pruneMissingOnly: true
      });
      if (orcaNative.available) {
        for (let i = 0; i < orcaNative.events.length; i++) {
          const ev = orcaNative.events[i];
          const dk = typeof ev.dedupeKey === 'string' ? ev.dedupeKey : '';
          const normDk = normalizeFallbackEventId(dk);
          if (dk && (seenEventIds.has(dk) || (normDk && seenEventIds.has(normDk)))) {
            continue;
          }
          const key = dk ? `orca-native\0${dk}` : `orca-native:${i}`;
          if (!merged.has(key)) {
            merged.set(key, { ...ev, source: 'orca', unattributedExternal: true });
            trackEventId(dk);
          }
        }
        if (!readAnySource && orcaNative.events.length > 0) {
          readAnySource = true;
          sourceLabel = 'antigravity-native';
          lastError = '';
        }
      }
    }
  }

  // 5. 无 Powertools 缓存或缓存为空时，走完整原生会话库兜底（未装 Powertools 时同时发现 Orca 会话）
  if ((!readAnySource || merged.size === 0) && allowNativeFallback && hasSqliteSupport) {
    const includeOrcaInFallback = orcaDataDir === false || orcaDataDir === null
      ? false
      : (existsSync(files.settingsJson) ? orcaEnabled : true);
    const nativeRes = readNativeAntigravityUsage({
      home,
      env,
      platform,
      antigravityDataDir,
      antigravityCliDataDir,
      includeOrca: includeOrcaInFallback,
      orcaDataDir,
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
      reason: lastError || cliError || externalError || (hasSqliteSupport ? 'usage-source-not-found' : 'node-sqlite-unavailable'),
      records: [],
      oldestTimestampMs: null,
      cliIncluded: includeCli,
      cliRecordCount: 0,
      externalIncluded,
      externalRecordCount: 0
    };
  }

  const records = [];
  let oldestTimestampMs = null;
  let cliRecordCount = 0;
  let externalRecordCount = 0;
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
      let owner = normalizeAccountEmail(raw.accountEmail);
      if (!owner) {
        if (EXTERNAL_ACP_SOURCES.has(normalizeUsageSource(raw.source)) || raw.unattributedExternal === true) {
          owner = '';
        } else {
          owner = missingTimeline ? '' : resolveAccountAt(timeline, raw.timestampMs);
        }
      }
      if (owner !== targetAccount) continue;
    }
    const clean = sanitizeUsageRecord(raw, effectiveRates);
    if (!clean) continue;
    if (clean.source === 'cli') cliRecordCount++;
    if (EXTERNAL_ACP_SOURCES.has(clean.source)) externalRecordCount++;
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
    cliRecordCount,
    externalIncluded,
    externalRecordCount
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
