import { MAX_BUCKETS_PER_SYNC, SYNC_SCHEMA_VERSION } from './aggregator.mjs';

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/u;

/**
 * 校验并规范化汇总服务地址（仅允许 http/https，禁止内嵌账密与控制字符）
 * @param {string} raw
 * @returns {string}
 */
export function normalizeHubUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || CONTROL_CHARS_RE.test(trimmed)) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return '';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
  if (parsed.username || parsed.password) return '';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString().replace(/\/+$/, '');
}

async function parseJsonResponse(res) {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function formatHttpError(res, data) {
  if (data?.error && typeof data.error === 'string') return data.error;
  if (res.status === 401) return '家庭口令无效或未授权 (401)';
  if (res.status === 403) return '汇总服务拒绝访问 (403)';
  if (res.status === 404) return '未找到对应接口，请检查服务地址 (404)';
  return `汇总服务返回错误 HTTP ${res.status}`;
}

/**
 * 测试汇总服务连通性与口令是否有效
 */
export async function testHubConnection({ hubUrl, familyToken, fetchImpl = fetch } = {}) {
  const baseUrl = normalizeHubUrl(hubUrl);
  if (!baseUrl) {
    return { ok: false, error: '汇总服务地址无效（需以 http:// 或 https:// 开头）' };
  }
  const token = typeof familyToken === 'string' ? familyToken.trim() : '';
  if (!token) {
    return { ok: false, error: '请填写家庭口令' };
  }

  try {
    const healthRes = await fetchImpl(`${baseUrl}/api/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(10000)
    });
    const healthData = await parseJsonResponse(healthRes);
    if (!healthRes.ok || !healthData?.ok) {
      return { ok: false, error: formatHttpError(healthRes, healthData) };
    }

    const summaryRes = await fetchImpl(`${baseUrl}/api/summary?range=today`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10000)
    });
    const summaryData = await parseJsonResponse(summaryRes);
    if (!summaryRes.ok) {
      return { ok: false, error: formatHttpError(summaryRes, summaryData) };
    }

    return {
      ok: true,
      hubVersion: healthData.version || '1.0.0',
      memberCount: summaryData?.totals?.memberCount ?? 0
    };
  } catch (err) {
    return { ok: false, error: err?.name === 'TimeoutError' ? '连接超时，请检查网络或代理设置' : (err?.message || '网络请求失败') };
  }
}

/**
 * 上报成员的小时级脱敏聚合桶到汇总服务（超上限时自动分片上报）
 */
export async function pushMemberBuckets({
  hubUrl,
  familyToken,
  memberId,
  memberName,
  memberColor,
  pluginVersion = '1.0.0',
  buckets = [],
  fetchImpl = fetch
} = {}) {
  const baseUrl = normalizeHubUrl(hubUrl);
  if (!baseUrl) {
    throw new Error('汇总服务地址无效（需以 http:// 或 https:// 开头）');
  }
  const token = typeof familyToken === 'string' ? familyToken.trim() : '';
  if (!token) {
    throw new Error('尚未配置家庭口令');
  }

  const list = Array.isArray(buckets) ? buckets : [];
  if (list.length === 0) {
    // 空数组仍发送一次心跳，更新成员昵称/颜色/最近同步时间
    const res = await fetchImpl(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        schemaVersion: SYNC_SCHEMA_VERSION,
        memberId,
        memberName,
        memberColor,
        pluginVersion,
        buckets: []
      }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await parseJsonResponse(res);
    if (!res.ok) throw new Error(formatHttpError(res, data));
    return { ok: true, accepted: 0, syncedAtMs: data?.syncedAtMs || Date.now() };
  }

  let accepted = 0;
  let syncedAtMs = Date.now();
  for (let i = 0; i < list.length; i += MAX_BUCKETS_PER_SYNC) {
    const chunk = list.slice(i, i + MAX_BUCKETS_PER_SYNC);
    const res = await fetchImpl(`${baseUrl}/api/sync`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        schemaVersion: SYNC_SCHEMA_VERSION,
        memberId,
        memberName,
        memberColor,
        pluginVersion,
        buckets: chunk
      }),
      signal: AbortSignal.timeout(15000)
    });
    const data = await parseJsonResponse(res);
    if (!res.ok) throw new Error(formatHttpError(res, data));
    accepted += Number.isFinite(data?.accepted) ? data.accepted : chunk.length;
    if (Number.isFinite(data?.syncedAtMs)) syncedAtMs = data.syncedAtMs;
  }

  return { ok: true, accepted, syncedAtMs };
}

/**
 * 从汇总服务拉取家庭组汇总数据
 */
export async function fetchFamilySummary({
  hubUrl,
  familyToken,
  range = 'week',
  startMs,
  endMs,
  source = 'all',
  fetchImpl = fetch
} = {}) {
  const baseUrl = normalizeHubUrl(hubUrl);
  if (!baseUrl) {
    throw new Error('汇总服务地址无效（需以 http:// 或 https:// 开头）');
  }
  const token = typeof familyToken === 'string' ? familyToken.trim() : '';
  if (!token) {
    throw new Error('尚未配置家庭口令');
  }

  const params = new URLSearchParams({ range, source: source || 'all' });
  if (Number.isFinite(startMs)) params.set('startMs', String(Math.floor(startMs)));
  if (Number.isFinite(endMs)) params.set('endMs', String(Math.floor(endMs)));

  const res = await fetchImpl(`${baseUrl}/api/summary?${params.toString()}`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(12000)
  });
  const data = await parseJsonResponse(res);
  if (!res.ok) throw new Error(formatHttpError(res, data));
  return data;
}
