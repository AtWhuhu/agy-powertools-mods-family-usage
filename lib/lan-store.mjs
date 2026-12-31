import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sanitizeAccountLabel } from './account-filter.mjs';
import { DAY_MS, HOUR_MS, summarizeFamily } from './aggregator.mjs';
import { getPluginDataDir } from './paths.mjs';
import { estimateSharedQuotaPools, resolveResetCycleWindows } from './quota-estimator.mjs';
import { verifyQuotaPolicy } from './quota-policy.mjs';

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
      account_label TEXT NOT NULL DEFAULT '',
      data_epoch INTEGER NOT NULL DEFAULT 0,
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
      data_epoch INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (member_id, hour_ms, source, model_id)
    );

    CREATE INDEX IF NOT EXISTS idx_mesh_buckets_hour ON mesh_buckets(hour_ms);

    CREATE TABLE IF NOT EXISTS mesh_fine_buckets (
      member_id TEXT NOT NULL,
      slot_ms INTEGER NOT NULL,
      model_id TEXT NOT NULL,
      requests INTEGER NOT NULL,
      total_tokens INTEGER NOT NULL,
      cost_usd REAL NOT NULL,
      data_epoch INTEGER NOT NULL DEFAULT 0,
      updated_at_ms INTEGER NOT NULL,
      PRIMARY KEY (member_id, slot_ms, model_id)
    );

    CREATE INDEX IF NOT EXISTS idx_mesh_fine_buckets_slot ON mesh_fine_buckets(slot_ms);

    CREATE TABLE IF NOT EXISTS mesh_quota_pools (
      bucket_id TEXT PRIMARY KEY,
      pool_key TEXT NOT NULL,
      display_name TEXT NOT NULL,
      window TEXT NOT NULL,
      remaining_fraction REAL NOT NULL,
      reset_time_ms INTEGER,
      cycle_start_ms INTEGER,
      observed_at_ms INTEGER NOT NULL,
      source_member_id TEXT NOT NULL DEFAULT '',
      updated_at_ms INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mesh_quota_policy (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      payload TEXT NOT NULL,
      version INTEGER NOT NULL,
      admin_public_key TEXT NOT NULL,
      updated_at_ms INTEGER NOT NULL
    );
  `);

  // 兼容旧版 lan-mesh.sqlite：缺失新增列时自动无损补列
  const ensureColumn = (table, col, defSql) => {
    try {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
      if (!cols.includes(col)) {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql}`);
      }
    } catch { /* ignore */ }
  };
  ensureColumn('mesh_members', 'account_label', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('mesh_members', 'data_epoch', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('mesh_buckets', 'data_epoch', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('mesh_fine_buckets', 'data_epoch', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('mesh_quota_pools', 'source_member_id', "TEXT NOT NULL DEFAULT ''");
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

  const selectMemberEpochStmt = db.prepare('SELECT data_epoch FROM mesh_members WHERE member_id = ?');

  const upsertMemberLwwStmt = db.prepare(`
    INSERT INTO mesh_members (
      member_id, member_name, member_color, plugin_version, account_label, data_epoch, last_synced_at_ms, updated_at_ms
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(member_id) DO UPDATE SET
      member_name = excluded.member_name,
      member_color = excluded.member_color,
      plugin_version = excluded.plugin_version,
      account_label = excluded.account_label,
      data_epoch = excluded.data_epoch,
      last_synced_at_ms = excluded.last_synced_at_ms,
      updated_at_ms = excluded.updated_at_ms
    WHERE excluded.data_epoch > mesh_members.data_epoch
       OR (excluded.data_epoch = mesh_members.data_epoch AND excluded.updated_at_ms >= mesh_members.updated_at_ms)
  `);

  // 远端 Gossip 合并时，旧版节点（如 v1.4.0）不识别 accountLabel 会回传空串，此时保留本地已有标签避免被抹空
  const upsertRemoteMemberLwwStmt = db.prepare(`
    INSERT INTO mesh_members (
      member_id, member_name, member_color, plugin_version, account_label, data_epoch, last_synced_at_ms, updated_at_ms
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(member_id) DO UPDATE SET
      member_name = excluded.member_name,
      member_color = excluded.member_color,
      plugin_version = excluded.plugin_version,
      account_label = CASE
        WHEN excluded.data_epoch > mesh_members.data_epoch THEN excluded.account_label
        WHEN excluded.account_label != '' THEN excluded.account_label
        ELSE mesh_members.account_label
      END,
      data_epoch = excluded.data_epoch,
      last_synced_at_ms = excluded.last_synced_at_ms,
      updated_at_ms = excluded.updated_at_ms
    WHERE excluded.data_epoch > mesh_members.data_epoch
       OR (excluded.data_epoch = mesh_members.data_epoch AND excluded.updated_at_ms >= mesh_members.updated_at_ms)
  `);

  const upsertBucketLwwStmt = db.prepare(`
    INSERT INTO mesh_buckets (
      member_id, hour_ms, source, model_id,
      requests, success, errors, recorded, retries,
      input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
      cost_usd, data_epoch, updated_at_ms
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      data_epoch = excluded.data_epoch,
      updated_at_ms = excluded.updated_at_ms
    WHERE excluded.data_epoch > mesh_buckets.data_epoch
       OR (excluded.data_epoch = mesh_buckets.data_epoch AND excluded.updated_at_ms >= mesh_buckets.updated_at_ms)
  `);

  const selectMembersStmt = db.prepare(`
    SELECT member_id, member_name, member_color, plugin_version, account_label, data_epoch, last_synced_at_ms, updated_at_ms
    FROM mesh_members
    ORDER BY last_synced_at_ms DESC
  `);

  const selectBucketsAllStmt = db.prepare(`
    SELECT member_id, hour_ms, source, model_id,
           requests, success, errors, recorded, retries,
           input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
           cost_usd, data_epoch, updated_at_ms
    FROM mesh_buckets
  `);

  const selectBucketsSinceHourStmt = db.prepare(`
    SELECT member_id, hour_ms, source, model_id,
           requests, success, errors, recorded, retries,
           input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
           cost_usd, data_epoch, updated_at_ms
    FROM mesh_buckets
    WHERE hour_ms >= ?
  `);

  const selectBucketsRangeStmt = db.prepare(`
    SELECT member_id, hour_ms, source, model_id,
           requests, success, errors, recorded, retries,
           input_tokens, cache_read_tokens, output_tokens, thinking_tokens,
           cost_usd, data_epoch, updated_at_ms
    FROM mesh_buckets
    WHERE hour_ms >= ? AND hour_ms < ?
  `);

  const upsertFineBucketLwwStmt = db.prepare(`
    INSERT INTO mesh_fine_buckets (
      member_id, slot_ms, model_id, requests, total_tokens, cost_usd, data_epoch, updated_at_ms
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(member_id, slot_ms, model_id) DO UPDATE SET
      requests = excluded.requests,
      total_tokens = excluded.total_tokens,
      cost_usd = excluded.cost_usd,
      data_epoch = excluded.data_epoch,
      updated_at_ms = excluded.updated_at_ms
    WHERE excluded.data_epoch > mesh_fine_buckets.data_epoch
       OR (excluded.data_epoch = mesh_fine_buckets.data_epoch AND excluded.updated_at_ms >= mesh_fine_buckets.updated_at_ms)
  `);

  const upsertQuotaPoolLwwStmt = db.prepare(`
    INSERT INTO mesh_quota_pools (
      bucket_id, pool_key, display_name, window, remaining_fraction,
      reset_time_ms, cycle_start_ms, observed_at_ms, source_member_id, updated_at_ms
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(bucket_id) DO UPDATE SET
      pool_key = excluded.pool_key,
      display_name = excluded.display_name,
      window = excluded.window,
      remaining_fraction = excluded.remaining_fraction,
      reset_time_ms = excluded.reset_time_ms,
      cycle_start_ms = excluded.cycle_start_ms,
      observed_at_ms = excluded.observed_at_ms,
      source_member_id = excluded.source_member_id,
      updated_at_ms = excluded.updated_at_ms
    WHERE excluded.observed_at_ms >= mesh_quota_pools.observed_at_ms
  `);

  const selectFineBucketsSinceStmt = db.prepare(`
    SELECT member_id, slot_ms, model_id, requests, total_tokens, cost_usd, data_epoch, updated_at_ms
    FROM mesh_fine_buckets
    WHERE slot_ms >= ?
  `);

  const selectQuotaPoolsStmt = db.prepare(`
    SELECT bucket_id, pool_key, display_name, window, remaining_fraction,
           reset_time_ms, cycle_start_ms, observed_at_ms, updated_at_ms
    FROM mesh_quota_pools
  `);

  const pruneFineBucketsStmt = db.prepare('DELETE FROM mesh_fine_buckets WHERE slot_ms < ?');
  const deleteMemberFineBucketsStmt = db.prepare('DELETE FROM mesh_fine_buckets WHERE member_id = ?');
  const deleteMemberBucketsStmt = db.prepare('DELETE FROM mesh_buckets WHERE member_id = ?');
  const deleteOwnQuotaPoolsStmt = db.prepare("DELETE FROM mesh_quota_pools WHERE source_member_id = '' OR source_member_id = ?");
  const deleteMemberStmt = db.prepare('DELETE FROM mesh_members WHERE member_id = ?');
  const selectQuotaPolicyStmt = db.prepare('SELECT payload, version, admin_public_key, updated_at_ms FROM mesh_quota_policy WHERE id = 1');
  const upsertQuotaPolicyStmt = db.prepare(`
    INSERT INTO mesh_quota_policy (id, payload, version, admin_public_key, updated_at_ms)
    VALUES (1, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      payload = excluded.payload,
      version = excluded.version,
      admin_public_key = excluded.admin_public_key,
      updated_at_ms = excluded.updated_at_ms
  `);
  const deleteQuotaPolicyStmt = db.prepare('DELETE FROM mesh_quota_policy WHERE id = 1');

  const readStoredQuotaPolicy = () => {
    try {
      const row = selectQuotaPolicyStmt.get();
      if (!row?.payload) return null;
      const parsed = JSON.parse(row.payload);
      const checked = verifyQuotaPolicy(parsed);
      return checked.ok ? checked.policy : null;
    } catch {
      return null;
    }
  };

  const applyQuotaPolicyInternal = (rawPolicy, { trustedAdminPublicKey = '', allowNewerVersionOnly = true } = {}) => {
    if (!rawPolicy) return { accepted: false, reason: 'missing', policy: null };
    const existing = readStoredQuotaPolicy();
    // 若当前为管理员签名的撤销墓碑：
    // - 同一旧管理员的旧策略仍受版本防回滚保护；
    // - 若尚未固定信任公钥且收到另一位新管理员签发的有效非撤销策略，允许完成换任接管
    const isReelectAfterRevoke = Boolean(
      existing?.revoked === true &&
      !trustedAdminPublicKey &&
      rawPolicy.adminPublicKey !== existing.adminPublicKey &&
      rawPolicy.revoked !== true
    );
    const effectiveTrusted = isReelectAfterRevoke
      ? ''
      : (trustedAdminPublicKey || existing?.adminPublicKey || '');
    const minVersion = isReelectAfterRevoke
      ? 1
      : (allowNewerVersionOnly && existing ? existing.version + 1 : (existing ? existing.version : 0));
    const checked = verifyQuotaPolicy(rawPolicy, {
      trustedAdminPublicKey: effectiveTrusted,
      currentVersion: !isReelectAfterRevoke && existing && !allowNewerVersionOnly ? existing.version : minVersion
    });
    if (!checked.ok) {
      return { accepted: false, reason: checked.reason, policy: null };
    }
    upsertQuotaPolicyStmt.run(
      JSON.stringify(checked.policy),
      checked.policy.version,
      checked.policy.adminPublicKey,
      checked.policy.updatedAtMs
    );
    const isRevoked = checked.policy.revoked === true;
    return {
      accepted: true,
      reason: '',
      policy: checked.policy,
      isFirstTrust: !isRevoked && !effectiveTrusted,
      isRevoked
    };
  };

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
    upsertLocalMember(member, buckets = [], nowMs = Date.now(), { fineBuckets = [], quotaSnapshots = [], replaceBuckets = false, replaceLocalQuotaPools = false } = {}) {
      if (!member?.memberId) return { acceptedMembers: 0, acceptedBuckets: 0 };
      const ts = Number.isFinite(nowMs) ? Math.floor(nowMs) : Date.now();
      const epoch = Number.isInteger(member.dataEpoch) && member.dataEpoch >= 0 ? member.dataEpoch : 0;
      return runInTransaction(() => {
        const existingEpochRow = selectMemberEpochStmt.get(member.memberId);
        const existingEpoch = existingEpochRow ? (Number(existingEpochRow.data_epoch) || 0) : undefined;
        if (replaceBuckets || (existingEpoch !== undefined && epoch > existingEpoch)) {
          deleteMemberBucketsStmt.run(member.memberId);
          deleteMemberFineBucketsStmt.run(member.memberId);
        }
        if (replaceLocalQuotaPools) {
          deleteOwnQuotaPoolsStmt.run(member.memberId);
        }
        const mInfo = upsertMemberLwwStmt.run(
          member.memberId,
          member.memberName || member.memberId,
          member.memberColor || '#ec4899',
          member.pluginVersion || '',
          sanitizeAccountLabel(member.accountLabel || ''),
          epoch,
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
            epoch,
            ts
          );
          if (Number(info?.changes || 0) > 0) acceptedBuckets += 1;
        }
        for (const fb of Array.isArray(fineBuckets) ? fineBuckets : []) {
          upsertFineBucketLwwStmt.run(
            member.memberId,
            fb.slotMs,
            fb.modelId,
            fb.requests,
            fb.totalTokens,
            fb.costUsd,
            epoch,
            ts
          );
        }
        for (const qs of Array.isArray(quotaSnapshots) ? quotaSnapshots : []) {
          upsertQuotaPoolLwwStmt.run(
            qs.bucketId,
            qs.poolKey,
            qs.displayName || qs.poolKey,
            qs.window,
            qs.remainingFraction,
            qs.resetTimeMs ?? null,
            qs.cycleStartMs ?? null,
            qs.observedAtMs,
            member.memberId,
            ts
          );
        }
        pruneFineBucketsStmt.run(ts - 24 * HOUR_MS);
        return {
          acceptedMembers: Number(mInfo?.changes || 0) > 0 ? 1 : 0,
          acceptedBuckets
        };
      });
    },
    mergeGossip({ members = [], buckets = [], fineBuckets = [], quotaSnapshots = [], quotaPolicy = null } = {}, { trustedAdminPublicKey = '' } = {}) {
      return runInTransaction(() => {
        const nowTs = Date.now();
        const memberEpochMap = new Map(
          selectMembersStmt.all().map(m => [m.member_id, Number(m.data_epoch) || 0])
        );
        let acceptedMembers = 0;
        for (const m of Array.isArray(members) ? members : []) {
          const incomingEpoch = Number.isInteger(m.dataEpoch) && m.dataEpoch >= 0 ? m.dataEpoch : 0;
          const localEpoch = memberEpochMap.has(m.memberId) ? memberEpochMap.get(m.memberId) : -1;
          if (localEpoch >= 0 && incomingEpoch < localEpoch) {
            continue;
          }
          if (localEpoch >= 0 && incomingEpoch > localEpoch) {
            deleteMemberBucketsStmt.run(m.memberId);
            deleteMemberFineBucketsStmt.run(m.memberId);
          }
          const updatedAt = Number.isFinite(m.updatedAtMs) ? Math.floor(m.updatedAtMs) : nowTs;
          const lastSyncedAt = Number.isFinite(m.lastSyncedAtMs) ? Math.floor(m.lastSyncedAtMs) : updatedAt;
          const info = upsertRemoteMemberLwwStmt.run(
            m.memberId,
            m.memberName || m.memberId,
            m.memberColor || '#ec4899',
            m.pluginVersion || '',
            sanitizeAccountLabel(m.accountLabel || ''),
            incomingEpoch,
            lastSyncedAt,
            updatedAt
          );
          if (Number(info?.changes || 0) > 0) acceptedMembers += 1;
          memberEpochMap.set(m.memberId, Math.max(localEpoch, incomingEpoch));
        }

        let acceptedBuckets = 0;
        for (const b of Array.isArray(buckets) ? buckets : []) {
          const bEpoch = Number.isInteger(b.dataEpoch) && b.dataEpoch >= 0 ? b.dataEpoch : 0;
          const curEpoch = memberEpochMap.get(b.memberId) ?? 0;
          if (bEpoch < curEpoch) continue;
          const updatedAt = Number.isFinite(b.updatedAtMs) ? Math.floor(b.updatedAtMs) : nowTs;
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
            bEpoch,
            updatedAt
          );
          if (Number(info?.changes || 0) > 0) acceptedBuckets += 1;
        }

        for (const fb of Array.isArray(fineBuckets) ? fineBuckets : []) {
          const fbEpoch = Number.isInteger(fb.dataEpoch) && fb.dataEpoch >= 0 ? fb.dataEpoch : 0;
          const curEpoch = memberEpochMap.get(fb.memberId) ?? 0;
          if (fbEpoch < curEpoch) continue;
          const updatedAt = Number.isFinite(fb.updatedAtMs) ? Math.floor(fb.updatedAtMs) : nowTs;
          upsertFineBucketLwwStmt.run(
            fb.memberId,
            fb.slotMs,
            fb.modelId,
            fb.requests,
            fb.totalTokens,
            fb.costUsd,
            fbEpoch,
            updatedAt
          );
        }

        for (const qs of Array.isArray(quotaSnapshots) ? quotaSnapshots : []) {
          const updatedAt = Number.isFinite(qs.updatedAtMs) ? Math.floor(qs.updatedAtMs) : qs.observedAtMs;
          upsertQuotaPoolLwwStmt.run(
            qs.bucketId,
            qs.poolKey,
            qs.displayName || qs.poolKey,
            qs.window,
            qs.remainingFraction,
            qs.resetTimeMs ?? null,
            qs.cycleStartMs ?? null,
            qs.observedAtMs,
            'peer',
            updatedAt
          );
        }
        pruneFineBucketsStmt.run(nowTs - 24 * HOUR_MS);

        let acceptedPolicy = null;
        let policyFirstTrust = false;
        let policyRevoked = false;
        if (quotaPolicy) {
          const pRes = applyQuotaPolicyInternal(quotaPolicy, { trustedAdminPublicKey, allowNewerVersionOnly: true });
          if (pRes.accepted) {
            acceptedPolicy = pRes.policy;
            policyFirstTrust = Boolean(pRes.isFirstTrust);
            policyRevoked = Boolean(pRes.isRevoked);
          }
        }

        return { acceptedMembers, acceptedBuckets, acceptedPolicy, policyFirstTrust, policyRevoked };
      });
    },
    exportSnapshot({ sinceMs = 0 } = {}) {
      const members = selectMembersStmt.all().map(m => ({
        memberId: m.member_id,
        memberName: m.member_name,
        memberColor: m.member_color,
        pluginVersion: m.plugin_version,
        accountLabel: sanitizeAccountLabel(m.account_label || ''),
        dataEpoch: Number(m.data_epoch) || 0,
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
        dataEpoch: Number(r.data_epoch) || 0,
        updatedAtMs: r.updated_at_ms
      }));

      const fineBuckets = selectFineBucketsSinceStmt.all(Date.now() - 18 * HOUR_MS).map(r => ({
        memberId: r.member_id,
        slotMs: r.slot_ms,
        modelId: r.model_id,
        requests: r.requests,
        totalTokens: r.total_tokens,
        costUsd: r.cost_usd,
        dataEpoch: Number(r.data_epoch) || 0,
        updatedAtMs: r.updated_at_ms
      }));

      const quotaSnapshots = selectQuotaPoolsStmt.all().map(q => ({
        bucketId: q.bucket_id,
        poolKey: q.pool_key,
        displayName: q.display_name,
        window: q.window,
        remainingFraction: q.remaining_fraction,
        resetTimeMs: q.reset_time_ms,
        cycleStartMs: q.cycle_start_ms,
        observedAtMs: q.observed_at_ms,
        updatedAtMs: q.updated_at_ms
      }));

      const quotaPolicy = readStoredQuotaPolicy();
      return { schemaVersion: 1, members, buckets, fineBuckets, quotaSnapshots, quotaPolicy };
    },
    getQuotaPolicy() {
      return readStoredQuotaPolicy();
    },
    setQuotaPolicy(rawPolicy, { trustedAdminPublicKey = '', allowSameVersion = false } = {}) {
      return runInTransaction(() => applyQuotaPolicyInternal(rawPolicy, {
        trustedAdminPublicKey,
        allowNewerVersionOnly: !allowSameVersion
      }));
    },
    clearQuotaPolicy() {
      return Number(deleteQuotaPolicyStmt.run()?.changes || 0) > 0;
    },
    getSharedQuotaEstimate({ now = Date.now() } = {}) {
      const members = selectMembersStmt.all().map(m => ({
        memberId: m.member_id,
        memberName: m.member_name,
        memberColor: m.member_color,
        pluginVersion: m.plugin_version,
        accountLabel: sanitizeAccountLabel(m.account_label || ''),
        lastSyncedAtMs: m.last_synced_at_ms
      }));

      const hourlyBuckets = selectBucketsSinceHourStmt.all(now - 8 * DAY_MS).map(r => ({
        memberId: r.member_id,
        hourMs: r.hour_ms,
        source: r.source,
        modelId: r.model_id,
        requests: r.requests,
        inputTokens: r.input_tokens,
        cacheReadTokens: r.cache_read_tokens,
        outputTokens: r.output_tokens,
        costUsd: r.cost_usd
      }));

      const fineBuckets = selectFineBucketsSinceStmt.all(now - 24 * HOUR_MS).map(r => ({
        memberId: r.member_id,
        slotMs: r.slot_ms,
        modelId: r.model_id,
        requests: r.requests,
        totalTokens: r.total_tokens,
        costUsd: r.cost_usd
      }));

      const quotaSnapshots = selectQuotaPoolsStmt.all().map(q => ({
        bucketId: q.bucket_id,
        poolKey: q.pool_key,
        displayName: q.display_name,
        window: q.window,
        remainingFraction: q.remaining_fraction,
        resetTimeMs: q.reset_time_ms,
        cycleStartMs: q.cycle_start_ms,
        observedAtMs: q.observed_at_ms
      }));

      return estimateSharedQuotaPools({
        quotaSnapshots,
        hourlyBuckets,
        fineBuckets,
        members,
        now
      });
    },
    getResetCycleWindows({ now = Date.now() } = {}) {
      const quotaSnapshots = selectQuotaPoolsStmt.all().map(q => ({
        bucketId: q.bucket_id,
        poolKey: q.pool_key,
        displayName: q.display_name,
        window: q.window,
        remainingFraction: q.remaining_fraction,
        resetTimeMs: q.reset_time_ms,
        cycleStartMs: q.cycle_start_ms,
        observedAtMs: q.observed_at_ms
      }));
      return resolveResetCycleWindows(quotaSnapshots, { now });
    },
    getFamilySummary({ startMs, endMs, source = 'all', exactWindow = false, now = Date.now() } = {}) {
      const members = selectMembersStmt.all().map(m => ({
        memberId: m.member_id,
        memberName: m.member_name,
        memberColor: m.member_color,
        pluginVersion: m.plugin_version,
        accountLabel: sanitizeAccountLabel(m.account_label || ''),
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

      return summarizeFamily(members, bucketRows, { startMs, endMs, source, exactWindow, now });
    },
    deleteMember(memberId) {
      return runInTransaction(() => {
        deleteMemberFineBucketsStmt.run(memberId);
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
