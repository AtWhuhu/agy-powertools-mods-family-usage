import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DAY_MS,
  HOUR_MS,
  MEMBER_ID_RE,
  aggregateRecordsToFineBuckets,
  aggregateRecordsToHourlyBuckets,
  compareSemver,
  detectNewerPeerVersion,
  resolveDateRange,
  summarizeBuckets
} from '../../lib/aggregator.mjs';
import { getCurrentAccountEmail, listLocalAccounts, maskAccountEmail } from '../../lib/account-filter.mjs';
import { createConfigStore, isWeakDefaultToken } from '../../lib/config-store.mjs';
import { startCdpInlineMount } from '../../lib/cdp-mount.mjs';
import {
  buildLocalPluginBundle,
  fetchBundleFromGitHubRelease,
  fetchBundleFromLanPeer,
  readUpdateState,
  stageAndSpawnHotUpdate,
  validatePluginBundle
} from '../../lib/hot-updater.mjs';
import { createLanP2PNode } from '../../lib/lan-p2p.mjs';
import { createLanMeshStore } from '../../lib/lan-store.mjs';
import { getPluginDataDir, getPowertoolsDataDir } from '../../lib/paths.mjs';
import { readLocalQuotaSnapshots, resolveResetCycleWindows } from '../../lib/quota-estimator.mjs';
import {
  deriveAdminPublicKey,
  generateAdminKeyPair,
  signQuotaPolicy
} from '../../lib/quota-policy.mjs';
import { fetchFamilySummary, normalizeHubUrl, pushMemberBuckets, testHubConnection } from '../../lib/sync-client.mjs';
import { readPowertoolsLanguage, readPowertoolsUsage } from '../../lib/usage-reader.mjs';
import { renderSidecarHtml } from './ui.mjs';

const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../../plugin.json', import.meta.url), 'utf8')).version || '1.0.0';
  } catch {
    return '1.0.0';
  }
})();

