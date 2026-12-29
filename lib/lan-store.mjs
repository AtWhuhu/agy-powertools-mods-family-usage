import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { summarizeFamily } from './aggregator.mjs';
import { getPluginDataDir } from './paths.mjs';

const { DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
  || createRequire(import.meta.url)('node:sqlite');

function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 3000;
    PRAGMA synchronous = NORMAL;

    CREATE TABLE IF NOT EXISTS mesh_members (
      member_id TEXT PRIMARY KEY,
      member_name TEXT NOT NULL,
      member_color TEXT NOT NULL,
      plugin_version TEXT NOT NULL,
      last_synced_at_ms INTEGER NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mesh_buckets (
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

    CREATE INDEX IF NOT EXISTS idx_mesh_buckets_hour ON mesh_buckets(hour_ms);
  `);
}

/**
 * 创建局域网 P2P Gossip 本地缓存库（持久化于 plugin_data/agy-powertools-mods-family-usage/lan-mesh.sqlite）
 * 采用 LWW（Last-Write-Wins）合并策略，确保多节点接力同步严格幂等。
 * @param {object} [options]
 * @param {string} [options.dataDir]
 * @param {string} [options.home]
 */
export function createLanMeshStore({ dataDir, home } = {}) {
  const resolvedDir = dataDir || getPluginDataDir({ home });
  mkdirSync(resolvedDir, { recursive: true, mode: 0o700 });
  const dbPath = join(resolvedDir, 'lan-mesh.sqlite');
  const db = new DatabaseSync(dbPath);
  initSchema(db);

  const upsertMemberLwwStmt = db.prepare(`
    INSERT INTO mesh_members (
      member_id, member_name, member_color, plugin_version, last_synced_at_ms, updated_at_ms
    )
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(member_id) DO UPDATE SET
      member_name = excluded.member_name,
      member_color = excluded.member_color,
      plugin_version = excluded.plugin_version,
      last_synced_at_ms = excluded.last_synced_at_ms,
      updated_at_ms = excluded.updated_at_ms
    WHERE excluded.updated_at_ms >= mesh_members.updated_at_ms
  `);

  const upsertBucketLwwStmt = db.prepare(`
    INSERT INTO mesh_buckets (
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
    WHERE excluded.updated_at_ms >= mesh_buckets.updated_at_ms
  `);

  const selectMembersStmt = db.prepare(`
    SELECT member_id, member_name, member_color, plugin_version, last_synced_at_ms, updated_at_ms
    FROM mesh_members
    ORDER BY last_synced_at_ms DESC
  `);

  const selectBucketsAllStmt = db.prepare(`
    SELECT member_id, hour_ms, source, model_id,
           requests, success, errors, recorded, retries,
           input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
           cost_usd, updated_at_ms
    FROM mesh_buckets
  `);

  const selectBucketsSinceHourStmt = db.prepare(`
    SELECT member_id, hour_ms, source, model_id,
           requests, success, errors, recorded, retries,
           input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
           cost_usd, updated_at_ms
    FROM mesh_buckets
    WHERE hour_ms >= ?
  `);

  const selectBucketsRangeStmt = db.prepare(`
    SELECT member_id, hour_ms, source, model_id,
           requests, success, errors, recorded, retries,
           input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
           cost_usd, updated_at_ms
    FROM mesh_buckets
    WHERE hour_ms >= ? AND hour_ms < ?
  `);

  const deleteMemberBucketsStmt = db.prepare('DELETE FROM mesh_buckets WHERE member_id = ?');
  const deleteMemberStmt = db.prepare('DELETE FROM mesh_members WHERE member_id = ?');

  const runInTransaction = fn => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const res = fn();
      db.exec('COMMIT');
      return res;
    } catch (err) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  };

  return {
    dbPath,
    upsertLocalMember(member, buckets = [], nowMs = Date.now()) {
      if (!member?.memberId) return { acceptedMembers: 0, acceptedBuckets: 0 };
      const ts = Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
      return runInTransaction(() => {
        const mInfo = upsertMemberLwwStmt.run(
          member.memberId,
          member.memberName || member.memberId,
          member.memberColor || '#ec4899',
          member.pluginVersion || '',
          ts,
          ts
        );
        let acceptedBuckets = 0;
        for (const b of Array.isArray(buckets) ? buckets : []) {
          const info = upsertBucketLwwStmt.run(
            member.memberId,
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
            ts
          );
          if (Number(info?.changes || 0) > 0) acceptedBuckets += 1;
        }
        return {
          acceptedMembers: Number(mInfo?.changes || 0) > 0 ? 1 : 0,
          acceptedBuckets
        };
      });
    },
    mergeGossip({ members = [], buckets = [] } = {}) {
      return runInTransaction(() => {
        let acceptedMembers = 0;
        for (const m of Array.isArray(members) ? members : []) {
          const updatedAt = Number.isFinite(m.updatedAtMs) ? Math.floor(m.updatedAtMs) : Date.now();
          const lastSyncedAt = Number.isFinite(m.lastSyncedAtMs) ? Math.floor(m.lastSyncedAtMs) : updatedAt;
          const info = upsertMemberLwwStmt.run(
            m.memberId,
            m.memberName || m.memberId,
            m.memberColor || '#ec4899',
            m.pluginVersion || '',
            lastSyncedAt,
            updatedAt
          );
          if (Number(info?.changes || 0) > 0) acceptedMembers += 1;
        }

        let acceptedBuckets = 0;
        for (const b of Array.isArray(buckets) ? buckets : []) {
          const updatedAt = Number.isFinite(b.updatedAtMs) ? Math.floor(b.updatedAtMs) : Date.now();
          const info = upsertBucketLwwStmt.run(
            b.memberId,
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
            updatedAt
          );
          if (Number(info?.changes || 0) > 0) acceptedBuckets += 1;
        }

        return { acceptedMembers, acceptedBuckets };
      });
    },
    exportSnapshot({ sinceMs = 0 } = {}) {
      const members = selectMembersStmt.all().map(m => ({
        memberId: m.member_id,
        memberName: m.member_name,
        memberColor: m.member_color,
        pluginVersion: m.plugin_version,
        lastSyncedAtMs: m.last_synced_at_ms,
        updatedAtMs: m.updated_at_ms
      }));

      const rawBuckets = Number.isFinite(sinceMs) && sinceMs > 0
        ? selectBucketsSinceHourStmt.all(Math.floor(sinceMs))
        : selectBucketsAllStmt.all();

      const buckets = rawBuckets.map(r => ({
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
        costUsd: r.cost_usd,
        updatedAtMs: r.updated_at_ms
      }));

      return { schemaVersion: 1, members, buckets };
    },
    getFamilySummary({ startMs, endMs, source = 'all' } = {}) {
      const members = selectMembersStmt.all().map(m => ({
        memberId: m.member_id,
        memberName: m.member_name,
        memberColor: m.member_color,
        pluginVersion: m.plugin_version,
        lastSyncedAtMs: m.last_synced_at_ms
      }));

      const useRange = Number.isFinite(startMs) && startMs > 0 && Number.isFinite(endMs);
      const rawRows = useRange
        ? selectBucketsRangeStmt.all(startMs - 3600000, endMs)
        : selectBucketsAllStmt.all();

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

      return summarizeFamily(members, bucketRows, { startMs, endMs, source });
    },
    deleteMember(memberId) {
      return runInTransaction(() => {
        deleteMemberBucketsStmt.run(memberId);
        const info = deleteMemberStmt.run(memberId);
        return Number(info?.changes || 0) > 0;
      });
    },
    close() {
      try { db.close(); } catch { /* ignore */ }
    }
  };
}
