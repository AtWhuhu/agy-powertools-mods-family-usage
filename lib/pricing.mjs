import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 与 Agy Powertools 内置默认费率保持一致（USD / 1M tokens，output 含 thinking）
export const BASELINE_RATES = Object.freeze([
  { model: 'gemini-carbon', input: 4, cache: 0.2, output: 20 },
  { model: 'gemini-argon', input: 4, cache: 0.2, output: 20 },
  { model: 'gemini-neon', input: 3, cache: 0.15, output: 15 },
  { model: 'gemini-hydrogen', input: 1.5, cache: 0.075, output: 7.5 },
  { model: 'gemini-helium', input: 1.5, cache: 0.075, output: 7.5 },
  { model: 'gemini-3.5-flash', input: 1.5, cache: 0.15, output: 9 },
  { model: 'gemini-3.5-flash-lite', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3.7-flash', input: 1.5, cache: 0.15, output: 7.5 },
  { model: 'claude-opus-5-5', input: 4, cache: 0.2, output: 20, cacheWrite: 5 },
  { model: 'claude-sonnet-5-5', input: 2, cache: 0.1, output: 10, cacheWrite: 2.5 }
]);

/**
 * 归一化模型标签为 Powertools 口径的 canonical modelId
 * 例如: "Gemini Neon (High)" -> "gemini-neon", "gemini-4-neon" -> "gemini-neon"
 * @param {string} [label='']
 * @returns {string}
 */
export function canonicalModelId(label = '') {
  const raw = String(label || '').trim();
  if (!raw) return 'unknown';

  const orch = raw.match(/^orchestrator(?:\s*\(([^)]+)\)|\s+(.+))?$/i);
  if (orch) {
    const tail = (orch[1] || orch[2] || '')
      .replace(/\([^)]*\)/g, '')
      .replace(/\s+(low|medium|high|xhigh|extra\s+high|max|minimal|thinking)$/i, '')
      .trim()
      .toLowerCase();
    if (/claude/i.test(tail)) {
      const norm = tail
        .replace(/\s+/g, '-')
        .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, '$1-$2');
      return `orchestrator-${norm}`;
    }
    const g4 = tail.match(/(?:gemini[\s-]*4[\s-]*)?(neon|carbon|argon|hydrogen|helium)$/);
    const variant = g4 ? g4[1] : tail.replace(/\s+/g, '-');
    return !variant || variant === 'carbon'
      ? 'gemini-pro-orchestrator'
      : `gemini-pro-orchestrator-${variant}`;
  }

  let id = raw
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/-(low|medium|high|xhigh|extra-high|max|minimal)$/, '');
  id = id.replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, '$1-$2');
  id = id.replace(/^gemini-4-(?=[a-z])/, 'gemini-');
  return id || 'unknown';
}

/**
 * 将 canonical modelId 转换为易读展示名
 * @param {string} [id='']
 * @returns {string}
 */
export function modelDisplayName(id = '') {
  const raw = String(id || '').trim();
  if (!raw) return 'Unknown';
  const g = raw.match(/^gemini-(neon|carbon|argon|hydrogen|helium)$/);
  if (g) return `Gemini ${g[1].charAt(0).toUpperCase()}${g[1].slice(1)}`;
  const c = raw.match(/^claude-(opus|sonnet|haiku)-(\d+)-(\d+)$/);
  if (c) return `Claude ${c[1].charAt(0).toUpperCase()}${c[1].slice(1)} ${c[2]}.${c[3]}`;
  const orch = raw.match(/^gemini-pro-orchestrator(?:-([a-z]+))?$/);
  if (orch) {
    if (!orch[1]) return 'Orchestrator (Carbon)';
    return `Orchestrator (${orch[1].charAt(0).toUpperCase()}${orch[1].slice(1)})`;
  }
  return raw;
}

function modelKeyForPricing(label) {
  return String(label || '')
    .toLowerCase()
    .replace(/\([^)]*\)/g, '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, '$1-$2');
}

function pricingLookupKey(request) {
  const raw = String(request?.model || request?.modelId || '').trim();
  if (/orchestrator/i.test(raw)) {
    if (request?.role === 'execution' && /^orchestrator\b/i.test(raw)) return 'gemini-hydrogen';
    const claude = raw.match(/claude[\s-]*(opus|sonnet|haiku)[\s-]*(\d+)[.-](\d+)/i);
    if (claude) return `claude-${claude[1].toLowerCase()}-${claude[2]}-${claude[3]}`;
    const gFlash = raw.match(/gemini[\s-]*(\d+(?:\.\d+)?)[\s-]*flash(?<lite>[\s-]+lite)?/i);
    if (gFlash) return `gemini-${gFlash[1]}-flash${gFlash.groups?.lite ? '-lite' : ''}`;
    if (/helium/i.test(raw)) return 'gemini-helium';
    if (/hydrogen/i.test(raw)) return 'gemini-hydrogen';
    if (/neon/i.test(raw)) return 'gemini-neon';
    if (/argon/i.test(raw)) return 'gemini-argon';
    if (/carbon/i.test(raw)) return 'gemini-carbon';
    if (request?.role === 'execution') return 'gemini-hydrogen';
    return 'gemini-carbon';
  }
  return modelKeyForPricing(raw);
}

