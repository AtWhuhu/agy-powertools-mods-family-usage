import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import dgram from 'node:dgram';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { sanitizeAccountLabel } from './account-filter.mjs';
import { verifyQuotaPolicy } from './quota-policy.mjs';
import {
  DAY_MS,
  HEX_COLOR_RE,
  HOUR_MS,
  MEMBER_ID_RE,
  MODEL_ID_RE,
  SOURCE_RE,
  TEN_MIN_MS
} from './aggregator.mjs';
import { BUCKET_ID_RE, VALID_POOL_KEYS, VALID_WINDOWS, poolDisplayName } from './quota-estimator.mjs';

export const DEFAULT_MULTICAST_ADDR = '239.255.77.77';
export const DEFAULT_DISCOVERY_PORT = 41234;
export const DEFAULT_PEER_PORT = 18787;
export const LEGACY_WEAK_TOKEN = 'token';
export const MIN_CUSTOM_TOKEN_LEN = 6;
export const GOSSIP_SCHEMA_VERSION = 1;

/**
 * 判断家庭口令是否为空、过短或仍为旧版公开默认弱口令 token
 * @param {string} token
 * @returns {boolean}
 */
export function isWeakDefaultToken(token) {
  if (typeof token !== 'string') return true;
  const clean = token.trim();
  if (!clean || clean.length < MIN_CUSTOM_TOKEN_LEN) return true;
  return clean.toLowerCase() === LEGACY_WEAK_TOKEN;
}
export const MAX_GOSSIP_MEMBERS = 64;
export const MAX_GOSSIP_BUCKETS = 20000;
export const MAX_GOSSIP_FINE_BUCKETS = 10000;
export const MAX_GOSSIP_QUOTA_SNAPSHOTS = 32;
export const BEACON_MAX_SKEW_MS = 5 * 60 * 1000;
export const PEER_ONLINE_TTL_MS = 60 * 1000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_BEACON_BYTES = 2048;
const MAX_MANUAL_PEERS = 16;
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/gu;

function sanitizeText(raw, maxLen = 32) {
  if (typeof raw !== 'string') return '';
  return raw.replace(CONTROL_CHARS_RE, '').trim().slice(0, maxLen);
}

