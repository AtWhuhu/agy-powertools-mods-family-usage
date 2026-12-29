import { createRequire } from 'node:module';
import { timingSafeEqual } from 'node:crypto';
import { mkdirSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  MEMBER_ID_RE,
  resolveDateRange,
  summarizeFamily,
  validateSyncPayload
} from '../lib/aggregator.mjs';
import { renderHubDashboardHtml } from './web-ui.mjs';

const { DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
  || createRequire(import.meta.url)('node:sqlite');

const HUB_VERSION = '1.0.0';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolvePromise({});
        return;
      }
      try {
        resolvePromise(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('JSON 格式无效'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function checkBearerAuth(req, expectedToken) {
  const header = req.headers.authorization;
  if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  const provided = header.slice(7).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length || b.length === 0) return false;
  return timingSafeEqual(a, b);
}

function initDatabase(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS members (
      member_id TEXT PRIMARY KEY,
      member_name TEXT NOT NULL,
      member_color TEXT NOT NULL,
      plugin_version TEXT NOT NULL,
      last_synced_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_buckets (
      member_id TEXT NOT NULL,
      hour_ms INTEGER NOT NULL,
      source TEXT NOT NULL,
      model_id TEXT NOT NULL,
      requests INTEGER NOT NULL,
      success INTEGER NOT NULL,
      errors INTEGER NOT NULL,
      recorded INTEGER NOT NULL,
      retries INTEGER NOT NULL,
      input_tokens INTEGER NOT NULL,
      cache_read_tokens INTEGER NOT NULL,
      output_tokens INTEGER NOT NULL,
      thinking_tokens INTEGER NOT NULL,
      cost_usd REAL NOT NULL,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (member_id, hour_ms, source, model_id)
    );

    CREATE INDEX IF NOT EXISTS idx_usage_buckets_hour ON usage_buckets(hour_ms);
  `);
  return db;
}

/**
 * 启动家庭组用量中心汇总服务（Node 22 + node:sqlite，零外部依赖）
 * @param {object} [options]
 */
export async function startHubServer({
  port = Number(process.env.PORT || 8787),
  host = process.env.HOST || '0.0.0.0',
  dataDir = process.env.DATA_DIR || resolve(process.cwd(), 'data'),
  familyToken = String(process.env.FAMILY_TOKEN || '').trim()
} = {}) {
  if (!familyToken) {
    throw new Error('必须设置环境变量 FAMILY_TOKEN 作为家庭组访问口令（例如：FAMILY_TOKEN=your-secret node server/main.mjs）');
  }
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const dbPath = join(dataDir, 'family-usage-hub.sqlite');
  const db = initDatabase(dbPath);

  const upsertMemberStmt = db.prepare(`
    INSERT INTO members (member_id, member_name, member_color, plugin_version, last_synced_at_ms, updated_at_ms)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(member_id) DO UPDATE SET
      member_name = excluded.member_name,
      member_color = excluded.member_color,
      plugin_version = excluded.plugin_version,
      last_synced_at_ms = excluded.last_synced_at_ms,
      updated_at_ms = excluded.updated_at_ms
  `);

  const upsertBucketStmt = db.prepare(`
    INSERT INTO usage_buckets (
      member_id, hour_ms, source, model_id,
      requests, success, errors, recorded, retries,
      input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
      cost_usd, updated_at_ms
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(member_id, hour_ms, source, model_id) DO UPDATE SET
      requests = excluded.requests,
      success = excluded.success,
      errors = excluded.errors,
      recorded = excluded.recorded,
      retries = excluded.retries,
      input_tokens = excluded.input_tokens,
      cache_read_tokens = excluded.cache_read_tokens,
      output_tokens = excluded.output_tokens,
      thinking_tokens = excluded.thinking_tokens,
      cost_usd = excluded.cost_usd,
      updated_at_ms = excluded.updated_at_ms
  `);

  const deleteMemberBucketsStmt = db.prepare('DELETE FROM usage_buckets WHERE member_id = ?');
  const deleteMemberStmt = db.prepare('DELETE FROM members WHERE member_id = ?');

  const selectMembersStmt = db.prepare(`
    SELECT member_id, member_name, member_color, plugin_version, last_synced_at_ms
    FROM members
    ORDER BY last_synced_at_ms DESC
  `);

  const selectBucketsRangeStmt = db.prepare(`
    SELECT member_id, hour_ms, source, model_id,
           requests, success, errors, recorded, retries,
           input_tokens, cache_read_tokens, output_tokens, thinking_tokens, cost_usd
    FROM usage_buckets
    WHERE hour_ms >= ? AND hour_ms < ?
  `);

  const selectBucketsAllStmt = db.prepare(`
    SELECT member_id, hour_ms, source, model_id,
           requests, success, errors, recorded, retries,
           input_tokens, cache_read_tokens, output_tokens, thinking_tokens, cost_usd
    FROM usage_buckets
  `);

  const dashboardHtml = renderHubDashboardHtml({ version: HUB_VERSION });

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(dashboardHtml);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, { ok: true, version: HUB_VERSION, engine: 'node-sqlite' });
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        if (!checkBearerAuth(req, familyToken)) {
          sendJson(res, 401, { ok: false, error: '家庭口令无效或未授权' });
          return;
        }
      }

      if (req.method === 'POST' && url.pathname === '/api/sync') {
        const body = await readJsonBody(req);
        const validated = validateSyncPayload(body);
        if (!validated.ok) {
          sendJson(res, 400, { ok: false, error: validated.error });
          return;
        }
        const { memberId, memberName, memberColor, pluginVersion, buckets } = validated.value;
        const now = Date.now();

        db.exec('BEGIN IMMEDIATE');
        try {
          upsertMemberStmt.run(memberId, memberName, memberColor, pluginVersion, now, now);
          for (const b of buckets) {
            upsertBucketStmt.run(
              memberId,
              b.hourMs,
              b.source,
              b.modelId,
              b.requests,
              b.success,
              b.errors,
              b.recorded,
              b.retries,
              b.inputTokens,
              b.cacheReadTokens,
              b.outputTokens,
              b.thinkingTokens,
              b.costUsd,
              now
            );
          }
          db.exec('COMMIT');
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch { /* ignore */ }
          throw err;
        }

        sendJson(res, 200, { ok: true, accepted: buckets.length, syncedAtMs: now });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/summary') {
        const preset = url.searchParams.get('range') || 'week';
        const source = url.searchParams.get('source') || 'all';
        const tzRaw = Number(url.searchParams.get('tzOffsetMinutes'));
        const tzOffsetMinutes = Number.isFinite(tzRaw) ? tzRaw : 480;
        const rawStart = url.searchParams.get('startMs');
        const rawEnd = url.searchParams.get('endMs');

        let startMs;
        let endMs;
        if (rawStart !== null && rawEnd !== null && Number.isFinite(Number(rawStart)) && Number.isFinite(Number(rawEnd))) {
          startMs = Number(rawStart);
          endMs = Number(rawEnd);
        } else {
          const r = resolveDateRange(preset, { tzOffsetMinutes });
          startMs = r.startMs;
          endMs = r.endMs;
        }

        const members = selectMembersStmt.all().map(m => ({
          memberId: m.member_id,
          memberName: m.member_name,
          memberColor: m.member_color,
          pluginVersion: m.plugin_version,
          lastSyncedAtMs: m.last_synced_at_ms
        }));

        const rawRows = preset === 'all' && startMs <= 0
          ? selectBucketsAllStmt.all()
          : selectBucketsRangeStmt.all(startMs - 3600000, endMs);

        const bucketRows = rawRows.map(r => ({
          memberId: r.member_id,
          hourMs: r.hour_ms,
          source: r.source,
          modelId: r.model_id,
          requests: r.requests,
          success: r.success,
          errors: r.errors,
          recorded: r.recorded,
          retries: r.retries,
          inputTokens: r.input_tokens,
          cacheReadTokens: r.cache_read_tokens,
          outputTokens: r.output_tokens,
          thinkingTokens: r.thinking_tokens,
          costUsd: r.cost_usd
        }));

        const summary = summarizeFamily(members, bucketRows, { startMs, endMs, source });
        sendJson(res, 200, { ok: true, ...summary });
        return;
      }

      if (req.method === 'DELETE' && url.pathname.startsWith('/api/members/')) {
        const memberId = decodeURIComponent(url.pathname.slice('/api/members/'.length)).trim().toLowerCase();
        if (!MEMBER_ID_RE.test(memberId)) {
          sendJson(res, 400, { ok: false, error: 'memberId 格式无效' });
          return;
        }
        db.exec('BEGIN IMMEDIATE');
        try {
          deleteMemberBucketsStmt.run(memberId);
          const info = deleteMemberStmt.run(memberId);
          db.exec('COMMIT');
          sendJson(res, 200, { ok: true, deleted: Number(info?.changes || 0) > 0, memberId });
        } catch (err) {
          try { db.exec('ROLLBACK'); } catch { /* ignore */ }
          throw err;
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not-found' });
    } catch (err) {
      const code = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      sendJson(res, code, { ok: false, error: err?.message || 'internal-error' });
    }
  });

  await new Promise((resolvePromise, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolvePromise);
  });

  const address = server.address();
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const origin = `http://${displayHost}:${address.port}`;

  return {
    origin,
    port: address.port,
    dbPath,
    async close() {
      await new Promise(resolvePromise => server.close(() => resolvePromise()));
      try { db.close(); } catch { /* ignore */ }
    }
  };
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  const norm = p => {
    let resolved = p;
    try { resolved = realpathSync(p); } catch { /* ignore */ }
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return norm(fileURLToPath(import.meta.url)) === norm(process.argv[1]);
})();

if (isDirectRun) {
  const handle = await startHubServer();
  console.log(`[family-usage hub] listening on ${handle.origin} (db: ${handle.dbPath})`);
  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
