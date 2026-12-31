/**
 * 生成注入 Antigravity 主窗口的纯安全 DOM 脚本，
 * 在 Powertools 管理页顶栏 [data-testid="agy-page-tabs"] 后方挂载原生风格的「家庭组」标签按钮。
 *
 * 严格遵循 COMPANION_PLUGINS.md 安全规范：
 * - 禁止危险 HTML 注入与动态代码执行
 * - 不修改 React 内部子节点，切换原生标签自动无损恢复
 * - 所有自定义类名均使用 ptmod-fu-inline-* 前缀
 * - 通过 CDP Runtime.addBinding(__ptmodFuRpc) 与 Sidecar 通信，零令牌暴露、零跨域
 *
 * @param {object} [options]
 * @param {string} [options.version='1.0.0']
 * @returns {string}
 */
export function buildInlineMountScript({ version = '1.0.0' } = {}) {
  const safeVersion = String(version || '1.0.0').replace(/[^0-9A-Za-z._-]/g, '').slice(0, 24) || '1.0.0';

  return `(() => {
  const INLINE_VERSION = ${JSON.stringify(safeVersion)};
  const STYLE_ATTR = 'data-ptmod-fu-inline-style';
  const ROOT_ATTR = 'data-ptmod-fu-root';
  const TAB_ATTR = 'data-ptmod-fu-tab';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  if (globalThis.__ptmodFuInline && typeof globalThis.__ptmodFuInline.dispose === 'function') {
    try { globalThis.__ptmodFuInline.dispose(); } catch {}
  }

  const SOURCE_LABELS = {
    all: '全部来源',
    app: '客户端',
    cli: 'CLI',
    safety: '安全检查',
    t3: 'T3',
    orca: 'Orca',
    kettu: 'Kettu',
    acp: 'ACP',
    cloud: '云端'
  };

  let disposed = false;
  let active = false;
  let viewMode = 'overview'; // 'overview' | 'settings'
  let currentRange = 'cycle';
  let currentSource = 'all';
  let memberSort = 'totalTokens';
  let donutPoolKey = 'gemini';
  let selectedColor = '#ec4899';
  let latestConfig = null;
  let latestSummary = null;
  let latestSharedQuota = null;
  let latestQuotaPolicy = null;
  let latestLan = null;
  let dismissedUpdateVersion = '';
  let busySync = false;
  let activeToastEl = null;
  let activeToastKey = '';
  let toastInitTimer = 0;
  let toastPollTimer = 0;
  const sessionDismissedWarnKeys = new Set();
  let reqSeq = 0;
  let rafId = 0;
  let nativeTabsBound = new WeakSet();
  let tabClickHandlers = [];

  const pendingRpc = new Map();
  globalThis.__ptmodFuResolve = (reqId, ok, payload) => {
    const entry = pendingRpc.get(reqId);
    if (!entry) return;
    pendingRpc.delete(reqId);
    clearTimeout(entry.timer);
    if (ok) entry.resolve(payload);
    else entry.reject(new Error((payload && payload.error) || String(payload || 'RPC failed')));
  };

  function rpc(action, params = {}) {
    return new Promise((resolve, reject) => {
      if (disposed || typeof globalThis.__ptmodFuRpc !== 'function') {
        reject(new Error('Family Usage 后台通道未就绪'));
        return;
      }
      const reqId = 'fu_' + (++reqSeq) + '_' + Date.now();
      const timer = setTimeout(() => {
        if (!pendingRpc.has(reqId)) return;
        pendingRpc.delete(reqId);
        reject(new Error('请求超时'));
      }, 15000);
      pendingRpc.set(reqId, { resolve, reject, timer });
      try {
        globalThis.__ptmodFuRpc(JSON.stringify({ reqId, action, params }));
      } catch (err) {
        clearTimeout(timer);
        pendingRpc.delete(reqId);
        reject(err);
      }
    });
  }

  function injectStyle() {
    const old = document.querySelector('style[' + STYLE_ATTR + ']');
    if (old) old.remove();
    const style = document.createElement('style');
    style.setAttribute(STYLE_ATTR, '1');
    style.textContent = [
      '.ptmod-fu-inline-tab-wrap{box-sizing:border-box;display:inline-flex;align-items:center;min-height:32px;border:1px solid var(--border);border-radius:9999px;padding:2px;flex:none;background:color-mix(in oklab,var(--secondary) 20%,transparent)}',
      '.ptmod-fu-inline-tab-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:26px;padding:0 10px;border:0;border-radius:9999px;background:transparent;color:var(--secondary-foreground);cursor:pointer;font:inherit;font-size:13px;font-weight:var(--agy-fw-normal,400);line-height:1.25;white-space:nowrap;transition:background-color 120ms ease,color 120ms ease}',
      '.ptmod-fu-inline-tab-btn:hover{background:color-mix(in srgb,var(--foreground) 5%,transparent);color:var(--foreground)}',
      '.ptmod-fu-inline-tab-btn[aria-pressed="true"]{background:var(--secondary);color:var(--foreground);font-weight:var(--agy-fw-medium,500)}',
      '.ptmod-fu-inline-dot{width:7px;height:7px;border-radius:999px;background:var(--muted-foreground,#9ca3af);flex-shrink:0}',
      '.ptmod-fu-inline-dot[data-state="ok"]{background:var(--success,#22c55e)}',
      '.ptmod-fu-inline-dot[data-state="error"]{background:var(--error,#ef4444)}',
      '.ptmod-fu-inline-dot[data-state="syncing"]{background:var(--warning,#f59e0b)}',
      '.pt-content:has(>[data-ptmod-fu-root]:not([hidden])){padding:8px var(--pt-content-gutter,24px) var(--pt-content-bottom,26px)!important;overflow:auto!important;scrollbar-gutter:stable!important}',
      '.pt-body.ptmod-fu-inline-host{width:100%;max-width:880px;min-width:0;margin-inline:auto;flex:1 0 auto;display:flex;flex-direction:column;gap:16px;padding:0 0 24px;box-sizing:border-box;color:var(--foreground)}',
      '.ptmod-fu-inline-host [hidden]{display:none!important}',
      '.ptmod-fu-inline-bar{position:sticky;top:0;z-index:19;width:100%;min-width:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 4px 12px;margin:-8px -4px 0;background:var(--background);border-bottom:1px solid transparent;box-sizing:border-box}',
      '.ptmod-fu-inline-filters{display:flex;flex-wrap:wrap;align-items:center;gap:8px;min-width:0}',
      '.ptmod-fu-inline-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px;flex-shrink:0}',
      '.ptmod-fu-inline-select{box-sizing:border-box;min-height:32px;border:1px solid var(--border);border-radius:9999px;background:var(--card);color:var(--foreground);font:inherit;font-size:13px;padding:0 12px;cursor:pointer;transition:background-color 120ms ease,border-color 120ms ease}',
      '.ptmod-fu-inline-select:hover{border-color:color-mix(in srgb,var(--foreground) 26%,var(--border))}',
      '.ptmod-fu-inline-select option,select.ptmod-fu-inline-input option{background-color:var(--background);color:var(--foreground)}',
      '.dark .ptmod-fu-inline-select,.dark select.ptmod-fu-inline-input{color-scheme:dark}',
      '.ptmod-fu-inline-btn{appearance:none;box-sizing:border-box;min-height:32px;border:1px solid var(--border);border-radius:9999px;background:var(--card);color:var(--foreground);font:inherit;font-size:12.5px;font-weight:var(--agy-fw-medium,500);padding:0 12px;cursor:pointer;white-space:nowrap;transition:opacity 120ms ease,background-color 120ms ease}',
      '.ptmod-fu-inline-btn:hover:not(:disabled){opacity:.88}',
      '.ptmod-fu-inline-btn:disabled{opacity:.5;cursor:default}',
      '.ptmod-fu-inline-btn-primary{background:var(--primary,#ec4899);border-color:var(--primary,#ec4899);color:var(--primary-foreground,#fff)}',
      '.ptmod-fu-inline-btn-danger{min-height:24px;border-radius:7px;padding:0 8px;font-size:11px;color:var(--error,#ef4444)}',
      '.ptmod-fu-inline-range-text{font-size:12px;color:var(--muted-foreground);font-variant-numeric:tabular-nums}',
      '.ptmod-fu-inline-notice{border:1px solid var(--border);background:var(--card);border-radius:10px;padding:9px 12px;font-size:12px;color:var(--muted-foreground)}',
      '.ptmod-fu-inline-notice[data-tone="ok"]{border-color:color-mix(in srgb,var(--success,#22c55e) 45%,var(--border));color:var(--pt-success-text,var(--success,#22c55e))}',
      '.ptmod-fu-inline-notice[data-tone="error"]{border-color:color-mix(in srgb,var(--error,#ef4444) 45%,var(--border));color:var(--pt-error-text,var(--error,#ef4444))}',
      '.ptmod-fu-inline-update{width:100%;min-width:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;border:1px solid color-mix(in srgb,var(--primary,#ec4899) 40%,var(--border));background:color-mix(in srgb,var(--primary,#ec4899) 10%,var(--card));border-radius:12px;padding:10px 14px;font-size:12px;color:var(--foreground);box-sizing:border-box}',
      '.ptmod-fu-inline-update>span{flex:1 1 240px;min-width:0;white-space:normal;overflow-wrap:anywhere;line-height:1.5}',
      '.ptmod-fu-inline-update-actions{display:flex;flex-wrap:wrap;align-items:center;gap:6px}',
      'a.ptmod-fu-inline-btn{text-decoration:none;display:inline-flex;align-items:center}',
      '.ptmod-fu-inline-kpis{width:100%;min-width:0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;box-sizing:border-box}',
      '@media(max-width:680px){.ptmod-fu-inline-kpis{grid-template-columns:1fr}}',
      '.ptmod-fu-inline-kpi{border:1px solid var(--border);border-radius:12px;background:linear-gradient(155deg,color-mix(in srgb,var(--primary,#ec4899) 5%,var(--card)),var(--card) 70%);padding:15px 16px;display:flex;flex-direction:column;gap:8px;min-width:0;box-sizing:border-box}',
      '.ptmod-fu-inline-kpi-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;color:var(--muted-foreground)}',
      '.ptmod-fu-inline-kpi-icon{width:28px;height:28px;border-radius:8px;display:grid;place-items:center;flex:none;background:color-mix(in srgb,var(--primary,#ec4899) 12%,var(--card));color:var(--primary,#ec4899)}',
      '.ptmod-fu-inline-kpi-val{font-size:26px;line-height:1.2;font-weight:var(--agy-fw-semibold,600);letter-spacing:-.02em;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}',
      '.ptmod-fu-inline-kpi-counts{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font-size:12px;font-variant-numeric:tabular-nums}',
      '.ptmod-fu-inline-kpi-status{display:inline-flex;align-items:center;gap:5px;white-space:nowrap}',
      '.ptmod-fu-inline-kpi-status-dot{width:6px;height:6px;border-radius:50%;flex:none;background:currentColor}',
      '.ptmod-fu-inline-kpi-sub{font-size:12px;color:var(--muted-foreground);line-height:1.4;font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
      '.ptmod-fu-inline-ok{color:var(--pt-success-text,var(--success,#22c55e))}',
      '.ptmod-fu-inline-err{color:var(--pt-error-text,var(--error,#ef4444))}',
      '.ptmod-fu-inline-spark{width:100%;height:34px;margin-top:auto;display:block;color:var(--primary,#ec4899)}',
      '.ptmod-fu-inline-card{width:100%;min-width:0;border:1px solid var(--border);background:var(--card);border-radius:12px;overflow:hidden;padding:0;display:flex;flex-direction:column;box-sizing:border-box}',
      '.ptmod-fu-inline-card-head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px 10px}',
      '.ptmod-fu-inline-card-body{padding:0 16px 14px;display:flex;flex-direction:column;gap:10px;min-width:0}',
      '.ptmod-fu-inline-card-title{font-size:14px;font-weight:var(--agy-fw-medium,500);line-height:1.35;margin:0}',
      '.ptmod-fu-inline-meta{font-size:11.5px;color:var(--muted-foreground);font-variant-numeric:tabular-nums;white-space:normal;overflow-wrap:anywhere;line-height:1.5}',
      '.ptmod-fu-inline-sorts{display:flex;gap:6px}',
      '.ptmod-fu-inline-sort{border:1px solid var(--border);border-radius:9999px;background:transparent;color:var(--muted-foreground);font:inherit;font-size:11.5px;padding:3px 10px;cursor:pointer;transition:background-color 120ms ease,color 120ms ease}',
      '.ptmod-fu-inline-sort:hover{background:color-mix(in srgb,var(--foreground) 5%,transparent);color:var(--foreground)}',
      '.ptmod-fu-inline-sort[data-active="true"]{background:color-mix(in srgb,var(--primary,#ec4899) 14%,var(--card));border-color:color-mix(in srgb,var(--primary,#ec4899) 40%,var(--border));color:var(--primary,#ec4899)}',
      '.ptmod-fu-inline-peers{display:flex;flex-wrap:wrap;gap:8px}',
      '.ptmod-fu-inline-peer{display:inline-flex;align-items:center;gap:6px;padding:4px 10px;border-radius:9999px;border:1px solid var(--border);background:color-mix(in srgb,var(--secondary) 45%,transparent);font-size:11.5px}',
      '.ptmod-fu-inline-swatch{width:8px;height:8px;border-radius:999px;flex-shrink:0}',
      '.ptmod-fu-inline-table-wrap{overflow-x:auto;max-width:100%}',
      '.ptmod-fu-inline-table{width:100%;border-collapse:collapse;font-size:12.5px;font-variant-numeric:tabular-nums}',
      '.ptmod-fu-inline-table th,.ptmod-fu-inline-table td{padding:9px 10px;text-align:left;border-bottom:1px solid var(--border);vertical-align:middle;white-space:nowrap}',
      '.ptmod-fu-inline-table th{font-size:12px;color:var(--muted-foreground);font-weight:var(--agy-fw-normal,400)}',
      '.ptmod-fu-inline-table tbody tr:hover{background:color-mix(in srgb,var(--secondary) 48%,transparent)}',
      '.ptmod-fu-inline-table tbody tr:last-child td{border-bottom:0}',
      '.ptmod-fu-inline-num{text-align:right!important}',
      '.ptmod-fu-inline-member-cell{display:flex;align-items:center;gap:7px;font-weight:var(--agy-fw-medium,500)}',
      '.ptmod-fu-inline-self-tag{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:10px;line-height:1.3;background:color-mix(in srgb,var(--primary,#ec4899) 18%,transparent);color:var(--primary,#ec4899);font-weight:var(--agy-fw-medium,500)}',
      '.ptmod-fu-inline-input-row{display:flex;align-items:center;gap:8px}',
      '.ptmod-fu-inline-bar-bg{width:56px;height:6px;border-radius:999px;background:var(--secondary);overflow:hidden;display:inline-block;vertical-align:middle;margin-right:6px}',
      '.ptmod-fu-inline-bar-fill{height:100%;border-radius:999px;background:var(--primary,#ec4899)}',
      '.ptmod-fu-inline-donut-layout{display:grid;grid-template-columns:188px minmax(0,1fr);gap:20px;align-items:center;padding:4px 0 6px}',
      '@media(max-width:640px){.ptmod-fu-inline-donut-layout{grid-template-columns:1fr;justify-items:center}}',
      '.ptmod-fu-inline-donut-stage{position:relative;width:168px;height:168px;display:grid;place-items:center;flex-shrink:0}',
      '.ptmod-fu-inline-donut-svg{width:168px;height:168px;display:block;overflow:visible}',
      '.ptmod-fu-inline-donut-seg{fill:none;transition:opacity 150ms ease,stroke-width 150ms ease;cursor:pointer}',
      '.ptmod-fu-inline-donut-center{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;pointer-events:none;padding:0 26px;box-sizing:border-box}',
      '.ptmod-fu-inline-donut-pct{font-size:24px;line-height:1.15;font-weight:var(--agy-fw-semibold,600);letter-spacing:-.02em;font-variant-numeric:tabular-nums;color:var(--foreground)}',
      '.ptmod-fu-inline-donut-sub{font-size:11.5px;line-height:1.35;color:var(--muted-foreground);max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px}',
      '.ptmod-fu-inline-donut-legend{width:100%;min-width:0;display:flex;flex-direction:column;gap:8px}',
      '.ptmod-fu-inline-donut-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:10px 14px;border-radius:10px;border:1px solid color-mix(in srgb,var(--border) 55%,transparent);background:color-mix(in srgb,var(--secondary) 32%,transparent);transition:background-color 140ms ease,border-color 140ms ease,opacity 140ms ease;cursor:default}',
      '.ptmod-fu-inline-donut-prog-inline{display:flex;align-items:center;gap:8px;flex:1;min-width:120px;max-width:260px;margin-left:6px}',
      '.ptmod-fu-inline-donut-track{position:relative;flex:1;height:10px;border-radius:3px;border:1px solid color-mix(in srgb,var(--border) 80%,transparent);background:color-mix(in srgb,var(--background) 75%,var(--secondary));box-sizing:border-box;overflow:visible}',
      '.ptmod-fu-inline-donut-fill{height:100%;border-radius:2px;transition:width 180ms ease}',
      '.ptmod-fu-inline-donut-tick{position:absolute;top:-2px;bottom:-2px;width:2px;border-radius:1px;background:var(--warning,#f59e0b);pointer-events:none}',
      '.ptmod-fu-inline-donut-prog-text{font-size:11px;font-weight:var(--agy-fw-medium,500);color:var(--foreground);background:color-mix(in srgb,var(--secondary) 75%,transparent);border:1px solid color-mix(in srgb,var(--border) 70%,transparent);border-radius:5px;padding:1px 6px;font-variant-numeric:tabular-nums;white-space:nowrap;flex-shrink:0}',
      '.ptmod-fu-inline-policy-row{display:flex;align-items:center;gap:14px;width:100%;padding:6px 0}',
      '.ptmod-fu-inline-policy-name{display:inline-flex;align-items:center;gap:7px;min-width:96px;max-width:140px;font-size:12.5px;font-weight:var(--agy-fw-medium,500);color:var(--foreground);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex-shrink:0}',
      '.ptmod-fu-inline-policy-slider-wrap{position:relative;flex:1;min-width:140px;display:flex;flex-direction:column;gap:5px;padding-top:2px}',
      '.ptmod-fu-inline-policy-slider{-webkit-appearance:none;appearance:none;width:100%;height:6px;border-radius:999px;background:color-mix(in srgb,var(--border) 90%,var(--secondary));outline:none;cursor:pointer;margin:0;transition:box-shadow 140ms ease}',
      '.ptmod-fu-inline-policy-slider::-webkit-slider-thumb{-webkit-appearance:none;appearance:none;width:16px;height:16px;border-radius:999px;background:var(--background,#0f1115);border:2.5px solid var(--slider-accent,var(--primary,#ec4899));box-shadow:0 2px 6px rgba(0,0,0,.35);cursor:grab;transition:transform 120ms ease,box-shadow 140ms ease}',
      '.ptmod-fu-inline-policy-slider:hover::-webkit-slider-thumb{transform:scale(1.14);box-shadow:0 0 0 4px color-mix(in srgb,var(--slider-accent,var(--primary,#ec4899)) 22%,transparent),0 2px 8px rgba(0,0,0,.4)}',
      '.ptmod-fu-inline-policy-slider:active::-webkit-slider-thumb{cursor:grabbing;transform:scale(1.18);box-shadow:0 0 0 5px color-mix(in srgb,var(--slider-accent,var(--primary,#ec4899)) 28%,transparent),0 2px 8px rgba(0,0,0,.45)}',
      '.ptmod-fu-inline-policy-slider::-moz-range-thumb{width:16px;height:16px;border-radius:999px;background:var(--background,#0f1115);border:2.5px solid var(--slider-accent,var(--primary,#ec4899));box-shadow:0 2px 6px rgba(0,0,0,.35);cursor:grab;box-sizing:border-box}',
      '.ptmod-fu-inline-policy-marks{display:flex;justify-content:space-between;align-items:center;padding:0 1px}',
      '.ptmod-fu-inline-policy-mark{appearance:none;border:0;background:transparent;padding:0;font:inherit;font-size:10px;line-height:1;color:var(--muted-foreground);font-variant-numeric:tabular-nums;cursor:pointer;transition:color 120ms ease}',
      '.ptmod-fu-inline-policy-mark:hover{color:var(--foreground)}',
      '.ptmod-fu-inline-policy-mark[data-active="true"]{color:var(--slider-accent,var(--primary,#ec4899));font-weight:var(--agy-fw-semibold,600)}',
      '.ptmod-fu-inline-policy-input-wrap{display:inline-flex;align-items:center;gap:5px;flex-shrink:0}',
      '.ptmod-fu-inline-policy-num{width:76px;text-align:right;font-variant-numeric:tabular-nums}',
      '.ptmod-fu-inline-policy-unit{font-size:12px;color:var(--muted-foreground);min-width:12px}',
      '.ptmod-fu-inline-donut-row[data-active="true"]{background:color-mix(in srgb,var(--secondary) 72%,transparent);border-color:var(--border)}',
      '.ptmod-fu-inline-donut-row-left{display:flex;align-items:center;gap:8px;flex:1;min-width:0;font-size:12.5px;font-weight:var(--agy-fw-medium,500)}',
      '.ptmod-fu-inline-donut-row-left .ptmod-fu-inline-self-tag{flex-shrink:0}',
      '.ptmod-fu-inline-donut-row-name{flex-shrink:0;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      '.ptmod-fu-inline-donut-row-right{display:flex;align-items:center;gap:12px;flex-shrink:0;font-variant-numeric:tabular-nums}',
      '.ptmod-fu-inline-donut-row-pct{font-size:13px;font-weight:var(--agy-fw-semibold,600);color:var(--foreground);min-width:46px;text-align:right}',
      '.ptmod-fu-inline-donut-row-meta{font-size:11.5px;color:var(--muted-foreground);white-space:nowrap}',
      '.ptmod-fu-inline-policy-badge{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:10.5px;line-height:1.35;font-weight:var(--agy-fw-medium,500);white-space:nowrap}',
      '.ptmod-fu-inline-policy-badge[data-state="warn"]{background:color-mix(in srgb,var(--warning,#f59e0b) 16%,transparent);color:#d97706;border:1px solid color-mix(in srgb,var(--warning,#f59e0b) 40%,transparent)}',
      '.ptmod-fu-inline-policy-badge[data-state="over"]{background:color-mix(in srgb,var(--error,#ef4444) 15%,transparent);color:var(--pt-error-text,var(--error,#ef4444));border:1px solid color-mix(in srgb,var(--error,#ef4444) 38%,transparent)}',
      '.ptmod-fu-inline-policy-badge[data-state="ok"]{background:color-mix(in srgb,var(--secondary) 60%,transparent);color:var(--muted-foreground);border:1px solid var(--border)}',
      '.ptmod-fu-inline-warn-bar{width:100%;min-width:0;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;border-radius:10px;padding:9px 12px;font-size:12px;color:var(--foreground);box-sizing:border-box}',
      '.ptmod-fu-inline-warn-bar[data-state="warn"]{border:1px solid color-mix(in srgb,var(--warning,#f59e0b) 45%,transparent);background:color-mix(in srgb,var(--warning,#f59e0b) 12%,transparent)}',
      '.ptmod-fu-inline-warn-bar[data-state="over"]{border:1px solid color-mix(in srgb,var(--error,#ef4444) 42%,transparent);background:color-mix(in srgb,var(--error,#ef4444) 10%,transparent)}',
      '.ptmod-fu-inline-warn-bar[data-state="info"]{border:1px solid color-mix(in srgb,var(--border) 90%,transparent);background:color-mix(in srgb,var(--secondary) 55%,var(--card));color:var(--muted-foreground)}',
      '@keyframes ptmodFuToastIn{from{opacity:0;transform:translateY(12px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}',
      '.ptmod-fu-inline-toast{position:fixed;right:20px;bottom:20px;z-index:2147483640;width:min(360px,calc(100vw - 32px));border:1px solid var(--border);border-radius:12px;background:color-mix(in srgb,var(--card,#18181b) 94%,transparent);backdrop-filter:blur(10px);color:var(--foreground);box-shadow:0 12px 32px rgba(0,0,0,.32);padding:12px 14px;display:flex;flex-direction:column;gap:10px;box-sizing:border-box;font-family:var(--agy-font-sans,inherit);animation:ptmodFuToastIn 180ms ease-out}',
      '.ptmod-fu-inline-toast[data-state="warn"]{border-color:color-mix(in srgb,var(--warning,#f59e0b) 42%,var(--border))}',
      '.ptmod-fu-inline-toast[data-state="over"]{border-color:color-mix(in srgb,var(--error,#ef4444) 42%,var(--border))}',
      '.ptmod-fu-inline-toast-head{display:flex;align-items:center;justify-content:space-between;gap:8px}',
      '.ptmod-fu-inline-toast-title{font-size:13px;font-weight:var(--agy-fw-semibold,600);color:var(--foreground)}',
      '.ptmod-fu-inline-toast[data-state="warn"] .ptmod-fu-inline-toast-title{color:#f59e0b}',
      '.ptmod-fu-inline-toast[data-state="over"] .ptmod-fu-inline-toast-title{color:var(--pt-error-text,var(--error,#ef4444))}',
      '.ptmod-fu-inline-toast-close{appearance:none;border:0;background:transparent;color:var(--muted-foreground);font:inherit;font-size:16px;line-height:1;padding:0 2px;cursor:pointer}',
      '.ptmod-fu-inline-toast-close:hover{color:var(--foreground)}',
      '.ptmod-fu-inline-toast-msg{font-size:12px;line-height:1.5;color:var(--foreground)}',
      '.ptmod-fu-inline-toast-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px}',
      '.ptmod-fu-inline-donut-empty{padding:16px 0;font-size:12.5px;color:var(--muted-foreground);text-align:center}',
      '.ptmod-fu-inline-empty{text-align:center;padding:24px 16px;font-size:12.5px;color:var(--muted-foreground);line-height:1.55}',
      '.ptmod-fu-inline-form{display:flex;flex-direction:column;gap:14px}',
      '.ptmod-fu-inline-grid-2{display:grid;grid-template-columns:1fr 1fr;gap:12px}',
      '@media(max-width:600px){.ptmod-fu-inline-grid-2{grid-template-columns:1fr}}',
      '.ptmod-fu-inline-field{display:flex;flex-direction:column;gap:5px}',
      '.ptmod-fu-inline-label{font-size:12px;color:var(--muted-foreground)}',
      '.ptmod-fu-inline-input{width:100%;border:1px solid var(--border);border-radius:8px;background:var(--background);color:var(--foreground);font:inherit;font-size:12.5px;padding:7px 10px;box-sizing:border-box}',
      '.ptmod-fu-inline-palette{display:flex;flex-wrap:wrap;gap:8px}',
      '.ptmod-fu-inline-color{width:24px;height:24px;border-radius:999px;border:2px solid transparent;cursor:pointer;padding:0}',
      '.ptmod-fu-inline-color[data-selected="true"]{border-color:var(--foreground);transform:scale(1.08)}',
      '.ptmod-fu-inline-toggle{display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:12.5px}',
      '.ptmod-fu-inline-privacy{font-size:11.5px;color:var(--muted-foreground);line-height:1.5;border-top:1px solid var(--border);padding:12px 16px 14px}',
      '.ptmod-fu-inline-quota-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}',
      '@media(max-width:720px){.ptmod-fu-inline-quota-grid{grid-template-columns:1fr}}',
      '.ptmod-fu-inline-quota-tile{border:1px solid var(--border);border-radius:10px;padding:12px;background:color-mix(in srgb,var(--secondary) 24%,transparent);display:flex;flex-direction:column;gap:8px;min-width:0}',
      '.ptmod-fu-inline-quota-head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}',
      '.ptmod-fu-inline-quota-name{display:flex;align-items:center;gap:6px;font-size:13px;font-weight:var(--agy-fw-semibold,600);flex-wrap:wrap}',
      '.ptmod-fu-inline-quota-right{display:flex;flex-direction:column;align-items:flex-end;gap:2px;flex-shrink:0}',
      '.ptmod-fu-inline-quota-pct{font-size:18px;font-weight:var(--agy-fw-semibold,600);line-height:1.1;font-variant-numeric:tabular-nums;color:var(--success,#22c55e)}',
      '.ptmod-fu-inline-quota-pct[data-level="warn"]{color:var(--warning,#f59e0b)}',
      '.ptmod-fu-inline-quota-pct[data-level="low"]{color:var(--error,#ef4444)}',
      '.ptmod-fu-inline-quota-bar{width:100%;height:6px;border-radius:999px;background:var(--secondary);overflow:hidden}',
      '.ptmod-fu-inline-quota-fill{height:100%;border-radius:999px;background:var(--success,#22c55e);transition:width 180ms ease}',
      '.ptmod-fu-inline-quota-fill[data-level="warn"]{background:var(--warning,#f59e0b)}',
      '.ptmod-fu-inline-quota-fill[data-level="low"]{background:var(--error,#ef4444)}',
      '.ptmod-fu-inline-quota-rows{display:flex;flex-direction:column;gap:5px;font-size:12px}',
      '.ptmod-fu-inline-quota-row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}',
      '.ptmod-fu-inline-quota-key{color:var(--muted-foreground);font-size:11px;flex-shrink:0}',
      '.ptmod-fu-inline-quota-val{font-variant-numeric:tabular-nums;display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}',
      '.ptmod-fu-inline-badge{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;font-size:10px;line-height:1.35;border:1px solid var(--border);background:var(--card);color:var(--muted-foreground);font-weight:var(--agy-fw-medium,500)}',
      '.ptmod-fu-inline-badge[data-tone="ok"]{border-color:color-mix(in srgb,var(--success,#22c55e) 45%,var(--border));color:var(--success,#22c55e)}',
      '.ptmod-fu-inline-badge[data-tone="warn"]{border-color:color-mix(in srgb,var(--warning,#f59e0b) 45%,var(--border));color:var(--warning,#f59e0b)}',
      '.ptmod-fu-inline-badge[data-tone="low"]{border-color:color-mix(in srgb,var(--error,#ef4444) 45%,var(--border));color:var(--error,#ef4444)}'
    ].join('\\n');
    (document.head || document.documentElement).appendChild(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function fmtInt(n) { return Math.round(Number(n) || 0).toLocaleString('en-US'); }
  function fmtTokens(n) {
    const v = Number(n) || 0;
    if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
    if (v >= 1e3) return (v / 1e3).toFixed(2) + 'K';
    return String(Math.round(v));
  }
  function fmtUsd(n) { return '$' + (Number(n) || 0).toFixed(2); }
  function fmtDateRange(range) {
    if (!range || !Number.isFinite(range.startMs) || !Number.isFinite(range.endMs)) return '';
    if (range.preset === 'cycle' || range.preset === 'cycle-5h') {
      return fmtCycleWindow(range.startMs, range.endMs);
    }
    const f = ms => {
      const d = new Date(ms);
      return d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
    };
    const a = f(range.startMs);
    const b = f(Math.max(range.startMs, range.endMs - 1));
    return a === b ? a : a + ' - ' + b;
  }
  function fmtRelative(ms) {
    if (!ms) return '未同步';
    const diff = Math.max(0, Date.now() - ms);
    const min = Math.floor(diff / 60000);
    if (min < 1) return '刚刚';
    if (min < 60) return min + ' 分钟前';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + ' 小时前';
    return Math.floor(hr / 24) + ' 天前';
  }
  function fmtDurationShort(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '即将';
    const totalMin = Math.max(1, Math.round(ms / 60000));
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    if (days > 0) return days + '天 ' + hours + '小时';
    if (hours > 0) return hours + '小时 ' + mins + '分';
    return mins + '分钟';
  }
  function fmtCycleWindow(startMs, endMs) {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs <= 0 || endMs <= 0) return '';
    const d1 = new Date(startMs);
    const d2 = new Date(endMs);
    const hm = d => String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    const md = d => String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
    const sameDay = d1.getFullYear() === d2.getFullYear() && d1.getMonth() === d2.getMonth() && d1.getDate() === d2.getDate();
    if (sameDay) return hm(d1) + ' ~ ' + hm(d2);
    return md(d1) + ' ' + hm(d1) + ' ~ ' + md(d2) + ' ' + hm(d2);
  }

  function buildSharedQuotaCard(sharedQuota) {
    if (!sharedQuota || !sharedQuota.available || !Array.isArray(sharedQuota.pools) || !sharedQuota.pools.length) {
      return null;
    }
    const card = el('div', 'ptmod-fu-inline-card');
    const head = el('div', 'ptmod-fu-inline-card-head');
    head.appendChild(el('h3', 'ptmod-fu-inline-card-title', '共享额度池估算（5 小时 & 本周）'));
    const fineNote = sharedQuota.fineCoverageCount > 0
      ? (' · ' + sharedQuota.fineCoverageCount + ' 人 10m 细粒度')
      : '';
    head.appendChild(el('span', 'ptmod-fu-inline-meta',
      '合算全组 ' + fmtInt(sharedQuota.totalMembers) + ' 人' + fineNote + ' · 采样于 ' + fmtRelative(sharedQuota.updatedAtMs)
    ));
    card.appendChild(head);

    const grid = el('div', 'ptmod-fu-inline-quota-grid');
    for (const p of sharedQuota.pools) {
      const tile = el('div', 'ptmod-fu-inline-quota-tile');
      const remPct = Math.min(100, Math.max(0, Number(p.remainingPercent) || 0));
      const level = remPct < 20 ? 'low' : (remPct < 50 ? 'warn' : 'ok');

      const th = el('div', 'ptmod-fu-inline-quota-head');
      const nameWrap = el('div', 'ptmod-fu-inline-quota-name');
      nameWrap.appendChild(el('span', '', p.displayName || p.poolKey));
      nameWrap.appendChild(el('span', 'ptmod-fu-inline-badge', p.window === 'weekly' ? '本周' : '5 小时'));
      th.appendChild(nameWrap);

      const right = el('div', 'ptmod-fu-inline-quota-right');
      const pctEl = el('div', 'ptmod-fu-inline-quota-pct', remPct.toFixed(1) + '%');
      pctEl.dataset.level = level;
      right.appendChild(pctEl);
      const resetText = p.expired
        ? '周期已重置'
        : (p.msUntilReset != null
            ? (fmtDurationShort(p.msUntilReset) + '后重置')
            : (p.status === 'full' ? '满额未触发计时' : '待下次采样'));
      right.appendChild(el('span', 'ptmod-fu-inline-meta', resetText));
      th.appendChild(right);
      tile.appendChild(th);

      const bar = el('div', 'ptmod-fu-inline-quota-bar');
      const fill = el('div', 'ptmod-fu-inline-quota-fill');
      fill.style.width = remPct + '%';
      fill.dataset.level = level;
      bar.appendChild(fill);
      tile.appendChild(bar);

      const rows = el('div', 'ptmod-fu-inline-quota-rows');

      if (p.status !== 'full' && p.cycleStartMs && p.observedAtMs) {
        const winText = fmtCycleWindow(p.cycleStartMs, p.observedAtMs);
        if (winText) {
          const rWin = el('div', 'ptmod-fu-inline-quota-row');
          rWin.appendChild(el('span', 'ptmod-fu-inline-quota-key', '统计窗口'));
          rWin.appendChild(el('span', 'ptmod-fu-inline-meta', winText));
          rows.appendChild(rWin);
        }
      }

      const rUsed = el('div', 'ptmod-fu-inline-quota-row');
      rUsed.appendChild(el('span', 'ptmod-fu-inline-quota-key', '本周期全组已耗'));
      const usedText = fmtUsd(p.observedCostUsd) + ' · ' + fmtTokens(p.observedTokens) + ' · ' + fmtInt(p.observedRequests) + ' 次'
        + (p.contributingMemberCount > 0 ? ('（' + p.contributingMemberCount + ' 人）') : '');
      rUsed.appendChild(el('span', 'ptmod-fu-inline-quota-val', usedText));
      rows.appendChild(rUsed);

      const rFull = el('div', 'ptmod-fu-inline-quota-row');
      rFull.appendChild(el('span', 'ptmod-fu-inline-quota-key', '反推 100% 满额'));
      const rFullVal = el('span', 'ptmod-fu-inline-quota-val');
      if (p.status === 'estimated') {
        rFullVal.appendChild(el('span', '',
          '≈ ' + (p.estimatedFullUsd != null ? fmtUsd(p.estimatedFullUsd) : '-') + ' · ' + fmtTokens(p.estimatedFullTokens)
        ));
        const confBadge = el('span', 'ptmod-fu-inline-badge',
          p.confidence === 'high' ? '高置信' : (p.confidence === 'medium' ? '中置信' : '参考')
        );
        confBadge.dataset.tone = p.confidence === 'high' ? 'ok' : (p.confidence === 'medium' ? 'warn' : '');
        rFullVal.appendChild(confBadge);
      } else if (p.status === 'full') {
        rFullVal.appendChild(el('span', 'ptmod-fu-inline-meta', '当前满额（100%），产生消耗后自动推算'));
      } else if (p.status === 'unobserved') {
        rFullVal.appendChild(el('span', 'ptmod-fu-inline-meta', '未观测到本周期组内请求（可能由未同步设备消耗）'));
      } else if (p.status === 'insufficient') {
        rFullVal.appendChild(el('span', 'ptmod-fu-inline-meta', '本周期样本积累中（已用 ' + (Number(p.usedPercent) || 0).toFixed(1) + '%）'));
      } else {
        rFullVal.appendChild(el('span', 'ptmod-fu-inline-meta', '周期已重置，等待新一次额度采样'));
      }
      rFull.appendChild(rFullVal);
      rows.appendChild(rFull);

      if (p.status === 'estimated') {
        const rRem = el('div', 'ptmod-fu-inline-quota-row');
        rRem.appendChild(el('span', 'ptmod-fu-inline-quota-key', '预计剩余可用'));
        const rRemVal = el('span', 'ptmod-fu-inline-quota-val');
        rRemVal.appendChild(el('span', '',
          '≈ ' + (p.estimatedRemainingUsd != null ? fmtUsd(p.estimatedRemainingUsd) : '-') + ' · ' + fmtTokens(p.estimatedRemainingTokens)
        ));
        if (p.willLastUntilReset === true) {
          const okBadge = el('span', 'ptmod-fu-inline-badge', '预计可撑到重置');
          okBadge.dataset.tone = 'ok';
          rRemVal.appendChild(okBadge);
        } else if (p.willLastUntilReset === false && p.estimatedRunwayMs != null) {
          const warnBadge = el('span', 'ptmod-fu-inline-badge', '约 ' + fmtDurationShort(p.estimatedRunwayMs) + ' 耗尽');
          warnBadge.dataset.tone = p.estimatedRunwayMs < 3600000 ? 'low' : 'warn';
          rRemVal.appendChild(warnBadge);
        }
        rRem.appendChild(rRemVal);
        rows.appendChild(rRem);
      }

      tile.appendChild(rows);
      grid.appendChild(tile);
    }
    const body = el('div', 'ptmod-fu-inline-card-body');
    body.appendChild(grid);
    card.appendChild(body);
    return card;
  }

  function buildKpiSvg(kind) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const paths = kind === 'requests'
      ? ['M8 3L4 7l4 4', 'M4 7h16', 'M16 21l4-4-4-4', 'M20 17H4']
      : (kind === 'tokens'
          ? ['M12 2L2 7l10 5 10-5-10-5z', 'M2 17l10 5 10-5', 'M2 12l10 5 10-5']
          : ['M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1-2-1z', 'M8 7h8', 'M8 11h8', 'M8 15h5']);
    for (const d of paths) {
      const p = document.createElementNS(SVG_NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function buildSparkline(points, key) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 180 34');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.classList.add('ptmod-fu-inline-spark');
    const vals = Array.isArray(points) && points.length ? points.map(p => Number(p && p[key]) || 0) : [0, 0];
    const max = Math.max(1e-9, ...vals);
    const step = vals.length > 1 ? 180 / (vals.length - 1) : 180;
    const pts = vals.map((v, i) => (i * step).toFixed(2) + ',' + (30 - (v / max) * 25).toFixed(2));
    const area = document.createElementNS(SVG_NS, 'polygon');
    area.setAttribute('points', '0,32 ' + pts.join(' ') + ' 180,32');
    area.setAttribute('fill', 'currentColor');
    area.setAttribute('fill-opacity', '0.12');
    svg.appendChild(area);
    const line = document.createElementNS(SVG_NS, 'polyline');
    line.setAttribute('points', pts.join(' '));
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', 'currentColor');
    line.setAttribute('stroke-width', '1.8');
    line.setAttribute('stroke-linejoin', 'round');
    line.setAttribute('stroke-linecap', 'round');
    svg.appendChild(line);
    return svg;
  }

  function getMgmtPage() {
    return document.querySelector('[data-agy-management-page]');
  }

  function updateTabButtonVisual() {
    const btn = document.querySelector('[' + TAB_ATTR + '] .ptmod-fu-inline-tab-btn');
    if (btn) btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    const dot = document.querySelector('[' + TAB_ATTR + '] .ptmod-fu-inline-dot');
    if (dot && latestConfig) {
      dot.dataset.state = latestConfig.lastSyncStatus || 'idle';
    }
  }

  function setNativeBodyHidden(page, hidden) {
    if (!page) return;
    const bodies = page.querySelectorAll('.pt-content > .pt-body:not([' + ROOT_ATTR + '])');
    for (const b of bodies) {
      b.hidden = hidden;
    }
  }

  function deactivateFamilyView() {
    active = false;
    updateTabButtonVisual();
    const page = getMgmtPage();
    if (page) {
      const host = page.querySelector('[' + ROOT_ATTR + ']');
      if (host) host.remove();
      setNativeBodyHidden(page, false);
    }
  }

  function buildLanCard(lan, onDiscover, onNotice) {
    const card = el('div', 'ptmod-fu-inline-card');
    const head = el('div', 'ptmod-fu-inline-card-head');
    const titleWrap = el('div', 'ptmod-fu-inline-member-cell');
    const d = el('span', 'ptmod-fu-inline-dot');
    d.dataset.state = lan && lan.active ? 'ok' : 'idle';
    titleWrap.appendChild(d);
    titleWrap.appendChild(el('span', 'ptmod-fu-inline-card-title', '局域网 P2P 节点'));
    const peers = (lan && Array.isArray(lan.peers)) ? lan.peers : [];
    const online = peers.filter(p => p.online).length;
    titleWrap.appendChild(el('span', 'ptmod-fu-inline-meta', online + ' 在线 / ' + peers.length + ' 已发现'));
    head.appendChild(titleWrap);

    const scanBtn = el('button', 'ptmod-fu-inline-btn', '扫描发现');
    scanBtn.type = 'button';
    scanBtn.addEventListener('click', async () => {
      scanBtn.disabled = true;
      scanBtn.textContent = '扫描中…';
      try { await onDiscover(); }
      catch (err) { onNotice('扫描失败：' + (err && err.message || err), 'error'); }
      finally { scanBtn.disabled = false; scanBtn.textContent = '扫描发现'; }
    });
    head.appendChild(scanBtn);
    card.appendChild(head);

    const body = el('div', 'ptmod-fu-inline-card-body');
    if (lan && Array.isArray(lan.localAddresses) && lan.localAddresses.length) {
      body.appendChild(el('div', 'ptmod-fu-inline-meta', '本机局域网地址：' + lan.localAddresses.join(' , ')));
    }
    if (lan && lan.udpWarning) {
      body.appendChild(el('div', 'ptmod-fu-inline-meta', 'UDP 发现提示：' + lan.udpWarning + '（可在「同步设置」中手动添加节点 IP:端口）'));
    }

    if (!peers.length) {
      body.appendChild(el('div', 'ptmod-fu-inline-meta', '暂未发现其他局域网成员；请确认对方已开启 Antigravity、在同一 Wi-Fi 且填写了相同的家庭口令。'));
      card.appendChild(body);
      return card;
    }

    const row = el('div', 'ptmod-fu-inline-peers');
    for (const p of peers) {
      const pill = el('span', 'ptmod-fu-inline-peer');
      const pd = el('span', 'ptmod-fu-inline-dot');
      pd.dataset.state = p.online ? 'ok' : 'idle';
      pill.appendChild(pd);
      const sw = el('span', 'ptmod-fu-inline-swatch');
      sw.style.background = p.memberColor || '#ec4899';
      pill.appendChild(sw);
      pill.appendChild(el('span', '', (p.memberName || p.memberId) + ' (' + (p.endpoint || '') + ')'));
      row.appendChild(pill);
    }
    body.appendChild(row);
    card.appendChild(body);
    return card;
  }

  function buildKpiGrid(totals, sparkline) {
    const grid = el('div', 'ptmod-fu-inline-kpis');

    const k1 = el('div', 'ptmod-fu-inline-kpi');
    const h1 = el('div', 'ptmod-fu-inline-kpi-head');
    h1.appendChild(el('span', '', '请求次数'));
    const ic1 = el('span', 'ptmod-fu-inline-kpi-icon');
    ic1.appendChild(buildKpiSvg('requests'));
    h1.appendChild(ic1);
    k1.appendChild(h1);
    k1.appendChild(el('div', 'ptmod-fu-inline-kpi-val', fmtInt(totals.requests)));
    const s1 = el('div', 'ptmod-fu-inline-kpi-counts');
    const okSpan = el('span', 'ptmod-fu-inline-kpi-status ptmod-fu-inline-ok');
    okSpan.appendChild(el('span', 'ptmod-fu-inline-kpi-status-dot'));
    okSpan.appendChild(el('span', '', fmtInt(totals.success) + ' 成功'));
    const errSpan = el('span', 'ptmod-fu-inline-kpi-status ptmod-fu-inline-err');
    errSpan.appendChild(el('span', 'ptmod-fu-inline-kpi-status-dot'));
    errSpan.appendChild(el('span', '', fmtInt(totals.errors) + ' 错误'));
    s1.appendChild(okSpan);
    s1.appendChild(errSpan);
    k1.appendChild(s1);
    k1.appendChild(el('div', 'ptmod-fu-inline-kpi-sub', fmtInt(totals.retries) + ' 重试错误'));
    k1.appendChild(buildSparkline(sparkline, 'requests'));
    grid.appendChild(k1);

    const k2 = el('div', 'ptmod-fu-inline-kpi');
    const h2 = el('div', 'ptmod-fu-inline-kpi-head');
    h2.appendChild(el('span', '', '累计 Token'));
    const ic2 = el('span', 'ptmod-fu-inline-kpi-icon');
    ic2.appendChild(buildKpiSvg('tokens'));
    h2.appendChild(ic2);
    k2.appendChild(h2);
    k2.appendChild(el('div', 'ptmod-fu-inline-kpi-val', fmtTokens(totals.totalTokens)));
    k2.appendChild(el('div', 'ptmod-fu-inline-kpi-sub', fmtTokens(totals.totalInputTokens) + ' 输入 / ' + fmtTokens(totals.outputTokens) + ' 输出'));
    const hit = totals.cacheHitPercent == null ? '-' : totals.cacheHitPercent.toFixed(1) + '%';
    k2.appendChild(el('div', 'ptmod-fu-inline-kpi-sub', '缓存命中 ' + hit + ' (' + fmtTokens(totals.cacheReadTokens) + ')'));
    k2.appendChild(buildSparkline(sparkline, 'tokens'));
    grid.appendChild(k2);

    const k3 = el('div', 'ptmod-fu-inline-kpi');
    const h3 = el('div', 'ptmod-fu-inline-kpi-head');
    h3.appendChild(el('span', '', '估算费用'));
    const ic3 = el('span', 'ptmod-fu-inline-kpi-icon');
    ic3.appendChild(buildKpiSvg('cost'));
    h3.appendChild(ic3);
    k3.appendChild(h3);
    k3.appendChild(el('div', 'ptmod-fu-inline-kpi-val', fmtUsd(totals.costUsd)));
    k3.appendChild(el('div', 'ptmod-fu-inline-kpi-sub', '单次均价 ' + fmtUsd(totals.avgCostPerRequest)));
    k3.appendChild(el('div', 'ptmod-fu-inline-kpi-sub', '共 ' + fmtInt(totals.memberCount) + ' 位成员'));
    k3.appendChild(buildSparkline(sparkline, 'costUsd'));
    grid.appendChild(k3);

    return grid;
  }

  function buildMembersCard(members, rerender, onRemove) {
    const card = el('div', 'ptmod-fu-inline-card');
    const head = el('div', 'ptmod-fu-inline-card-head');
    head.appendChild(el('h3', 'ptmod-fu-inline-card-title', '成员用量排行'));
    const sorts = el('div', 'ptmod-fu-inline-sorts');
    for (const [k, label] of [['totalTokens', '按 Token'], ['requests', '按次数'], ['costUsd', '按费用']]) {
      const b = el('button', 'ptmod-fu-inline-sort', label);
      b.type = 'button';
      b.dataset.active = String(memberSort === k);
      b.addEventListener('click', () => { memberSort = k; rerender(); });
      sorts.appendChild(b);
    }
    head.appendChild(sorts);
    card.appendChild(head);

    if (!members || !members.length) {
      card.appendChild(el('div', 'ptmod-fu-inline-empty', '暂未收到成员数据，点击右上角「立即同步」刷新并共享本机用量。'));
      return card;
    }

    const shareKey = memberSort === 'requests' ? 'requestSharePercent' : (memberSort === 'costUsd' ? 'costSharePercent' : 'tokenSharePercent');
    const sorted = [...members].sort((a, b) => (Number(b[memberSort]) || 0) - (Number(a[memberSort]) || 0));
    const showAccountCol = sorted.some(m => Boolean(m.accountLabel));
    const wrap = el('div', 'ptmod-fu-inline-table-wrap');
    const table = el('table', 'ptmod-fu-inline-table');
    const thead = el('thead');
    const hr = el('tr');
    const cols = [['#', false], ['成员', false]];
    if (showAccountCol) cols.push(['账号', false]);
    cols.push(['请求', true], ['Token', true], ['缓存', true], ['费用', true], ['占比', false], ['主力模型', false], ['同步', false], ['操作', true]);
    for (const [lbl, isNum] of cols) {
      hr.appendChild(el('th', isNum ? 'ptmod-fu-inline-num' : '', lbl));
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el('tbody');
    sorted.forEach((m, i) => {
      const tr = el('tr');
      tr.appendChild(el('td', '', String(i + 1)));
      const tdName = el('td');
      const mc = el('div', 'ptmod-fu-inline-member-cell');
      const sw = el('span', 'ptmod-fu-inline-swatch');
      sw.style.background = m.memberColor || '#ec4899';
      mc.appendChild(sw);
      mc.appendChild(el('span', '', m.memberName || m.memberId));
      if (latestConfig && m.memberId === latestConfig.memberId) {
        mc.appendChild(el('span', 'ptmod-fu-inline-self-tag', '我'));
      }
      tdName.appendChild(mc);
      tr.appendChild(tdName);

      if (showAccountCol) {
        const tdAcct = el('td', '', m.accountLabel || '—');
        tdAcct.style.color = 'var(--muted-foreground)';
        tdAcct.style.fontSize = '12px';
        tdAcct.style.whiteSpace = 'nowrap';
        tr.appendChild(tdAcct);
      }

      tr.appendChild(el('td', 'ptmod-fu-inline-num', fmtInt(m.requests)));
      tr.appendChild(el('td', 'ptmod-fu-inline-num', fmtTokens(m.totalTokens)));
      tr.appendChild(el('td', 'ptmod-fu-inline-num', m.cacheHitPercent == null ? '-' : m.cacheHitPercent.toFixed(1) + '%'));
      tr.appendChild(el('td', 'ptmod-fu-inline-num', fmtUsd(m.costUsd)));

      const tdShare = el('td');
      const pct = Math.min(100, Math.max(0, Number(m[shareKey]) || 0));
      const barBg = el('span', 'ptmod-fu-inline-bar-bg');
      const barFill = el('div', 'ptmod-fu-inline-bar-fill');
      barFill.style.width = pct + '%';
      barFill.style.background = m.memberColor || '#ec4899';
      barBg.appendChild(barFill);
      tdShare.appendChild(barBg);
      tdShare.appendChild(el('span', '', pct.toFixed(1) + '%'));
      tr.appendChild(tdShare);

      tr.appendChild(el('td', '', m.topModelName || '-'));
      tr.appendChild(el('td', '', fmtRelative(m.lastSyncedAtMs)));

      const tdOp = el('td', 'ptmod-fu-inline-num');
      if (latestConfig && m.memberId !== latestConfig.memberId && (latestConfig.syncMode === 'lan' || latestConfig.syncMode === 'both')) {
        const del = el('button', 'ptmod-fu-inline-btn ptmod-fu-inline-btn-danger', '移除');
        del.type = 'button';
        del.addEventListener('click', () => { void onRemove(m.memberId); });
        tdOp.appendChild(del);
      } else {
        tdOp.appendChild(el('span', 'ptmod-fu-inline-meta', m.memberId === (latestConfig && latestConfig.memberId) ? '本机' : '-'));
      }
      tr.appendChild(tdOp);
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    card.appendChild(wrap);
    return card;
  }

  function buildWeeklyQuotaDonutCard(sharedQuota, rerender) {
    const pools = sharedQuota && Array.isArray(sharedQuota.pools)
      ? sharedQuota.pools.filter(p => p && p.window === 'weekly')
      : [];
    if (!pools.length) return null;

    let activePool = pools.find(p => p.poolKey === donutPoolKey) || pools[0];
    donutPoolKey = activePool.poolKey;

    const card = el('div', 'ptmod-fu-inline-card');
    const head = el('div', 'ptmod-fu-inline-card-head');
    const titleWrap = el('div');
    titleWrap.style.display = 'flex';
    titleWrap.style.flexWrap = 'wrap';
    titleWrap.style.alignItems = 'baseline';
    titleWrap.style.gap = '8px';
    titleWrap.appendChild(el('h3', 'ptmod-fu-inline-card-title', '本周额度占比'));
    if (activePool.cycleStartMs && activePool.observedAtMs) {
      titleWrap.appendChild(el('span', 'ptmod-fu-inline-meta', fmtCycleWindow(activePool.cycleStartMs, activePool.observedAtMs)));
    }
    head.appendChild(titleWrap);

    const poolTabs = el('div', 'ptmod-fu-inline-sorts');
    for (const p of pools) {
      const btn = el('button', 'ptmod-fu-inline-sort', p.displayName || p.poolKey);
      btn.type = 'button';
      btn.dataset.active = String(p.poolKey === activePool.poolKey);
      btn.addEventListener('click', () => {
        if (donutPoolKey === p.poolKey) return;
        donutPoolKey = p.poolKey;
        rerender();
      });
      poolTabs.appendChild(btn);
    }
    head.appendChild(poolTabs);
    card.appendChild(head);

    const body = el('div', 'ptmod-fu-inline-card-body');
    if (activePool.status === 'expired') {
      body.appendChild(el('div', 'ptmod-fu-inline-donut-empty', '本周期已过期，等待下次采样刷新。'));
      card.appendChild(body);
      return card;
    }

    const remPct = Math.max(0, Math.min(100, Number(activePool.remainingPercent) || 0));
    const usedPct = Math.max(0, Math.min(100, Number(activePool.usedPercent) || 0));
    const rawContribs = Array.isArray(activePool.contributors)
      ? activePool.contributors
      : (Array.isArray(activePool.topContributors)
          ? activePool.topContributors.map(c => ({
              ...c,
              shareOfUsedPercent: Number(c.sharePercent) || 0,
              shareOfTotalPercent: Math.round(usedPct * ((Number(c.sharePercent) || 0) / 100) * 10) / 10
            }))
          : []);

    const segments = [];
    const hasMemberShare = activePool.status !== 'full' && activePool.status !== 'unobserved' && rawContribs.length > 0;
    if (hasMemberShare) {
      for (const c of rawContribs) {
        const pct = Math.max(0, Number(c.shareOfTotalPercent) || 0);
        if (pct <= 0) continue;
        const pStatus = evalPolicyStatus(latestQuotaPolicy, c.memberId, pct);
        segments.push({
          key: 'member:' + c.memberId,
          label: c.memberName || c.memberId,
          isSelf: Boolean(latestConfig && c.memberId === latestConfig.memberId),
          color: c.memberColor || '#ec4899',
          pct,
          costText: Number(c.costUsd) > 0 ? ('≈ ' + fmtUsd(c.costUsd)) : fmtTokens(c.totalTokens),
          subText: '已耗 ' + (Number(c.shareOfUsedPercent) || 0).toFixed(1) + '%',
          centerSub: (c.memberName || c.memberId) + ' · 占周额度',
          policyStatus: pStatus
        });
      }
    } else if (usedPct > 0) {
      segments.push({
        key: 'unobserved',
        label: '已消耗（暂无记录）',
        isSelf: false,
        color: 'color-mix(in srgb, var(--muted-foreground) 45%, transparent)',
        pct: usedPct,
        costText: '—',
        subText: '未采集到明细',
        centerSub: '已消耗 · 暂无记录'
      });
    }

    segments.push({
      key: 'remaining',
      label: '剩余可用',
      isSelf: false,
      color: 'rgba(34, 197, 94, 0.85)',
      pct: remPct,
      costText: activePool.estimatedRemainingUsd != null ? ('≈ ' + fmtUsd(activePool.estimatedRemainingUsd)) : (activePool.status === 'full' ? '满额' : '—'),
      subText: activePool.msUntilReset != null && activePool.msUntilReset > 0 ? (fmtDurationShort(activePool.msUntilReset) + '后重置') : '',
      centerSub: '剩余可用'
    });

    const layout = el('div', 'ptmod-fu-inline-donut-layout');
    const stage = el('div', 'ptmod-fu-inline-donut-stage');
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 168 168');
    svg.setAttribute('class', 'ptmod-fu-inline-donut-svg');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', (activePool.displayName || activePool.poolKey) + ' 本周额度占比环形图');

    const radius = 62;
    const baseStroke = 20;
    const circumference = 2 * Math.PI * radius;

    const track = document.createElementNS(SVG_NS, 'circle');
    track.setAttribute('cx', '84');
    track.setAttribute('cy', '84');
    track.setAttribute('r', String(radius));
    track.setAttribute('fill', 'none');
    track.setAttribute('stroke', 'color-mix(in srgb, var(--secondary) 70%, transparent)');
    track.setAttribute('stroke-width', String(baseStroke));
    svg.appendChild(track);

    const centerWrap = el('div', 'ptmod-fu-inline-donut-center');
    const centerPct = el('div', 'ptmod-fu-inline-donut-pct', remPct.toFixed(1) + '%');
    const centerSub = el('div', 'ptmod-fu-inline-donut-sub', '剩余可用');
    centerWrap.appendChild(centerPct);
    centerWrap.appendChild(centerSub);

    const totalPctSum = segments.reduce((sum, s) => sum + s.pct, 0) || 100;
    const visibleCount = segments.filter(s => s.pct > 0).length;
    const gapLen = visibleCount > 1 ? 2.2 : 0;

    const arcNodes = new Map();
    const rowNodes = new Map();

    const setHighlight = activeKey => {
      if (!activeKey) {
        centerPct.textContent = remPct.toFixed(1) + '%';
        centerSub.textContent = '剩余可用';
        for (const node of arcNodes.values()) {
          node.setAttribute('stroke-width', String(baseStroke));
          node.style.opacity = '1';
        }
        for (const row of rowNodes.values()) {
          row.dataset.active = 'false';
          row.style.opacity = '1';
        }
        return;
      }
      const target = segments.find(s => s.key === activeKey);
      if (target) {
        centerPct.textContent = target.pct.toFixed(1) + '%';
        centerSub.textContent = target.centerSub;
      }
      for (const [k, node] of arcNodes.entries()) {
        node.setAttribute('stroke-width', k === activeKey ? String(baseStroke + 4) : String(baseStroke));
        node.style.opacity = k === activeKey ? '1' : '0.38';
      }
      for (const [k, row] of rowNodes.entries()) {
        row.dataset.active = String(k === activeKey);
        row.style.opacity = k === activeKey ? '1' : '0.68';
      }
    };

    let offset = 0;
    for (const seg of segments) {
      if (seg.pct <= 0) continue;
      const rawLen = (seg.pct / totalPctSum) * circumference;
      const drawLen = Math.max(0.5, rawLen - gapLen);
      const circle = document.createElementNS(SVG_NS, 'circle');
      circle.setAttribute('cx', '84');
      circle.setAttribute('cy', '84');
      circle.setAttribute('r', String(radius));
      circle.setAttribute('class', 'ptmod-fu-inline-donut-seg');
      circle.setAttribute('stroke', seg.color);
      circle.setAttribute('stroke-width', String(baseStroke));
      circle.setAttribute('stroke-dasharray', drawLen.toFixed(2) + ' ' + circumference.toFixed(2));
      circle.setAttribute('stroke-dashoffset', (-offset).toFixed(2));
      circle.setAttribute('transform', 'rotate(-90 84 84)');
      circle.addEventListener('mouseenter', () => setHighlight(seg.key));
      circle.addEventListener('mouseleave', () => setHighlight(''));
      svg.appendChild(circle);
      arcNodes.set(seg.key, circle);
      offset += rawLen;
    }

    stage.appendChild(svg);
    stage.appendChild(centerWrap);
    layout.appendChild(stage);

    const legend = el('div', 'ptmod-fu-inline-donut-legend');
    for (const seg of segments) {
      const row = el('div', 'ptmod-fu-inline-donut-row');
      row.dataset.active = 'false';
      const left = el('div', 'ptmod-fu-inline-donut-row-left');
      const sw = el('span', 'ptmod-fu-inline-swatch');
      sw.style.background = seg.color;
      left.appendChild(sw);
      left.appendChild(el('span', 'ptmod-fu-inline-donut-row-name', seg.label));
      if (seg.isSelf) {
        left.appendChild(el('span', 'ptmod-fu-inline-self-tag', '我'));
      }
      if (seg.policyStatus && seg.policyStatus.limitPercent != null && seg.policyStatus.limitPercent > 0) {
        const ps = seg.policyStatus;
        const ratio = Math.max(0, Math.min(100, (seg.pct / ps.limitPercent) * 100));
        const diff = seg.pct - ps.limitPercent;
        const tip = diff > 0.05
          ? ('已用 ' + seg.pct.toFixed(1) + '% / 限额 ' + ps.limitPercent + '%（超出 ' + diff.toFixed(1) + '%）')
          : ('已用 ' + seg.pct.toFixed(1) + '% / 限额 ' + ps.limitPercent + '%（' + Math.round(ratio) + '%，预警线 ' + ps.warnAtPercent + '%）');
        const progInline = el('span', 'ptmod-fu-inline-donut-prog-inline');
        progInline.title = tip;
        const trackEl = el('span', 'ptmod-fu-inline-donut-track');
        const fillEl = el('div', 'ptmod-fu-inline-donut-fill');
        fillEl.style.width = ratio.toFixed(1) + '%';
        fillEl.style.background = ps.state === 'over'
          ? 'var(--error, #ef4444)'
          : (ps.state === 'warn' ? 'var(--warning, #f59e0b)' : seg.color);
        trackEl.appendChild(fillEl);
        if (ps.warnAtPercent != null && ps.warnAtPercent > 0 && ps.warnAtPercent < ps.limitPercent) {
          const tick = el('span', 'ptmod-fu-inline-donut-tick');
          tick.style.left = Math.max(0, Math.min(100, (ps.warnAtPercent / ps.limitPercent) * 100)).toFixed(1) + '%';
          trackEl.appendChild(tick);
        }
        progInline.appendChild(trackEl);
        const badgeText = ps.state === 'over'
          ? ('超 ' + diff.toFixed(1) + '%')
          : (seg.pct.toFixed(1) + '% / ' + ps.limitPercent + '%');
        progInline.appendChild(el('span', 'ptmod-fu-inline-donut-prog-text', badgeText));
        left.appendChild(progInline);
      }
      row.appendChild(left);

      const right = el('div', 'ptmod-fu-inline-donut-row-right');
      const metaParts = [];
      if (seg.costText && seg.costText !== '—') metaParts.push(seg.costText);
      if (seg.subText) metaParts.push(seg.subText);
      if (metaParts.length) {
        right.appendChild(el('span', 'ptmod-fu-inline-donut-row-meta', metaParts.join(' · ')));
      }
      right.appendChild(el('span', 'ptmod-fu-inline-donut-row-pct', seg.pct.toFixed(1) + '%'));
      row.appendChild(right);

      row.addEventListener('mouseenter', () => setHighlight(seg.key));
      row.addEventListener('mouseleave', () => setHighlight(''));
      legend.appendChild(row);
      rowNodes.set(seg.key, row);
    }

    if (activePool.status === 'full') {
      legend.appendChild(el('div', 'ptmod-fu-inline-meta', '本周满额（100%），产生消耗后自动绘制成员占比。'));
    } else if (activePool.status === 'unobserved') {
      legend.appendChild(el('div', 'ptmod-fu-inline-meta', '暂无本周期成员消耗记录，无法拆分各成员占比。'));
    }

    layout.appendChild(legend);
    body.appendChild(layout);
    card.appendChild(body);
    return card;
  }

  function buildModelsCard(models) {
    const card = el('div', 'ptmod-fu-inline-card');
    const head = el('div', 'ptmod-fu-inline-card-head');
    head.appendChild(el('h3', 'ptmod-fu-inline-card-title', '模型分布'));
    head.appendChild(el('span', 'ptmod-fu-inline-meta', ((models && models.length) || 0) + ' 个模型'));
    card.appendChild(head);

    if (!models || !models.length) {
      card.appendChild(el('div', 'ptmod-fu-inline-empty', '当前时间范围内暂无模型用量'));
      return card;
    }

    const wrap = el('div', 'ptmod-fu-inline-table-wrap');
    const table = el('table', 'ptmod-fu-inline-table');
    const thead = el('thead');
    const hr = el('tr');
    for (const [lbl, isNum] of [['模型', false], ['请求次数', true], ['累计 Token', true], ['缓存命中', true], ['费用', true], ['占比', false]]) {
      hr.appendChild(el('th', isNum ? 'ptmod-fu-inline-num' : '', lbl));
    }
    thead.appendChild(hr);
    table.appendChild(thead);

    const tbody = el('tbody');
    for (const m of models) {
      const tr = el('tr');
      tr.appendChild(el('td', '', m.displayName || m.modelId));
      tr.appendChild(el('td', 'ptmod-fu-inline-num', fmtInt(m.requests)));
      tr.appendChild(el('td', 'ptmod-fu-inline-num', fmtTokens(m.totalTokens)));
      tr.appendChild(el('td', 'ptmod-fu-inline-num', m.cacheHitPercent == null ? '-' : m.cacheHitPercent.toFixed(1) + '%'));
      tr.appendChild(el('td', 'ptmod-fu-inline-num', fmtUsd(m.costUsd)));
      const tdShare = el('td');
      const pct = Math.min(100, Math.max(0, Number(m.tokenSharePercent) || 0));
      const barBg = el('span', 'ptmod-fu-inline-bar-bg');
      const barFill = el('div', 'ptmod-fu-inline-bar-fill');
      barFill.style.width = pct + '%';
      barBg.appendChild(barFill);
      tdShare.appendChild(barBg);
      tdShare.appendChild(el('span', '', pct.toFixed(1) + '%'));
      tr.appendChild(tdShare);
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    wrap.appendChild(table);
    card.appendChild(wrap);
    return card;
  }

  function evalPolicyStatus(policy, memberId, shareOfTotalPercent) {
    const rules = policy && policy.rules;
    if (!rules || typeof rules !== 'object') {
      return { limitPercent: null, warnAtPercent: null, state: 'none' };
    }
    const id = typeof memberId === 'string' ? memberId.trim().toLowerCase() : '';
    const override = id && rules.members && rules.members[id]
      ? Number(rules.members[id].weeklySharePercent)
      : NaN;
    const rawLimit = Number.isFinite(override) && override > 0 ? override : Number(rules.defaultWeeklySharePercent);
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
      return { limitPercent: null, warnAtPercent: null, state: 'none' };
    }
    const limitPercent = Math.round(Math.min(100, rawLimit) * 10) / 10;
    const warnRatio = Number.isFinite(Number(rules.warnAtRatio))
      ? Math.max(0.5, Math.min(0.99, Number(rules.warnAtRatio)))
      : 0.8;
    const warnAtPercent = Math.round(limitPercent * warnRatio * 10) / 10;
    const used = Number.isFinite(shareOfTotalPercent) && shareOfTotalPercent > 0 ? shareOfTotalPercent : 0;
    if (used >= limitPercent) return { limitPercent, warnAtPercent, state: 'over' };
    if (used >= warnAtPercent) return { limitPercent, warnAtPercent, state: 'warn' };
    return { limitPercent, warnAtPercent, state: 'ok' };
  }

  function resolveSelfQuotaWarning(sharedQuota, policy, cfg) {
    if (!policy || policy.revoked === true || !cfg || !cfg.memberId || !sharedQuota || !Array.isArray(sharedQuota.pools)) return null;
    const weeklyPools = sharedQuota.pools.filter(p => p && p.window === 'weekly' && p.status !== 'expired' && p.status !== 'full');
    const pool = weeklyPools.find(p => p.poolKey === 'gemini') || weeklyPools[0];
    if (!pool) return null;
    const contribs = Array.isArray(pool.contributors) ? pool.contributors : [];
    const mine = contribs.find(c => c && c.memberId === cfg.memberId);
    if (!mine) return null;
    const pct = Number(mine.shareOfTotalPercent) || 0;
    const status = evalPolicyStatus(policy, cfg.memberId, pct);
    if (status.state !== 'warn' && status.state !== 'over') return null;

    const warnKey = pool.bucketId + ':' + (pool.cycleStartMs || 0) + ':' + policy.version + ':' + status.state;
    if (cfg.dismissedQuotaWarnKey && cfg.dismissedQuotaWarnKey === warnKey) return null;

    const poolName = pool.displayName || pool.poolKey;
    const title = status.state === 'over' ? '家庭组周额度超额提醒' : '家庭组周额度预警';
    const msg = status.state === 'over'
      ? ('提醒：本周你已消耗 ' + poolName + ' 周额度的 ' + pct.toFixed(1) + '%，已超过管理员设定的 ' + status.limitPercent + '% 建议上限（仅提示，不影响继续使用）。')
      : ('预警：本周你已消耗 ' + poolName + ' 周额度的 ' + pct.toFixed(1) + '%，已接近管理员设定的 ' + status.limitPercent + '% 建议上限（仅提示，不影响继续使用）。');
    return { warnKey, state: status.state, title, msg };
  }

  function removeQuotaToast() {
    if (activeToastEl) {
      try { activeToastEl.remove(); } catch {}
      activeToastEl = null;
      activeToastKey = '';
    }
  }

  function maybeShowQuotaToast(sharedQuota, policy, cfg) {
    if (disposed || !document.body) return;
    const warn = resolveSelfQuotaWarning(sharedQuota, policy, cfg);
    if (!warn) {
      removeQuotaToast();
      return;
    }
    if (sessionDismissedWarnKeys.has(warn.warnKey)) return;
    if (activeToastEl && activeToastKey === warn.warnKey) return;
    removeQuotaToast();

    const toast = el('div', 'ptmod-fu-inline-toast');
    toast.dataset.state = warn.state;
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');

    const head = el('div', 'ptmod-fu-inline-toast-head');
    head.appendChild(el('span', 'ptmod-fu-inline-toast-title', warn.title));
    const closeBtn = el('button', 'ptmod-fu-inline-toast-close', '×');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', '关闭提醒');
    closeBtn.addEventListener('click', () => {
      sessionDismissedWarnKeys.add(warn.warnKey);
      removeQuotaToast();
    });
    head.appendChild(closeBtn);
    toast.appendChild(head);

    toast.appendChild(el('div', 'ptmod-fu-inline-toast-msg', warn.msg));

    const acts = el('div', 'ptmod-fu-inline-toast-actions');
    const okBtn = el('button', 'ptmod-fu-inline-btn', '知道了');
    okBtn.type = 'button';
    okBtn.addEventListener('click', () => {
      sessionDismissedWarnKeys.add(warn.warnKey);
      removeQuotaToast();
    });
    const dismissBtn = el('button', 'ptmod-fu-inline-btn', '本周期不再提示');
    dismissBtn.type = 'button';
    dismissBtn.addEventListener('click', async () => {
      dismissBtn.disabled = true;
      try {
        const d = await rpc('quota-policy-dismiss-warn', { key: warn.warnKey });
        latestConfig = d.config || latestConfig;
        sessionDismissedWarnKeys.add(warn.warnKey);
        removeQuotaToast();
        if (active && viewMode === 'overview') {
          void refreshHostView();
        }
      } catch {
        dismissBtn.disabled = false;
      }
    });
    acts.appendChild(okBtn);
    acts.appendChild(dismissBtn);
    toast.appendChild(acts);

    document.body.appendChild(toast);
    activeToastEl = toast;
    activeToastKey = warn.warnKey;
  }

  async function pollQuotaToast() {
    if (disposed) return;
    try {
      const res = await rpc('quota-toast-check', {});
      if (disposed || !res) return;
      latestConfig = res.config || latestConfig;
      if (!res.hasPolicy) {
        removeQuotaToast();
        return;
      }
      maybeShowQuotaToast(res.sharedQuota || null, res.quotaPolicy || null, res.config || latestConfig);
    } catch {
      // 后台轮询失败静默忽略，不干扰用户当前操作
    }
  }

  function buildQuotaWarningBanner(sharedQuota, policy, cfg, onDismiss) {
    const warn = resolveSelfQuotaWarning(sharedQuota, policy, cfg);
    if (!warn) return null;

    const bar = el('div', 'ptmod-fu-inline-warn-bar');
    bar.dataset.state = warn.state;
    bar.appendChild(el('span', '', warn.msg));
    const btn = el('button', 'ptmod-fu-inline-btn', '本周期不再提示');
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await onDismiss(warn.warnKey);
        sessionDismissedWarnKeys.add(warn.warnKey);
        removeQuotaToast();
      } finally {
        btn.disabled = false;
      }
    });
    bar.appendChild(btn);
    return bar;
  }

  function buildQuotaPolicySettingsCard(container, cfg, policy, knownMembers, onNotice, onRefreshSettings) {
    const card = el('div', 'ptmod-fu-inline-card');
    const head = el('div', 'ptmod-fu-inline-card-head');
    head.appendChild(el('h3', 'ptmod-fu-inline-card-title', '家庭组周额度提醒（仅管理员可改）'));
    if (policy && policy.version) {
      head.appendChild(el('span', 'ptmod-fu-inline-meta', '策略 v' + policy.version));
    }
    card.appendChild(head);

    const body = el('div', 'ptmod-fu-inline-card-body');
    const isAdmin = cfg && cfg.isQuotaAdmin === true;
    const fp = cfg && cfg.trustedAdminFingerprint ? String(cfg.trustedAdminFingerprint) : '';
    const rules = (policy && policy.rules) || { defaultWeeklySharePercent: null, warnAtRatio: 0.8, members: {} };

    if (isAdmin) {
      body.appendChild(el('div', 'ptmod-fu-inline-meta', '当前身份：管理员 · 公钥指纹 ' + (fp || '—') + '（私钥仅存本机，绝不同步）'));
      const form = el('form', 'ptmod-fu-inline-form');
      const grid = el('div', 'ptmod-fu-inline-grid-2');

      const fDef = el('div', 'ptmod-fu-inline-field');
      fDef.appendChild(el('label', 'ptmod-fu-inline-label', '全局默认周上限 %（留空不限）'));
      const defInput = el('input', 'ptmod-fu-inline-input');
      defInput.type = 'number';
      defInput.min = '1';
      defInput.max = '100';
      defInput.step = '0.5';
      defInput.placeholder = '例如 40';
      defInput.value = rules.defaultWeeklySharePercent != null ? String(rules.defaultWeeklySharePercent) : '';
      fDef.appendChild(defInput);
      grid.appendChild(fDef);

      const fWarn = el('div', 'ptmod-fu-inline-field');
      fWarn.appendChild(el('label', 'ptmod-fu-inline-label', '提前预警比例 %（默认 80）'));
      const warnInput = el('input', 'ptmod-fu-inline-input');
      warnInput.type = 'number';
      warnInput.min = '50';
      warnInput.max = '99';
      warnInput.value = String(Math.round((Number(rules.warnAtRatio) || 0.8) * 100));
      fWarn.appendChild(warnInput);
      grid.appendChild(fWarn);
      form.appendChild(grid);

      const memberList = Array.isArray(knownMembers) ? knownMembers : [];
      const memberInputs = new Map();
      if (memberList.length > 0) {
        const mWrap = el('div', 'ptmod-fu-inline-field');
        mWrap.appendChild(el('label', 'ptmod-fu-inline-label', '成员单独周上限 %（拖动滑块或右侧输入，0 / 留空沿用默认）'));
        for (const m of memberList) {
          const row = el('div', 'ptmod-fu-inline-policy-row');
          const lbl = el('span', 'ptmod-fu-inline-policy-name');
          const sw = el('span', 'ptmod-fu-inline-swatch');
          sw.style.background = m.memberColor || '#ec4899';
          lbl.appendChild(sw);
          lbl.appendChild(el('span', '', m.memberName || m.memberId));
          row.appendChild(lbl);

          const cur = rules.members && rules.members[m.memberId] ? rules.members[m.memberId].weeklySharePercent : null;
          const accent = m.memberColor || '#ec4899';
          const SNAP_POINTS = [25, 50, 75];
          const SNAP_RADIUS = 2.5;
          const snapValue = raw => {
            const num = Math.max(0, Math.min(100, Number(raw) || 0));
            for (const sp of SNAP_POINTS) {
              if (Math.abs(num - sp) <= SNAP_RADIUS) return sp;
            }
            return num;
          };

          const sliderWrap = el('div', 'ptmod-fu-inline-policy-slider-wrap');
          sliderWrap.style.setProperty('--slider-accent', accent);
          const slider = document.createElement('input');
          slider.type = 'range';
          slider.className = 'ptmod-fu-inline-policy-slider';
          slider.min = '0';
          slider.max = '100';
          slider.step = '0.5';
          const initVal = cur != null ? Math.max(0, Math.min(100, Number(cur) || 0)) : 0;
          slider.value = String(initVal);
          sliderWrap.appendChild(slider);

          const marksRow = el('div', 'ptmod-fu-inline-policy-marks');
          const markBtns = new Map();
          for (const mk of [0, 25, 50, 75, 100]) {
            const mb = el('button', 'ptmod-fu-inline-policy-mark', mk === 0 ? '默认' : (mk + '%'));
            mb.type = 'button';
            marksRow.appendChild(mb);
            markBtns.set(mk, mb);
          }
          sliderWrap.appendChild(marksRow);
          row.appendChild(sliderWrap);

          const inpWrap = el('span', 'ptmod-fu-inline-policy-input-wrap');
          const inp = el('input', 'ptmod-fu-inline-input ptmod-fu-inline-policy-num');
          inp.type = 'number';
          inp.min = '1';
          inp.max = '100';
          inp.step = '0.5';
          inp.placeholder = '默认';
          inp.value = cur != null ? String(cur) : '';
          inpWrap.appendChild(inp);
          inpWrap.appendChild(el('span', 'ptmod-fu-inline-policy-unit', '%'));
          row.appendChild(inpWrap);

          const syncSliderVisual = val => {
            const clamped = Math.max(0, Math.min(100, Number(val) || 0));
            const trackBg = 'color-mix(in srgb, var(--border) 90%, var(--secondary))';
            slider.style.background = 'linear-gradient(to right, ' + accent + ' 0%, ' + accent + ' ' + clamped + '%, ' + trackBg + ' ' + clamped + '%, ' + trackBg + ' 100%)';
            for (const [mk, mb] of markBtns.entries()) {
              mb.dataset.active = String(Math.abs(clamped - mk) < 0.01);
            }
          };

          syncSliderVisual(initVal);

          for (const [mk, mb] of markBtns.entries()) {
            mb.addEventListener('click', () => {
              slider.value = String(mk);
              inp.value = mk > 0 ? String(mk) : '';
              syncSliderVisual(mk);
            });
          }

          slider.addEventListener('input', () => {
            const snapped = snapValue(slider.value);
            if (snapped !== Number(slider.value)) slider.value = String(snapped);
            inp.value = snapped > 0 ? String(snapped) : '';
            syncSliderVisual(snapped);
          });
          inp.addEventListener('input', () => {
            const raw = inp.value.trim();
            if (!raw) {
              slider.value = '0';
              syncSliderVisual(0);
              return;
            }
            const v = Number(raw);
            if (Number.isFinite(v)) {
              const clamped = Math.max(0, Math.min(100, v));
              slider.value = String(clamped);
              syncSliderVisual(clamped);
            }
          });

          mWrap.appendChild(row);
          memberInputs.set(m.memberId, inp);
        }
        form.appendChild(mWrap);
      }

      const acts = el('div', 'ptmod-fu-inline-actions');
      const savePolicyBtn = el('button', 'ptmod-fu-inline-btn ptmod-fu-inline-btn-primary', '保存并签发策略');
      savePolicyBtn.type = 'submit';
      acts.appendChild(savePolicyBtn);

      let resetArmed = false;
      let resetArmTimer = 0;
      const resetAdminBtn = el('button', 'ptmod-fu-inline-btn', '重置管理员');
      resetAdminBtn.type = 'button';
      resetAdminBtn.addEventListener('click', async () => {
        if (!resetArmed) {
          resetArmed = true;
          resetAdminBtn.textContent = '确认重置？（将解除全组绑定）';
          if (resetArmTimer) clearTimeout(resetArmTimer);
          resetArmTimer = setTimeout(() => {
            resetArmed = false;
            resetAdminBtn.textContent = '重置管理员';
            resetArmTimer = 0;
          }, 5000);
          return;
        }
        if (resetArmTimer) { clearTimeout(resetArmTimer); resetArmTimer = 0; }
        resetArmed = false;
        resetAdminBtn.disabled = true;
        savePolicyBtn.disabled = true;
        try {
          await rpc('quota-policy-reset-admin', {});
          latestQuotaPolicy = null;
          removeQuotaToast();
          onNotice('已签发管理员撤销并解除全组绑定，同步后可重新指定新管理员。', 'ok');
          await onRefreshSettings();
        } catch (err) {
          onNotice('重置管理员失败：' + (err && err.message || err), 'error');
          resetAdminBtn.textContent = '重置管理员';
          resetAdminBtn.disabled = false;
          savePolicyBtn.disabled = false;
        }
      });
      acts.appendChild(resetAdminBtn);
      form.appendChild(acts);

      form.addEventListener('submit', async ev => {
        ev.preventDefault();
        savePolicyBtn.disabled = true;
        try {
          const membersPayload = {};
          for (const [mId, inp] of memberInputs.entries()) {
            const v = inp.value.trim();
            if (v) membersPayload[mId] = { weeklySharePercent: Number(v) };
          }
          const saved = await rpc('quota-policy-save', {
            rules: {
              defaultWeeklySharePercent: defInput.value.trim() ? Number(defInput.value.trim()) : null,
              warnAtRatio: Math.max(0.5, Math.min(0.99, (Number(warnInput.value) || 80) / 100)),
              members: membersPayload
            }
          });
          latestQuotaPolicy = saved.quotaPolicy;
          onNotice('限额策略已签名保存（v' + saved.quotaPolicy.version + '），正在同步给家庭组成员。', 'ok');
          await onRefreshSettings();
        } catch (err) {
          onNotice('保存策略失败：' + (err && err.message || err), 'error');
        } finally {
          savePolicyBtn.disabled = false;
        }
      });

      body.appendChild(form);
    } else {
      if (fp) {
        body.appendChild(el('div', 'ptmod-fu-inline-meta', '已固定绑定管理员公钥指纹：' + fp + '（仅管理员可修改，规则只读）'));
      } else {
        body.appendChild(el('div', 'ptmod-fu-inline-meta', '尚未绑定管理员。点击下方按钮生成本机管理员密钥，或在收到管理员规则后自动固定。'));
      }

      if (policy && policy.rules) {
        const defText = rules.defaultWeeklySharePercent != null ? (rules.defaultWeeklySharePercent + '%') : '不限';
        body.appendChild(el('div', 'ptmod-fu-inline-meta', '全局默认周上限：' + defText + ' · 预警线：上限的 ' + Math.round((Number(rules.warnAtRatio) || 0.8) * 100) + '%'));
        const overrides = rules.members ? Object.entries(rules.members) : [];
        if (overrides.length > 0) {
          const nameMap = new Map((Array.isArray(knownMembers) ? knownMembers : []).map(m => [m.memberId, m.memberName || m.memberId]));
          const summaryText = overrides.map(([id, cfgItem]) => (nameMap.get(id) || id) + ': ' + cfgItem.weeklySharePercent + '%').join(' · ');
          body.appendChild(el('div', 'ptmod-fu-inline-meta', '成员单独上限：' + summaryText));
        }
      }

      if (!fp) {
        const acts = el('div', 'ptmod-fu-inline-actions');
        const becomeBtn = el('button', 'ptmod-fu-inline-btn ptmod-fu-inline-btn-primary', '成为本组管理员（生成密钥）');
        becomeBtn.type = 'button';
        becomeBtn.addEventListener('click', async () => {
          becomeBtn.disabled = true;
          try {
            const res = await rpc('quota-policy-create-admin', {});
            onNotice('已生成并固定管理员密钥（' + res.fingerprint + '），请勿泄露本机 config.json。', 'ok');
            await onRefreshSettings();
          } catch (err) {
            onNotice('生成失败：' + (err && err.message || err), 'error');
          } finally {
            becomeBtn.disabled = false;
          }
        });
        acts.appendChild(becomeBtn);
        body.appendChild(acts);
      }
    }

    card.appendChild(body);
    container.appendChild(card);
  }

  function renderSettingsForm(container, cfg, lan, onNotice, localAccounts = []) {
    selectedColor = cfg.memberColor || '#ec4899';
    const card = el('div', 'ptmod-fu-inline-card');
    const head = el('div', 'ptmod-fu-inline-card-head');
    head.appendChild(el('h3', 'ptmod-fu-inline-card-title', '家庭组同步设置'));
    const backBtn = el('button', 'ptmod-fu-inline-btn', '返回总览');
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => { viewMode = 'overview'; void refreshHostView(); });
    head.appendChild(backBtn);
    card.appendChild(head);

    const formBody = el('div', 'ptmod-fu-inline-card-body');
    const form = el('form', 'ptmod-fu-inline-form');

    const fMode = el('div', 'ptmod-fu-inline-field');
    fMode.appendChild(el('label', 'ptmod-fu-inline-label', '同步模式'));
    const modeSelect = el('select', 'ptmod-fu-inline-input');
    for (const [val, label] of [
      ['lan', '局域网 P2P 自动发现（免服务器）'],
      ['hub', '中心汇总服务（Cloudflare / 自托管）'],
      ['both', '局域网 P2P + 中心服务（双模）']
    ]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = label;
      if ((cfg.syncMode || 'lan') === val) opt.selected = true;
      modeSelect.appendChild(opt);
    }
    fMode.appendChild(modeSelect);
    form.appendChild(fMode);

    const fTracked = el('div', 'ptmod-fu-inline-field');
    fTracked.appendChild(el('label', 'ptmod-fu-inline-label', '家庭组共享账号（仅统计并同步所选账号，邮箱仅存本机）'));
    const trackedSelect = document.createElement('select');
    trackedSelect.className = 'ptmod-fu-inline-input';
    const allOpt = document.createElement('option');
    allOpt.value = '';
    allOpt.textContent = '全部账号（本机只登录过家庭组账号时选此项）';
    trackedSelect.appendChild(allOpt);
    const knownEmails = new Set();
    for (const acct of Array.isArray(localAccounts) ? localAccounts : []) {
      const email = acct && acct.email ? String(acct.email) : '';
      if (!email || knownEmails.has(email)) continue;
      knownEmails.add(email);
      const opt = document.createElement('option');
      opt.value = email;
      opt.textContent = email + (acct.hasSnapshot ? '' : '（暂无额度快照）');
      trackedSelect.appendChild(opt);
    }
    if (cfg.trackedAccount && !knownEmails.has(cfg.trackedAccount)) {
      const curOpt = document.createElement('option');
      curOpt.value = cfg.trackedAccount;
      curOpt.textContent = cfg.trackedAccount + '（当前配置）';
      trackedSelect.appendChild(curOpt);
    }
    const needsAccountPick = cfg.accountSelection === 'unset' && Array.isArray(localAccounts) && localAccounts.length >= 1;
    if (needsAccountPick) {
      const unsetOpt = document.createElement('option');
      unsetOpt.value = '__unset__';
      unsetOpt.textContent = '请选择家庭组共享账号（必选）';
      trackedSelect.insertBefore(unsetOpt, trackedSelect.firstChild);
      trackedSelect.value = '__unset__';
    } else {
      trackedSelect.value = cfg.trackedAccount || '';
    }
    fTracked.appendChild(trackedSelect);
    if (needsAccountPick) {
      const unsetHint = el('div', 'ptmod-fu-inline-meta',
        '新安装需先选择家庭组共享账号，选定前不会广播或同步任何用量。'
      );
      unsetHint.style.padding = '8px 10px';
      unsetHint.style.borderRadius = '8px';
      unsetHint.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)';
      unsetHint.style.background = 'color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent)';
      unsetHint.style.color = 'var(--foreground)';
      fTracked.appendChild(unsetHint);
    } else if (cfg.accountSelection === 'legacy' && Array.isArray(localAccounts) && localAccounts.length >= 2 && !cfg.trackedAccount) {
      const multiHint = el('div', 'ptmod-fu-inline-meta',
        '检测到本机登录过 ' + localAccounts.length + ' 个账号，建议选择哪一个是家庭组共享账号，以免把个人独享号混入统计（切换后全组会自动清理旧账号残留）。'
      );
      multiHint.style.padding = '8px 10px';
      multiHint.style.borderRadius = '8px';
      multiHint.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)';
      multiHint.style.background = 'color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent)';
      multiHint.style.color = 'var(--foreground)';
      fTracked.appendChild(multiHint);
    }
    const shareAcctRow = el('label', 'ptmod-fu-inline-toggle');
    shareAcctRow.style.marginTop = '6px';
    shareAcctRow.appendChild(el('span', '', '向家庭组展示筛选账号（脱敏，如 ab***@example.com）'));
    const shareAcctCheck = document.createElement('input');
    shareAcctCheck.type = 'checkbox';
    shareAcctCheck.checked = cfg.shareAccountLabel === true;
    shareAcctRow.appendChild(shareAcctCheck);
    fTracked.appendChild(shareAcctRow);
    form.appendChild(fTracked);

    const idGrid = el('div', 'ptmod-fu-inline-grid-2');
    const fName = el('div', 'ptmod-fu-inline-field');
    fName.appendChild(el('label', 'ptmod-fu-inline-label', '成员昵称（默认匿名代号，不读取用户名/计算机名）'));
    const nameRow = el('div', 'ptmod-fu-inline-input-row');
    const nameInput = el('input', 'ptmod-fu-inline-input');
    nameInput.type = 'text';
    nameInput.maxLength = 32;
    nameInput.required = true;
    nameInput.value = cfg.memberName || '';
    const rollNameBtn = el('button', 'ptmod-fu-inline-btn', '随机匿名');
    rollNameBtn.type = 'button';
    let rolledAnonymous = false;
    rollNameBtn.addEventListener('click', () => {
      const hex = Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
      nameInput.value = '匿名-' + hex;
      rolledAnonymous = true;
    });
    nameInput.addEventListener('input', () => { rolledAnonymous = false; });
    nameRow.appendChild(nameInput);
    nameRow.appendChild(rollNameBtn);
    fName.appendChild(nameRow);
    idGrid.appendChild(fName);

    const fId = el('div', 'ptmod-fu-inline-field');
    fId.appendChild(el('label', 'ptmod-fu-inline-label', '成员 ID（唯一标识）'));
    const idInput = el('input', 'ptmod-fu-inline-input');
    idInput.type = 'text';
    idInput.maxLength = 48;
    idInput.required = true;
    idInput.value = cfg.memberId || '';
    fId.appendChild(idInput);
    idGrid.appendChild(fId);
    form.appendChild(idGrid);

    const fColor = el('div', 'ptmod-fu-inline-field');
    fColor.appendChild(el('label', 'ptmod-fu-inline-label', '代表颜色'));
    const paletteEl = el('div', 'ptmod-fu-inline-palette');
    const palette = Array.isArray(cfg.palette) ? cfg.palette : ['#ec4899', '#8b5cf6', '#3b82f6', '#10b981', '#f59e0b', '#ef4444'];
    for (const hex of palette) {
      const cBtn = el('button', 'ptmod-fu-inline-color');
      cBtn.type = 'button';
      cBtn.style.background = hex;
      cBtn.title = hex;
      cBtn.dataset.selected = String(hex.toLowerCase() === selectedColor.toLowerCase());
      cBtn.addEventListener('click', () => {
        selectedColor = hex;
        for (const ch of paletteEl.children) {
          ch.dataset.selected = String(ch.title.toLowerCase() === selectedColor.toLowerCase());
        }
      });
      paletteEl.appendChild(cBtn);
    }
    fColor.appendChild(paletteEl);
    form.appendChild(fColor);

    const hubWrap = el('div', 'ptmod-fu-inline-field');
    hubWrap.appendChild(el('label', 'ptmod-fu-inline-label', '汇总服务地址（Hub URL）'));
    const urlInput = el('input', 'ptmod-fu-inline-input');
    urlInput.type = 'url';
    urlInput.placeholder = 'https://family-usage.example.workers.dev 或 http://192.168.1.10:8787';
    urlInput.value = cfg.hubUrl || '';
    hubWrap.appendChild(urlInput);
    form.appendChild(hubWrap);

    const lanWrap = el('div', 'ptmod-fu-inline-form');
    if (lan && Array.isArray(lan.localAddresses) && lan.localAddresses.length) {
      lanWrap.appendChild(el('div', 'ptmod-fu-inline-meta', '本机局域网监听：' + lan.localAddresses.join(' , ')));
    }
    const portGrid = el('div', 'ptmod-fu-inline-grid-2');
    const fPeerPort = el('div', 'ptmod-fu-inline-field');
    fPeerPort.appendChild(el('label', 'ptmod-fu-inline-label', 'P2P 同步端口 (TCP)'));
    const peerPortInput = el('input', 'ptmod-fu-inline-input');
    peerPortInput.type = 'number';
    peerPortInput.min = '0';
    peerPortInput.max = '65535';
    peerPortInput.value = String(cfg.lanPeerPort ?? 18787);
    fPeerPort.appendChild(peerPortInput);
    portGrid.appendChild(fPeerPort);

    const fDiscPort = el('div', 'ptmod-fu-inline-field');
    fDiscPort.appendChild(el('label', 'ptmod-fu-inline-label', '发现端口 (UDP)'));
    const discPortInput = el('input', 'ptmod-fu-inline-input');
    discPortInput.type = 'number';
    discPortInput.min = '1024';
    discPortInput.max = '65535';
    discPortInput.value = String(cfg.lanDiscoveryPort ?? 41234);
    fDiscPort.appendChild(discPortInput);
    portGrid.appendChild(fDiscPort);
    lanWrap.appendChild(portGrid);

    const fManual = el('div', 'ptmod-fu-inline-field');
    fManual.appendChild(el('label', 'ptmod-fu-inline-label', '手动节点列表（可选，IP:端口，路由器 AP 隔离兜底）'));
    const manualInput = el('textarea', 'ptmod-fu-inline-input');
    manualInput.rows = 2;
    manualInput.placeholder = '192.168.1.20:18787, 192.168.1.35:18787';
    manualInput.value = Array.isArray(cfg.manualPeers) ? cfg.manualPeers.join('\\n') : '';
    fManual.appendChild(manualInput);
    lanWrap.appendChild(fManual);
    form.appendChild(lanWrap);

    const fToken = el('div', 'ptmod-fu-inline-field');
    fToken.appendChild(el('label', 'ptmod-fu-inline-label', '家庭口令（至少 6 位自定义口令，同组成员一致即可互连；新装默认不监听局域网）'));
    const tokenRow = el('div', 'ptmod-fu-inline-name-row');
    const tokenInput = el('input', 'ptmod-fu-inline-input');
    tokenInput.type = 'password';
    tokenInput.placeholder = cfg.hasFamilyToken ? ('已保存 (' + cfg.familyTokenHint + ')，留空保持不变') : '填写至少 6 位自定义口令，或点击生成随机口令';
    tokenRow.appendChild(tokenInput);
    const genTokenBtn = el('button', 'ptmod-fu-inline-btn', '生成随机口令');
    genTokenBtn.type = 'button';
    genTokenBtn.addEventListener('click', () => {
      const buf = new Uint8Array(6);
      crypto.getRandomValues(buf);
      const hex = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
      tokenInput.type = 'text';
      tokenInput.value = 'fu-' + hex.slice(0, 4) + '-' + hex.slice(4, 8) + '-' + hex.slice(8, 12);
      onNotice('已生成随机口令，请复制分享给家庭组成员后点击「保存配置」。', 'info');
    });
    tokenRow.appendChild(genTokenBtn);
    const copyTokenBtn = el('button', 'ptmod-fu-inline-btn', '复制口令');
    copyTokenBtn.type = 'button';
    copyTokenBtn.addEventListener('click', async () => {
      const val = tokenInput.value.trim();
      if (!val) {
        onNotice('请先输入或生成口令后再复制。', 'info');
        return;
      }
      try {
        await navigator.clipboard.writeText(val);
        onNotice('已复制口令，请安全分享给可信的家庭组成员。', 'ok');
      } catch {
        onNotice('复制失败，请手动选中输入框复制。', 'error');
      }
    });
    tokenRow.appendChild(copyTokenBtn);
    fToken.appendChild(tokenRow);
    if (cfg.usingWeakDefaultToken) {
      const weakWarn = el('div', 'ptmod-fu-inline-meta',
        '安全提醒：当前仍在使用旧版公开弱口令（token），在公共 Wi-Fi 下存在泄露风险，建议尽快更换为至少 6 位的自定义口令（更换前已强制禁用局域网直传更新）。'
      );
      weakWarn.style.padding = '8px 10px';
      weakWarn.style.borderRadius = '8px';
      weakWarn.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)';
      weakWarn.style.background = 'color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent)';
      weakWarn.style.color = 'var(--foreground)';
      fToken.appendChild(weakWarn);
    }
    form.appendChild(fToken);

    const lanBundleToggleRow = el('label', 'ptmod-fu-inline-toggle');
    lanBundleToggleRow.appendChild(el('span', '', '允许局域网直传热更新（默认关闭，仅限可信内网）'));
    const lanBundleCheck = document.createElement('input');
    lanBundleCheck.type = 'checkbox';
    lanBundleCheck.checked = Boolean(cfg.allowLanBundleUpdate);
    lanBundleToggleRow.appendChild(lanBundleCheck);
    form.appendChild(lanBundleToggleRow);

    const lanBundleRiskBox = el('div', 'ptmod-fu-inline-meta', '');
    lanBundleRiskBox.style.padding = '8px 10px';
    lanBundleRiskBox.style.borderRadius = '8px';
    const syncLanBundleRiskBox = () => {
      if (lanBundleCheck.checked) {
        lanBundleRiskBox.textContent = '安全风险提示：开启后允许局域网内同口令节点互传更新包（免翻墙）。局域网直传仅依赖家庭口令鉴权与传输校验，无法验证代码是否来自官方发布——请仅在完全可信的家庭或办公内网开启，并确保口令唯一且保密（严禁在公共 Wi-Fi 使用）。若无法保证环境可信，请保持关闭，仅走官方 GitHub Release 更新。';
        lanBundleRiskBox.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)';
        lanBundleRiskBox.style.background = 'color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent)';
        lanBundleRiskBox.style.color = 'var(--foreground)';
      } else {
        lanBundleRiskBox.textContent = '默认关闭：点击「一键热更新」时仅从官方 GitHub Release 固定版本拉取并校验 SHA256SUMS.txt 与 API digest。';
        lanBundleRiskBox.style.border = '1px solid var(--border)';
        lanBundleRiskBox.style.background = 'transparent';
        lanBundleRiskBox.style.color = 'var(--muted-foreground)';
      }
    };
    lanBundleCheck.addEventListener('change', syncLanBundleRiskBox);
    syncLanBundleRiskBox();
    form.appendChild(lanBundleRiskBox);

    const toggleRow = el('label', 'ptmod-fu-inline-toggle');
    toggleRow.appendChild(el('span', '', '后台自动定时同步'));
    const autoCheck = document.createElement('input');
    autoCheck.type = 'checkbox';
    autoCheck.checked = cfg.autoSync !== false;
    toggleRow.appendChild(autoCheck);
    form.appendChild(toggleRow);

    const optGrid = el('div', 'ptmod-fu-inline-grid-2');
    const fInt = el('div', 'ptmod-fu-inline-field');
    fInt.appendChild(el('label', 'ptmod-fu-inline-label', '同步间隔（分钟）'));
    const intInput = el('input', 'ptmod-fu-inline-input');
    intInput.type = 'number';
    intInput.min = '1';
    intInput.max = '1440';
    intInput.value = String(cfg.syncIntervalMinutes || 5);
    fInt.appendChild(intInput);
    optGrid.appendChild(fInt);

    const fDays = el('div', 'ptmod-fu-inline-field');
    fDays.appendChild(el('label', 'ptmod-fu-inline-label', '回溯天数'));
    const daysInput = el('input', 'ptmod-fu-inline-input');
    daysInput.type = 'number';
    daysInput.min = '1';
    daysInput.max = '365';
    daysInput.value = String(cfg.syncLookbackDays || 30);
    fDays.appendChild(daysInput);
    optGrid.appendChild(fDays);
    form.appendChild(optGrid);

    const acts = el('div', 'ptmod-fu-inline-actions');
    const saveBtn = el('button', 'ptmod-fu-inline-btn ptmod-fu-inline-btn-primary', '保存配置');
    saveBtn.type = 'submit';
    const testBtn = el('button', 'ptmod-fu-inline-btn', '测试连接');
    testBtn.type = 'button';
    acts.appendChild(saveBtn);
    acts.appendChild(testBtn);
    form.appendChild(acts);

    const updateModeVis = () => {
      const m = modeSelect.value;
      hubWrap.hidden = m === 'lan';
      lanWrap.hidden = m === 'hub';
      testBtn.hidden = m === 'lan';
    };
    modeSelect.addEventListener('change', updateModeVis);
    updateModeVis();

    testBtn.addEventListener('click', async () => {
      testBtn.disabled = true;
      try {
        const r = await rpc('test-connection', { hubUrl: urlInput.value.trim(), familyToken: tokenInput.value.trim() });
        onNotice('连接成功！服务端 v' + (r.hubVersion || '1.0.0') + '，共 ' + (r.memberCount || 0) + ' 位成员。', 'ok');
      } catch (err) {
        onNotice('连接失败：' + (err && err.message || err), 'error');
      } finally {
        testBtn.disabled = false;
      }
    });

    form.addEventListener('submit', async ev => {
      ev.preventDefault();
      saveBtn.disabled = true;
      try {
        const payload = {
          syncMode: modeSelect.value,
          memberName: nameInput.value.trim(),
          memberId: idInput.value.trim().toLowerCase(),
          memberColor: selectedColor,
          hubUrl: urlInput.value.trim(),
          lanPeerPort: Number(peerPortInput.value) || 18787,
          lanDiscoveryPort: Number(discPortInput.value) || 41234,
          manualPeers: manualInput.value,
          autoSync: autoCheck.checked,
          syncIntervalMinutes: Number(intInput.value) || 5,
          syncLookbackDays: Number(daysInput.value) || 30,
          shareAccountLabel: shareAcctCheck.checked,
          allowLanBundleUpdate: lanBundleCheck.checked
        };
        if (trackedSelect.value !== '__unset__') payload.trackedAccount = trackedSelect.value;
        if (rolledAnonymous) payload.nameCustomized = false;
        if (tokenInput.value.trim()) payload.familyToken = tokenInput.value.trim();
        const saved = await rpc('save-config', payload);
        latestConfig = saved.config;
        latestLan = saved.lan;
        updateTabButtonVisual();
        if (saved.config && saved.config.accountSelection === 'unset') {
          onNotice('配置已保存；选定家庭组共享账号后才会开始广播与同步。', 'info');
        } else {
          onNotice('配置已保存，局域网 P2P / 自动同步已更新。', 'ok');
        }
        viewMode = 'overview';
        await refreshHostView();
      } catch (err) {
        onNotice('保存失败：' + (err && err.message || err), 'error');
      } finally {
        saveBtn.disabled = false;
      }
    });

    formBody.appendChild(form);
    card.appendChild(formBody);
    card.appendChild(el('div', 'ptmod-fu-inline-privacy',
      '隐私说明：优先只读读取 Powertools 本地缓存，未安装 Powertools 时自动只读兜底 Antigravity 原生会话库（conversations/*.db）；仅按「小时 + 来源 + 模型」聚合数值。成员昵称默认匿名代号，绝不读取用户名/计算机名；局域网 UDP 仅广播 HMAC 签名与组指纹（不发口令明文）。绝不包含项目路径、对话 ID、报错详情、账号邮箱或任何凭据。设环境变量 PTMOD_FU_DISABLE_INLINE=1 可关闭此顶栏入口。'
    ));
    container.appendChild(card);
  }

  async function refreshHostView() {
    const page = getMgmtPage();
    if (!page || !active) return;
    const content = page.querySelector('.pt-content');
    if (!content) return;

    let host = page.querySelector('[' + ROOT_ATTR + ']');
    if (!host) {
      host = el('div', 'pt-body ptmod-fu-inline-host');
      host.setAttribute(ROOT_ATTR, 'true');
      content.appendChild(host);
      content.scrollTop = 0;
    }
    setNativeBodyHidden(page, true);
    clear(host);

    const bar = el('div', 'ptmod-fu-inline-bar');
    const filters = el('div', 'ptmod-fu-inline-filters');
    const rangeSelect = el('select', 'ptmod-fu-inline-select');
    for (const [val, lbl] of [['cycle', '重置周期'], ['cycle-5h', '5 小时周期'], ['today', '今天'], ['24h', '近 24 小时'], ['yesterday', '昨天'], ['week', '本周'], ['7d', '近 7 天'], ['month', '本月'], ['30d', '近 30 天'], ['all', '全部']]) {
      const opt = document.createElement('option');
      opt.value = val;
      opt.textContent = lbl;
      if (val === currentRange) opt.selected = true;
      rangeSelect.appendChild(opt);
    }
    rangeSelect.addEventListener('change', () => { currentRange = rangeSelect.value; void refreshHostView(); });
    filters.appendChild(rangeSelect);

    const sourceSelect = el('select', 'ptmod-fu-inline-select');
    const srcList = ['all'];
    if (latestSummary && Array.isArray(latestSummary.sources)) {
      for (const s of latestSummary.sources) if (s && s !== 'all' && !srcList.includes(s)) srcList.push(s);
    }
    for (const s of srcList) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = SOURCE_LABELS[s] || s;
      if (s === currentSource) opt.selected = true;
      sourceSelect.appendChild(opt);
    }
    sourceSelect.addEventListener('change', () => { currentSource = sourceSelect.value; void refreshHostView(); });
    filters.appendChild(sourceSelect);

    const rangeTextEl = el('span', 'ptmod-fu-inline-range-text', '');
    filters.appendChild(rangeTextEl);
    bar.appendChild(filters);

    const actions = el('div', 'ptmod-fu-inline-actions');
    const syncBtn = el('button', 'ptmod-fu-inline-btn ptmod-fu-inline-btn-primary', busySync ? '同步中…' : '立即同步');
    syncBtn.type = 'button';
    syncBtn.disabled = busySync;
    const setBtn = el('button', 'ptmod-fu-inline-btn', viewMode === 'settings' ? '返回总览' : '同步设置');
    setBtn.type = 'button';
    setBtn.addEventListener('click', () => {
      viewMode = viewMode === 'settings' ? 'overview' : 'settings';
      void refreshHostView();
    });
    actions.appendChild(syncBtn);
    actions.appendChild(setBtn);
    bar.appendChild(actions);
    host.appendChild(bar);

    const notice = el('div', 'ptmod-fu-inline-notice');
    notice.hidden = true;
    const showNotice = (msg, tone = 'info') => {
      if (!msg) { notice.hidden = true; notice.textContent = ''; return; }
      notice.hidden = false;
      notice.dataset.tone = tone;
      notice.textContent = msg;
    };
    host.appendChild(notice);

    syncBtn.addEventListener('click', async () => {
      if (busySync) return;
      busySync = true;
      syncBtn.disabled = true;
      syncBtn.textContent = '同步中…';
      try {
        const res = await rpc('sync', {});
        latestConfig = res.config || latestConfig;
        latestLan = res.lan || latestLan;
        updateTabButtonVisual();
        const extra = (res.syncMode === 'lan' || res.syncMode === 'both')
          ? ('，已同步 ' + (res.peersSynced || 0) + ' 个局域网节点')
          : '';
        busySync = false;
        syncBtn.disabled = false;
        syncBtn.textContent = '立即同步';
        showNotice('同步完成：已刷新 ' + (res.buckets || 0) + ' 个小时桶' + extra + '。', 'ok');
        if (viewMode === 'overview') await refreshHostView();
      } catch (err) {
        showNotice('同步失败：' + (err && err.message || err), 'error');
      } finally {
        busySync = false;
        syncBtn.disabled = false;
        syncBtn.textContent = '立即同步';
      }
    });

    const bodyWrap = el('div', 'ptmod-fu-inline-form');
    host.appendChild(bodyWrap);

    if (viewMode === 'settings') {
      try {
        const res = await rpc('config', {});
        latestConfig = res.config;
        latestLan = res.lan;
        latestQuotaPolicy = res.quotaPolicy || null;
        updateTabButtonVisual();
        renderSettingsForm(bodyWrap, res.config || {}, res.lan || {}, showNotice, res.localAccounts || []);
        buildQuotaPolicySettingsCard(bodyWrap, res.config || {}, res.quotaPolicy || null, res.knownMembers || [], showNotice, refreshHostView);
      } catch (err) {
        showNotice('读取配置失败：' + (err && err.message || err), 'error');
      }
      return;
    }

    try {
      const res = await rpc('family', { range: currentRange, source: currentSource });
      latestConfig = res.config || latestConfig;
      latestLan = res.lan || latestLan;
      updateTabButtonVisual();

      if (!res.configured) {
        const card = el('div', 'ptmod-fu-inline-card');
        card.appendChild(el('div', 'ptmod-fu-inline-empty',
          res.reason === 'account-not-selected'
            ? '为避免把个人账号的用量广播出去，新安装需先在「同步设置」中选择哪一个是家庭组共享账号，选定后才会开始局域网广播与同步。'
            : (res.syncMode === 'hub'
              ? '尚未配置中心汇总服务地址与家庭口令，点击右上角「同步设置」填写即可。'
              : '为保护公共网络隐私，新安装不会默认开放局域网端口（0.0.0.0）。请点击「同步设置」生成或填写至少 6 位的自定义家庭口令，与家人保持一致即可自动发现并互相同步。')
        ));
        const go = el('button', 'ptmod-fu-inline-btn ptmod-fu-inline-btn-primary', '前往同步设置');
        go.type = 'button';
        go.style.alignSelf = 'center';
        go.addEventListener('click', () => { viewMode = 'settings'; void refreshHostView(); });
        card.appendChild(go);
        bodyWrap.appendChild(card);
        return;
      }

      if (res.warning) showNotice(res.warning, 'info');
      latestSummary = res.summary || {};
      latestSharedQuota = res.sharedQuota || null;
      latestQuotaPolicy = res.quotaPolicy || null;
      rangeTextEl.textContent = fmtDateRange({ ...(latestSummary.range || {}), ...(res.range || {}) });

      const renderUpdateBanner = (noticeData, showFn, rerenderFn) => {
        if (!noticeData || !noticeData.available || !noticeData.latestVersion) return null;
        if (dismissedUpdateVersion === noticeData.latestVersion) return null;
        const bar = el('div', 'ptmod-fu-inline-update');
        const fromText = Array.isArray(noticeData.fromMembers) && noticeData.fromMembers.length
          ? ('，来自 ' + noticeData.fromMembers.join(' / '))
          : '';
        bar.appendChild(el('span', '', '发现组内新版本 v' + noticeData.latestVersion + '（当前 v' + noticeData.currentVersion + fromText + '）'));
        const btns = el('div', 'ptmod-fu-inline-update-actions');
        const hotBtn = el('button', 'ptmod-fu-inline-btn ptmod-fu-inline-btn-primary', '一键热更新');
        hotBtn.type = 'button';
        hotBtn.addEventListener('click', async () => {
          hotBtn.disabled = true;
          hotBtn.textContent = '正在热更新…';
          try {
            const r = await rpc('apply-update', {});
            const srcLabel = r && r.source === 'lan-peer' ? '局域网直传（可信内网）' : 'GitHub Release';
            showFn('已开始热更新至 v' + (r && r.targetVersion || noticeData.latestVersion) + '（来源：' + srcLabel + '），3~5 秒后自动热重载为新版…', 'ok');
            setTimeout(() => { void refreshHostView(); }, 5500);
          } catch (err) {
            hotBtn.disabled = false;
            hotBtn.textContent = '一键热更新';
            showFn('热更新失败：' + (err && err.message || err) + '（可点击「复制指令」手动升级）', 'error');
          }
        });
        btns.appendChild(hotBtn);
        const copyBtn = el('button', 'ptmod-fu-inline-btn', '复制指令');
        copyBtn.type = 'button';
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(noticeData.upgradePrompt || '');
            showFn('已复制升级指令，粘贴发给 Antigravity 即可自动升级。', 'ok');
          } catch {
            showFn('复制失败，请手动打开仓库拉取新版后运行 install 脚本。', 'error');
          }
        });
        btns.appendChild(copyBtn);
        if (typeof noticeData.repoUrl === 'string' && /^https:\\/\\//i.test(noticeData.repoUrl)) {
          const link = el('a', 'ptmod-fu-inline-btn', '打开仓库');
          link.href = noticeData.repoUrl;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          btns.appendChild(link);
        }
        const dismissBtn = el('button', 'ptmod-fu-inline-btn', '暂不提醒');
        dismissBtn.type = 'button';
        dismissBtn.addEventListener('click', () => {
          dismissedUpdateVersion = noticeData.latestVersion;
          rerenderFn();
        });
        btns.appendChild(dismissBtn);
        bar.appendChild(btns);
        return bar;
      };

      const renderSections = () => {
        clear(bodyWrap);
        if (res.config && res.config.accountSelection === 'legacy' && Number(res.localAccountCount || 0) >= 2 && !res.config.trackedAccount) {
          const acctBar = el('div', 'ptmod-fu-inline-update');
          acctBar.appendChild(el('span', '',
            '检测到本机登录过 ' + res.localAccountCount + ' 个账号，当前正在统计「全部账号」。为避免把个人独享号混进家庭组，请前往「同步设置」指定哪一个是家庭组账号。'
          ));
          const pickBtn = el('button', 'ptmod-fu-inline-btn ptmod-fu-inline-btn-primary', '去选择家庭组账号');
          pickBtn.type = 'button';
          pickBtn.addEventListener('click', () => { viewMode = 'settings'; void refreshHostView(); });
          acctBar.appendChild(pickBtn);
          bodyWrap.appendChild(acctBar);
        }
        if (res.config && res.config.usingWeakDefaultToken) {
          const weakBar = el('div', 'ptmod-fu-inline-meta',
            '安全提醒：当前仍在使用旧版默认弱口令（token），公共 Wi-Fi 下存在泄露风险。请前往「同步设置」更换为至少 6 位的自定义口令（更换前已禁用局域网直传更新）。'
          );
          weakBar.style.padding = '8px 12px';
          weakBar.style.borderRadius = '8px';
          weakBar.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)';
          weakBar.style.background = 'color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent)';
          weakBar.style.color = 'var(--foreground)';
          bodyWrap.appendChild(weakBar);
        }
        const upd = renderUpdateBanner(res.updateNotice, showNotice, renderSections);
        if (upd) bodyWrap.appendChild(upd);
        if (res.usingOtherAccount === true) {
          const otherBar = el('div', 'ptmod-fu-inline-warn-bar');
          otherBar.dataset.state = 'info';
          otherBar.appendChild(el('span', '', '当前登录的是其他账号，期间用量不计入家庭组统计。'));
          bodyWrap.appendChild(otherBar);
        }
        const warnBar = buildQuotaWarningBanner(latestSharedQuota, latestQuotaPolicy, latestConfig, async warnKey => {
          const d = await rpc('quota-policy-dismiss-warn', { key: warnKey });
          latestConfig = d.config || latestConfig;
          renderSections();
        });
        if (warnBar) bodyWrap.appendChild(warnBar);
        bodyWrap.appendChild(buildKpiGrid(latestSummary.totals || {}, latestSummary.sparkline || []));
        const quotaCard = buildSharedQuotaCard(latestSharedQuota);
        if (quotaCard) bodyWrap.appendChild(quotaCard);
        bodyWrap.appendChild(buildMembersCard(latestSummary.members || [], renderSections, async memberId => {
          try {
            await rpc('lan-delete-member', { memberId });
            await refreshHostView();
          } catch (err) {
            showNotice('移除失败：' + (err && err.message || err), 'error');
          }
        }));
        const donutCard = buildWeeklyQuotaDonutCard(latestSharedQuota, renderSections);
        if (donutCard) bodyWrap.appendChild(donutCard);
        bodyWrap.appendChild(buildModelsCard(latestSummary.models || []));
        if (res.lan) {
          bodyWrap.appendChild(buildLanCard(res.lan, async () => {
            const d = await rpc('lan-discover', {});
            showNotice('扫描完成：已同步 ' + (d.peersSynced || 0) + ' / ' + (d.totalPeers || 0) + ' 个节点。', 'ok');
            await refreshHostView();
          }, showNotice));
        }
      };
      renderSections();
      maybeShowQuotaToast(latestSharedQuota, latestQuotaPolicy, latestConfig);
    } catch (err) {
      showNotice('加载家庭组汇总失败：' + (err && err.message || err), 'error');
    }
  }

  function ensureMounted() {
    if (disposed) return;
    const page = getMgmtPage();
    if (!page) {
      if (active) active = false;
      return;
    }
    const toolbar = page.querySelector('.pt-header > .pt-toolbar');
    const nativeTabs = page.querySelector('[data-testid="agy-page-tabs"]');
    if (!toolbar || !nativeTabs) return;

    if (!nativeTabsBound.has(nativeTabs)) {
      nativeTabsBound.add(nativeTabs);
      const onNativeClick = () => {
        if (active) deactivateFamilyView();
      };
      nativeTabs.addEventListener('click', onNativeClick, true);
      tabClickHandlers.push({ el: nativeTabs, fn: onNativeClick });
    }

    if (!toolbar.querySelector('[' + TAB_ATTR + ']')) {
      const wrap = el('div', 'ptmod-fu-inline-tab-wrap');
      wrap.setAttribute(TAB_ATTR, '1');
      const btn = el('button', 'ptmod-fu-inline-tab-btn');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      btn.title = '家庭组 Powertools 用量汇总 (v' + INLINE_VERSION + ')';
      const dot = el('span', 'ptmod-fu-inline-dot');
      dot.dataset.state = (latestConfig && latestConfig.lastSyncStatus) || 'idle';
      btn.appendChild(dot);
      btn.appendChild(el('span', '', '家庭组'));
      btn.addEventListener('click', () => {
        if (active) {
          deactivateFamilyView();
        } else {
          active = true;
          viewMode = 'overview';
          updateTabButtonVisual();
          void refreshHostView();
        }
      });
      wrap.appendChild(btn);
      nativeTabs.insertAdjacentElement('afterend', wrap);
    }

    if (active && !page.querySelector('[' + ROOT_ATTR + ']')) {
      void refreshHostView();
    }
  }

  function scheduleEnsure() {
    if (disposed || rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      ensureMounted();
    });
  }

  injectStyle();
  ensureMounted();
  toastInitTimer = setTimeout(() => {
    toastInitTimer = 0;
    void pollQuotaToast();
  }, 4000);
  toastPollTimer = setInterval(() => {
    void pollQuotaToast();
  }, 60000);

  const observer = new MutationObserver(scheduleEnsure);
  observer.observe(document.documentElement, { childList: true, subtree: true });

  globalThis.__ptmodFuInline = {
    version: INLINE_VERSION,
    dispose() {
      disposed = true;
      observer.disconnect();
      if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      if (toastInitTimer) { clearTimeout(toastInitTimer); toastInitTimer = 0; }
      if (toastPollTimer) { clearInterval(toastPollTimer); toastPollTimer = 0; }
      removeQuotaToast();
      for (const entry of pendingRpc.values()) {
        clearTimeout(entry.timer);
        entry.reject(new Error('disposed'));
      }
      pendingRpc.clear();
      for (const { el: node, fn } of tabClickHandlers) {
        try { node.removeEventListener('click', fn, true); } catch {}
      }
      tabClickHandlers = [];
      deactivateFamilyView();
      const tabWrap = document.querySelector('[' + TAB_ATTR + ']');
      if (tabWrap) tabWrap.remove();
      const style = document.querySelector('style[' + STYLE_ATTR + ']');
      if (style) style.remove();
      delete globalThis.__ptmodFuInline;
      delete globalThis.__ptmodFuResolve;
    }
  };
})();`;
}