function roundCost(value, digits = 6) {
  if (!Number.isFinite(value)) return 0;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * 从家庭口令派生局域网组指纹（绝不在 UDP 上广播明文口令）
 * @param {string} familyToken
 * @returns {string}
 */
export function deriveGroupHash(familyToken) {
  return createHash('sha256')
    .update(`ptmod-fu-lan-group-v1:${String(familyToken || '')}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * 从家庭口令派生局域网 Gossip HTTP Bearer 令牌（绝不直接发送明文口令）
 * @param {string} familyToken
 * @returns {string}
 */
export function deriveLanHttpToken(familyToken) {
  return createHash('sha256')
    .update(`ptmod-fu-lan-http-v1:${String(familyToken || '')}`)
    .digest('hex');
}

function beaconCanonicalString(fields) {
  return [
    fields.type,
    fields.v,
    fields.groupHash,
    fields.memberId,
    fields.memberName,
    fields.memberColor,
    fields.syncPort,
    fields.ts,
    fields.nonce
  ].join('|');
}

/**
 * 使用 HMAC-SHA256 对 UDP 发现信标签名
 */
export function signBeacon(fields, familyToken) {
  const canonical = beaconCanonicalString(fields);
  return createHmac('sha256', String(familyToken || ''))
    .update(canonical)
    .digest('hex');
}

/**
 * 校验收到的 UDP 发现信标（格式、组指纹、防重放时间窗与 HMAC 签名）
 */
export function verifyBeacon(packet, familyToken, { now = Date.now(), maxSkewMs = BEACON_MAX_SKEW_MS } = {}) {
  if (!familyToken || typeof familyToken !== 'string') return false;
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return false;
  if (packet.v !== 1) return false;
  if (packet.type !== 'announce' && packet.type !== 'bye') return false;
  if (typeof packet.groupHash !== 'string' || packet.groupHash !== deriveGroupHash(familyToken)) return false;
  if (typeof packet.memberId !== 'string' || !MEMBER_ID_RE.test(packet.memberId)) return false;
  if (typeof packet.memberName !== 'string' || !packet.memberName.trim() || packet.memberName.length > 32) return false;
  if (typeof packet.memberColor !== 'string' || !HEX_COLOR_RE.test(packet.memberColor)) return false;
  if (!Number.isInteger(packet.syncPort) || packet.syncPort < 1 || packet.syncPort > 65535) return false;
  if (!Number.isFinite(packet.ts) || Math.abs(now - packet.ts) > maxSkewMs) return false;
  if (typeof packet.nonce !== 'string' || packet.nonce.length < 4 || packet.nonce.length > 64) return false;
  if (typeof packet.sig !== 'string' || !/^[0-9a-f]{64}$/i.test(packet.sig)) return false;

  const expected = signBeacon(packet, familyToken);
  const a = Buffer.from(packet.sig.toLowerCase(), 'utf8');
  const b = Buffer.from(expected.toLowerCase(), 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function ipToInt(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const octet = Number(p);
    if (octet < 0 || octet > 255) return null;
    num = ((num << 8) | octet) >>> 0;
  }
  return num;
}

function intToIp(num) {
  return [
    (num >>> 24) & 255,
    (num >>> 16) & 255,
    (num >>> 8) & 255,
    num & 255
  ].join('.');
}

function computeBroadcastAddress(address, netmask) {
  const ip = ipToInt(address);
  const mask = ipToInt(netmask);
  if (ip === null || mask === null) return '';
  const bcast = (ip | (~mask >>> 0)) >>> 0;
  return intToIp(bcast);
}

/**
 * 枚举本机物理/局域网 IPv4 接口及其子网广播地址（排除回环与 169.254 链路本地地址）
 * @returns {Array<{ name: string, address: string, netmask: string, broadcast: string }>}
 */
export function getLocalLanIPv4Interfaces() {
  const result = [];
  let ifaces;
  try {
    ifaces = networkInterfaces();
  } catch {
    return result;
  }
  for (const [name, list] of Object.entries(ifaces || {})) {
    for (const info of list || []) {
      if (!info || info.family !== 'IPv4' || info.internal) continue;
      const addr = String(info.address || '');
      if (!addr || addr.startsWith('127.') || addr.startsWith('169.254.')) continue;
      const broadcast = computeBroadcastAddress(addr, info.netmask);
      result.push({
        name,
        address: addr,
        netmask: String(info.netmask || ''),
        broadcast
      });
    }
  }
  return result;
}

/**
 * 解析手动填写的局域网节点列表（支持数组或逗号/换行/空格分隔的 host:port）
 * @param {string | Array<string>} raw
 * @returns {Array<string>}
 */
export function parseManualPeers(raw) {
  const items = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' ? raw.split(/[\r\n,;]+/) : []);
  const out = [];
  const seen = new Set();
  for (const entry of items) {
    if (typeof entry !== 'string') continue;
    const cleaned = entry.replace(CONTROL_CHARS_RE, '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    if (!cleaned) continue;
    const match = cleaned.match(/^([a-zA-Z0-9.-]+):(\d{1,5})$/);
    if (!match) continue;
    const host = match[1].toLowerCase();
    const port = Number(match[2]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const norm = `${host}:${port}`;
    if (!seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
      if (out.length >= MAX_MANUAL_PEERS) break;
    }
  }
  return out;
}

function parsePeerEndpoint(raw) {
  const match = String(raw || '').match(/^([a-zA-Z0-9.-]+):(\d{1,5})$/);
  if (!match) return null;
  const host = match[1];
  const port = Number(match[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host, port };
}

/**
 * 校验局域网 Gossip 快照载荷（成员元信息与小时桶均执行白名单与边界校验）
 * @param {unknown} body
 * @returns {{ ok: true, value: { schemaVersion: number, members: Array<object>, buckets: Array<object> } } | { ok: false, error: string }}
 */
export function validateGossipPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Gossip 载荷必须为 JSON 对象' };
  }
  if (body.schemaVersion !== GOSSIP_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的 Gossip schemaVersion，需要 ${GOSSIP_SCHEMA_VERSION}` };
  }

  const rawMembers = Array.isArray(body.members) ? body.members : [];
  if (rawMembers.length > MAX_GOSSIP_MEMBERS) {
    return { ok: false, error: `成员数量超过上限（最多 ${MAX_GOSSIP_MEMBERS}）` };
  }

  const rawBuckets = Array.isArray(body.buckets) ? body.buckets : [];
  if (rawBuckets.length > MAX_GOSSIP_BUCKETS) {
    return { ok: false, error: `统计桶数量超过上限（最多 ${MAX_GOSSIP_BUCKETS}）` };
  }

  const minValidMs = Date.UTC(2020, 0, 1);
  const maxFutureMs = Date.now() + DAY_MS;

  const toInt = v => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  };
  const toEpoch = v => Math.min(1_000_000_000, toInt(v));

  const members = [];
  for (let i = 0; i < rawMembers.length; i++) {
    const m = rawMembers[i];
    if (!m || typeof m !== 'object' || Array.isArray(m)) continue;
    const memberId = typeof m.memberId === 'string' ? m.memberId.trim().toLowerCase() : '';
    if (!MEMBER_ID_RE.test(memberId)) continue;
    const memberName = sanitizeText(m.memberName || memberId, 32) || memberId;
    const memberColor = HEX_COLOR_RE.test(m.memberColor || '') ? m.memberColor.toLowerCase() : '#ec4899';
    const pluginVersion = sanitizeText(m.pluginVersion || '', 24);
    const accountLabel = sanitizeAccountLabel(m.accountLabel || '');
    const dataEpoch = toEpoch(m.dataEpoch);
    const rawUpdated = Number(m.updatedAtMs);
    const updatedAtMs = Number.isFinite(rawUpdated) && rawUpdated >= minValidMs && rawUpdated <= maxFutureMs
      ? Math.floor(rawUpdated)
      : Date.now();
    const rawSynced = Number(m.lastSyncedAtMs);
    const lastSyncedAtMs = Number.isFinite(rawSynced) && rawSynced >= minValidMs && rawSynced <= maxFutureMs
      ? Math.floor(rawSynced)
      : updatedAtMs;
    members.push({ memberId, memberName, memberColor, pluginVersion, accountLabel, dataEpoch, lastSyncedAtMs, updatedAtMs });
  }

  const toCost = v => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? roundCost(n, 6) : 0;
  };

  const buckets = [];
  for (let i = 0; i < rawBuckets.length; i++) {
    const b = rawBuckets[i];
    if (!b || typeof b !== 'object' || Array.isArray(b)) continue;
    const memberId = typeof b.memberId === 'string' ? b.memberId.trim().toLowerCase() : '';
    if (!MEMBER_ID_RE.test(memberId)) continue;
    const rawHour = Number(b.hourMs);
    if (!Number.isFinite(rawHour) || rawHour < minValidMs || rawHour > maxFutureMs) continue;
    const hourMs = Math.floor(rawHour / HOUR_MS) * HOUR_MS;
    const source = typeof b.source === 'string' ? b.source.trim().toLowerCase() : 'app';
    if (!SOURCE_RE.test(source)) continue;
    const modelId = typeof b.modelId === 'string' ? b.modelId.trim().toLowerCase() : '';
    if (!MODEL_ID_RE.test(modelId)) continue;
    const rawUpdated = Number(b.updatedAtMs);
    const updatedAtMs = Number.isFinite(rawUpdated) && rawUpdated >= minValidMs && rawUpdated <= maxFutureMs
      ? Math.floor(rawUpdated)
      : Date.now();

    buckets.push({
      memberId,
      hourMs,
      source,
      modelId,
      requests: toInt(b.requests),
      success: toInt(b.success),
      errors: toInt(b.errors),
      recorded: toInt(b.recorded),
      retries: toInt(b.retries),
      inputTokens: toInt(b.inputTokens),
      cacheReadTokens: toInt(b.cacheReadTokens),
      outputTokens: toInt(b.outputTokens),
      thinkingTokens: toInt(b.thinkingTokens),
      costUsd: toCost(b.costUsd),
      dataEpoch: toEpoch(b.dataEpoch),
      updatedAtMs
    });
  }

  const rawFineBuckets = Array.isArray(body.fineBuckets) ? body.fineBuckets : [];
  if (rawFineBuckets.length > MAX_GOSSIP_FINE_BUCKETS) {
    return { ok: false, error: `细粒度桶数量超过上限（最多 ${MAX_GOSSIP_FINE_BUCKETS}）` };
  }
  const fineBuckets = [];
  for (let i = 0; i < rawFineBuckets.length; i++) {
    const fb = rawFineBuckets[i];
    if (!fb || typeof fb !== 'object' || Array.isArray(fb)) continue;
    const memberId = typeof fb.memberId === 'string' ? fb.memberId.trim().toLowerCase() : '';
    if (!MEMBER_ID_RE.test(memberId)) continue;
    const rawSlot = Number(fb.slotMs);
    if (!Number.isFinite(rawSlot) || rawSlot < minValidMs || rawSlot > maxFutureMs) continue;
    const slotMs = Math.floor(rawSlot / TEN_MIN_MS) * TEN_MIN_MS;
    const modelId = typeof fb.modelId === 'string' ? fb.modelId.trim().toLowerCase() : '';
    if (!MODEL_ID_RE.test(modelId)) continue;
    const rawUpdated = Number(fb.updatedAtMs);
    const updatedAtMs = Number.isFinite(rawUpdated) && rawUpdated >= minValidMs && rawUpdated <= maxFutureMs
      ? Math.floor(rawUpdated)
      : Date.now();
    fineBuckets.push({
      memberId,
      slotMs,
      modelId,
      requests: toInt(fb.requests),
      totalTokens: toInt(fb.totalTokens),
      costUsd: toCost(fb.costUsd),
      dataEpoch: toEpoch(fb.dataEpoch),
      updatedAtMs
    });
  }

  const rawQuota = Array.isArray(body.quotaSnapshots) ? body.quotaSnapshots : [];
  if (rawQuota.length > MAX_GOSSIP_QUOTA_SNAPSHOTS) {
    return { ok: false, error: `额度快照数量超过上限（最多 ${MAX_GOSSIP_QUOTA_SNAPSHOTS}）` };
  }
  const quotaSnapshots = [];
  for (let i = 0; i < rawQuota.length; i++) {
    const q = rawQuota[i];
    if (!q || typeof q !== 'object' || Array.isArray(q)) continue;
    const bucketId = typeof q.bucketId === 'string' ? q.bucketId.trim() : '';
    if (!BUCKET_ID_RE.test(bucketId)) continue;
    const poolKey = typeof q.poolKey === 'string' ? q.poolKey.trim().toLowerCase() : '';
    if (!VALID_POOL_KEYS.has(poolKey)) continue;
    const win = typeof q.window === 'string' ? q.window.trim().toLowerCase() : '';
    if (!VALID_WINDOWS.has(win)) continue;
    const remainingFraction = Number(q.remainingFraction);
    if (!Number.isFinite(remainingFraction) || remainingFraction < 0 || remainingFraction > 1) continue;
    const observedAtMs = Number(q.observedAtMs);
    if (!Number.isFinite(observedAtMs) || observedAtMs < minValidMs || observedAtMs > maxFutureMs) continue;
    const rawReset = q.resetTimeMs == null ? null : Number(q.resetTimeMs);
    const resetTimeMs = rawReset !== null && Number.isFinite(rawReset) && rawReset >= minValidMs
      ? Math.floor(rawReset)
      : null;
    const rawCycleStart = q.cycleStartMs == null ? null : Number(q.cycleStartMs);
    const cycleStartMs = rawCycleStart !== null && Number.isFinite(rawCycleStart) && rawCycleStart >= minValidMs && rawCycleStart <= maxFutureMs
      ? Math.floor(rawCycleStart)
      : null;
    const rawUpdated = Number(q.updatedAtMs);
    const updatedAtMs = Number.isFinite(rawUpdated) && rawUpdated >= minValidMs && rawUpdated <= maxFutureMs
      ? Math.floor(rawUpdated)
      : Math.floor(observedAtMs);
    quotaSnapshots.push({
      bucketId,
      poolKey,
      displayName: poolDisplayName(poolKey, q.displayName || ''),
      window: win,
      remainingFraction: roundCost(remainingFraction, 4),
      resetTimeMs,
      cycleStartMs,
      observedAtMs: Math.floor(observedAtMs),
      updatedAtMs
    });
  }

  let quotaPolicy = null;
  if (body.quotaPolicy && typeof body.quotaPolicy === 'object' && !Array.isArray(body.quotaPolicy)) {
    const checked = verifyQuotaPolicy(body.quotaPolicy);
    if (checked.ok) {
      quotaPolicy = checked.policy;
    }
  }

  return {
    ok: true,
    value: { schemaVersion: GOSSIP_SCHEMA_VERSION, members, buckets, fineBuckets, quotaSnapshots, quotaPolicy }
  };
}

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