function resolveScheduledRate(rate, { pricingMode = 'promo', date } = {}) {
  if (!rate) return null;
  const day = date || new Date().toISOString().slice(0, 10);
  const hasScheduled = Boolean(rate.until && rate.next);
  if (pricingMode === 'standard') return hasScheduled ? rate.next : rate;
  return hasScheduled && day >= rate.until ? rate.next : rate;
}

function findRateByKey(key, rates) {
  let rate = rates.find(candidate => candidate && candidate.model === key);
  if (!rate) {
    for (const candidate of rates) {
      if (!candidate?.model) continue;
      if (key.startsWith(`${candidate.model}-`) && (!rate || candidate.model.length > rate.model.length)) {
        if (candidate.model.endsWith('-flash') && key.startsWith(`${candidate.model}-lite`)) continue;
        rate = candidate;
      }
    }
  }
  return rate || null;
}

function resolveActiveRate(request, rates, options = {}) {
  if (!request || !Array.isArray(rates) || !rates.length) return null;
  const key = pricingLookupKey(request);
  let rate = findRateByKey(key, rates);
  if (!rate) {
    if (/^gemini-4-[a-z]/.test(key)) {
      rate = findRateByKey(`gemini-${key.slice('gemini-4-'.length)}`, rates);
    } else if (/^gemini-(?!\d)[a-z]/.test(key)) {
      rate = findRateByKey(`gemini-4-${key.slice('gemini-'.length)}`, rates);
    }
  }
  if (!rate) return null;
  const date = Number.isFinite(request.timestampMs)
    ? new Date(request.timestampMs).toISOString().slice(0, 10)
    : options?.date;
  const pricingMode = options?.pricingMode === 'standard' ? 'standard' : 'promo';
  return resolveScheduledRate(rate, { pricingMode, date });
}

function normalizeRateEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawModel = typeof raw.model === 'string' ? raw.model.trim() : '';
  if (!rawModel) return null;
  const model = canonicalModelId(rawModel);
  const input = Number(raw.input);
  const cache = Number(raw.cache);
  const output = Number(raw.output);
  if (![input, cache, output].every(n => Number.isFinite(n) && n >= 0)) return null;
  const entry = { model, input, cache, output };
  if (Number.isFinite(Number(raw.cacheWrite)) && Number(raw.cacheWrite) >= 0) {
    entry.cacheWrite = Number(raw.cacheWrite);
  }
  if (typeof raw.until === 'string' && raw.next && typeof raw.next === 'object') {
    const ni = Number(raw.next.input);
    const nc = Number(raw.next.cache);
    const no = Number(raw.next.output);
    if ([ni, nc, no].every(n => Number.isFinite(n) && n >= 0)) {
      entry.until = raw.until;
      entry.next = { input: ni, cache: nc, output: no };
    }
  }
  return entry;
}

function safeReadJson(filePath) {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * 只读加载 Powertools pricing.json 与 pricing-overrides.json，合并到基准费率
 * 缺失或格式异常时安全回退至内置基准费率
 * @param {string} powertoolsDataDir
 * @returns {Array<object>}
 */
export function loadPricingRates(powertoolsDataDir) {
  const byModel = new Map();
  for (const r of BASELINE_RATES) {
    byModel.set(r.model, { ...r });
  }

  if (powertoolsDataDir) {
    const pricingDoc = safeReadJson(join(powertoolsDataDir, 'pricing.json'));
    const officialRates = Array.isArray(pricingDoc?.official?.rates)
      ? pricingDoc.official.rates
      : (Array.isArray(pricingDoc?.rates) ? pricingDoc.rates : []);
    for (const raw of officialRates) {
      const normalized = normalizeRateEntry(raw);
      if (normalized) byModel.set(normalized.model, normalized);
    }

    const overridesDoc = safeReadJson(join(powertoolsDataDir, 'pricing-overrides.json'));
    const overrideList = Array.isArray(overridesDoc?.overrides)
      ? overridesDoc.overrides
      : (Array.isArray(overridesDoc)
          ? overridesDoc
          : (overridesDoc?.overrides && typeof overridesDoc.overrides === 'object'
              ? Object.entries(overridesDoc.overrides).map(([model, val]) => ({ ...(val || {}), model }))
              : []));
    for (const raw of overrideList) {
      const normalized = normalizeRateEntry(raw);
      if (normalized) byModel.set(normalized.model, normalized);
    }
  }

  return [...byModel.values()];
}

/**
 * 估算单次请求费用（USD），与 Powertools estimateCost 口径一致
 * @param {object} request
 * @param {Array<object>} rates
 * @param {object} [options]
 * @returns {number | null}
 */
export function estimateRequestCost(request, rates, options = {}) {
  const active = resolveActiveRate(request, rates, options);
  if (!active) return null;
  const finite = value => (Number.isFinite(value) && value >= 0 ? value : 0);
  const cost = (
    finite(request.inputTokens) * active.input +
    finite(request.cacheReadTokens) * active.cache +
    finite(request.outputTokens) * active.output
  ) / 1e6;
  return Number.isFinite(cost) ? cost : null;
}
