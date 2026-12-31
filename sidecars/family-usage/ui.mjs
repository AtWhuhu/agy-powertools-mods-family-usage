/**
 * 生成 Antigravity Sidecar 侧栏 HTML 页面
 * 严格遵循 COMPANION_PLUGINS.md 安全规范：禁止危险 HTML 注入与动态代码执行，
 * 全部 DOM 节点与 SVG 曲线均使用安全 DOM API 构建，样式前缀 ptmod-fu-。
 * @param {object} [options]
 * @param {string} [options.version='1.0.0']
 * @param {string} [options.language='zh-CN']
 * @returns {string}
 */
export function renderSidecarHtml({ version = '1.0.0', language = 'zh-CN' } = {}) {
  const safeVersion = String(version || '1.0.0').replace(/[^0-9A-Za-z._-]/g, '').slice(0, 24) || '1.0.0';
  const safeLang = String(language || 'zh-CN').replace(/[^a-zA-Z-]/g, '').slice(0, 12) || 'zh-CN';

  return `<!doctype html>
<html lang="${safeLang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Family Usage</title>
  <script src="/preload.js"></script>
  <style>
    :root {
      color-scheme: light dark;
      --ptmod-fu-accent: #ec4899;
      --ptmod-fu-accent-soft: rgba(236, 72, 153, 0.14);
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
      margin: 0;
      padding: 12px;
      background: var(--background, #141210);
      color: var(--foreground, #f5f2ee);
      font: 12px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .ptmod-fu-app {
      display: flex;
      flex-direction: column;
      gap: 10px;
      max-width: 720px;
      margin: 0 auto;
    }
    .ptmod-fu-topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ptmod-fu-title-wrap {
      display: flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
    }
    .ptmod-fu-dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: var(--muted-foreground, #9ca3af);
      flex-shrink: 0;
    }
    .ptmod-fu-dot[data-state="ok"] { background: var(--success, #22c55e); }
    .ptmod-fu-dot[data-state="error"] { background: var(--error, #ef4444); }
    .ptmod-fu-dot[data-state="syncing"] { background: var(--warning, #f59e0b); }
    .ptmod-fu-title {
      font-size: 13px;
      font-weight: var(--agy-fw-semibold, 600);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ptmod-fu-ver {
      font-size: 11px;
      color: var(--muted-foreground, #a39e93);
    }
    .ptmod-fu-btn {
      appearance: none;
      border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
      border-radius: 8px;
      background: var(--secondary, rgba(255, 255, 255, 0.08));
      color: var(--foreground, #f5f2ee);
      font: inherit;
      font-size: 11px;
      font-weight: var(--agy-fw-medium, 500);
      padding: 5px 10px;
      cursor: pointer;
      white-space: nowrap;
      transition: opacity 120ms ease, border-color 120ms ease;
    }
    .ptmod-fu-btn:hover:not(:disabled) { opacity: 0.88; }
    .ptmod-fu-btn:disabled { opacity: 0.5; cursor: default; }
    .ptmod-fu-btn-primary {
      background: var(--ptmod-fu-accent);
      border-color: var(--ptmod-fu-accent);
      color: #ffffff;
    }
    .ptmod-fu-filters {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
    }
    .ptmod-fu-select {
      appearance: auto;
      border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
      border-radius: 999px;
      background: var(--card, rgba(255, 255, 255, 0.05));
      color: var(--foreground, #f5f2ee);
      font: inherit;
      font-size: 11px;
      padding: 4px 10px;
      cursor: pointer;
    }
    .ptmod-fu-select,
    select.ptmod-fu-input {
      background-color: var(--background, #141210);
      color: var(--foreground, #f5f2ee);
    }
    .ptmod-fu-select option,
    select.ptmod-fu-input option {
      background-color: var(--background, #141210);
      color: var(--foreground, #f5f2ee);
    }
    .ptmod-fu-range-text {
      font-size: 11px;
      color: var(--muted-foreground, #a39e93);
      font-variant-numeric: tabular-nums;
      margin-left: auto;
    }
    .ptmod-fu-tabs {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 4px;
      padding: 3px;
      border-radius: 10px;
      border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
      background: var(--card, rgba(255, 255, 255, 0.04));
    }
    .ptmod-fu-tab {
      appearance: none;
      border: 0;
      border-radius: 7px;
      background: transparent;
      color: var(--muted-foreground, #a39e93);
      font: inherit;
      font-size: 11px;
      font-weight: var(--agy-fw-medium, 500);
      padding: 5px 6px;
      cursor: pointer;
    }
    .ptmod-fu-tab[data-active="true"] {
      background: var(--secondary, rgba(255, 255, 255, 0.12));
      color: var(--foreground, #f5f2ee);
    }
    .ptmod-fu-notice {
      border: 1px solid var(--border, rgba(255, 255, 255, 0.12));
      background: var(--card, rgba(255, 255, 255, 0.05));
      border-radius: 10px;
      padding: 9px 11px;
      font-size: 11px;
      color: var(--muted-foreground, #a39e93);
      line-height: 1.45;
    }
    .ptmod-fu-notice[data-tone="error"] {
      border-color: rgba(239, 68, 68, 0.45);
      color: var(--error, #f87171);
    }
    .ptmod-fu-notice[data-tone="ok"] {
      border-color: rgba(34, 197, 94, 0.45);
      color: var(--success, #4ade80);
    }
    .ptmod-fu-update {
      border: 1px solid rgba(236, 72, 153, 0.42);
      background: rgba(236, 72, 153, 0.1);
      border-radius: 10px;
      padding: 9px 11px;
      display: flex;
      flex-direction: column;
      flex-wrap: wrap;
      min-width: 0;
      gap: 7px;
      font-size: 11px;
      line-height: 1.45;
      box-sizing: border-box;
    }
    .ptmod-fu-update > span {
      min-width: 0;
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
      line-height: 1.5;
    }
    a.ptmod-fu-btn {
      text-decoration: none;
      display: inline-flex;
      align-items: center;
    }
    .ptmod-fu-kpi-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 8px;
    }
    .ptmod-fu-kpi {
      border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
      background: var(--card, rgba(255, 255, 255, 0.04));
      border-radius: 12px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .ptmod-fu-kpi-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 11px;
      color: var(--muted-foreground, #a39e93);
    }
    .ptmod-fu-kpi-badge {
      width: 22px;
      height: 22px;
      border-radius: 6px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--ptmod-fu-accent-soft);
      color: var(--ptmod-fu-accent);
      font-size: 11px;
      font-weight: 600;
    }
    .ptmod-fu-kpi-value {
      font-size: 22px;
      font-weight: 700;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      line-height: 1.2;
      margin-top: 2px;
    }
    .ptmod-fu-kpi-sub {
      font-size: 11px;
      color: var(--muted-foreground, #a39e93);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ptmod-fu-ok { color: var(--success, #22c55e); }
    .ptmod-fu-err { color: var(--error, #ef4444); }
    .ptmod-fu-spark {
      width: 100%;
      height: 28px;
      margin-top: 6px;
      display: block;
    }
    .ptmod-fu-card {
      border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
      background: var(--card, rgba(255, 255, 255, 0.04));
      border-radius: 12px;
      padding: 12px;
      display: flex;
      flex-direction: column;
      gap: 9px;
    }
    .ptmod-fu-card-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ptmod-fu-card-title {
      font-size: 12px;
      font-weight: var(--agy-fw-semibold, 600);
    }
    .ptmod-fu-sort-group {
      display: flex;
      gap: 4px;
    }
    .ptmod-fu-sort-btn {
      appearance: none;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--muted-foreground, #a39e93);
      font: inherit;
      font-size: 10px;
      padding: 2px 6px;
      cursor: pointer;
    }
    .ptmod-fu-sort-btn[data-active="true"] {
      border-color: var(--border, rgba(255, 255, 255, 0.16));
      background: var(--secondary, rgba(255, 255, 255, 0.08));
      color: var(--foreground, #f5f2ee);
    }
    .ptmod-fu-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .ptmod-fu-row {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border, rgba(255, 255, 255, 0.07));
    }
    .ptmod-fu-row:last-child {
      padding-bottom: 0;
      border-bottom: 0;
    }
    .ptmod-fu-row-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .ptmod-fu-member-left {
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
    }
    .ptmod-fu-self-tag {
      display: inline-flex;
      align-items: center;
      padding: 1px 5px;
      border-radius: 999px;
      font-size: 9px;
      line-height: 1.3;
      background: var(--ptmod-fu-accent-soft);
      color: var(--ptmod-fu-accent);
      font-weight: var(--agy-fw-medium, 500);
      flex-shrink: 0;
    }
    .ptmod-fu-input-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .ptmod-fu-quota-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .ptmod-fu-quota-tile {
      border: 1px solid var(--border, rgba(255, 255, 255, 0.1));
      border-radius: 9px;
      padding: 9px;
      background: rgba(255, 255, 255, 0.025);
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .ptmod-fu-quota-head {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 6px;
    }
    .ptmod-fu-quota-pct {
      font-size: 15px;
      font-weight: var(--agy-fw-semibold, 600);
      font-variant-numeric: tabular-nums;
      color: var(--success, #22c55e);
      line-height: 1.1;
    }
    .ptmod-fu-quota-pct[data-level="warn"] { color: var(--warning, #f59e0b); }
    .ptmod-fu-quota-pct[data-level="low"] { color: var(--error, #ef4444); }
    .ptmod-fu-quota-bar {
      width: 100%;
      height: 5px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.08);
      overflow: hidden;
    }
    .ptmod-fu-quota-fill {
      height: 100%;
      border-radius: 999px;
      background: var(--success, #22c55e);
    }
    .ptmod-fu-quota-fill[data-level="warn"] { background: var(--warning, #f59e0b); }
    .ptmod-fu-quota-fill[data-level="low"] { background: var(--error, #ef4444); }
    .ptmod-fu-quota-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      flex-wrap: wrap;
      font-size: 10px;
      font-variant-numeric: tabular-nums;
    }
    .ptmod-fu-badge {
      display: inline-flex;
      align-items: center;
      padding: 1px 5px;
      border-radius: 999px;
      font-size: 9px;
      border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
      color: var(--muted-foreground, #a39e93);
    }
    .ptmod-fu-badge[data-tone="ok"] { color: var(--success, #22c55e); border-color: rgba(34, 197, 94, 0.4); }
    .ptmod-fu-badge[data-tone="warn"] { color: var(--warning, #f59e0b); border-color: rgba(245, 158, 11, 0.4); }
    .ptmod-fu-badge[data-tone="low"] { color: var(--error, #ef4444); border-color: rgba(239, 68, 68, 0.4); }
    .ptmod-fu-rank {
      font-size: 10px;
      color: var(--muted-foreground, #a39e93);
      width: 14px;
      text-align: center;
      font-variant-numeric: tabular-nums;
      flex-shrink: 0;
    }
    .ptmod-fu-swatch {
      width: 9px;
      height: 9px;
      border-radius: 999px;
      flex-shrink: 0;
    }
    .ptmod-fu-name {
      font-size: 12px;
      font-weight: var(--agy-fw-medium, 500);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .ptmod-fu-meta {
      font-size: 10px;
      color: var(--muted-foreground, #a39e93);
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .ptmod-fu-hint {
      white-space: normal;
      overflow-wrap: anywhere;
      word-break: break-word;
      line-height: 1.55;
      font-size: 11px;
      min-width: 0;
      max-width: 100%;
      box-sizing: border-box;
    }
    .ptmod-fu-row-val {
      font-size: 12px;
      font-weight: var(--agy-fw-semibold, 600);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .ptmod-fu-row-stats {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 10px;
      color: var(--muted-foreground, #a39e93);
      font-variant-numeric: tabular-nums;
    }
    .ptmod-fu-bar-bg {
      height: 5px;
      border-radius: 999px;
      background: var(--secondary, rgba(255, 255, 255, 0.08));
      overflow: hidden;
    }
    .ptmod-fu-bar-fill {
      height: 100%;
      border-radius: 999px;
      background: var(--ptmod-fu-accent);
      transition: width 180ms ease;
    }
    .ptmod-fu-empty {
      text-align: center;
      padding: 18px 10px;
      font-size: 11px;
      color: var(--muted-foreground, #a39e93);
      line-height: 1.5;
    }
    .ptmod-fu-form {
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .ptmod-fu-field {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .ptmod-fu-label {
      font-size: 11px;
      color: var(--muted-foreground, #a39e93);
    }
    .ptmod-fu-input {
      width: 100%;
      border: 1px solid var(--border, rgba(255, 255, 255, 0.14));
      border-radius: 8px;
      background: var(--background, #141210);
      color: var(--foreground, #f5f2ee);
      font: inherit;
      font-size: 12px;
      padding: 6px 9px;
    }
    .ptmod-fu-grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .ptmod-fu-palette {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .ptmod-fu-color-opt {
      width: 22px;
      height: 22px;
      border-radius: 999px;
      border: 2px solid transparent;
      cursor: pointer;
      padding: 0;
    }
    .ptmod-fu-color-opt[data-selected="true"] {
      border-color: var(--foreground, #ffffff);
      transform: scale(1.08);
    }
    .ptmod-fu-toggle {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      padding: 4px 0;
    }
    .ptmod-fu-toggle > span {
      min-width: 0;
      white-space: normal;
      overflow-wrap: anywhere;
    }
    .ptmod-fu-toggle > input[type="checkbox"] {
      flex-shrink: 0;
    }
    .ptmod-fu-actions {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
    }
    .ptmod-fu-privacy {
      font-size: 10px;
      color: var(--muted-foreground, #a39e93);
      line-height: 1.5;
      border-top: 1px solid var(--border, rgba(255, 255, 255, 0.08));
      padding-top: 8px;
    }
  </style>
</head>
<body>
  <div class="ptmod-fu-app" id="ptmod-fu-root">
    <div class="ptmod-fu-topbar">
      <div class="ptmod-fu-title-wrap">
        <span class="ptmod-fu-dot" id="ptmod-fu-dot" data-state="idle"></span>
        <span class="ptmod-fu-title">家庭组用量</span>
        <span class="ptmod-fu-ver" id="ptmod-fu-ver">v${safeVersion}</span>
      </div>
      <button class="ptmod-fu-btn ptmod-fu-btn-primary" id="ptmod-fu-sync-btn" type="button">立即同步</button>
    </div>

    <div class="ptmod-fu-filters">
      <select class="ptmod-fu-select" id="ptmod-fu-range" aria-label="时间范围">
        <option value="cycle" selected>重置周期</option>
        <option value="cycle-5h">5 小时周期</option>
        <option value="today">今天</option>
        <option value="24h">近 24 小时</option>
        <option value="yesterday">昨天</option>
        <option value="week">本周</option>
        <option value="7d">近 7 天</option>
        <option value="month">本月</option>
        <option value="30d">近 30 天</option>
        <option value="all">全部</option>
      </select>
      <select class="ptmod-fu-select" id="ptmod-fu-source" aria-label="来源筛选">
        <option value="all">全部来源</option>
      </select>
      <span class="ptmod-fu-range-text" id="ptmod-fu-range-text"></span>
    </div>

    <div class="ptmod-fu-tabs" role="tablist">
      <button class="ptmod-fu-tab" data-tab="family" data-active="true" type="button">家庭总览</button>
      <button class="ptmod-fu-tab" data-tab="local" data-active="false" type="button">本机用量</button>
      <button class="ptmod-fu-tab" data-tab="settings" data-active="false" type="button">同步设置</button>
    </div>

    <div class="ptmod-fu-notice" id="ptmod-fu-notice" hidden></div>

    <div id="ptmod-fu-panel-family"></div>
    <div id="ptmod-fu-panel-local" hidden></div>
    <div id="ptmod-fu-panel-settings" hidden></div>
  </div>

  <script>
    (() => {
      const SVG_NS = 'http://www.w3.org/2000/svg';
      const token = new URLSearchParams(location.search).get('token') || '';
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

      let activeTab = 'family';
      let currentRange = 'cycle';
      let currentSource = 'all';
      let memberSort = 'totalTokens';
      let currentConfig = null;
      let dismissedUpdateVersion = '';
      let selectedColor = '#ec4899';
      let busySync = false;

      const dotEl = document.getElementById('ptmod-fu-dot');
      const syncBtn = document.getElementById('ptmod-fu-sync-btn');
      const rangeSelect = document.getElementById('ptmod-fu-range');
      const sourceSelect = document.getElementById('ptmod-fu-source');
      const rangeText = document.getElementById('ptmod-fu-range-text');
      const noticeEl = document.getElementById('ptmod-fu-notice');
      const familyPanel = document.getElementById('ptmod-fu-panel-family');
      const localPanel = document.getElementById('ptmod-fu-panel-local');
      const settingsPanel = document.getElementById('ptmod-fu-panel-settings');
      const tabButtons = [...document.querySelectorAll('.ptmod-fu-tab')];

      function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
      }

      function clear(node) {
        while (node.firstChild) node.removeChild(node.firstChild);
      }

      function authUrl(path) {
        return path + (token ? (path.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : '');
      }

      function authHeaders(isJson) {
        const h = {};
        if (isJson) h['Content-Type'] = 'application/json';
        if (token) h['x-sidecar-token'] = token;
        return h;
      }

      async function api(path, options = {}) {
        const res = await fetch(authUrl(path), {
          method: options.method || 'GET',
          headers: authHeaders(Boolean(options.body)),
          body: options.body ? JSON.stringify(options.body) : undefined
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(data.error || ('HTTP ' + res.status));
        }
        return data;
      }

      function showNotice(message, tone = 'info') {
        if (!message) {
          noticeEl.hidden = true;
          noticeEl.textContent = '';
          return;
        }
        noticeEl.hidden = false;
        noticeEl.dataset.tone = tone;
        noticeEl.textContent = message;
      }

      function fmtInt(n) {
        return Math.round(Number(n) || 0).toLocaleString('en-US');
      }

      function fmtTokens(n) {
        const v = Number(n) || 0;
        if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
        if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
        if (v >= 1e3) return (v / 1e3).toFixed(2) + 'K';
        return String(Math.round(v));
      }

      function fmtUsd(n) {
        const v = Number(n) || 0;
        return '$' + v.toFixed(2);
      }

      function fmtDateRange(range) {
        if (!range || !Number.isFinite(range.startMs) || !Number.isFinite(range.endMs)) return '';
        if (range.preset === 'cycle' || range.preset === 'cycle-5h') {
          return fmtCycleWindow(range.startMs, range.endMs);
        }
        const fmt = ms => {
          const d = new Date(ms);
          return d.getFullYear() + '/' + String(d.getMonth() + 1).padStart(2, '0') + '/' + String(d.getDate()).padStart(2, '0');
        };
        const a = fmt(range.startMs);
        const b = fmt(Math.max(range.startMs, range.endMs - 1));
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

      function updateStatusDot(cfg) {
        if (!cfg) return;
        currentConfig = cfg;
        const st = cfg.lastSyncStatus || 'idle';
        dotEl.dataset.state = st;
        dotEl.title = cfg.lastSyncAtMs
          ? ('上次同步：' + fmtRelative(cfg.lastSyncAtMs) + (cfg.lastSyncError ? ' (' + cfg.lastSyncError + ')' : ''))
          : (cfg.hubUrl ? '尚未同步' : '未配置汇总服务');
      }

      function syncSourceOptions(sources) {
        const list = ['all'];
        for (const s of Array.isArray(sources) ? sources : []) {
          if (s && s !== 'all' && !list.includes(s)) list.push(s);
        }
        const prev = currentSource;
        clear(sourceSelect);
        for (const s of list) {
          const opt = document.createElement('option');
          opt.value = s;
          opt.textContent = SOURCE_LABELS[s] || s;
          if (s === prev) opt.selected = true;
          sourceSelect.appendChild(opt);
        }
        if (!list.includes(prev)) {
          currentSource = 'all';
          sourceSelect.value = 'all';
        }
      }

      function buildSparkline(points, key) {
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 120 28');
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.classList.add('ptmod-fu-spark');

        const vals = Array.isArray(points) && points.length
          ? points.map(p => Number(p?.[key]) || 0)
          : [0, 0];
        const max = Math.max(1e-9, ...vals);
        const step = vals.length > 1 ? 120 / (vals.length - 1) : 120;

        const pts = vals.map((v, i) => {
          const x = (i * step).toFixed(2);
          const y = (25 - (v / max) * 21).toFixed(2);
          return x + ',' + y;
        });

        const area = document.createElementNS(SVG_NS, 'polygon');
        area.setAttribute('points', '0,27 ' + pts.join(' ') + ' 120,27');
        area.setAttribute('fill', 'rgba(236, 72, 153, 0.14)');
        svg.appendChild(area);

        const line = document.createElementNS(SVG_NS, 'polyline');
        line.setAttribute('points', pts.join(' '));
        line.setAttribute('fill', 'none');
        line.setAttribute('stroke', '#ec4899');
        line.setAttribute('stroke-width', '1.6');
        line.setAttribute('stroke-linejoin', 'round');
        line.setAttribute('stroke-linecap', 'round');
        svg.appendChild(line);

        return svg;
      }

      function buildKpiGrid(stats, sparkline) {
        const grid = el('div', 'ptmod-fu-kpi-grid');

        // 1. 请求次数
        const k1 = el('div', 'ptmod-fu-kpi');
        const h1 = el('div', 'ptmod-fu-kpi-head');
        h1.appendChild(el('span', '', '请求次数'));
        h1.appendChild(el('span', 'ptmod-fu-kpi-badge', '⇄'));
        k1.appendChild(h1);
        k1.appendChild(el('div', 'ptmod-fu-kpi-value', fmtInt(stats.requests)));
        const sub1 = el('div', 'ptmod-fu-kpi-sub');
        const okSpan = el('span', 'ptmod-fu-ok', '● ' + fmtInt(stats.success) + ' 成功');
        const errSpan = el('span', 'ptmod-fu-err', '● ' + fmtInt(stats.errors) + ' 错误');
        sub1.appendChild(okSpan);
        sub1.appendChild(document.createTextNode('  '));
        sub1.appendChild(errSpan);
        k1.appendChild(sub1);
        k1.appendChild(el('div', 'ptmod-fu-kpi-sub', fmtInt(stats.retries) + ' 重试错误'));
        k1.appendChild(buildSparkline(sparkline, 'requests'));
        grid.appendChild(k1);

        // 2. 累计 Token
        const k2 = el('div', 'ptmod-fu-kpi');
        const h2 = el('div', 'ptmod-fu-kpi-head');
        h2.appendChild(el('span', '', '累计 Token'));
        h2.appendChild(el('span', 'ptmod-fu-kpi-badge', '≡'));
        k2.appendChild(h2);
        k2.appendChild(el('div', 'ptmod-fu-kpi-value', fmtTokens(stats.totalTokens)));
        k2.appendChild(el('div', 'ptmod-fu-kpi-sub', fmtTokens(stats.totalInputTokens) + ' 输入 / ' + fmtTokens(stats.outputTokens) + ' 输出'));
        const hitStr = stats.cacheHitPercent == null ? '-' : stats.cacheHitPercent.toFixed(1) + '%';
        k2.appendChild(el('div', 'ptmod-fu-kpi-sub', '缓存命中 ' + hitStr + ' (' + fmtTokens(stats.cacheReadTokens) + ')'));
        k2.appendChild(buildSparkline(sparkline, 'tokens'));
        grid.appendChild(k2);

        // 3. 费用
        const k3 = el('div', 'ptmod-fu-kpi');
        const h3 = el('div', 'ptmod-fu-kpi-head');
        h3.appendChild(el('span', '', '估算费用'));
        h3.appendChild(el('span', 'ptmod-fu-kpi-badge', '$'));
        k3.appendChild(h3);
        k3.appendChild(el('div', 'ptmod-fu-kpi-value', fmtUsd(stats.costUsd)));
        k3.appendChild(el('div', 'ptmod-fu-kpi-sub', '单次均价 ' + fmtUsd(stats.avgCostPerRequest)));
        k3.appendChild(el('div', 'ptmod-fu-kpi-sub', stats.memberCount ? ('共 ' + stats.memberCount + ' 位成员') : '仅本机统计'));
        k3.appendChild(buildSparkline(sparkline, 'costUsd'));
        grid.appendChild(k3);

        return grid;
      }

      function buildModelsCard(models) {
        const card = el('div', 'ptmod-fu-card');
        const head = el('div', 'ptmod-fu-card-head');
        head.appendChild(el('span', 'ptmod-fu-card-title', '模型分布'));
        head.appendChild(el('span', 'ptmod-fu-meta', (models?.length || 0) + ' 个模型'));
        card.appendChild(head);

        if (!models || !models.length) {
          card.appendChild(el('div', 'ptmod-fu-empty', '当前时间范围内暂无模型用量'));
          return card;
        }

        const list = el('div', 'ptmod-fu-list');
        for (const m of models) {
          const row = el('div', 'ptmod-fu-row');
          const top = el('div', 'ptmod-fu-row-top');
          top.appendChild(el('span', 'ptmod-fu-name', m.displayName || m.modelId));
          top.appendChild(el('span', 'ptmod-fu-row-val', fmtTokens(m.totalTokens) + ' · ' + fmtUsd(m.costUsd)));
          row.appendChild(top);

          const stats = el('div', 'ptmod-fu-row-stats');
          stats.appendChild(el('span', '', fmtInt(m.requests) + ' 次'));
          stats.appendChild(el('span', '', '缓存 ' + (m.cacheHitPercent == null ? '-' : m.cacheHitPercent.toFixed(1) + '%')));
          stats.appendChild(el('span', '', '占比 ' + (m.tokenSharePercent || 0).toFixed(1) + '%'));
          row.appendChild(stats);

          const barBg = el('div', 'ptmod-fu-bar-bg');
          const barFill = el('div', 'ptmod-fu-bar-fill');
          barFill.style.width = Math.min(100, Math.max(0, m.tokenSharePercent || 0)) + '%';
          barBg.appendChild(barFill);
          row.appendChild(barBg);
          list.appendChild(row);
        }
        card.appendChild(list);
        return card;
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
        const card = el('div', 'ptmod-fu-card');
        const head = el('div', 'ptmod-fu-card-head');
        head.appendChild(el('span', 'ptmod-fu-card-title', '共享额度池（5h & 本周）'));
        head.appendChild(el('span', 'ptmod-fu-meta', '合算 ' + fmtInt(sharedQuota.totalMembers) + ' 人 · ' + fmtRelative(sharedQuota.updatedAtMs)));
        card.appendChild(head);

        const list = el('div', 'ptmod-fu-quota-list');
        for (const p of sharedQuota.pools) {
          const tile = el('div', 'ptmod-fu-quota-tile');
          const remPct = Math.min(100, Math.max(0, Number(p.remainingPercent) || 0));
          const level = remPct < 20 ? 'low' : (remPct < 50 ? 'warn' : 'ok');

          const th = el('div', 'ptmod-fu-quota-head');
          const left = el('div', 'ptmod-fu-member-left');
          left.appendChild(el('span', 'ptmod-fu-name', p.displayName || p.poolKey));
          left.appendChild(el('span', 'ptmod-fu-badge', p.window === 'weekly' ? '本周' : '5 小时'));
          th.appendChild(left);

          const right = el('div', '');
          right.style.textAlign = 'right';
          const pctEl = el('div', 'ptmod-fu-quota-pct', remPct.toFixed(1) + '%');
          pctEl.dataset.level = level;
          right.appendChild(pctEl);
          const resetText = p.expired
            ? '已重置'
            : (p.msUntilReset != null
                ? (fmtDurationShort(p.msUntilReset) + '后重置')
                : (p.status === 'full' ? '未触发计时' : '待采样'));
          right.appendChild(el('div', 'ptmod-fu-meta', resetText));
          th.appendChild(right);
          tile.appendChild(th);

          const bar = el('div', 'ptmod-fu-quota-bar');
          const fill = el('div', 'ptmod-fu-quota-fill');
          fill.style.width = remPct + '%';
          fill.dataset.level = level;
          bar.appendChild(fill);
          tile.appendChild(bar);

          if (p.status !== 'full' && p.cycleStartMs && p.observedAtMs) {
            const winText = fmtCycleWindow(p.cycleStartMs, p.observedAtMs);
            if (winText) {
              const rWin = el('div', 'ptmod-fu-quota-row');
              rWin.appendChild(el('span', 'ptmod-fu-meta', '统计窗口'));
              rWin.appendChild(el('span', 'ptmod-fu-meta', winText));
              tile.appendChild(rWin);
            }
          }

          const rUsed = el('div', 'ptmod-fu-quota-row');
          rUsed.appendChild(el('span', 'ptmod-fu-meta', '全组已耗'));
          rUsed.appendChild(el('span', '', fmtUsd(p.observedCostUsd) + ' · ' + fmtTokens(p.observedTokens) + ' · ' + fmtInt(p.observedRequests) + ' 次'));
          tile.appendChild(rUsed);

          const rFull = el('div', 'ptmod-fu-quota-row');
          rFull.appendChild(el('span', 'ptmod-fu-meta', '反推满额'));
          const fullVal = el('span', 'ptmod-fu-member-left');
          if (p.status === 'estimated') {
            fullVal.appendChild(el('span', '', '≈ ' + (p.estimatedFullUsd != null ? fmtUsd(p.estimatedFullUsd) : '-') + ' · ' + fmtTokens(p.estimatedFullTokens)));
            const cb = el('span', 'ptmod-fu-badge', p.confidence === 'high' ? '高置信' : (p.confidence === 'medium' ? '中置信' : '参考'));
            cb.dataset.tone = p.confidence === 'high' ? 'ok' : (p.confidence === 'medium' ? 'warn' : '');
            fullVal.appendChild(cb);
          } else if (p.status === 'full') {
            fullVal.appendChild(el('span', 'ptmod-fu-meta', '满额 100%，消耗后推算'));
          } else if (p.status === 'unobserved') {
            fullVal.appendChild(el('span', 'ptmod-fu-meta', '未观测到组内消耗'));
          } else if (p.status === 'insufficient') {
            fullVal.appendChild(el('span', 'ptmod-fu-meta', '样本积累中（已用 ' + (Number(p.usedPercent) || 0).toFixed(1) + '%）'));
          } else {
            fullVal.appendChild(el('span', 'ptmod-fu-meta', '等待新周期采样'));
          }
          rFull.appendChild(fullVal);
          tile.appendChild(rFull);

          if (p.status === 'estimated') {
            const rRem = el('div', 'ptmod-fu-quota-row');
            rRem.appendChild(el('span', 'ptmod-fu-meta', '预计剩余'));
            const remVal = el('span', 'ptmod-fu-member-left');
            remVal.appendChild(el('span', '', '≈ ' + (p.estimatedRemainingUsd != null ? fmtUsd(p.estimatedRemainingUsd) : '-') + ' · ' + fmtTokens(p.estimatedRemainingTokens)));
            if (p.willLastUntilReset === true) {
              const ob = el('span', 'ptmod-fu-badge', '可撑到重置');
              ob.dataset.tone = 'ok';
              remVal.appendChild(ob);
            } else if (p.willLastUntilReset === false && p.estimatedRunwayMs != null) {
              const wb = el('span', 'ptmod-fu-badge', '约 ' + fmtDurationShort(p.estimatedRunwayMs) + ' 耗尽');
              wb.dataset.tone = p.estimatedRunwayMs < 3600000 ? 'low' : 'warn';
              remVal.appendChild(wb);
            }
            rRem.appendChild(remVal);
            tile.appendChild(rRem);
          }

          list.appendChild(tile);
        }
        card.appendChild(list);
        return card;
      }

      function buildMemberCard(members, rerender, selfMemberId) {
        const card = el('div', 'ptmod-fu-card');
        const head = el('div', 'ptmod-fu-card-head');
        head.appendChild(el('span', 'ptmod-fu-card-title', '成员排行'));

        const sorts = el('div', 'ptmod-fu-sort-group');
        for (const [key, label] of [['totalTokens', 'Token'], ['requests', '次数'], ['costUsd', '费用']]) {
          const b = el('button', 'ptmod-fu-sort-btn', label);
          b.type = 'button';
          b.dataset.active = String(memberSort === key);
          b.addEventListener('click', () => {
            memberSort = key;
            rerender();
          });
          sorts.appendChild(b);
        }
        head.appendChild(sorts);
        card.appendChild(head);

        if (!members || !members.length) {
          card.appendChild(el('div', 'ptmod-fu-empty', '还没有成员上报数据，点击右上角「立即同步」上传本机用量。'));
          return card;
        }

        const sorted = [...members].sort((a, b) => (Number(b[memberSort]) || 0) - (Number(a[memberSort]) || 0));
        const list = el('div', 'ptmod-fu-list');
        sorted.forEach((m, idx) => {
          const row = el('div', 'ptmod-fu-row');
          const top = el('div', 'ptmod-fu-row-top');
          const left = el('div', 'ptmod-fu-member-left');
          left.appendChild(el('span', 'ptmod-fu-rank', String(idx + 1)));
          const swatch = el('span', 'ptmod-fu-swatch');
          swatch.style.background = m.memberColor || '#ec4899';
          left.appendChild(swatch);
          left.appendChild(el('span', 'ptmod-fu-name', m.memberName || m.memberId));
          if (selfMemberId && m.memberId === selfMemberId) {
            left.appendChild(el('span', 'ptmod-fu-self-tag', '我'));
          }
          left.appendChild(el('span', 'ptmod-fu-meta', fmtRelative(m.lastSyncedAtMs)));
          top.appendChild(left);

          const primaryVal = memberSort === 'requests'
            ? fmtInt(m.requests) + ' 次'
            : (memberSort === 'costUsd' ? fmtUsd(m.costUsd) : fmtTokens(m.totalTokens));
          top.appendChild(el('span', 'ptmod-fu-row-val', primaryVal));
          row.appendChild(top);

          const shareKey = memberSort === 'requests'
            ? 'requestSharePercent'
            : (memberSort === 'costUsd' ? 'costSharePercent' : 'tokenSharePercent');
          const share = Number(m[shareKey]) || 0;

          const stats = el('div', 'ptmod-fu-row-stats');
          stats.appendChild(el('span', '', fmtInt(m.requests) + ' 次'));
          stats.appendChild(el('span', '', fmtTokens(m.totalTokens)));
          stats.appendChild(el('span', '', fmtUsd(m.costUsd)));
          stats.appendChild(el('span', '', '缓存 ' + (m.cacheHitPercent == null ? '-' : m.cacheHitPercent.toFixed(1) + '%')));
          if (m.accountLabel) stats.appendChild(el('span', '', '账号 ' + m.accountLabel));
          if (m.topModelName) stats.appendChild(el('span', '', '主力 ' + m.topModelName));
          row.appendChild(stats);

          const barBg = el('div', 'ptmod-fu-bar-bg');
          const barFill = el('div', 'ptmod-fu-bar-fill');
          barFill.style.width = Math.min(100, Math.max(0, share)) + '%';
          barFill.style.background = m.memberColor || '#ec4899';
          barBg.appendChild(barFill);
          row.appendChild(barBg);
          list.appendChild(row);
        });
        card.appendChild(list);
        return card;
      }

      function buildLanCard(lan, onDiscover) {
        const card = el('div', 'ptmod-fu-card');
        const head = el('div', 'ptmod-fu-card-head');
        const titleWrap = el('div', 'ptmod-fu-member-left');
        const stateDot = el('span', 'ptmod-fu-dot');
        stateDot.dataset.state = lan?.active ? 'ok' : 'idle';
        titleWrap.appendChild(stateDot);
        titleWrap.appendChild(el('span', 'ptmod-fu-card-title', '局域网 P2P 节点'));
        const onlineCount = (lan?.peers || []).filter(p => p.online).length;
        titleWrap.appendChild(el('span', 'ptmod-fu-meta', onlineCount + ' 在线 / ' + ((lan?.peers || []).length) + ' 已发现'));
        head.appendChild(titleWrap);

        const scanBtn = el('button', 'ptmod-fu-btn', '扫描发现');
        scanBtn.type = 'button';
        scanBtn.addEventListener('click', async () => {
          scanBtn.disabled = true;
          scanBtn.textContent = '扫描中…';
          try {
            await onDiscover();
          } finally {
            scanBtn.disabled = false;
            scanBtn.textContent = '扫描发现';
          }
        });
        head.appendChild(scanBtn);
        card.appendChild(head);

        if (lan?.localAddresses && lan.localAddresses.length) {
          card.appendChild(el('div', 'ptmod-fu-meta ptmod-fu-hint', '本机地址：' + lan.localAddresses.join(' , ')));
        }
        if (lan?.udpWarning) {
          card.appendChild(el('div', 'ptmod-fu-meta ptmod-fu-hint', 'UDP 发现受限：' + lan.udpWarning + '（可手动填入家人 IP:端口）'));
        }

        const peerList = Array.isArray(lan?.peers) ? lan.peers : [];
        if (!peerList.length) {
          card.appendChild(el('div', 'ptmod-fu-meta ptmod-fu-hint', '暂未发现其他局域网成员；请确认对方已开启 Antigravity、同一 Wi-Fi 且填写了相同的家庭口令。'));
          return card;
        }

        const list = el('div', 'ptmod-fu-list');
        for (const p of peerList) {
          const row = el('div', 'ptmod-fu-row-top');
          const left = el('div', 'ptmod-fu-member-left');
          const d = el('span', 'ptmod-fu-dot');
          d.dataset.state = p.online ? 'ok' : 'idle';
          left.appendChild(d);
          const sw = el('span', 'ptmod-fu-swatch');
          sw.style.background = p.memberColor || '#ec4899';
          left.appendChild(sw);
          left.appendChild(el('span', 'ptmod-fu-name', p.memberName || p.memberId));
          left.appendChild(el('span', 'ptmod-fu-meta', p.endpoint || ''));
          row.appendChild(left);
          row.appendChild(el('span', 'ptmod-fu-meta', p.online ? '在线' : fmtRelative(p.lastSeenAtMs)));
          list.appendChild(row);
        }
        card.appendChild(list);
        return card;
      }

      async function loadFamily() {
        clear(familyPanel);
        showNotice('');
        try {
          const res = await api('/api/family?range=' + encodeURIComponent(currentRange) + '&source=' + encodeURIComponent(currentSource));
          updateStatusDot(res.config);
          if (!res.configured) {
            const card = el('div', 'ptmod-fu-card');
            const hint = res.reason === 'account-not-selected'
              ? '为避免把个人账号的用量广播出去，新安装需先在「同步设置」中选择哪一个是家庭组共享账号，选定后才会开始局域网广播与同步。'
              : (res.syncMode === 'hub'
                ? '尚未配置家庭汇总服务地址与口令。请先切换到「同步设置」填写，或在「本机用量」先查看当前设备数据。'
                : '为保护公共网络隐私，新安装不会默认开放局域网端口（0.0.0.0）。请切换到「同步设置」生成或填写至少 6 位的自定义家庭口令，与家人保持一致即可自动发现并互相同步。');
            card.appendChild(el('div', 'ptmod-fu-empty', hint));
            const goBtn = el('button', 'ptmod-fu-btn ptmod-fu-btn-primary', '前往同步设置');
            goBtn.type = 'button';
            goBtn.style.alignSelf = 'center';
            goBtn.addEventListener('click', () => switchTab('settings'));
            card.appendChild(goBtn);
            familyPanel.appendChild(card);
            rangeText.textContent = '';
            return;
          }

          if (res.warning) showNotice(res.warning, 'info');
          const summary = res.summary || {};
          rangeText.textContent = fmtDateRange({ ...(summary.range || {}), ...(res.range || {}) });
          syncSourceOptions(summary.sources || []);

          const onDiscover = async () => {
            try {
              const d = await api('/api/lan/discover', { method: 'POST', body: {} });
              showNotice('扫描完成：已同步 ' + (d.peersSynced || 0) + ' / ' + (d.totalPeers || 0) + ' 个局域网节点。', 'ok');
              await loadFamily();
            } catch (err) {
              showNotice('扫描失败：' + (err?.message || err), 'error');
            }
          };

          const buildUpdateBanner = (noticeData, rerenderFn) => {
            if (!noticeData || !noticeData.available || !noticeData.latestVersion) return null;
            if (dismissedUpdateVersion === noticeData.latestVersion) return null;
            const box = el('div', 'ptmod-fu-update');
            const fromText = Array.isArray(noticeData.fromMembers) && noticeData.fromMembers.length
              ? ('，来自 ' + noticeData.fromMembers.join(' / '))
              : '';
            box.appendChild(el('span', '', '发现组内新版本 v' + noticeData.latestVersion + '（当前 v' + noticeData.currentVersion + fromText + '）'));
            const acts = el('div', 'ptmod-fu-actions');
            const hotBtn = el('button', 'ptmod-fu-btn ptmod-fu-btn-primary', '一键热更新');
            hotBtn.type = 'button';
            hotBtn.addEventListener('click', async () => {
              hotBtn.disabled = true;
              hotBtn.textContent = '热更新中…';
              try {
                const r = await api('/api/update', { method: 'POST', body: {} });
                const srcLabel = r && r.source === 'lan-peer' ? '局域网直传（可信内网）' : 'GitHub Release';
                showNotice('已开始热更新至 v' + (r && r.targetVersion || noticeData.latestVersion) + '（' + srcLabel + '），约 4 秒后自动刷新…', 'ok');
                setTimeout(() => { location.reload(); }, 4500);
              } catch (err) {
                hotBtn.disabled = false;
                hotBtn.textContent = '一键热更新';
                showNotice('热更新失败：' + (err?.message || err), 'error');
              }
            });
            acts.appendChild(hotBtn);
            const copyBtn = el('button', 'ptmod-fu-btn', '复制指令');
            copyBtn.type = 'button';
            copyBtn.addEventListener('click', async () => {
              try {
                await navigator.clipboard.writeText(noticeData.upgradePrompt || '');
                showNotice('已复制升级指令，粘贴发给 Antigravity 即可自动升级。', 'ok');
              } catch {
                showNotice('复制失败，请打开仓库拉取新版后运行 install 脚本。', 'error');
              }
            });
            acts.appendChild(copyBtn);
            if (typeof noticeData.repoUrl === 'string' && /^https:\\/\\//i.test(noticeData.repoUrl)) {
              const link = el('a', 'ptmod-fu-btn', '打开仓库');
              link.href = noticeData.repoUrl;
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
              acts.appendChild(link);
            }
            const dismissBtn = el('button', 'ptmod-fu-btn', '忽略');
            dismissBtn.type = 'button';
            dismissBtn.addEventListener('click', () => {
              dismissedUpdateVersion = noticeData.latestVersion;
              rerenderFn();
            });
            acts.appendChild(dismissBtn);
            box.appendChild(acts);
            return box;
          };

          const renderContent = () => {
            clear(familyPanel);
            const wrap = el('div', 'ptmod-fu-app');
            wrap.style.gap = '10px';
            if (res.config && res.config.accountSelection === 'legacy' && Number(res.localAccountCount || 0) >= 2 && !res.config.trackedAccount) {
              const acctBar = el('div', 'ptmod-fu-update');
              acctBar.appendChild(el('span', '',
                '检测到本机登录过 ' + res.localAccountCount + ' 个账号，当前正在统计「全部账号」。为避免把个人独享号混进家庭组，请前往「同步设置」指定哪一个是家庭组账号。'
              ));
              const pickBtn = el('button', 'ptmod-fu-btn ptmod-fu-btn-primary', '去选择家庭组账号');
              pickBtn.type = 'button';
              pickBtn.addEventListener('click', () => switchTab('settings'));
              acctBar.appendChild(pickBtn);
              wrap.appendChild(acctBar);
            }
            if (res.config && res.config.usingWeakDefaultToken) {
              const weakBar = el('div', 'ptmod-fu-meta ptmod-fu-hint',
                '安全提醒：当前仍在使用旧版默认弱口令（token），公共 Wi-Fi 下存在泄露风险。请前往「同步设置」更换为至少 6 位的自定义口令（更换前已禁用局域网直传更新）。'
              );
              weakBar.style.padding = '8px 12px';
              weakBar.style.borderRadius = '8px';
              weakBar.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)';
              weakBar.style.background = 'color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent)';
              weakBar.style.color = 'var(--foreground)';
              wrap.appendChild(weakBar);
            }
            const upd = buildUpdateBanner(res.updateNotice, renderContent);
            if (upd) wrap.appendChild(upd);
            if (res.lan) wrap.appendChild(buildLanCard(res.lan, onDiscover));
            wrap.appendChild(buildKpiGrid(summary.totals || {}, summary.sparkline || []));
            const quotaCard = buildSharedQuotaCard(res.sharedQuota);
            if (quotaCard) wrap.appendChild(quotaCard);
            wrap.appendChild(buildMemberCard(summary.members || [], renderContent, res.config?.memberId));
            wrap.appendChild(buildModelsCard(summary.models || []));
            familyPanel.appendChild(wrap);
          };
          renderContent();
        } catch (err) {
          showNotice('拉取家庭汇总失败：' + (err?.message || err), 'error');
          const card = el('div', 'ptmod-fu-card');
          card.appendChild(el('div', 'ptmod-fu-empty', '无法获取汇总数据，请检查「同步设置」中的模式、口令或网络状态。'));
          familyPanel.appendChild(card);
        }
      }

      async function loadLocal() {
        clear(localPanel);
        showNotice('');
        try {
          const res = await api('/api/local?range=' + encodeURIComponent(currentRange) + '&source=' + encodeURIComponent(currentSource));
          updateStatusDot(res.config);
          rangeText.textContent = fmtDateRange(res.range);
          if (!res.powertoolsAvailable) {
            const card = el('div', 'ptmod-fu-card');
            card.appendChild(el('div', 'ptmod-fu-empty', '未检测到本机用量数据（未找到 Powertools 缓存或 Antigravity 会话记录：' + (res.reason || 'unknown') + '）。'));
            localPanel.appendChild(card);
            return;
          }
          const summary = res.summary || {};
          syncSourceOptions(summary.sources || []);
          const wrap = el('div', 'ptmod-fu-app');
          wrap.style.gap = '10px';
          if (res.cacheSource === 'antigravity-native') {
            wrap.appendChild(el('div', 'ptmod-fu-meta ptmod-fu-hint', '数据源：Antigravity 原生会话直读（无需安装 Powertools）'));
          }
          if (res.config && res.config.trackedAccount) {
            const msg = res.reason === 'account-timeline-unavailable'
              ? ('已启用账号筛选（' + res.config.trackedAccount + '），但未找到 Powertools account-timeline.json，暂无法归属历史请求')
              : ('统计范围：仅本机账号 ' + res.config.trackedAccount + '（按账号切换时间线本地筛选，绝不上传邮箱）');
            wrap.appendChild(el('div', 'ptmod-fu-meta ptmod-fu-hint', msg));
          }
          wrap.appendChild(buildKpiGrid(summary, summary.sparkline || []));
          wrap.appendChild(buildModelsCard(summary.models || []));
          localPanel.appendChild(wrap);
        } catch (err) {
          showNotice('读取本机用量失败：' + (err?.message || err), 'error');
        }
      }

      async function loadSettings() {
        clear(settingsPanel);
        showNotice('');
        try {
          const res = await api('/api/config');
          const cfg = res.config || {};
          const localAccounts = Array.isArray(res.localAccounts) ? res.localAccounts : [];
          const lan = res.lan || { active: false, localAddresses: [], peers: [] };
          updateStatusDot(cfg);
          selectedColor = cfg.memberColor || '#ec4899';

          const card = el('div', 'ptmod-fu-card');
          const form = el('form', 'ptmod-fu-form');

          const fMode = el('div', 'ptmod-fu-field');
          fMode.appendChild(el('label', 'ptmod-fu-label', '同步模式'));
          const modeSelect = el('select', 'ptmod-fu-input');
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

          const fTracked = el('div', 'ptmod-fu-field');
          fTracked.appendChild(el('label', 'ptmod-fu-label', '家庭组共享账号（仅统计并同步所选账号，邮箱仅存本机）'));
          const trackedSelect = document.createElement('select');
          trackedSelect.className = 'ptmod-fu-input';
          const allOpt = document.createElement('option');
          allOpt.value = '';
          allOpt.textContent = '全部账号（本机只登录过家庭组账号时选此项）';
          trackedSelect.appendChild(allOpt);
          const knownEmails = new Set();
          for (const acct of localAccounts) {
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
          const needsAccountPick = cfg.accountSelection === 'unset' && localAccounts.length >= 1;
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
            const unsetHint = el('div', 'ptmod-fu-meta ptmod-fu-hint',
              '新安装需先选择家庭组共享账号，选定前不会广播或同步任何用量。'
            );
            unsetHint.style.padding = '8px 10px';
            unsetHint.style.borderRadius = '8px';
            unsetHint.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)';
            unsetHint.style.background = 'color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent)';
            unsetHint.style.color = 'var(--foreground)';
            fTracked.appendChild(unsetHint);
          } else if (cfg.accountSelection === 'legacy' && localAccounts.length >= 2 && !cfg.trackedAccount) {
            const multiHint = el('div', 'ptmod-fu-meta ptmod-fu-hint',
              '检测到本机登录过 ' + localAccounts.length + ' 个账号，建议选择哪一个是家庭组共享账号，以免把个人独享号混入统计（切换后全组会自动清理旧账号残留）。'
            );
            multiHint.style.padding = '8px 10px';
            multiHint.style.borderRadius = '8px';
            multiHint.style.border = '1px solid color-mix(in srgb, var(--warning, #f59e0b) 45%, transparent)';
            multiHint.style.background = 'color-mix(in srgb, var(--warning, #f59e0b) 12%, transparent)';
            multiHint.style.color = 'var(--foreground)';
            fTracked.appendChild(multiHint);
          }
          const shareAcctRow = el('label', 'ptmod-fu-toggle');
          shareAcctRow.style.marginTop = '6px';
          shareAcctRow.appendChild(el('span', '', '向家庭组展示筛选账号（脱敏，如 ab***@example.com）'));
          const shareAcctCheck = document.createElement('input');
          shareAcctCheck.type = 'checkbox';
          shareAcctCheck.checked = cfg.shareAccountLabel === true;
          shareAcctRow.appendChild(shareAcctCheck);
          fTracked.appendChild(shareAcctRow);
          form.appendChild(fTracked);

          const fName = el('div', 'ptmod-fu-field');
          fName.appendChild(el('label', 'ptmod-fu-label', '成员昵称（默认匿名代号，不读取用户名/计算机名）'));
          const nameRow = el('div', 'ptmod-fu-input-row');
          const nameInput = el('input', 'ptmod-fu-input');
          nameInput.type = 'text';
          nameInput.maxLength = 32;
          nameInput.value = cfg.memberName || '';
          nameInput.required = true;
          const rollNameBtn = el('button', 'ptmod-fu-btn', '随机匿名');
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
          form.appendChild(fName);

          const fId = el('div', 'ptmod-fu-field');
          fId.appendChild(el('label', 'ptmod-fu-label', '成员 ID（唯一标识，多设备可用不同 ID）'));
          const idInput = el('input', 'ptmod-fu-input');
          idInput.type = 'text';
          idInput.maxLength = 48;
          idInput.value = cfg.memberId || '';
          idInput.required = true;
          fId.appendChild(idInput);
          form.appendChild(fId);

          const fColor = el('div', 'ptmod-fu-field');
          fColor.appendChild(el('label', 'ptmod-fu-label', '代表颜色'));
          const paletteEl = el('div', 'ptmod-fu-palette');
          const palette = Array.isArray(cfg.palette) ? cfg.palette : ['#ec4899', '#8b5cf6', '#3b82f6', '#10b981', '#f59e0b', '#ef4444'];
          for (const hex of palette) {
            const cBtn = el('button', 'ptmod-fu-color-opt');
            cBtn.type = 'button';
            cBtn.style.background = hex;
            cBtn.dataset.selected = String(hex.toLowerCase() === selectedColor.toLowerCase());
            cBtn.title = hex;
            cBtn.addEventListener('click', () => {
              selectedColor = hex;
              for (const child of paletteEl.children) {
                child.dataset.selected = String(child.title.toLowerCase() === selectedColor.toLowerCase());
              }
            });
            paletteEl.appendChild(cBtn);
          }
          fColor.appendChild(paletteEl);
          form.appendChild(fColor);

          const hubWrap = el('div', 'ptmod-fu-form');
          const fUrl = el('div', 'ptmod-fu-field');
          fUrl.appendChild(el('label', 'ptmod-fu-label', '汇总服务地址（Hub URL）'));
          const urlInput = el('input', 'ptmod-fu-input');
          urlInput.type = 'url';
          urlInput.placeholder = 'https://family-usage.example.workers.dev 或 http://192.168.1.10:8787';
          urlInput.value = cfg.hubUrl || '';
          fUrl.appendChild(urlInput);
          hubWrap.appendChild(fUrl);
          form.appendChild(hubWrap);

          const lanWrap = el('div', 'ptmod-fu-form');
          if (lan.localAddresses && lan.localAddresses.length) {
            lanWrap.appendChild(el('div', 'ptmod-fu-meta ptmod-fu-hint', '本机局域网监听：' + lan.localAddresses.join(' , ')));
          } else {
            lanWrap.appendChild(el('div', 'ptmod-fu-meta ptmod-fu-hint', '提示：填写家庭口令并保存后，将自动启动局域网发现与同步监听。'));
          }
          const lanGrid = el('div', 'ptmod-fu-grid-2');
          const fPeerPort = el('div', 'ptmod-fu-field');
          fPeerPort.appendChild(el('label', 'ptmod-fu-label', 'P2P 同步端口 (TCP)'));
          const peerPortInput = el('input', 'ptmod-fu-input');
          peerPortInput.type = 'number';
          peerPortInput.min = '0';
          peerPortInput.max = '65535';
          peerPortInput.value = String(cfg.lanPeerPort ?? 18787);
          fPeerPort.appendChild(peerPortInput);
          lanGrid.appendChild(fPeerPort);

          const fDiscPort = el('div', 'ptmod-fu-field');
          fDiscPort.appendChild(el('label', 'ptmod-fu-label', '发现端口 (UDP)'));
          const discPortInput = el('input', 'ptmod-fu-input');
          discPortInput.type = 'number';
          discPortInput.min = '1024';
          discPortInput.max = '65535';
          discPortInput.value = String(cfg.lanDiscoveryPort ?? 41234);
          fDiscPort.appendChild(discPortInput);
          lanGrid.appendChild(fDiscPort);
          lanWrap.appendChild(lanGrid);

          const fManual = el('div', 'ptmod-fu-field');
          fManual.appendChild(el('label', 'ptmod-fu-label', '手动节点列表（可选，逗号或换行分隔 IP:端口，用于路由器隔离兜底）'));
          const manualInput = el('textarea', 'ptmod-fu-input');
          manualInput.rows = 2;
          manualInput.placeholder = '192.168.1.20:18787, 192.168.1.35:18787';
          manualInput.value = Array.isArray(cfg.manualPeers) ? cfg.manualPeers.join('\\n') : '';
          fManual.appendChild(manualInput);
          lanWrap.appendChild(fManual);
          form.appendChild(lanWrap);

          const fToken = el('div', 'ptmod-fu-field');
          fToken.appendChild(el('label', 'ptmod-fu-label', '家庭口令（至少 6 位自定义口令，同组成员一致即可互连；新装默认不监听局域网）'));
          const tokenRow = el('div', 'ptmod-fu-actions');
          const tokenInput = el('input', 'ptmod-fu-input');
          tokenInput.type = 'password';
          tokenInput.style.flex = '1';
          tokenInput.placeholder = cfg.hasFamilyToken ? ('已保存 (' + cfg.familyTokenHint + ')，留空保持不变') : '填写至少 6 位自定义口令，或点击生成随机口令';
          tokenRow.appendChild(tokenInput);
          const genTokenBtn = el('button', 'ptmod-fu-btn', '生成随机口令');
          genTokenBtn.type = 'button';
          genTokenBtn.addEventListener('click', () => {
            const buf = new Uint8Array(6);
            crypto.getRandomValues(buf);
            const hex = Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
            tokenInput.type = 'text';
            tokenInput.value = 'fu-' + hex.slice(0, 4) + '-' + hex.slice(4, 8) + '-' + hex.slice(8, 12);
            showNotice('已生成随机口令，请复制分享给家庭组成员后点击「保存配置」。', 'info');
          });
          tokenRow.appendChild(genTokenBtn);
          const copyTokenBtn = el('button', 'ptmod-fu-btn', '复制口令');
          copyTokenBtn.type = 'button';
          copyTokenBtn.addEventListener('click', async () => {
            const val = tokenInput.value.trim();
            if (!val) {
              showNotice('请先输入或生成口令后再复制。', 'info');
              return;
            }
            try {
              await navigator.clipboard.writeText(val);
              showNotice('已复制口令，请安全分享给可信的家庭组成员。', 'ok');
            } catch {
              showNotice('复制失败，请手动选中输入框复制。', 'error');
            }
          });
          tokenRow.appendChild(copyTokenBtn);
          fToken.appendChild(tokenRow);
          if (cfg.usingWeakDefaultToken) {
            const weakWarn = el('div', 'ptmod-fu-meta ptmod-fu-hint',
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

          const lanBundleToggleRow = el('label', 'ptmod-fu-toggle');
          lanBundleToggleRow.appendChild(el('span', '', '允许局域网直传热更新（默认关闭，仅限可信内网）'));
          const lanBundleCheck = document.createElement('input');
          lanBundleCheck.type = 'checkbox';
          lanBundleCheck.checked = Boolean(cfg.allowLanBundleUpdate);
          lanBundleToggleRow.appendChild(lanBundleCheck);
          form.appendChild(lanBundleToggleRow);

          const lanBundleRiskBox = el('div', 'ptmod-fu-meta ptmod-fu-hint', '');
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

          const toggleRow = el('label', 'ptmod-fu-toggle');
          toggleRow.appendChild(el('span', '', '后台自动定时同步'));
          const autoCheck = document.createElement('input');
          autoCheck.type = 'checkbox';
          autoCheck.checked = cfg.autoSync !== false;
          toggleRow.appendChild(autoCheck);
          form.appendChild(toggleRow);

          const grid2 = el('div', 'ptmod-fu-grid-2');
          const fInt = el('div', 'ptmod-fu-field');
          fInt.appendChild(el('label', 'ptmod-fu-label', '同步间隔（分钟）'));
          const intInput = el('input', 'ptmod-fu-input');
          intInput.type = 'number';
          intInput.min = '1';
          intInput.max = '1440';
          intInput.value = String(cfg.syncIntervalMinutes || 5);
          fInt.appendChild(intInput);
          grid2.appendChild(fInt);

          const fDays = el('div', 'ptmod-fu-field');
          fDays.appendChild(el('label', 'ptmod-fu-label', '回溯天数'));
          const daysInput = el('input', 'ptmod-fu-input');
          daysInput.type = 'number';
          daysInput.min = '1';
          daysInput.max = '365';
          daysInput.value = String(cfg.syncLookbackDays || 30);
          fDays.appendChild(daysInput);
          grid2.appendChild(fDays);
          form.appendChild(grid2);

          const actions = el('div', 'ptmod-fu-actions');
          const saveBtn = el('button', 'ptmod-fu-btn ptmod-fu-btn-primary', '保存配置');
          saveBtn.type = 'submit';
          const testBtn = el('button', 'ptmod-fu-btn', '测试连接');
          testBtn.type = 'button';
          actions.appendChild(saveBtn);
          actions.appendChild(testBtn);
          form.appendChild(actions);

          const statusMeta = el('div', 'ptmod-fu-meta ptmod-fu-hint',
            cfg.lastSyncAtMs
              ? ('最近同步：' + fmtRelative(cfg.lastSyncAtMs) + ' · ' + cfg.lastSyncBuckets + ' 个小时桶' + (cfg.lastSyncError ? ' · 上次错误：' + cfg.lastSyncError : ''))
              : '尚未执行过同步'
          );
          form.appendChild(statusMeta);

          const syncModeVisibility = () => {
            const m = modeSelect.value;
            hubWrap.hidden = m === 'lan';
            lanWrap.hidden = m === 'hub';
            testBtn.hidden = m === 'lan';
          };
          modeSelect.addEventListener('change', syncModeVisibility);
          syncModeVisibility();

          testBtn.addEventListener('click', async () => {
            testBtn.disabled = true;
            try {
              const r = await api('/api/test-connection', {
                method: 'POST',
                body: {
                  hubUrl: urlInput.value.trim(),
                  familyToken: tokenInput.value.trim()
                }
              });
              showNotice('连接成功！服务端版本 v' + (r.hubVersion || '1.0.0') + '，当前共有 ' + (r.memberCount || 0) + ' 位成员。', 'ok');
            } catch (err) {
              showNotice('连接失败：' + (err?.message || err), 'error');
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
              const saved = await api('/api/config', { method: 'POST', body: payload });
              updateStatusDot(saved.config);
              tokenInput.type = 'password';
              tokenInput.value = '';
              tokenInput.placeholder = saved.config.hasFamilyToken
                ? ('已保存 (' + saved.config.familyTokenHint + ')，留空保持不变')
                : '填写至少 6 位自定义口令，或点击生成随机口令';
              if (saved.config && saved.config.accountSelection === 'unset') {
                showNotice('配置已保存；选定家庭组共享账号后才会开始广播与同步。', 'info');
              } else {
                showNotice('配置已保存，局域网 P2P / 自动同步已更新。', 'ok');
              }
            } catch (err) {
              showNotice('保存失败：' + (err?.message || err), 'error');
            } finally {
              saveBtn.disabled = false;
            }
          });

          card.appendChild(form);
          card.appendChild(el('div', 'ptmod-fu-privacy',
            '隐私说明：优先只读读取 Powertools 本地缓存，未安装 Powertools 时自动只读兜底 Antigravity 原生会话库（conversations/*.db）；仅按「小时 + 来源 + 模型」聚合数值。成员昵称默认匿名代号，绝不读取用户名/计算机名；局域网 UDP 仅广播 HMAC 签名与组指纹（不发口令明文），HTTP 仅开放经口令派生令牌鉴权的聚合快照接口。绝不包含项目路径、对话 ID、报错详情、账号邮箱或任何凭据。'
          ));
          settingsPanel.appendChild(card);
        } catch (err) {
          showNotice('加载配置失败：' + (err?.message || err), 'error');
        }
      }

      async function refreshActive() {
        if (activeTab === 'family') await loadFamily();
        else if (activeTab === 'local') await loadLocal();
        else await loadSettings();
      }

      function switchTab(tab) {
        activeTab = tab;
        for (const btn of tabButtons) {
          btn.dataset.active = String(btn.dataset.tab === tab);
        }
        familyPanel.hidden = tab !== 'family';
        localPanel.hidden = tab !== 'local';
        settingsPanel.hidden = tab !== 'settings';
        void refreshActive();
      }

      for (const btn of tabButtons) {
        btn.addEventListener('click', () => switchTab(btn.dataset.tab));
      }

      rangeSelect.addEventListener('change', () => {
        currentRange = rangeSelect.value;
        void refreshActive();
      });

      sourceSelect.addEventListener('change', () => {
        currentSource = sourceSelect.value;
        void refreshActive();
      });

      syncBtn.addEventListener('click', async () => {
        if (busySync) return;
        busySync = true;
        syncBtn.disabled = true;
        syncBtn.textContent = '同步中…';
        try {
          const res = await api('/api/sync', { method: 'POST', body: {} });
          updateStatusDot(res.config);
          const extra = res.syncMode === 'lan' || res.syncMode === 'both'
            ? ('，已与 ' + (res.peersSynced || 0) + ' 个局域网节点互相同步')
            : '';
          showNotice('同步完成：已刷新 ' + (res.buckets || 0) + ' 个小时桶' + extra + '。', 'ok');
          if (activeTab !== 'settings') await refreshActive();
        } catch (err) {
          showNotice('同步失败：' + (err?.message || err), 'error');
        } finally {
          busySync = false;
          syncBtn.disabled = false;
          syncBtn.textContent = '立即同步';
        }
      });

      void refreshActive();
    })();
  </script>
</body>
</html>`;
}