function findPreloadJs(env = process.env) {
  const candidates = [
    env.ANTIGRAVITY_APP_DATA_DIR && join(env.ANTIGRAVITY_APP_DATA_DIR, 'lib', 'node_modules', 'sidecar_sdk', 'preload.js'),
    join(homedir(), '.gemini', 'antigravity', 'lib', 'node_modules', 'sidecar_sdk', 'preload.js')
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      try {
        return readFileSync(candidate, 'utf8');
      } catch { /* ignore */ }
    }
  }
  return '';
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return new Promise((resolve, reject) => {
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
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('JSON 格式无效'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function checkTokenAuth(req, url, expectedToken) {
  if (!expectedToken) return false;
  const rawHeader = req.headers['x-sidecar-token'];
  const provided = String((Array.isArray(rawHeader) ? rawHeader[0] : rawHeader) || url.searchParams.get('token') || '');
  const providedBuf = Buffer.from(provided, 'utf8');
  const expectedBuf = Buffer.from(expectedToken, 'utf8');
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * 启动 Antigravity Sidecar 本地 HTTP 服务与后台定时同步调度器
 * @param {object} [options]
 */
export async function startSidecarServer({
  port = Number(process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || process.env.FAMILY_USAGE_PORT || 0),
  token = String(process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || process.env.FAMILY_USAGE_UI_TOKEN || '').trim(),
  home = homedir(),
  powertoolsDataDir,
  antigravityDataDir,
  antigravityCliDataDir,
  orcaDataDir,
  pluginDataDir,
  pluginDir = fileURLToPath(new URL('../..', import.meta.url)),
  enableScheduler = true,
  enableLanUdp = true,
  enableCdpInline = true,
  lanBindHost = '0.0.0.0',
  lanAnnounceIntervalMs = 15000,
  initialSyncDelayMs = 5000,
  env = process.env,
  fetchImpl = fetch
} = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`无效的 Sidecar 端口: ${port}`);
  }

  const ptDir = powertoolsDataDir || getPowertoolsDataDir({ home });
  const dataDir = pluginDataDir || getPluginDataDir({ home });
  const configStore = createConfigStore({ dataDir, home });
  const meshStore = createLanMeshStore({ dataDir, home });
  const preloadJs = findPreloadJs(env);

  let syncInFlight = null;
  let periodicTimer = null;
  let initialTimer = null;
  let lanNode = null;
  let cdpMount = null;
  let lanConfigKey = '';
  let lastLocalRefreshMs = 0;
  let cachedLocalBundle = null;
  let updateInFlight = null;
  let disposed = false;

  const getLocalBundle = () => {
    if (!cachedLocalBundle) {
      cachedLocalBundle = buildLocalPluginBundle({ pluginDir, version: PLUGIN_VERSION });
    }
    return cachedLocalBundle;
  };

  const refreshLocalIntoMesh = ({ force = false, replaceBuckets = false, replaceLocalQuotaPools = false } = {}) => {
    const now = Date.now();
    if (!force && now - lastLocalRefreshMs < 5000) {
      return { available: true, skipped: true, buckets: [] };
    }
    const cfg = configStore.get();
    const sinceMs = now - cfg.syncLookbackDays * DAY_MS;
    const usage = readPowertoolsUsage({
      home,
      powertoolsDataDir: ptDir,
      antigravityDataDir,
      antigravityCliDataDir,
      orcaDataDir,
      env,
      nativeCacheDir: dataDir,
      sinceMs,
      trackedAccount: cfg.trackedAccount
    });
    const quotaSnapshots = readLocalQuotaSnapshots({
      powertoolsDataDir: ptDir,
      home,
      trackedAccount: cfg.trackedAccount
    });
    const accountLabel = cfg.shareAccountLabel === true
      ? (cfg.trackedAccount ? maskAccountEmail(cfg.trackedAccount) : '全部账号')
      : '';
    if (!usage.available) {
      // 即使本机尚未生成任何用量数据，也登记自身到成员列表（0 次请求），避免在线节点在排行里消失
      meshStore.upsertLocalMember(
        {
          memberId: cfg.memberId,
          memberName: cfg.memberName,
          memberColor: cfg.memberColor,
          pluginVersion: PLUGIN_VERSION,
          accountLabel,
          dataEpoch: cfg.dataEpoch || 0
        },
        [],
        now,
        { fineBuckets: [], quotaSnapshots, replaceBuckets, replaceLocalQuotaPools }
      );
      lastLocalRefreshMs = now;
      return { available: false, source: 'none', reason: usage.reason, buckets: [] };
    }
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
      { fineBuckets, quotaSnapshots, replaceBuckets, replaceLocalQuotaPools }
    );
    lastLocalRefreshMs = now;
    return { available: true, source: usage.source, buckets };
  };

  const isAccountGated = (cfg = configStore.get()) => (
    cfg.accountSelection === 'unset' && listLocalAccounts({ powertoolsDataDir: ptDir, home }).length >= 1
  );

  const reconcileLanNode = async () => {
    const cfg = configStore.get();
    const shouldRun = !disposed && (cfg.syncMode === 'lan' || cfg.syncMode === 'both') && Boolean(cfg.familyToken) && !isAccountGated(cfg);
    const nextKey = shouldRun
      ? `${cfg.syncMode}|${cfg.familyToken}|${cfg.lanPeerPort}|${cfg.lanDiscoveryPort}`
      : '';

    if (nextKey === lanConfigKey) return;

    if (lanNode) {
      const old = lanNode;
      lanNode = null;
      lanConfigKey = '';
      await old.close();
    }

    if (!shouldRun) return;

    try { refreshLocalIntoMesh({ force: true }); } catch { /* ignore */ }
    const created = await createLanP2PNode({
      getConfig: () => configStore.get(),
      meshStore,
      refreshLocalBuckets: () => refreshLocalIntoMesh({ force: false }),
      getBundle: getLocalBundle,
      onTrustedAdminKey: pubKey => {
        try {
          if (!configStore.get().trustedAdminPublicKey) {
            configStore.update({ trustedAdminPublicKey: pubKey });
          }
        } catch { /* ignore */ }
      },
      onAdminKeyRevoked: revokedPubKey => {
        try {
          const cur = configStore.get();
          if (!revokedPubKey || cur.trustedAdminPublicKey === revokedPubKey) {
            configStore.update({
              adminPrivateKey: '',
              trustedAdminPublicKey: '',
              dismissedQuotaWarnKey: ''
            });
          }
        } catch { /* ignore */ }
      },
      pluginVersion: PLUGIN_VERSION,
      discoveryPort: cfg.lanDiscoveryPort,
      peerPort: cfg.lanPeerPort,
      bindHost: lanBindHost,
      enableUdp: enableLanUdp,
      announceIntervalMs: lanAnnounceIntervalMs,
      fetchImpl
    });
    if (disposed) {
      await created.close();
      return;
    }
    lanNode = created;
    lanConfigKey = nextKey;
  };

  const performSync = async () => {
    if (syncInFlight) return syncInFlight;

    const initialCfg = configStore.get();
    if (!initialCfg.familyToken) {
      return { ok: false, error: '请先填写家庭口令（FAMILY_TOKEN）' };
    }
    if (isAccountGated(initialCfg)) {
      return { ok: false, error: '请先在「同步设置」中选择家庭组共享账号，选定后才会开始广播与同步' };
    }
    const initUseLan = initialCfg.syncMode === 'lan' || initialCfg.syncMode === 'both';
    const initUseHub = initialCfg.syncMode === 'hub' || initialCfg.syncMode === 'both';
    if (initUseHub && !initUseLan && !initialCfg.hubUrl) {
      return { ok: false, error: '请先配置汇总服务地址（Hub URL）' };
    }

    syncInFlight = (async () => {
      try {
        const cfg = configStore.get();
        if (!cfg.familyToken) {
          return { ok: false, error: '请先填写家庭口令（FAMILY_TOKEN）' };
        }
        const useLan = cfg.syncMode === 'lan' || cfg.syncMode === 'both';
        const useHub = cfg.syncMode === 'hub' || cfg.syncMode === 'both';
        if (useHub && !useLan && !cfg.hubUrl) {
          return { ok: false, error: '请先配置汇总服务地址（Hub URL）' };
        }

        configStore.update({ lastSyncStatus: 'syncing', lastSyncError: '' });

        const local = refreshLocalIntoMesh({ force: true, replaceBuckets: Boolean(cfg.trackedAccount) });
        const warnings = [];
        if (!local.available) {
          if (!useLan) {
            throw new Error(`暂未读取到本机用量数据 (${local.reason})`);
          }
          warnings.push(`暂未读取到本机用量数据 (${local.reason})`);
        }
        const buckets = local.buckets || [];
        const now = Date.now();
        let accepted = buckets.length;
        let peersSynced = 0;
        let totalPeers = 0;
        const errors = [];

        if (useLan) {
          await reconcileLanNode();
          if (lanNode) {
            const lanRes = await lanNode.discoverAndSyncNow();
            peersSynced = lanRes.peersSynced || 0;
            totalPeers = lanRes.totalPeers || 0;
          }
        }

        if (useHub && cfg.hubUrl) {
          const normalizedUrl = normalizeHubUrl(cfg.hubUrl);
          if (!normalizedUrl) {
            errors.push('汇总服务地址无效（需以 http:// 或 https:// 开头）');
          } else if (local.available) {
            try {
              const hubRes = await pushMemberBuckets({
                hubUrl: normalizedUrl,
                familyToken: cfg.familyToken,
                memberId: cfg.memberId,
                memberName: cfg.memberName,
                memberColor: cfg.memberColor,
                pluginVersion: PLUGIN_VERSION,
                buckets,
                fetchImpl
              });
              accepted = hubRes.accepted;
            } catch (err) {
              errors.push(`中心服务同步失败：${err?.message || err}`);
            }
          }
        } else if (useHub && !cfg.hubUrl) {
          errors.push('未配置中心服务地址');
        }

        if (errors.length > 0 && !useLan) {
          throw new Error(errors.join('；'));
        }

        const allWarnings = [...warnings, ...errors];
        configStore.update({
          lastSyncAtMs: now,
          lastSyncStatus: errors.length > 0 ? 'error' : 'ok',
          lastSyncError: errors.join('；'),
          lastSyncBuckets: buckets.length
        });
        return {
          ok: true,
          syncMode: cfg.syncMode,
          dataSource: local.source || 'none',
          accepted,
          buckets: buckets.length,
          peersSynced,
          totalPeers,
          warnings: allWarnings,
          syncedAtMs: now,
          config: configStore.getPublicConfig(),
          lan: lanNode ? lanNode.getStatus() : null
        };
      } catch (err) {
        const msg = err?.message || '同步失败';
        configStore.update({ lastSyncStatus: 'error', lastSyncError: msg });
        return { ok: false, error: msg, config: configStore.getPublicConfig() };
      } finally {
        syncInFlight = null;
      }
    })();
    return syncInFlight;
  };

  const resetScheduler = () => {
    if (periodicTimer) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (!enableScheduler || disposed) return;
    const cfg = configStore.get();
    const canSync = cfg.autoSync && Boolean(cfg.familyToken) && !isAccountGated(cfg) && (cfg.syncMode === 'lan' || cfg.syncMode === 'both' || Boolean(cfg.hubUrl));
    if (!canSync) return;

    const intervalMs = Math.max(1, cfg.syncIntervalMinutes) * 60 * 1000;
    initialTimer = setTimeout(() => {
      initialTimer = null;
      if (!disposed) void performSync();
    }, Math.max(0, initialSyncDelayMs));
    initialTimer.unref?.();

    periodicTimer = setInterval(() => {
      if (!disposed) void performSync();
    }, intervalMs);
    periodicTimer.unref?.();
  };

  const getLanStatus = () => {
    const base = lanNode ? lanNode.getStatus() : { active: false, peers: [], localAddresses: [] };
    return { ...base, cdpAttachedCount: cdpMount ? cdpMount.attachedCount() : 0 };
  };

  const getActiveQuotaPolicy = () => {
    const p = meshStore.getQuotaPolicy();
    return p && p.revoked !== true ? p : null;
  };

  const getQuotaToastCheckPayload = () => {
    const quotaPolicy = getActiveQuotaPolicy();
    const publicCfg = configStore.getPublicConfig();
    if (!quotaPolicy) {
      return { ok: true, hasPolicy: false, quotaPolicy: null, sharedQuota: null, config: publicCfg };
    }
    return {
      ok: true,
      hasPolicy: true,
      quotaPolicy,
      sharedQuota: meshStore.getSharedQuotaEstimate({ now: Date.now() }),
      config: publicCfg
    };
  };

  const getConfigPayload = () => {
    const snap = meshStore.exportSnapshot();
    return {
      ok: true,
      version: PLUGIN_VERSION,
      config: configStore.getPublicConfig(),
      localAccounts: listLocalAccounts({ powertoolsDataDir: ptDir, home }),
      quotaPolicy: getActiveQuotaPolicy(),
      knownMembers: (snap.members || []).map(m => ({
        memberId: m.memberId,
        memberName: m.memberName,
        memberColor: m.memberColor
      })),
      lan: getLanStatus(),
      updateNotice: detectNewerPeerVersion(PLUGIN_VERSION, snap.members)
    };
  };

  const createQuotaAdminPayload = () => {
    const existingCfg = configStore.get();
    if (existingCfg.trustedAdminPublicKey) {
      throw Object.assign(new Error('本组已固定管理员，不可重复生成或覆盖'), { statusCode: 409 });
    }
    const kp = generateAdminKeyPair();
    configStore.update({
      adminPrivateKey: kp.privateKey,
      trustedAdminPublicKey: kp.publicKey
    });
    return {
      ok: true,
      config: configStore.getPublicConfig(),
      adminPublicKey: kp.publicKey,
      fingerprint: kp.fingerprint,
      quotaPolicy: meshStore.getQuotaPolicy()
    };
  };

  const saveQuotaPolicyPayload = async body => {
    const cfg = configStore.get();
    if (!cfg.adminPrivateKey || !deriveAdminPublicKey(cfg.adminPrivateKey)) {
      throw Object.assign(new Error('仅持有管理员私钥的设备可修改限额策略'), { statusCode: 403 });
    }
    const existing = meshStore.getQuotaPolicy();
    const nextVersion = existing ? existing.version + 1 : 1;
    const signed = signQuotaPolicy({
      privateKey: cfg.adminPrivateKey,
      version: nextVersion,
      updatedAtMs: Date.now(),
      rules: body?.rules || body || {}
    });
    const res = meshStore.setQuotaPolicy(signed, {
      trustedAdminPublicKey: signed.adminPublicKey,
      allowSameVersion: false
    });
    if (!res.accepted) {
      throw Object.assign(new Error(`保存限额策略失败 (${res.reason})`), { statusCode: 400 });
    }
    if (lanNode) {
      try { void lanNode.discoverAndSyncNow(); } catch { /* ignore */ }
    }
    return {
      ok: true,
      quotaPolicy: res.policy,
      config: configStore.getPublicConfig()
    };
  };

  const resetQuotaAdminPayload = () => {
    const cfg = configStore.get();
    if (!cfg.adminPrivateKey || !deriveAdminPublicKey(cfg.adminPrivateKey)) {
      throw Object.assign(new Error('仅当前管理员可重置限额策略与管理员身份'), { statusCode: 403 });
    }
    const existing = meshStore.getQuotaPolicy();
    const nextVersion = existing ? existing.version + 1 : 1;
    const revokedPolicy = signQuotaPolicy({
      privateKey: cfg.adminPrivateKey,
      version: nextVersion,
      updatedAtMs: Date.now(),
      rules: {},
      revoked: true
    });
    const res = meshStore.setQuotaPolicy(revokedPolicy, {
      trustedAdminPublicKey: revokedPolicy.adminPublicKey,
      allowSameVersion: false
    });
    if (!res.accepted) {
      throw Object.assign(new Error(`重置管理员失败 (${res.reason})`), { statusCode: 400 });
    }
    configStore.update({
      adminPrivateKey: '',
      trustedAdminPublicKey: '',
      dismissedQuotaWarnKey: ''
    });
    if (lanNode) {
      try { void lanNode.discoverAndSyncNow(); } catch { /* ignore */ }
    }
    return {
      ok: true,
      reset: true,
      quotaPolicy: null,
      config: configStore.getPublicConfig()
    };
  };

  const dismissQuotaWarnPayload = body => {
    const key = typeof body?.key === 'string' ? body.key.trim().slice(0, 128) : '';
    configStore.update({ dismissedQuotaWarnKey: key });
    return { ok: true, config: configStore.getPublicConfig() };
  };

  const saveConfigPayload = async body => {
    const prevCfg = configStore.get();
    const prevMemberId = prevCfg.memberId;
    const prevTrackedAccount = prevCfg.trackedAccount;
    const prevShareAccountLabel = prevCfg.shareAccountLabel;
    const patch = { ...(body && typeof body === 'object' ? body : {}) };
    if (Object.hasOwn(patch, 'hubUrl') && typeof patch.hubUrl === 'string' && patch.hubUrl.trim()) {
      const normalized = normalizeHubUrl(patch.hubUrl);
      if (!normalized) {
        throw Object.assign(
          new Error('汇总服务地址无效（需以 http:// 或 https:// 开头，且不能包含账号密码）'),
          { statusCode: 400 }
        );
      }
      patch.hubUrl = normalized;
    }
    const updated = configStore.update(patch);
    const accountChanged = updated.trackedAccount !== prevTrackedAccount;
    const epochChanged = updated.dataEpoch !== prevCfg.dataEpoch;
    if (updated.memberId !== prevMemberId) {
      try { meshStore.deleteMember(prevMemberId); } catch { /* ignore */ }
      try { refreshLocalIntoMesh({ force: true, replaceBuckets: true, replaceLocalQuotaPools: true }); } catch { /* ignore */ }
    } else if (accountChanged || epochChanged || updated.shareAccountLabel !== prevShareAccountLabel) {
      try { refreshLocalIntoMesh({ force: true, replaceBuckets: accountChanged || epochChanged, replaceLocalQuotaPools: accountChanged }); } catch { /* ignore */ }
    }
    await reconcileLanNode();
    resetScheduler();
    return {
      ok: true,
      config: configStore.getPublicConfig(),
      localAccounts: listLocalAccounts({ powertoolsDataDir: ptDir, home }),
      lan: getLanStatus()
    };
  };

  const testConnectionPayload = async body => {
    const cfg = configStore.get();
    const hubUrl = typeof body?.hubUrl === 'string' && body.hubUrl.trim() ? body.hubUrl.trim() : cfg.hubUrl;
    const familyToken = typeof body?.familyToken === 'string' && body.familyToken.trim()
      ? body.familyToken.trim()
      : cfg.familyToken;
    return testHubConnection({ hubUrl, familyToken, fetchImpl });
  };

  const getLocalPayload = ({ range: preset = 'cycle', source = 'all' } = {}) => {
    const now = Date.now();
    const cfg = configStore.get();
    const usage = readPowertoolsUsage({
      home,
      powertoolsDataDir: ptDir,
      antigravityDataDir,
      antigravityCliDataDir,
      orcaDataDir,
      env,
      nativeCacheDir: dataDir,
      sinceMs: 0,
      trackedAccount: cfg.trackedAccount
    });
    let cycleWindows = meshStore.getResetCycleWindows({ now });
    if (!cycleWindows.weekly.found && !cycleWindows['5h'].found) {
      cycleWindows = resolveResetCycleWindows(
        readLocalQuotaSnapshots({ powertoolsDataDir: ptDir, home, trackedAccount: cfg.trackedAccount }),
        { now }
      );
    }
    const range = resolveDateRange(preset, { now, oldestTimestampMs: usage.oldestTimestampMs || 0, cycleWindows });
    const isExactCycle = range.preset === 'cycle' || range.preset === 'cycle-5h';
    const filteredRecords = usage.available && isExactCycle
      ? usage.records.filter(r => r.timestampMs >= range.startMs && r.timestampMs <= range.endMs)
      : usage.records;
    const buckets = usage.available ? aggregateRecordsToHourlyBuckets(filteredRecords) : [];
    const summary = summarizeBuckets(buckets, {
      startMs: range.startMs,
      endMs: range.endMs,
      source
    });
    return {
      ok: true,
      version: PLUGIN_VERSION,
      powertoolsAvailable: usage.available,
      cacheSource: usage.source,
      reason: usage.reason,
      range: { ...range, preset: range.preset },
      summary,
      config: configStore.getPublicConfig()
    };
  };

  const getFamilyPayload = async ({ range: preset = 'cycle', source = 'all' } = {}) => {
    const now = Date.now();
    const cfg = configStore.get();

    if (cfg.familyToken && isAccountGated(cfg)) {
      return {
        ok: true,
        configured: false,
        reason: 'account-not-selected',
        syncMode: cfg.syncMode,
        localAccountCount: listLocalAccounts({ powertoolsDataDir: ptDir, home }).length,
        config: configStore.getPublicConfig(),
        lan: getLanStatus()
      };
    }

    if (cfg.syncMode === 'lan') {
      if (!cfg.familyToken) {
        return {
          ok: true,
          configured: false,
          syncMode: 'lan',
          config: configStore.getPublicConfig(),
          lan: getLanStatus()
        };
      }
      await reconcileLanNode();
      try { refreshLocalIntoMesh({ force: false }); } catch { /* ignore */ }
      const cycleWindows = meshStore.getResetCycleWindows({ now });
      const range = resolveDateRange(preset, { now, oldestTimestampMs: 0, cycleWindows });
      const startMs = preset === 'all' ? 0 : range.startMs;
      const exactWindow = range.preset === 'cycle' || range.preset === 'cycle-5h';
      const summary = meshStore.getFamilySummary({ startMs, endMs: range.endMs, source, exactWindow, now });
      const sharedQuota = meshStore.getSharedQuotaEstimate({ now });
      return {
        ok: true,
        configured: true,
        syncMode: 'lan',
        range,
        summary,
        sharedQuota,
        localAccountCount: listLocalAccounts({ powertoolsDataDir: ptDir, home }).length,
        usingOtherAccount: Boolean(
          cfg.trackedAccount && (() => {
            const cur = getCurrentAccountEmail(ptDir);
            return cur && cur !== cfg.trackedAccount;
          })()
        ),
        quotaPolicy: getActiveQuotaPolicy(),
        lan: getLanStatus(),
        updateNotice: detectNewerPeerVersion(PLUGIN_VERSION, summary?.members || []),
        config: configStore.getPublicConfig()
      };
    }

    if (cfg.syncMode === 'both') {
      if (!cfg.familyToken) {
        return {
          ok: true,
          configured: false,
          syncMode: 'both',
          config: configStore.getPublicConfig(),
          lan: getLanStatus()
        };
      }
      await reconcileLanNode();
      try { refreshLocalIntoMesh({ force: false }); } catch { /* ignore */ }
      const cycleWindows = meshStore.getResetCycleWindows({ now });
      const range = resolveDateRange(preset, { now, oldestTimestampMs: 0, cycleWindows });
      const startMs = preset === 'all' ? 0 : range.startMs;
      const exactWindow = range.preset === 'cycle' || range.preset === 'cycle-5h';
      let summary = null;
      let warning = '';
      if (cfg.hubUrl) {
        try {
          summary = await fetchFamilySummary({
            hubUrl: cfg.hubUrl,
            familyToken: cfg.familyToken,
            range: range.preset,
            startMs,
            endMs: range.endMs,
            source,
            fetchImpl
          });
        } catch (err) {
          warning = `中心服务暂不可达，已回退展示局域网汇总 (${err?.message || err})`;
        }
      }
      if (!summary) {
        summary = meshStore.getFamilySummary({ startMs, endMs: range.endMs, source, exactWindow, now });
      }
      const sharedQuota = meshStore.getSharedQuotaEstimate({ now });
      return {
        ok: true,
        configured: true,
        syncMode: 'both',
        warning,
        range,
        summary,
        sharedQuota,
        localAccountCount: listLocalAccounts({ powertoolsDataDir: ptDir, home }).length,
        usingOtherAccount: Boolean(
          cfg.trackedAccount && (() => {
            const cur = getCurrentAccountEmail(ptDir);
            return cur && cur !== cfg.trackedAccount;
          })()
        ),
        quotaPolicy: getActiveQuotaPolicy(),
        lan: getLanStatus(),
        updateNotice: detectNewerPeerVersion(PLUGIN_VERSION, summary?.members || []),
        config: configStore.getPublicConfig()
      };
    }

    if (!cfg.hubUrl || !cfg.familyToken) {
      return {
        ok: true,
        configured: false,
        syncMode: 'hub',
        config: configStore.getPublicConfig()
      };
    }
    const cycleWindows = resolveResetCycleWindows(
      readLocalQuotaSnapshots({ powertoolsDataDir: ptDir, home, trackedAccount: cfg.trackedAccount }),
      { now }
    );
    const range = resolveDateRange(preset, { now, oldestTimestampMs: 0, cycleWindows });
    const startMs = preset === 'all' ? 0 : range.startMs;
    const data = await fetchFamilySummary({
      hubUrl: cfg.hubUrl,
      familyToken: cfg.familyToken,
      range: range.preset,
      startMs,
      endMs: range.endMs,
      source,
      fetchImpl
    });
    return {
      ok: true,
      configured: true,
      syncMode: 'hub',
      range,
      summary: data,
      localAccountCount: listLocalAccounts({ powertoolsDataDir: ptDir, home }).length,
      usingOtherAccount: Boolean(
        cfg.trackedAccount && (() => {
          const cur = getCurrentAccountEmail(ptDir);
          return cur && cur !== cfg.trackedAccount;
        })()
      ),
      updateNotice: detectNewerPeerVersion(PLUGIN_VERSION, data?.members || []),
      config: configStore.getPublicConfig()
    };
  };

  const lanDiscoverPayload = async () => {
    await reconcileLanNode();
    if (!lanNode) {
      throw Object.assign(
        new Error('请先在「同步设置」中选择局域网 P2P 模式并填写家庭口令'),
        { statusCode: 400 }
      );
    }
    const result = await lanNode.discoverAndSyncNow();
    return { ...result, lan: getLanStatus(), config: configStore.getPublicConfig() };
  };

  const deleteLanMemberPayload = rawMemberId => {
    const memberId = String(rawMemberId || '').trim().toLowerCase();
    if (!MEMBER_ID_RE.test(memberId)) {
      throw Object.assign(new Error('memberId 格式无效'), { statusCode: 400 });
    }
    const deleted = meshStore.deleteMember(memberId);
    return { ok: true, deleted, memberId };
  };

  const applyUpdatePayload = async () => {
    if (updateInFlight) return updateInFlight;
    updateInFlight = (async () => {
      try {
        const cfg = configStore.get();
        let chosenBundle = null;
        let sourceLabel = '';
        const attemptErrors = [];

        // 仅在用户显式开启「允许局域网直传热更新」且使用强自定义口令时，才尝试从局域网伙伴拉取更新包
        if (cfg.allowLanBundleUpdate === true && !isWeakDefaultToken(cfg.familyToken) && lanNode) {
          const peers = lanNode.getStatus().peers || [];
          const memberVerMap = new Map(
            meshStore.exportSnapshot().members.map(m => [m.memberId, m.pluginVersion || ''])
          );
          const candidates = peers
            .filter(p => p && p.online && p.endpoint)
            .map(p => ({ ...p, pluginVersion: memberVerMap.get(p.memberId) || '' }))
            .filter(p => {
              const c = compareSemver(p.pluginVersion, PLUGIN_VERSION);
              return c !== null && c > 0;
            })
            .sort((a, b) => (compareSemver(b.pluginVersion, a.pluginVersion) || 0));

          for (const p of candidates) {
            const match = String(p.endpoint).match(/^([^:]+):(\d+)$/);
            if (!match) continue;
            try {
              const rawBundle = await fetchBundleFromLanPeer({
                host: match[1],
                port: Number(match[2]),
                familyToken: cfg.familyToken,
                fetchImpl
              });
              const check = validatePluginBundle(rawBundle, { currentVersion: PLUGIN_VERSION });
              if (!check.ok) {
                attemptErrors.push(`局域网 ${p.endpoint}: ${check.error}`);
                continue;
              }
              chosenBundle = rawBundle;
              sourceLabel = 'lan-peer';
              break;
            } catch (err) {
              attemptErrors.push(`局域网 ${p.endpoint}: ${err?.message || err}`);
            }
          }
        }

        // 默认（或未从局域网节点获取到有效新版时），从官方 GitHub 固定 Release 版本拉取并校验 SHA256SUMS.txt
        if (!chosenBundle) {
          try {
            const rawBundle = await fetchBundleFromGitHubRelease({
              currentVersion: PLUGIN_VERSION,
              fetchImpl
            });
            const check = validatePluginBundle(rawBundle, { currentVersion: PLUGIN_VERSION });
            if (!check.ok) {
              attemptErrors.push(`GitHub Release: ${check.error}`);
            } else {
              chosenBundle = rawBundle;
              sourceLabel = 'github-release';
            }
          } catch (err) {
            attemptErrors.push(`GitHub Release: ${err?.message || err}`);
          }
        }

        if (!chosenBundle) {
          const detail = attemptErrors.length ? `（${attemptErrors.slice(0, 2).join('；')}）` : '';
          throw new Error(`未获取到更高版本的更新包${detail}`);
        }

        return stageAndSpawnHotUpdate({
          bundle: chosenBundle,
          pluginDir,
          dataDir,
          currentVersion: PLUGIN_VERSION,
          sourceLabel
        });
      } finally {
        updateInFlight = null;
      }
    })();
    return updateInFlight;
  };

  const dispatchRpc = async (action, params = {}) => {
    switch (action) {
      case 'config': return getConfigPayload();
      case 'save-config': return saveConfigPayload(params);
      case 'test-connection': {
        const res = await testConnectionPayload(params);
        if (!res.ok) throw new Error(res.error || '连接失败');
        return res;
      }
      case 'local': return getLocalPayload({ range: params.range || 'cycle', source: params.source || 'all' });
      case 'family': return getFamilyPayload({ range: params.range || 'cycle', source: params.source || 'all' });
      case 'sync': {
        const res = await performSync();
        if (!res.ok) throw new Error(res.error || '同步失败');
        return res;
      }
      case 'lan-status': return { ok: true, lan: getLanStatus() };
      case 'lan-discover': return lanDiscoverPayload();
      case 'lan-delete-member': return deleteLanMemberPayload(params.memberId);
      case 'quota-toast-check': return getQuotaToastCheckPayload();
      case 'quota-policy-create-admin': return createQuotaAdminPayload();
      case 'quota-policy-save': return saveQuotaPolicyPayload(params);
      case 'quota-policy-reset-admin': return resetQuotaAdminPayload();
      case 'quota-policy-dismiss-warn': return dismissQuotaWarnPayload(params);
      case 'apply-update': return applyUpdatePayload();
      case 'update-status': return { ok: true, state: readUpdateState(dataDir) };
      default:
        throw new Error(`未知操作: ${action}`);
    }
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/preload.js') {
        res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
        res.end(preloadJs);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/') {
        const lang = readPowertoolsLanguage(ptDir);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(renderSidecarHtml({ version: PLUGIN_VERSION, language: lang }));
        return;
      }

      if (url.pathname.startsWith('/api/')) {
        if (!checkTokenAuth(req, url, token)) {
          sendJson(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }
      }

      if (req.method === 'GET' && url.pathname === '/api/config') {
        sendJson(res, 200, getConfigPayload());
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/config') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await saveConfigPayload(body));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/lan/status') {
        sendJson(res, 200, { ok: true, lan: getLanStatus() });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/lan/discover') {
        sendJson(res, 200, await lanDiscoverPayload());
        return;
      }

      if (req.method === 'DELETE' && url.pathname.startsWith('/api/lan/members/')) {
        const memberId = decodeURIComponent(url.pathname.slice('/api/lan/members/'.length));
        sendJson(res, 200, deleteLanMemberPayload(memberId));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/test-connection') {
        const body = await readJsonBody(req);
        const result = await testConnectionPayload(body);
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/local') {
        const preset = url.searchParams.get('range') || 'cycle';
        const source = url.searchParams.get('source') || 'all';
        sendJson(res, 200, getLocalPayload({ range: preset, source }));
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/family') {
        const preset = url.searchParams.get('range') || 'cycle';
        const source = url.searchParams.get('source') || 'all';
        sendJson(res, 200, await getFamilyPayload({ range: preset, source }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/sync') {
        const result = await performSync();
        sendJson(res, result.ok ? 200 : 400, result);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/quota-toast-check') {
        sendJson(res, 200, getQuotaToastCheckPayload());
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/quota-policy/create-admin') {
        sendJson(res, 200, createQuotaAdminPayload());
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/quota-policy/save') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await saveQuotaPolicyPayload(body));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/quota-policy/reset-admin') {
        sendJson(res, 200, resetQuotaAdminPayload());
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/quota-policy/dismiss-warn') {
        const body = await readJsonBody(req);
        sendJson(res, 200, dismissQuotaWarnPayload(body));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/api/update') {
        const result = await applyUpdatePayload();
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'GET' && url.pathname === '/api/update-status') {
        sendJson(res, 200, { ok: true, state: readUpdateState(dataDir) });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not-found' });
    } catch (err) {
      const code = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      sendJson(res, code, { ok: false, error: err?.message || 'internal-error' });
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });

  const address = server.address();
  const origin = `http://127.0.0.1:${address.port}`;
  await reconcileLanNode();
  resetScheduler();
  if (enableCdpInline) {
    cdpMount = startCdpInlineMount({
      version: PLUGIN_VERSION,
      onRpc: dispatchRpc,
      env
    });
  }

  return {
    origin,
    port: address.port,
    configStore,
    meshStore,
    dispatchRpc,
    get lanNode() { return lanNode; },
    get cdpMount() { return cdpMount; },
    performSync,
    async close() {
      disposed = true;
      if (periodicTimer) clearInterval(periodicTimer);
      if (initialTimer) clearTimeout(initialTimer);
      if (cdpMount) {
        const curCdp = cdpMount;
        cdpMount = null;
        await curCdp.close();
      }
      if (lanNode) {
        const cur = lanNode;
        lanNode = null;
        await cur.close();
      }
      await new Promise(resolve => server.close(() => resolve()));
      meshStore.close();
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
  const handle = await startSidecarServer();
  console.log(`[family-usage sidecar] listening at ${handle.origin}`);
  const shutdown = async () => {
    await handle.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
