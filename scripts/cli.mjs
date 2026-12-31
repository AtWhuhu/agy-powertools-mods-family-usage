import { readFileSync } from 'node:fs';
import { listLocalAccounts, maskAccountEmail } from '../lib/account-filter.mjs';
import {
  DAY_MS,
  HOUR_MS,
  aggregateRecordsToFineBuckets,
  aggregateRecordsToHourlyBuckets,
  resolveDateRange,
  summarizeBuckets
} from '../lib/aggregator.mjs';
import { createConfigStore } from '../lib/config-store.mjs';
import { createLanP2PNode } from '../lib/lan-p2p.mjs';
import { createLanMeshStore } from '../lib/lan-store.mjs';
import { getPluginDataDir, getPowertoolsDataDir } from '../lib/paths.mjs';
import { readLocalQuotaSnapshots, resolveResetCycleWindows } from '../lib/quota-estimator.mjs';
import { fetchFamilySummary, normalizeHubUrl, pushMemberBuckets } from '../lib/sync-client.mjs';
import { readPowertoolsUsage } from '../lib/usage-reader.mjs';

const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../plugin.json', import.meta.url), 'utf8')).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

function parseArgs(argv) {
  const cmd = argv[0] || 'local';
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    }
  }
  return { cmd, flags };
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  const ptDir = typeof flags['powertools-dir'] === 'string' ? flags['powertools-dir'] : getPowertoolsDataDir();
  const dataDir = typeof flags['data-dir'] === 'string' ? flags['data-dir'] : getPluginDataDir();
  const rangePreset = typeof flags.range === 'string' ? flags.range : 'cycle';
  const source = typeof flags.source === 'string' ? flags.source : 'all';

  const configStore = createConfigStore({ dataDir });
  const cfg = configStore.get();
  const trackedAccount = typeof flags.account === 'string' ? flags.account.trim() : cfg.trackedAccount;
  const accountLabel = cfg.shareAccountLabel === true
    ? (trackedAccount ? maskAccountEmail(trackedAccount) : '全部账号')
    : '';

  if (cmd === 'reset-quota-admin') {
    if (flags.confirm !== true) {
      console.error(JSON.stringify({ ok: false, error: '请显式追加 --confirm 参数确认重置本机管理员信任锚点（仅用于管理员丢失私钥时的极端恢复）' }));
      process.exit(1);
    }
    configStore.update({
      adminPrivateKey: '',
      trustedAdminPublicKey: '',
      dismissedQuotaWarnKey: ''
    });
    const meshStore = createLanMeshStore({ dataDir });
    try {
      meshStore.clearQuotaPolicy();
    } finally {
      meshStore.close();
    }
    console.log(JSON.stringify({ ok: true, reset: true }, null, 2));
    return;
  }

  if (cmd === 'local') {
    const now = Date.now();
    const usage = readPowertoolsUsage({ powertoolsDataDir: ptDir, nativeCacheDir: dataDir, sinceMs: 0, trackedAccount });
    if (!usage.available) {
      console.error(JSON.stringify({ ok: false, error: `未找到本机用量数据: ${usage.reason}` }));
      process.exit(1);
    }
    const cycleWindows = resolveResetCycleWindows(
      readLocalQuotaSnapshots({ powertoolsDataDir: ptDir, trackedAccount }),
      { now }
    );
    const range = resolveDateRange(rangePreset, { now, oldestTimestampMs: usage.oldestTimestampMs || 0, cycleWindows });
    const isExactCycle = range.preset === 'cycle' || range.preset === 'cycle-5h';
    const filteredRecords = isExactCycle
      ? usage.records.filter(r => r.timestampMs >= range.startMs && r.timestampMs <= range.endMs)
      : usage.records;
    const buckets = aggregateRecordsToHourlyBuckets(filteredRecords);
    const summary = summarizeBuckets(buckets, { startMs: range.startMs, endMs: range.endMs, source });
    console.log(JSON.stringify({
      ok: true,
      cacheSource: usage.source,
      accountFiltered: Boolean(trackedAccount),
      reason: usage.reason || '',
      range,
      summary,
      sampleBucket: buckets.length ? buckets[buckets.length - 1] : null
    }, null, 2));
    return;
  }

  if (cmd === 'sync') {
    if (!cfg.familyToken) {
      console.error(JSON.stringify({ ok: false, error: '尚未配置家庭口令（FAMILY_TOKEN），请在右侧栏 Family Usage → 同步设置中填写' }));
      process.exit(1);
    }
    if (cfg.accountSelection === 'unset' && typeof flags.account !== 'string' && listLocalAccounts({ powertoolsDataDir: ptDir }).length >= 1) {
      console.error(JSON.stringify({ ok: false, error: '请先在同步设置中选择家庭组共享账号' }));
      process.exit(1);
    }
    const sinceMs = Date.now() - cfg.syncLookbackDays * DAY_MS;
    const usage = readPowertoolsUsage({ powertoolsDataDir: ptDir, nativeCacheDir: dataDir, sinceMs, trackedAccount });
    if (!usage.available) {
      console.error(JSON.stringify({ ok: false, error: `未找到本机用量数据: ${usage.reason}` }));
      process.exit(1);
    }
    const buckets = aggregateRecordsToHourlyBuckets(usage.records, { sinceMs });
    const fineBuckets = aggregateRecordsToFineBuckets(usage.records, { sinceMs: Date.now() - 18 * HOUR_MS });
    const quotaSnapshots = readLocalQuotaSnapshots({ powertoolsDataDir: ptDir, trackedAccount });
    const now = Date.now();
    let accepted = buckets.length;
    let peersSynced = 0;
    let totalPeers = 0;

    if (cfg.syncMode === 'lan' || cfg.syncMode === 'both') {
      const meshStore = createLanMeshStore({ dataDir });
      try {
        meshStore.upsertLocalMember(
          {
            memberId: cfg.memberId,
            memberName: cfg.memberName,
            memberColor: cfg.memberColor,
            pluginVersion: PLUGIN_VERSION,
            accountLabel,
            dataEpoch: cfg.dataEpoch || 0
          },
          buckets,
          now,
          { fineBuckets, quotaSnapshots, replaceBuckets: Boolean(trackedAccount) }
        );
        const node = await createLanP2PNode({
          getConfig: () => cfg,
          meshStore,
          pluginVersion: PLUGIN_VERSION,
          discoveryPort: cfg.lanDiscoveryPort,
          peerPort: 0,
          enableUdp: true
        });
        try {
          await new Promise(r => setTimeout(r, 1500));
          const lanRes = await node.discoverAndSyncNow();
          peersSynced = lanRes.peersSynced || 0;
          totalPeers = lanRes.totalPeers || 0;
        } finally {
          await node.close();
        }
      } finally {
        meshStore.close();
      }
    }

    if (cfg.syncMode === 'hub' || (cfg.syncMode === 'both' && cfg.hubUrl)) {
      if (!cfg.hubUrl) {
        console.error(JSON.stringify({ ok: false, error: '尚未配置汇总服务地址（Hub URL）' }));
        process.exit(1);
      }
      const normalizedUrl = normalizeHubUrl(cfg.hubUrl);
      if (!normalizedUrl) {
        console.error(JSON.stringify({ ok: false, error: '汇总服务地址无效' }));
        process.exit(1);
      }
      const result = await pushMemberBuckets({
        hubUrl: normalizedUrl,
        familyToken: cfg.familyToken,
        memberId: cfg.memberId,
        memberName: cfg.memberName,
        memberColor: cfg.memberColor,
        pluginVersion: PLUGIN_VERSION,
        buckets
      });
      accepted = result.accepted;
    }

    configStore.update({
      lastSyncAtMs: now,
      lastSyncStatus: 'ok',
      lastSyncError: '',
      lastSyncBuckets: buckets.length
    });
    console.log(JSON.stringify({ ok: true, syncMode: cfg.syncMode, accepted, buckets: buckets.length, peersSynced, totalPeers, syncedAtMs: now }, null, 2));
    return;
  }

  if (cmd === 'family') {
    if (!cfg.familyToken) {
      console.error(JSON.stringify({ ok: false, error: '尚未配置家庭口令（FAMILY_TOKEN），请在右侧栏 Family Usage → 同步设置中填写' }));
      process.exit(1);
    }
    const now = Date.now();
    if (cfg.syncMode === 'lan' || (cfg.syncMode === 'both' && !cfg.hubUrl)) {
      const meshStore = createLanMeshStore({ dataDir });
      try {
        const sinceMs = now - cfg.syncLookbackDays * DAY_MS;
        const usage = readPowertoolsUsage({ powertoolsDataDir: ptDir, nativeCacheDir: dataDir, sinceMs, trackedAccount });
        const quotaSnapshots = readLocalQuotaSnapshots({ powertoolsDataDir: ptDir, trackedAccount });
        if (usage.available) {
          const buckets = aggregateRecordsToHourlyBuckets(usage.records, { sinceMs });
          const fineBuckets = aggregateRecordsToFineBuckets(usage.records, { sinceMs: now - 18 * HOUR_MS });
          meshStore.upsertLocalMember(
            {
              memberId: cfg.memberId,
              memberName: cfg.memberName,
              memberColor: cfg.memberColor,
              pluginVersion: PLUGIN_VERSION,
              accountLabel,
              dataEpoch: cfg.dataEpoch || 0
            },
            buckets,
            now,
            { fineBuckets, quotaSnapshots, replaceBuckets: Boolean(trackedAccount) }
          );
        }
        const cycleWindows = meshStore.getResetCycleWindows({ now });
        const range = resolveDateRange(rangePreset, { now, oldestTimestampMs: 0, cycleWindows });
        const startMs = rangePreset === 'all' ? 0 : range.startMs;
        const exactWindow = range.preset === 'cycle' || range.preset === 'cycle-5h';
        const summary = meshStore.getFamilySummary({ startMs, endMs: range.endMs, source, exactWindow, now });
        const sharedQuota = meshStore.getSharedQuotaEstimate({ now });
        console.log(JSON.stringify({ ok: true, syncMode: cfg.syncMode, ...summary, range, sharedQuota }, null, 2));
        return;
      } finally {
        meshStore.close();
      }
    }

    const cycleWindows = resolveResetCycleWindows(readLocalQuotaSnapshots({ powertoolsDataDir: ptDir, trackedAccount }), { now });
    const range = resolveDateRange(rangePreset, { now, oldestTimestampMs: 0, cycleWindows });
    const startMs = rangePreset === 'all' ? 0 : range.startMs;

    if (!cfg.hubUrl) {
      console.error(JSON.stringify({ ok: false, error: '尚未配置汇总服务地址（Hub URL）' }));
      process.exit(1);
    }
    const summary = await fetchFamilySummary({
      hubUrl: cfg.hubUrl,
      familyToken: cfg.familyToken,
      range: range.preset,
      startMs,
      endMs: range.endMs,
      source
    });
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  console.error(JSON.stringify({ ok: false, error: `未知子命令: ${cmd}（支持 local | sync | family | reset-quota-admin）` }));
  process.exit(1);
}

main().catch(err => {
  console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
  process.exit(1);
});