function checkBearer(req, expectedToken) {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string' || !auth.startsWith('Bearer ')) return false;
  const provided = auth.slice(7).trim();
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length || b.length === 0) return false;
  return timingSafeEqual(a, b);
}

/**
 * 启动局域网 P2P 自动发现（UDP 组播 + 子网广播）与双向 Gossip 节点
 */
export async function createLanP2PNode({
  getConfig,
  meshStore,
  refreshLocalBuckets,
  getBundle,
  onTrustedAdminKey,
  onAdminKeyRevoked,
  pluginVersion = '1.0.0',
  multicastAddr = DEFAULT_MULTICAST_ADDR,
  discoveryPort = DEFAULT_DISCOVERY_PORT,
  peerPort = DEFAULT_PEER_PORT,
  bindHost = '0.0.0.0',
  enableUdp = true,
  announceIntervalMs = 15000,
  peerSyncCooldownMs = 15000,
  fetchImpl = fetch
} = {}) {
  const peers = new Map(); // memberId -> { memberId, memberName, memberColor, host, port, lastSeenAtMs, lastSyncedAtMs, lastError, manual }
  const lastSyncAttemptByKey = new Map();
  let udpSocket = null;
  let udpWarning = '';
  let announceTimer = null;
  let disposed = false;
  let actualPeerPort = peerPort;

  const isAuthorizedReq = req => {
    const cfg = getConfig();
    if (!cfg?.familyToken) return false;
    return checkBearer(req, deriveLanHttpToken(cfg.familyToken));
  };

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');

      if (!url.pathname.startsWith('/lan/')) {
        sendJson(res, 404, { ok: false, error: 'not-found' });
        return;
      }

      if (!isAuthorizedReq(req)) {
        sendJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/lan/snapshot') {
        try { await refreshLocalBuckets?.(); } catch { /* ignore */ }
        const sinceRaw = Number(url.searchParams.get('sinceMs'));
        const sinceMs = Number.isFinite(sinceRaw) && sinceRaw > 0 ? sinceRaw : 0;
        const snapshot = meshStore.exportSnapshot({ sinceMs });
        sendJson(res, 200, { ok: true, snapshot });
        return;
      }

      if (req.method === 'GET' && url.pathname === '/lan/bundle') {
        const cfg = getConfig();
        if (cfg?.allowLanBundleUpdate !== true || isWeakDefaultToken(cfg?.familyToken)) {
          sendJson(res, 403, { ok: false, error: 'lan-bundle-disabled' });
          return;
        }
        if (typeof getBundle !== 'function') {
          sendJson(res, 404, { ok: false, error: 'bundle-unavailable' });
          return;
        }
        try {
          const bundle = await getBundle();
          sendJson(res, 200, { ok: true, bundle });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: err?.message || 'bundle-build-failed' });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/lan/gossip') {
        const body = await readJsonBody(req);
        const validated = validateGossipPayload(body);
        if (!validated.ok) {
          sendJson(res, 400, { ok: false, error: validated.error });
          return;
        }
        try { await refreshLocalBuckets?.(); } catch { /* ignore */ }
        const trustedKey = getConfig()?.trustedAdminPublicKey || '';
        const merged = meshStore.mergeGossip(validated.value, { trustedAdminPublicKey: trustedKey });
        if (merged?.acceptedPolicy?.revoked === true) {
          try { onAdminKeyRevoked?.(merged.acceptedPolicy.adminPublicKey); } catch { /* ignore */ }
        } else if (merged?.acceptedPolicy?.adminPublicKey && !trustedKey) {
          try { onTrustedAdminKey?.(merged.acceptedPolicy.adminPublicKey); } catch { /* ignore */ }
        }
        const snapshot = meshStore.exportSnapshot();
        sendJson(res, 200, {
          ok: true,
          acceptedMembers: merged.acceptedMembers,
          acceptedBuckets: merged.acceptedBuckets,
          snapshot
        });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'not-found' });
    } catch (err) {
      const code = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
      sendJson(res, code, { ok: false, error: err?.message || 'internal-error' });
    }
  });

  const listenServer = portToBind => new Promise((resolvePromise, reject) => {
    const onError = err => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolvePromise();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(portToBind, bindHost);
  });

  try {
    await listenServer(peerPort);
  } catch (err) {
    if (peerPort > 0 && err?.code === 'EADDRINUSE') {
      await listenServer(0);
    } else {
      throw err;
    }
  }
  actualPeerPort = server.address().port;

  const syncWithPeer = async (target, { force = false } = {}) => {
    const cfg = getConfig();
    if (!cfg?.familyToken || disposed) return { ok: false, error: 'not-active' };
    const host = target.host;
    const port = target.port;
    const peerKey = `${host}:${port}`;
    const now = Date.now();
    const lastTry = lastSyncAttemptByKey.get(peerKey) || 0;
    if (!force && now - lastTry < peerSyncCooldownMs) {
      return { ok: true, skipped: true };
    }
    lastSyncAttemptByKey.set(peerKey, now);

    try {
      try { await refreshLocalBuckets?.(); } catch { /* ignore */ }
      const snapshot = meshStore.exportSnapshot();
      const res = await fetchImpl(`http://${host}:${port}/lan/gossip`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${deriveLanHttpToken(cfg.familyToken)}`
        },
        body: JSON.stringify(snapshot),
        signal: AbortSignal.timeout(8000)
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      const validated = validateGossipPayload(data?.snapshot);
      if (!validated.ok) {
        throw new Error(validated.error);
      }
      const trustedKey = getConfig()?.trustedAdminPublicKey || '';
      const merged = meshStore.mergeGossip(validated.value, { trustedAdminPublicKey: trustedKey });
      if (merged?.acceptedPolicy?.revoked === true) {
        try { onAdminKeyRevoked?.(merged.acceptedPolicy.adminPublicKey); } catch { /* ignore */ }
      } else if (merged?.acceptedPolicy?.adminPublicKey && !trustedKey) {
        try { onTrustedAdminKey?.(merged.acceptedPolicy.adminPublicKey); } catch { /* ignore */ }
      }
      const syncedAt = Date.now();
      if (target.memberId && peers.has(target.memberId)) {
        const cur = peers.get(target.memberId);
        cur.lastSyncedAtMs = syncedAt;
        cur.lastError = '';
      }
      return { ok: true, acceptedMembers: merged.acceptedMembers, acceptedBuckets: merged.acceptedBuckets };
    } catch (err) {
      const msg = err?.name === 'TimeoutError' ? '连接超时' : (err?.message || '连接失败');
      if (target.memberId && peers.has(target.memberId)) {
        peers.get(target.memberId).lastError = msg;
      }
      return { ok: false, error: msg };
    }
  };

  const broadcastTargets = () => {
    const targets = new Set([multicastAddr, '255.255.255.255']);
    for (const iface of getLocalLanIPv4Interfaces()) {
      if (iface.broadcast) targets.add(iface.broadcast);
    }
    return [...targets];
  };

  const sendBeacon = type => {
    if (!udpSocket || disposed) return;
    const cfg = getConfig();
    if (!cfg?.familyToken || !cfg?.memberId) return;
    const fields = {
      type,
      v: 1,
      groupHash: deriveGroupHash(cfg.familyToken),
      memberId: cfg.memberId,
      memberName: sanitizeText(cfg.memberName || cfg.memberId, 32) || cfg.memberId,
      memberColor: HEX_COLOR_RE.test(cfg.memberColor || '') ? cfg.memberColor.toLowerCase() : '#ec4899',
      syncPort: actualPeerPort,
      ts: Date.now(),
      nonce: randomBytes(6).toString('hex')
    };
    const packet = { ...fields, sig: signBeacon(fields, cfg.familyToken) };
    const buf = Buffer.from(JSON.stringify(packet), 'utf8');
    if (buf.length > MAX_BEACON_BYTES) return;
    for (const addr of broadcastTargets()) {
      try {
        udpSocket.send(buf, 0, buf.length, discoveryPort, addr, () => {});
      } catch { /* ignore per-interface send error */ }
    }
  };

  if (enableUdp) {
    try {
      const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      await new Promise((resolvePromise, reject) => {
        socket.once('error', reject);
        socket.bind(discoveryPort, '0.0.0.0', () => {
          socket.off('error', reject);
          resolvePromise();
        });
      });

      socket.on('error', err => {
        udpWarning = err?.message || 'udp-error';
      });

      try { socket.setBroadcast(true); } catch { /* ignore */ }
      try { socket.setMulticastTTL(1); } catch { /* ignore */ }
      try { socket.setMulticastLoopback(true); } catch { /* ignore */ }

      const ifaces = getLocalLanIPv4Interfaces();
      let joined = false;
      for (const iface of ifaces) {
        try {
          socket.addMembership(multicastAddr, iface.address);
          joined = true;
        } catch { /* ignore */ }
      }
      if (!joined) {
        try { socket.addMembership(multicastAddr); } catch { /* ignore */ }
      }

      socket.on('message', (msg, rinfo) => {
        if (disposed || !msg || msg.length > MAX_BEACON_BYTES) return;
        let packet;
        try {
          packet = JSON.parse(msg.toString('utf8'));
        } catch {
          return;
        }
        const cfg = getConfig();
        if (!cfg?.familyToken) return;
        if (!verifyBeacon(packet, cfg.familyToken)) return;
        if (packet.memberId === cfg.memberId) return;

        if (packet.type === 'bye') {
          const existing = peers.get(packet.memberId);
          if (existing) existing.lastSeenAtMs = 0;
          return;
        }

        const now = Date.now();
        const prev = peers.get(packet.memberId);
        const peer = {
          memberId: packet.memberId,
          memberName: packet.memberName,
          memberColor: packet.memberColor,
          host: rinfo.address,
          port: packet.syncPort,
          lastSeenAtMs: now,
          lastSyncedAtMs: prev?.lastSyncedAtMs || null,
          lastError: prev?.lastError || '',
          manual: false
        };
        peers.set(packet.memberId, peer);
        void syncWithPeer(peer, { force: false });
      });

      udpSocket = socket;
      sendBeacon('announce');
      announceTimer = setInterval(() => sendBeacon('announce'), Math.max(5000, announceIntervalMs));
      announceTimer.unref?.();
    } catch (err) {
      udpWarning = err?.message || 'udp-bind-failed';
    }
  }

  const getLocalAddresses = () => getLocalLanIPv4Interfaces().map(i => `${i.address}:${actualPeerPort}`);

  const discoverAndSyncNow = async () => {
    try { await refreshLocalBuckets?.(); } catch { /* ignore */ }
    sendBeacon('announce');

    const cfg = getConfig();
    const now = Date.now();
    const targets = new Map();

    for (const peer of peers.values()) {
      if (peer.lastSeenAtMs > 0 && now - peer.lastSeenAtMs <= PEER_ONLINE_TTL_MS * 2) {
        targets.set(`${peer.host}:${peer.port}`, peer);
      }
    }

    const manualList = parseManualPeers(cfg?.manualPeers);
    for (const raw of manualList) {
      const ep = parsePeerEndpoint(raw);
      if (!ep) continue;
      const key = `${ep.host}:${ep.port}`;
      if (!targets.has(key)) {
        targets.set(key, { host: ep.host, port: ep.port, manual: true });
      }
    }

    const dialList = [...targets.values()];
    if (dialList.length === 0) {
      return { ok: true, peersSynced: 0, peersFailed: 0, totalPeers: 0, syncedAtMs: Date.now() };
    }

    const results = await Promise.allSettled(dialList.map(t => syncWithPeer(t, { force: true })));
    let peersSynced = 0;
    let peersFailed = 0;
    for (const r of results) {
      if (r.status === 'fulfilled' && r.value?.ok) peersSynced += 1;
      else peersFailed += 1;
    }

    return {
      ok: true,
      peersSynced,
      peersFailed,
      totalPeers: dialList.length,
      syncedAtMs: Date.now()
    };
  };

  return {
    listenPort: actualPeerPort,
    discoveryPort,
    multicastAddr,
    pluginVersion,
    sendBeacon,
    syncWithPeer,
    discoverAndSyncNow,
    getStatus() {
      const now = Date.now();
      const peerList = [...peers.values()]
        .map(p => ({
          memberId: p.memberId,
          memberName: p.memberName,
          memberColor: p.memberColor,
          endpoint: `${p.host}:${p.port}`,
          online: p.lastSeenAtMs > 0 && now - p.lastSeenAtMs <= PEER_ONLINE_TTL_MS,
          lastSeenAtMs: p.lastSeenAtMs || null,
          lastSyncedAtMs: p.lastSyncedAtMs || null,
          lastError: p.lastError || ''
        }))
        .sort((a, b) => Number(b.online) - Number(a.online) || (b.lastSeenAtMs || 0) - (a.lastSeenAtMs || 0));

      return {
        active: true,
        listenPort: actualPeerPort,
        discoveryPort,
        multicastAddr,
        udpActive: Boolean(udpSocket),
        udpWarning,
        localAddresses: getLocalAddresses(),
        peers: peerList
      };
    },
    async close() {
      if (disposed) return;
      try { sendBeacon('bye'); } catch { /* ignore */ }
      disposed = true;
      if (announceTimer) {
        clearInterval(announceTimer);
        announceTimer = null;
      }
      if (udpSocket) {
        const sock = udpSocket;
        udpSocket = null;
        await new Promise(resolvePromise => {
          try { sock.close(() => resolvePromise()); } catch { resolvePromise(); }
        });
      }
      await new Promise(resolvePromise => {
        try { server.close(() => resolvePromise()); } catch { resolvePromise(); }
      });
    }
  };
}
