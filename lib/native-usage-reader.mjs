import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { discoverOrcaDataDirs, getAntigravityDataDirs } from './paths.mjs';
import { fields, first, milliseconds, nested, string } from './protobuf.mjs';

let DatabaseSync;
try {
  ({ DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
    || createRequire(import.meta.url)('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const hasSqlite = typeof DatabaseSync === 'function';

const DB_FILE_NAME_RE = /\.db$/i;
const MAX_STAGE_ATTEMPTS = 3;
const ROLLBACK_JOURNAL_HEADER_BYTES = 28;
const DEFAULT_MAX_STAGE_BYTES = 64 * 1024 * 1024;
const STAGE_COPY_CHUNK_BYTES = 64 * 1024;
const CACHE_SCHEMA_VERSION = 1;
const CACHE_FILE_NAME = 'native-usage-cache.json';

// 已核实的 Antigravity 模型枚举表（用于在模型名字段缺失时补全名称）
export const KNOWN_MODEL_ENUMS = new Map([
  [342, 'GPT-OSS 120B (Medium)'],
  [1016, 'Gemini 3.1 Pro (High)'],
  [1026, 'Claude Opus 4.6 (Thinking)'],
  [1035, 'Claude Sonnet 4.6 (Thinking)'],
  [1071, 'Gemini 3.6 Flash (High)'],
  [1132, 'Gemini 3.5 Flash (High)'],
  [1298, 'Gemini 3.7 Flash'],
  [1318, 'Gemini 3.8 Flash (High)'],
  [1319, 'Gemini 3.8 Flash (Medium)'],
  [1320, 'Gemini 3.8 Flash'],
  [1401, 'Claude Opus 5.5 (Medium)'],
  [1402, 'Claude Opus 5.5 (High)'],
  [1417, 'Gemini Argon (High)'],
  [1418, 'Gemini Argon (Medium)'],
  [1419, 'Gemini Argon (Low)'],
  [1427, 'Gemini Carbon (High)'],
  [1437, 'Gemini Carbon (Medium)'],
  [1525, 'Gemini Hydrogen (High)'],
  [1526, 'Gemini Hydrogen (Medium)'],
  [1527, 'Gemini Hydrogen (Low)'],
  [1528, 'Gemini Hydrogen (XHigh)'],
  [1530, 'Gemini Hydrogen (High)'],
  [1531, 'Gemini Hydrogen (XHigh)'],
  [1532, 'Gemini Neon (High)'],
  [1533, 'Gemini Neon (Medium)'],
  [1535, 'Gemini Neon (XHigh)'],
  [1537, 'Orchestrator (Neon)'],
  [1667, 'Orchestrator (Carbon)'],
  [1668, 'Orchestrator (Argon)'],
  [1669, 'Gemini Hydrogen (Orchestrator)']
]);

const memoryCaches = new Map();

function fileStamp(filePath) {
  try {
    const stat = statSync(filePath);
    return stat.isFile() ? `${stat.mtimeMs}:${stat.size}` : '';
  } catch {
    return '';
  }
}

function walFileStamp(walPath) {
  try {
    const stat = statSync(walPath);
    return stat.size > 0 ? `${stat.mtimeMs}:${stat.size}` : '';
  } catch (error) {
    return error && (error.code === 'ENOENT' || error.code === 'ENOTDIR') ? '' : null;
  }
}

function sourceFileState(filePath) {
  try {
    const s = statSync(filePath);
    if (!s.isFile()) return null;
    return {
      sig: `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`,
      mtimeMs: s.mtimeMs,
      size: s.size
    };
  } catch (error) {
    return error && (error.code === 'ENOENT' || error.code === 'ENOTDIR') ? 'missing' : null;
  }
}

function rollbackJournalState(journalPath) {
  let st;
  try {
    st = lstatSync(journalPath);
  } catch (error) {
    return error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')
      ? { active: false, sig: 'missing' }
      : { active: true, sig: null };
  }
  if (!st.isFile()) return { active: true, sig: null };
  const sig = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
  if (st.size === 0) return { active: false, sig };
  if (st.size < ROLLBACK_JOURNAL_HEADER_BYTES) return { active: true, sig };
  const buf = Buffer.alloc(ROLLBACK_JOURNAL_HEADER_BYTES);
  let fd;
  try {
    fd = openSync(journalPath, 'r');
    if (readSync(fd, buf, 0, ROLLBACK_JOURNAL_HEADER_BYTES, 0) < ROLLBACK_JOURNAL_HEADER_BYTES) {
      return { active: true, sig };
    }
  } catch {
    return { active: true, sig: null };
  } finally {
    if (fd !== undefined) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
  return { active: buf.some(byte => byte !== 0), sig };
}

function copyFileBounded(src, dest, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes < 0) {
    const err = new Error('Stage snapshot byte budget exceeded');
    err.code = 'STAGE_BUDGET_EXCEEDED';
    throw err;
  }
  let inFd;
  let outFd;
  let copied = 0;
  const buf = Buffer.allocUnsafe(Math.min(STAGE_COPY_CHUNK_BYTES, Math.max(1024, Math.floor(maxBytes) + 1)));
  try {
    inFd = openSync(src, 'r');
    outFd = openSync(dest, 'w', 0o600);
    while (true) {
      const toRead = Math.min(buf.length, Math.max(1, maxBytes - copied + 1));
      const n = readSync(inFd, buf, 0, toRead, null);
      if (n <= 0) break;
      copied += n;
      if (copied > maxBytes) {
        const err = new Error('Stage snapshot byte budget exceeded');
        err.code = 'STAGE_BUDGET_EXCEEDED';
        throw err;
      }
      let offset = 0;
      while (offset < n) {
        offset += writeSync(outFd, buf, offset, n - offset);
      }
    }
    return copied;
  } finally {
    if (inFd !== undefined) { try { closeSync(inFd); } catch { /* ignore */ } }
    if (outFd !== undefined) { try { closeSync(outFd); } catch { /* ignore */ } }
  }
}

function openReadOnlyNoSidecarWrites(dbPath, {
  walStamp = '',
  maxStageBytes = DEFAULT_MAX_STAGE_BYTES
} = {}) {
  const walPath = `${dbPath}-wal`;
  const journalPath = `${dbPath}-journal`;
  const journalInitial = rollbackJournalState(journalPath);
  if (journalInitial.active) {
    throw new Error('Active SQLite rollback journal');
  }

  // 无活跃 WAL 时以 immutable=1 只读打开，绝对不会产生 -shm/-wal 副作用文件
  if (walStamp === '') {
    const dbBefore = sourceFileState(dbPath);
    const walBefore = sourceFileState(walPath);
    if (!dbBefore || dbBefore === 'missing') {
      throw new Error('Unstable SQLite source before immutable open');
    }
    if (walBefore === 'missing' || (walBefore && walBefore.size === 0)) {
      const journalCheck = rollbackJournalState(journalPath);
      if (journalCheck.active || journalCheck.sig !== journalInitial.sig) {
        throw new Error('Unstable SQLite rollback journal before immutable open');
      }
      const snapshotStamp = `${dbBefore.mtimeMs}:${dbBefore.size}|`;
      const uri = `${pathToFileURL(dbPath).href}?mode=ro&immutable=1`;
      return {
        db: new DatabaseSync(uri, { readOnly: true }),
        cleanup: null,
        snapshotStamp,
        verifyConsistent: () => {
          const journalAfter = rollbackJournalState(journalPath);
          if (journalAfter.active || journalAfter.sig !== journalInitial.sig) return false;
          const walAfter = sourceFileState(walPath);
          if (!walAfter || (walAfter !== 'missing' && walAfter.size > 0)) return false;
          const dbAfter = sourceFileState(dbPath);
          return Boolean(dbAfter && dbAfter !== 'missing' && dbAfter.sig === dbBefore.sig);
        }
      };
    }
  }

  // 存在活跃 WAL 时拷贝到临时目录后再打开读取，避免触碰 Antigravity 原始库文件
  const stageDir = mkdtempSync(join(tmpdir(), 'fu-ro-db-'));
  const stagedPath = join(stageDir, 'db.sqlite');
  const stagedWalPath = `${stagedPath}-wal`;
  try {
    for (let attempt = 0; attempt < MAX_STAGE_ATTEMPTS; attempt++) {
      const journalBefore = rollbackJournalState(journalPath);
      if (journalBefore.active) continue;
      const dbBefore = sourceFileState(dbPath);
      const walBefore = sourceFileState(walPath);
      if (!dbBefore || dbBefore === 'missing' || !walBefore) {
        throw new Error('Unstable SQLite source before staging');
      }
      const walSize = walBefore === 'missing' ? 0 : walBefore.size;
      if (dbBefore.size + walSize > maxStageBytes) {
        const err = new Error('Stage snapshot byte budget exceeded');
        err.code = 'STAGE_BUDGET_EXCEEDED';
        throw err;
      }
      let copiedBytes = 0;
      try {
        copiedBytes += copyFileBounded(dbPath, stagedPath, maxStageBytes);
        if (walBefore !== 'missing') {
          copyFileBounded(walPath, stagedWalPath, maxStageBytes - copiedBytes);
        } else {
          rmSync(stagedWalPath, { force: true });
        }
      } catch (error) {
        rmSync(stagedPath, { force: true });
        rmSync(stagedWalPath, { force: true });
        if (error?.code === 'ENOENT') continue;
        throw error;
      }
      const journalAfter = rollbackJournalState(journalPath);
      const dbAfter = sourceFileState(dbPath);
      const walAfter = sourceFileState(walPath);
      const walMatches = walBefore === 'missing'
        ? walAfter === 'missing'
        : Boolean(walAfter && walAfter !== 'missing' && walBefore.sig === walAfter.sig);
      if (
        !journalAfter.active &&
        journalAfter.sig === journalBefore.sig &&
        dbAfter &&
        dbAfter !== 'missing' &&
        dbBefore.sig === dbAfter.sig &&
        walMatches
      ) {
        const walPart = walBefore !== 'missing' && walBefore.size > 0
          ? `${walBefore.mtimeMs}:${walBefore.size}`
          : '';
        return {
          db: new DatabaseSync(stagedPath),
          cleanup: () => { try { rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ } },
          verifyConsistent: null,
          snapshotStamp: `${dbBefore.mtimeMs}:${dbBefore.size}|${walPart}`
        };
      }
      rmSync(stagedPath, { force: true });
      rmSync(stagedWalPath, { force: true });
    }
    throw new Error('SQLite source changed during staging');
  } catch (error) {
    try { rmSync(stageDir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }
}

function decodeStepIndices(gen) {
  return (gen.get(2) || []).flatMap(value => {
    if (typeof value === 'number') return [value];
    const indices = [];
    let index = 0;
    let shift = 0;
    for (const byte of value) {
      index |= (byte & 127) << shift;
      if (byte & 128) {
        shift += 7;
      } else {
        indices.push(index);
        index = 0;
        shift = 0;
      }
    }
    return indices;
  });
}

function decodeGenerationStats(bytes) {
  const gen = fields(bytes);
  const chat = nested(gen, 1);
  const plannerConfig = nested(gen, 3);
  const planExecute = nested(plannerConfig, 60);
  const usage = nested(chat, 4);
  const modelEnum = first(chat, 3, 0) || null;
  const executionModelEnum = first(planExecute, 1, 0) || null;
  const responseModel = string(chat, 19);
  const modelName = string(chat, 21) || responseModel || KNOWN_MODEL_ENUMS.get(modelEnum) || '';
  const hasError = Boolean(string(gen, 5));

  let requestId = '';
  for (const entryBytes of chat.get(20) || []) {
    try {
      const entry = fields(entryBytes);
      if (string(entry, 1) === 'request_id') {
        requestId = string(entry, 2);
        break;
      }
    } catch { /* ignore malformed metadata pair */ }
  }

  const retryErrorCount = (chat.get(17) || []).reduce((count, entryBytes) => {
    try {
      const msg = string(fields(entryBytes), 3);
      return msg && msg.trim() ? count + 1 : count;
    } catch {
      return count;
    }
  }, 0);
  const rawRetries = first(chat, 14, 0);
  const retries = retryErrorCount > 0
    ? retryErrorCount
    : (!hasError && Number.isInteger(rawRetries) && rawRetries > 0 ? rawRetries : 0);

  return {
    executionId: string(gen, 4),
    stepIndices: decodeStepIndices(gen),
    modelName,
    responseModel,
    modelEnum,
    executionModelEnum,
    role: executionModelEnum ? (modelEnum === executionModelEnum ? 'execution' : 'planner') : '',
    inputTokens: first(usage, 2, 0),
    cacheReadTokens: first(usage, 5, 0),
    outputTokens: first(usage, 3, 0),
    thinkingTokens: first(usage, 9, 0),
    responseTokens: first(usage, 10, 0),
    requestId,
    hasError,
    retries
  };
}

function parseConversationDb(db, conversationId, source) {
  db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=500;');

  const generations = [];
  const coveredSteps = new Set();
  const coveredRequestIds = new Set();

  let genRows = [];
  try {
    genRows = db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').all();
  } catch {
    return [];
  }
  for (const row of genRows) {
    try {
      const g = { index: row.idx, ...decodeGenerationStats(row.data) };
      generations.push(g);
      for (const si of g.stepIndices) coveredSteps.add(si);
      if (g.requestId) coveredRequestIds.add(g.requestId);
    } catch { /* skip incomplete record */ }
  }

  const genModelsByStep = [];
  for (const g of generations) {
    const resolved = g.modelName || KNOWN_MODEL_ENUMS.get(g.modelEnum);
    if (!resolved) continue;
    const maxStep = g.stepIndices.length ? Math.max(...g.stepIndices) : -1;
    genModelsByStep.push({ step: maxStep, genIndex: g.index, modelEnum: g.modelEnum, modelName: resolved });
  }
  const resolvePrecedingModel = (stepIdx, modelEnum) => {
    let best = null;
    let matchingEnum = null;
    const later = (a, b) => !b || a.step > b.step || (a.step === b.step && a.genIndex > b.genIndex);
    for (const item of genModelsByStep) {
      if (item.step < 0 || item.step >= stepIdx) continue;
      if (later(item, best)) best = item;
      if (modelEnum && item.modelEnum === modelEnum && later(item, matchingEnum)) matchingEnum = item;
    }
    return matchingEnum?.modelName || KNOWN_MODEL_ENUMS.get(modelEnum) || best?.modelName || '';
  };

  const times = new Map();
  const checkpointRows = [];
  try {
    const cols = db.prepare('PRAGMA table_info(steps)').all().map(col => col.name);
    const hasStepType = cols.includes('step_type');
    const hasStatus = cols.includes('status');
    const stepQuery = hasStepType
      ? `SELECT idx, step_type${hasStatus ? ', status' : ''}, metadata FROM steps ORDER BY idx`
      : 'SELECT idx, metadata FROM steps ORDER BY idx';
    for (const row of db.prepare(stepQuery).all()) {
      try {
        const f = fields(row.metadata);
        const createdMs = milliseconds(first(f, 1));
        const finishedMs = milliseconds(first(f, 7));
        const completedMs = milliseconds(first(f, 8));
        const startedMs = milliseconds(first(f, 32));
        times.set(row.idx, { createdMs, finishedMs, completedMs, startedMs });
        if (hasStepType && row.step_type === 23) {
          checkpointRows.push({
            idx: row.idx,
            metaFields: f,
            createdMs,
            finishedMs,
            completedMs,
            startedMs
          });
        }
      } catch { /* ignore malformed step metadata */ }
    }
  } catch { /* steps table may be absent on minimal DBs */ }

  const knownExecutionEnum = generations.find(g => g.executionModelEnum)?.executionModelEnum || null;
  const events = [];

  for (const g of generations) {
    if (!g.modelName && !g.hasError && g.outputTokens <= 0 && g.inputTokens <= 0 && g.cacheReadTokens <= 0) {
      continue;
    }
    const stepTimes = g.stepIndices.map(index => times.get(index)).filter(Boolean);
    const createdCandidates = stepTimes.map(t => t.createdMs).filter(Number.isFinite);
    let timestampMs = createdCandidates.length ? Math.min(...createdCandidates) : null;
    if (timestampMs === null) {
      const fallbackCandidates = stepTimes
        .flatMap(t => [t.startedMs, t.completedMs, t.finishedMs])
        .filter(Number.isFinite);
      timestampMs = fallbackCandidates.length ? Math.min(...fallbackCandidates) : null;
    }
    if (!Number.isFinite(timestampMs) || timestampMs <= 0) continue;

    const role = g.role || (knownExecutionEnum && g.modelEnum ? (g.modelEnum === knownExecutionEnum ? 'execution' : 'planner') : '');
    const status = g.hasError ? 'error' : (g.outputTokens > 0 ? 'success' : 'recorded');
    const dedupeKey = g.requestId || `${conversationId}:${g.executionId}:${g.index}:${Math.floor(timestampMs)}:${g.modelName}`;

    // 仅保留脱敏统计最小字段，绝不写入 conversationId/projectPath/error/retryErrors/email
    events.push({
      dedupeKey,
      timestampMs,
      source,
      model: g.modelName,
      responseModel: g.responseModel || '',
      role,
      status,
      retries: g.retries,
      inputTokens: Math.max(0, Number(g.inputTokens) || 0),
      cacheReadTokens: Math.max(0, Number(g.cacheReadTokens) || 0),
      outputTokens: Math.max(0, Number(g.outputTokens) || 0),
      thinkingTokens: Math.max(0, Number(g.thinkingTokens) || 0),
      responseTokens: Math.max(0, Number(g.responseTokens) || 0)
    });
  }

  for (const row of checkpointRows) {
    if (coveredSteps.has(row.idx)) continue;
    const f = row.metaFields;
    const usage9 = f.has(9) ? nested(f, 9) : null;
    const hasUsage9 = Boolean(
      usage9 && usage9.size &&
      (first(usage9, 2, 0) > 0 || first(usage9, 3, 0) > 0 || first(usage9, 5, 0) > 0)
    );
    const usage = hasUsage9 ? usage9 : (f.has(28) ? nested(nested(f, 28), 2) : null);
    if (!usage || !usage.size) continue;

    const modelEnum = first(usage, 1, 0) || null;
    const inputTokens = Math.max(0, Number(first(usage, 2, 0)) || 0);
    const outputTokens = Math.max(0, Number(first(usage, 3, 0)) || 0);
    const cacheReadTokens = Math.max(0, Number(first(usage, 5, 0)) || 0);
    if (inputTokens <= 0 && outputTokens <= 0 && cacheReadTokens <= 0) continue;

    const requestId = string(usage, 7) || string(usage, 11) || string(f, 35) || '';
    if (requestId && coveredRequestIds.has(requestId)) continue;
    if (requestId) coveredRequestIds.add(requestId);

    const endMs = row.completedMs ?? row.finishedMs;
    const startAnchorMs = Number.isFinite(row.createdMs) ? row.createdMs : row.startedMs;
    const timestampMs = Number.isFinite(startAnchorMs) ? startAnchorMs : (Number.isFinite(endMs) ? endMs : null);
    if (!Number.isFinite(timestampMs) || timestampMs <= 0) continue;

    const modelName = resolvePrecedingModel(row.idx, modelEnum);
    events.push({
      dedupeKey: requestId || `checkpoint:${conversationId}:${row.idx}:${Math.floor(timestampMs)}`,
      timestampMs,
      source,
      model: modelName,
      responseModel: '',
      role: 'checkpoint',
      status: outputTokens > 0 ? 'success' : 'recorded',
      retries: 0,
      inputTokens,
      cacheReadTokens,
      outputTokens,
      thinkingTokens: Math.max(0, Number(first(usage, 9, 0)) || 0),
      responseTokens: Math.max(0, Number(first(usage, 10, 0)) || 0)
    });
  }

  return events;
}

function readSingleConversationDb(dbPath, conversationId, source, walStamp) {
  for (let attempt = 0; attempt < MAX_STAGE_ATTEMPTS; attempt++) {
    let db;
    let cleanup = null;
    let verifyConsistent = null;
    let snapshotStamp = null;
    try {
      const attemptWalStamp = attempt === 0 ? walStamp : walFileStamp(`${dbPath}-wal`);
      ({ db, cleanup, verifyConsistent, snapshotStamp } = openReadOnlyNoSidecarWrites(dbPath, {
        walStamp: attemptWalStamp
      }));
      const events = parseConversationDb(db, conversationId, source);
      if (verifyConsistent && !verifyConsistent()) {
        continue;
      }
      return { events, snapshotStamp };
    } catch {
      return null;
    } finally {
      try { db?.close(); } catch { /* ignore */ }
      cleanup?.();
    }
  }
  return null;
}

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

function loadCacheState(cacheKey, cacheFilePath) {
  const existing = memoryCaches.get(cacheKey);
  if (existing) return existing;

  let loaded = { version: CACHE_SCHEMA_VERSION, files: {} };
  if (cacheFilePath && existsSync(cacheFilePath)) {
    try {
      const parsed = JSON.parse(readFileSync(cacheFilePath, 'utf8'));
      if (parsed && parsed.version === CACHE_SCHEMA_VERSION && parsed.files && typeof parsed.files === 'object' && !Array.isArray(parsed.files)) {
        loaded = { version: CACHE_SCHEMA_VERSION, files: parsed.files };
      }
    } catch {
      loaded = { version: CACHE_SCHEMA_VERSION, files: {} };
    }
  }
  memoryCaches.set(cacheKey, loaded);
  return loaded;
}

function normalizePathKey(p) {
  const resolved = resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * 从指定的一组只读根目录（每个根目录下的 conversations/*.db）解析脱敏统计事件。
 * 带 mtime+size+wal 增量缓存，且缓存仅保存脱敏后的数值统计事件。
 * @param {object} [options]
 * @param {Array<{ dir: string, source: string }>} [options.roots=[]]
 * @param {string} [options.nativeCacheDir]
 * @param {number} [options.sinceMs=0]
 * @param {boolean} [options.pruneMissingOnly=false] - true 时仅清理磁盘已不存在的缓存项，不误删未扫描根目录的缓存
 * @returns {{ available: boolean, dbCount: number, events: Array<object> }}
 */
export function readNativeUsageFromRoots({
  roots = [],
  nativeCacheDir,
  sinceMs = 0,
  pruneMissingOnly = false
} = {}) {
  if (!hasSqlite) {
    return { available: false, dbCount: 0, events: [] };
  }

  const normalizedRoots = [];
  const seenRootDirs = new Set();
  for (const r of Array.isArray(roots) ? roots : []) {
    if (!r || typeof r.dir !== 'string' || !r.dir.trim()) continue;
    const key = normalizePathKey(r.dir);
    if (seenRootDirs.has(key)) continue;
    seenRootDirs.add(key);
    normalizedRoots.push({
      dir: r.dir,
      source: typeof r.source === 'string' && r.source.trim() ? r.source.trim().toLowerCase() : 'app'
    });
  }

  if (normalizedRoots.length === 0) {
    return { available: false, dbCount: 0, events: [] };
  }

  const cacheFilePath = nativeCacheDir ? join(nativeCacheDir, CACHE_FILE_NAME) : '';
  const cacheKey = cacheFilePath || normalizedRoots.map(r => `${normalizePathKey(r.dir)}:${r.source}`).join('|');
  const cacheState = loadCacheState(cacheKey, cacheFilePath);

  const seenPaths = new Set();
  const activeKeys = new Set();
  const deduped = new Map();
  let dbCount = 0;
  let dirty = false;

  for (const root of normalizedRoots) {
    const convDir = join(root.dir, 'conversations');
    if (!existsSync(convDir)) continue;

    let entries = [];
    try {
      entries = readdirSync(convDir);
    } catch {
      continue;
    }

    for (const fileName of entries) {
      if (!DB_FILE_NAME_RE.test(fileName)) continue;
      const dbPath = join(convDir, fileName);
      const pathKey = normalizePathKey(dbPath);
      if (seenPaths.has(pathKey)) continue;
      seenPaths.add(pathKey);

      const mainStamp = fileStamp(dbPath);
      if (!mainStamp) continue;
      dbCount += 1;
      activeKeys.add(pathKey);

      const walStamp = walFileStamp(`${dbPath}-wal`);
      const stamp = walStamp === null ? null : `${mainStamp}|${walStamp}`;
      const cached = cacheState.files[pathKey];

      let events = null;
      if (stamp !== null && cached && cached.stamp === stamp && Array.isArray(cached.events)) {
        events = cached.events;
      } else {
        const conversationId = fileName.slice(0, -3);
        const parsed = readSingleConversationDb(dbPath, conversationId, root.source, walStamp);
        if (parsed) {
          events = parsed.events;
          if (parsed.snapshotStamp !== null) {
            cacheState.files[pathKey] = { stamp: parsed.snapshotStamp, events };
            dirty = true;
          }
        } else if (cached && Array.isArray(cached.events)) {
          events = cached.events;
        } else {
          continue;
        }
      }

      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (!ev || !Number.isFinite(ev.timestampMs)) continue;
        if (sinceMs > 0 && ev.timestampMs < sinceMs) continue;
        const normalizedEv = ev.source === root.source ? ev : { ...ev, source: root.source };
        const key = normalizedEv.dedupeKey || `${pathKey}:${i}`;
        if (!deduped.has(key)) {
          deduped.set(key, normalizedEv);
        }
      }
    }
  }

  // 清理已删除会话对应的缓存条目（scoped 模式下仅清理磁盘已不存在的文件，避免误删其他根目录缓存）
  for (const existingKey of Object.keys(cacheState.files)) {
    if (activeKeys.has(existingKey)) continue;
    if (pruneMissingOnly && existsSync(existingKey)) continue;
    delete cacheState.files[existingKey];
    dirty = true;
  }

  if (dirty && cacheFilePath) {
    try {
      atomicWriteJson(cacheFilePath, cacheState);
    } catch {
      // 缓存写入失败不影响本次统计返回
    }
  }

  return {
    available: dbCount > 0,
    dbCount,
    events: [...deduped.values()]
  };
}

/**
 * 免 Powertools 原生只读读取 Antigravity 会话库（~/.gemini/antigravity/conversations/*.db、CLI 与 Orca 会话目录）。
 * 带 mtime+size+wal 增量缓存，且缓存仅保存脱敏后的数值统计事件。
 * @param {object} [options]
 * @param {string} [options.home]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.platform]
 * @param {string} [options.antigravityDataDir]
 * @param {string} [options.antigravityCliDataDir]
 * @param {boolean} [options.includeOrca=true]
 * @param {string | false | null} [options.orcaDataDir]
 * @param {Array<{ dir: string, source: string }>} [options.extraRoots]
 * @param {string} [options.nativeCacheDir]
 * @param {number} [options.sinceMs=0]
 * @returns {{ available: boolean, dbCount: number, events: Array<object> }}
 */
export function readNativeAntigravityUsage({
  home = homedir(),
  env = process.env,
  platform = process.platform,
  antigravityDataDir,
  antigravityCliDataDir,
  includeOrca = true,
  orcaDataDir,
  extraRoots = [],
  nativeCacheDir,
  sinceMs = 0
} = {}) {
  if (!hasSqlite) {
    return { available: false, dbCount: 0, events: [] };
  }

  const { appDir, cliDir } = getAntigravityDataDirs({
    home,
    env,
    antigravityDataDir,
    antigravityCliDataDir
  });

  const roots = [{ dir: appDir, source: 'app' }];
  if (cliDir && normalizePathKey(cliDir) !== normalizePathKey(appDir)) {
    roots.push({ dir: cliDir, source: 'cli' });
  }
  if (includeOrca || (typeof orcaDataDir === 'string' && orcaDataDir.trim())) {
    const orcaDirs = discoverOrcaDataDirs({ home, env, platform, orcaDataDir });
    for (const dir of orcaDirs) {
      roots.push({ dir, source: 'orca' });
    }
  }
  if (Array.isArray(extraRoots)) {
    for (const r of extraRoots) {
      if (r && typeof r.dir === 'string' && r.dir.trim()) {
        roots.push(r);
      }
    }
  }

  return readNativeUsageFromRoots({
    roots,
    nativeCacheDir,
    sinceMs,
    pruneMissingOnly: false
  });
}
