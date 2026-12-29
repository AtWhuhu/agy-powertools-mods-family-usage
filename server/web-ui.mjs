/**
 * 生成中心汇总服务（Node Hub 与 Cloudflare Worker 共用）的独立全宽 Web 仪表盘
 * 严格使用安全 DOM API 与 SVG createElementNS 构建，禁止危险 HTML 注入与动态代码执行
 * @param {object} [options]
 * @param {string} [options.version='1.0.0']
 * @returns {string}
 */
export function renderHubDashboardHtml({ version = '1.0.0' } = {}) {
  const safeVersion = String(version || '1.0.0').replace(/[^0-9A-Za-z._-]/g, '').slice(0, 24) || '1.0.0';

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>家庭组 Powertools 用量看板</title>
  <style>
    :root {
      color-scheme: dark light;
      --bg: #141210;
      --card: #1d1a18;
      --card-border: rgba(255, 255, 255, 0.08);
      --text: #f5f2ee;
      --muted: #a39e93;
      --accent: #ec4899;
      --accent-soft: rgba(236, 72, 153, 0.14);
      --ok: #22c55e;
      --err: #ef4444;
      --input-bg: #12100e;
      --bar-bg: rgba(255, 255, 255, 0.08);
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f6f7f9;
        --card: #ffffff;
        --card-border: rgba(15, 23, 42, 0.1);
        --text: #111827;
        --muted: #6b7280;
        --input-bg: #f9fafb;
        --bar-bg: rgba(15, 23, 42, 0.08);
      }
    }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    body {
      margin: 0;
      padding: 20px 16px 40px;
      background: var(--bg);
      color: var(--text);
      font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif;
    }
    .container {
      max-width: 1120px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .header {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .brand-mark {
      width: 30px;
      height: 30px;
      border-radius: 9px;
      background: var(--accent-soft);
      color: var(--accent);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 14px;
    }
    .brand-title {
      font-size: 18px;
      font-weight: 700;
      margin: 0;
    }
    .brand-sub {
      font-size: 12px;
      color: var(--muted);
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }
    .select, .input {
      border: 1px solid var(--card-border);
      border-radius: 999px;
      background: var(--card);
      color: var(--text);
      font: inherit;
      font-size: 12px;
      padding: 7px 14px;
    }
    .input {
      border-radius: 10px;
      background: var(--input-bg);
      width: 100%;
      padding: 10px 12px;
    }
    .btn {
      appearance: none;
      border: 1px solid var(--card-border);
      border-radius: 999px;
      background: var(--card);
      color: var(--text);
      font: inherit;
      font-size: 12px;
      font-weight: 500;
      padding: 7px 14px;
      cursor: pointer;
    }
    .btn:hover:not(:disabled) { opacity: 0.88; }
    .btn-primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #ffffff;
    }
    .btn-danger {
      border-radius: 7px;
      padding: 3px 9px;
      font-size: 11px;
      color: var(--err);
    }
    .toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--muted);
      cursor: pointer;
    }
    .range-text {
      font-size: 12px;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }
    .login-wrap {
      max-width: 420px;
      margin: 72px auto;
      background: var(--card);
      border: 1px solid var(--card-border);
      border-radius: 16px;
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .login-title { font-size: 18px; font-weight: 700; margin: 0; }
    .login-desc { font-size: 12px; color: var(--muted); margin: 0; line-height: 1.5; }
    .notice {
      border: 1px solid rgba(239, 68, 68, 0.45);
      background: var(--card);
      color: var(--err);
      border-radius: 10px;
      padding: 10px 14px;
      font-size: 12px;
    }
    .kpi-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 14px;
    }
    @media (max-width: 760px) {
      .kpi-grid { grid-template-columns: 1fr; }
    }
    .kpi-card {
      background: var(--card);
      border: 1px solid var(--card-border);
      border-radius: 16px;
      padding: 18px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .kpi-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 13px;
      color: var(--muted);
    }
    .kpi-icon {
      width: 32px;
      height: 32px;
      border-radius: 9px;
      background: var(--accent-soft);
      color: var(--accent);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
    }
    .kpi-val {
      font-size: 32px;
      font-weight: 700;
      letter-spacing: -0.02em;
      font-variant-numeric: tabular-nums;
      line-height: 1.15;
      margin-top: 2px;
    }
    .kpi-sub {
      font-size: 12px;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }
    .ok { color: var(--ok); }
    .err { color: var(--err); }
    .spark {
      width: 100%;
      height: 44px;
      margin-top: 8px;
      display: block;
    }
    .section-card {
      background: var(--card);
      border: 1px solid var(--card-border);
      border-radius: 16px;
      padding: 18px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .section-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .section-title {
      font-size: 15px;
      font-weight: 600;
      margin: 0;
    }
    .sort-group { display: flex; gap: 6px; }
    .sort-btn {
      border: 1px solid var(--card-border);
      border-radius: 8px;
      background: transparent;
      color: var(--muted);
      font: inherit;
      font-size: 11px;
      padding: 4px 10px;
      cursor: pointer;
    }
    .sort-btn[data-active="true"] {
      background: var(--accent-soft);
      border-color: rgba(236, 72, 153, 0.45);
      color: var(--accent);
    }
    .table-wrap { overflow-x: auto; }
    table {
      width: 100%;
      border-collapse: collapse;
      font-variant-numeric: tabular-nums;
    }
    th, td {
      padding: 10px 8px;
      text-align: left;
      border-bottom: 1px solid var(--card-border);
      white-space: nowrap;
      font-size: 12px;
    }
    th {
      color: var(--muted);
      font-weight: 500;
    }
    tbody tr:last-child td { border-bottom: 0; }
    .num { text-align: right; }
    .member-cell {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
    }
    .swatch {
      width: 10px;
      height: 10px;
      border-radius: 999px;
      flex-shrink: 0;
    }
    .bar-bg {
      width: 100px;
      height: 6px;
      border-radius: 999px;
      background: var(--bar-bg);
      overflow: hidden;
      display: inline-block;
      vertical-align: middle;
      margin-right: 6px;
    }
    .bar-fill {
      height: 100%;
      border-radius: 999px;
      background: var(--accent);
    }
    .empty {
      text-align: center;
      padding: 28px 12px;
      color: var(--muted);
    }
  </style>
</head>
<body>
  <div id="login-view" class="login-wrap" hidden>
    <h1 class="login-title">家庭组 Powertools 用量看板</h1>
    <p class="login-desc">请输入管理员配置的家庭口令（FAMILY_TOKEN）以查看成员用量汇总与排行榜。口令仅保存在当前浏览器本地。</p>
    <form id="login-form" style="display:flex;flex-direction:column;gap:12px;">
      <input id="token-input" class="input" type="password" placeholder="输入 FAMILY_TOKEN" required />
      <button class="btn btn-primary" type="submit" style="border-radius:10px;padding:10px;">进入看板</button>
    </form>
    <div id="login-err" class="notice" hidden></div>
  </div>

  <div id="dash-view" class="container" hidden>
    <header class="header">
      <div class="brand">
        <span class="brand-mark">FU</span>
        <div>
          <h1 class="brand-title">家庭组 Powertools 用量</h1>
          <div class="brand-sub">v${safeVersion} · 仅聚合统计，不含路径与对话隐私</div>
        </div>
      </div>
      <div class="controls">
        <select id="range-select" class="select" aria-label="时间范围">
          <option value="today">今天</option>
          <option value="24h">近 24 小时</option>
          <option value="yesterday">昨天</option>
          <option value="week" selected>本周</option>
          <option value="7d">近 7 天</option>
          <option value="month">本月</option>
          <option value="30d">近 30 天</option>
          <option value="all">全部</option>
        </select>
        <select id="source-select" class="select" aria-label="来源筛选">
          <option value="all">全部来源</option>
        </select>
        <label class="toggle">
          <input id="auto-refresh" type="checkbox" checked />
          <span>自动刷新</span>
        </label>
        <button id="refresh-btn" class="btn btn-primary" type="button">刷新</button>
        <button id="logout-btn" class="btn" type="button">退出口令</button>
      </div>
    </header>

    <div id="range-text" class="range-text"></div>
    <div id="dash-err" class="notice" hidden></div>
    <section id="kpi-grid" class="kpi-grid"></section>
    <section id="members-card" class="section-card"></section>
    <section id="models-card" class="section-card"></section>
  </div>

  <script>
    (() => {
      const STORAGE_KEY = 'ptmod_fu_hub_token';
      const SVG_NS = 'http://www.w3.org/2000/svg';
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

      let token = localStorage.getItem(STORAGE_KEY) || '';
      let currentRange = 'week';
      let currentSource = 'all';
      let memberSort = 'totalTokens';
      let latestSummary = null;
      let refreshTimer = null;

      const loginView = document.getElementById('login-view');
      const dashView = document.getElementById('dash-view');
      const loginForm = document.getElementById('login-form');
      const tokenInput = document.getElementById('token-input');
      const loginErr = document.getElementById('login-err');
      const dashErr = document.getElementById('dash-err');
      const rangeSelect = document.getElementById('range-select');
      const sourceSelect = document.getElementById('source-select');
      const rangeText = document.getElementById('range-text');
      const autoRefresh = document.getElementById('auto-refresh');
      const refreshBtn = document.getElementById('refresh-btn');
      const logoutBtn = document.getElementById('logout-btn');
      const kpiGrid = document.getElementById('kpi-grid');
      const membersCard = document.getElementById('members-card');
      const modelsCard = document.getElementById('models-card');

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

      function buildSparkline(points, key) {
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('viewBox', '0 0 180 44');
        svg.setAttribute('preserveAspectRatio', 'none');
        svg.classList.add('spark');
        const vals = Array.isArray(points) && points.length ? points.map(p => Number(p?.[key]) || 0) : [0, 0];
        const max = Math.max(1e-9, ...vals);
        const step = vals.length > 1 ? 180 / (vals.length - 1) : 180;
        const pts = vals.map((v, i) => (i * step).toFixed(2) + ',' + (39 - (v / max) * 33).toFixed(2));
        const area = document.createElementNS(SVG_NS, 'polygon');
        area.setAttribute('points', '0,42 ' + pts.join(' ') + ' 180,42');
        area.setAttribute('fill', 'rgba(236, 72, 153, 0.14)');
        svg.appendChild(area);
        const line = document.createElementNS(SVG_NS, 'polyline');
        line.setAttribute('points', pts.join(' '));
        line.setAttribute('fill', 'none');
        line.setAttribute('stroke', '#ec4899');
        line.setAttribute('stroke-width', '2');
        line.setAttribute('stroke-linejoin', 'round');
        line.setAttribute('stroke-linecap', 'round');
        svg.appendChild(line);
        return svg;
      }

      function syncSources(sources) {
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

      function renderKpis(totals, sparkline) {
        clear(kpiGrid);

        const c1 = el('div', 'kpi-card');
        const h1 = el('div', 'kpi-head');
        h1.appendChild(el('span', '', '请求次数'));
        h1.appendChild(el('span', 'kpi-icon', '⇄'));
        c1.appendChild(h1);
        c1.appendChild(el('div', 'kpi-val', fmtInt(totals.requests)));
        const s1 = el('div', 'kpi-sub');
        s1.appendChild(el('span', 'ok', '● ' + fmtInt(totals.success) + ' 成功'));
        s1.appendChild(document.createTextNode('  '));
        s1.appendChild(el('span', 'err', '● ' + fmtInt(totals.errors) + ' 错误'));
        c1.appendChild(s1);
        c1.appendChild(el('div', 'kpi-sub', fmtInt(totals.retries) + ' 重试错误'));
        c1.appendChild(buildSparkline(sparkline, 'requests'));
        kpiGrid.appendChild(c1);

        const c2 = el('div', 'kpi-card');
        const h2 = el('div', 'kpi-head');
        h2.appendChild(el('span', '', '累计 Token'));
        h2.appendChild(el('span', 'kpi-icon', '≡'));
        c2.appendChild(h2);
        c2.appendChild(el('div', 'kpi-val', fmtTokens(totals.totalTokens)));
        c2.appendChild(el('div', 'kpi-sub', fmtTokens(totals.totalInputTokens) + ' 输入 / ' + fmtTokens(totals.outputTokens) + ' 输出'));
        const hitStr = totals.cacheHitPercent == null ? '-' : totals.cacheHitPercent.toFixed(1) + '%';
        c2.appendChild(el('div', 'kpi-sub', '缓存命中 ' + hitStr + ' (' + fmtTokens(totals.cacheReadTokens) + ')'));
        c2.appendChild(buildSparkline(sparkline, 'tokens'));
        kpiGrid.appendChild(c2);

        const c3 = el('div', 'kpi-card');
        const h3 = el('div', 'kpi-head');
        h3.appendChild(el('span', '', '费用'));
        h3.appendChild(el('span', 'kpi-icon', '$'));
        c3.appendChild(h3);
        c3.appendChild(el('div', 'kpi-val', fmtUsd(totals.costUsd)));
        c3.appendChild(el('div', 'kpi-sub', '单次均价 ' + fmtUsd(totals.avgCostPerRequest)));
        c3.appendChild(el('div', 'kpi-sub', '当前统计 ' + fmtInt(totals.memberCount) + ' 位成员'));
        c3.appendChild(buildSparkline(sparkline, 'costUsd'));
        kpiGrid.appendChild(c3);
      }

      function renderMembers(members) {
        clear(membersCard);
        const head = el('div', 'section-head');
        head.appendChild(el('h2', 'section-title', '成员用量排行'));
        const sorts = el('div', 'sort-group');
        for (const [key, label] of [['totalTokens', '按 Token'], ['requests', '按次数'], ['costUsd', '按费用']]) {
          const b = el('button', 'sort-btn', label);
          b.type = 'button';
          b.dataset.active = String(memberSort === key);
          b.addEventListener('click', () => {
            memberSort = key;
            if (latestSummary) renderMembers(latestSummary.members || []);
          });
          sorts.appendChild(b);
        }
        head.appendChild(sorts);
        membersCard.appendChild(head);

        if (!members.length) {
          membersCard.appendChild(el('div', 'empty', '暂未收到成员上报数据'));
          return;
        }

        const shareKey = memberSort === 'requests' ? 'requestSharePercent' : (memberSort === 'costUsd' ? 'costSharePercent' : 'tokenSharePercent');
        const sorted = [...members].sort((a, b) => (Number(b[memberSort]) || 0) - (Number(a[memberSort]) || 0));
        const wrap = el('div', 'table-wrap');
        const table = el('table');
        const thead = el('thead');
        const hr = el('tr');
        for (const [label, isNum] of [['#', false], ['成员', false], ['请求次数', true], ['累计 Token', true], ['缓存命中', true], ['费用', true], ['占比', false], ['主力模型', false], ['最近同步', false], ['操作', true]]) {
          hr.appendChild(el('th', isNum ? 'num' : '', label));
        }
        thead.appendChild(hr);
        table.appendChild(thead);

        const tbody = el('tbody');
        sorted.forEach((m, i) => {
          const tr = el('tr');
          tr.appendChild(el('td', '', String(i + 1)));
          const tdName = el('td');
          const mCell = el('div', 'member-cell');
          const sw = el('span', 'swatch');
          sw.style.background = m.memberColor || '#ec4899';
          mCell.appendChild(sw);
          mCell.appendChild(el('span', '', m.memberName || m.memberId));
          tdName.appendChild(mCell);
          tr.appendChild(tdName);

          tr.appendChild(el('td', 'num', fmtInt(m.requests)));
          tr.appendChild(el('td', 'num', fmtTokens(m.totalTokens)));
          tr.appendChild(el('td', 'num', m.cacheHitPercent == null ? '-' : m.cacheHitPercent.toFixed(1) + '%'));
          tr.appendChild(el('td', 'num', fmtUsd(m.costUsd)));

          const tdShare = el('td');
          const barBg = el('span', 'bar-bg');
          const barFill = el('div', 'bar-fill');
          const pct = Math.min(100, Math.max(0, Number(m[shareKey]) || 0));
          barFill.style.width = pct + '%';
          barFill.style.background = m.memberColor || '#ec4899';
          barBg.appendChild(barFill);
          tdShare.appendChild(barBg);
          tdShare.appendChild(el('span', '', pct.toFixed(1) + '%'));
          tr.appendChild(tdShare);

          tr.appendChild(el('td', '', m.topModelName || '-'));
          tr.appendChild(el('td', '', fmtRelative(m.lastSyncedAtMs)));

          const tdOp = el('td', 'num');
          const delBtn = el('button', 'btn btn-danger', '移除');
          delBtn.type = 'button';
          delBtn.addEventListener('click', async () => {
            if (!confirm('确认移除成员「' + (m.memberName || m.memberId) + '」及其所有上报记录？')) return;
            try {
              const res = await fetch('/api/members/' + encodeURIComponent(m.memberId), {
                method: 'DELETE',
                headers: { Authorization: 'Bearer ' + token }
              });
              if (!res.ok) throw new Error('HTTP ' + res.status);
              await loadSummary();
            } catch (err) {
              dashErr.hidden = false;
              dashErr.textContent = '移除失败：' + (err?.message || err);
            }
          });
          tdOp.appendChild(delBtn);
          tr.appendChild(tdOp);
          tbody.appendChild(tr);
        });
        table.appendChild(tbody);
        wrap.appendChild(table);
        membersCard.appendChild(wrap);
      }

      function renderModels(models) {
        clear(modelsCard);
        const head = el('div', 'section-head');
        head.appendChild(el('h2', 'section-title', '模型分布'));
        head.appendChild(el('span', 'range-text', models.length + ' 个模型'));
        modelsCard.appendChild(head);

        if (!models.length) {
          modelsCard.appendChild(el('div', 'empty', '当前区间暂无模型数据'));
          return;
        }

        const wrap = el('div', 'table-wrap');
        const table = el('table');
        const thead = el('thead');
        const hr = el('tr');
        for (const [label, isNum] of [['模型', false], ['请求次数', true], ['累计 Token', true], ['缓存命中', true], ['费用', true], ['占比', false]]) {
          hr.appendChild(el('th', isNum ? 'num' : '', label));
        }
        thead.appendChild(hr);
        table.appendChild(thead);

        const tbody = el('tbody');
        for (const m of models) {
          const tr = el('tr');
          tr.appendChild(el('td', '', m.displayName || m.modelId));
          tr.appendChild(el('td', 'num', fmtInt(m.requests)));
          tr.appendChild(el('td', 'num', fmtTokens(m.totalTokens)));
          tr.appendChild(el('td', 'num', m.cacheHitPercent == null ? '-' : m.cacheHitPercent.toFixed(1) + '%'));
          tr.appendChild(el('td', 'num', fmtUsd(m.costUsd)));
          const tdShare = el('td');
          const barBg = el('span', 'bar-bg');
          const barFill = el('div', 'bar-fill');
          const pct = Math.min(100, Math.max(0, Number(m.tokenSharePercent) || 0));
          barFill.style.width = pct + '%';
          barBg.appendChild(barFill);
          tdShare.appendChild(barBg);
          tdShare.appendChild(el('span', '', pct.toFixed(1) + '%'));
          tr.appendChild(tdShare);
          tbody.appendChild(tr);
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        modelsCard.appendChild(wrap);
      }

      function showLogin(msg) {
        dashView.hidden = true;
        loginView.hidden = false;
        if (msg) {
          loginErr.hidden = false;
          loginErr.textContent = msg;
        } else {
          loginErr.hidden = true;
        }
      }

      async function loadSummary() {
        if (!token) {
          showLogin('');
          return;
        }
        dashErr.hidden = true;
        const tzOffsetMinutes = -new Date().getTimezoneOffset();
        const qs = new URLSearchParams({
          range: currentRange,
          source: currentSource,
          tzOffsetMinutes: String(tzOffsetMinutes)
        });
        try {
          const res = await fetch('/api/summary?' + qs.toString(), {
            headers: { Authorization: 'Bearer ' + token }
          });
          if (res.status === 401) {
            localStorage.removeItem(STORAGE_KEY);
            token = '';
            showLogin('家庭口令无效或已更换，请重新输入');
            return;
          }
          const data = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
          loginView.hidden = true;
          dashView.hidden = false;
          latestSummary = data;
          rangeText.textContent = fmtDateRange(data.range);
          syncSources(data.sources || []);
          renderKpis(data.totals || {}, data.sparkline || []);
          renderMembers(data.members || []);
          renderModels(data.models || []);
        } catch (err) {
          dashView.hidden = false;
          loginView.hidden = true;
          dashErr.hidden = false;
          dashErr.textContent = '加载失败：' + (err?.message || err);
        }
      }

      function scheduleRefresh() {
        if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
        if (autoRefresh.checked && token) {
          refreshTimer = setInterval(() => void loadSummary(), 60000);
        }
      }

      loginForm.addEventListener('submit', async ev => {
        ev.preventDefault();
        token = tokenInput.value.trim();
        if (!token) return;
        localStorage.setItem(STORAGE_KEY, token);
        tokenInput.value = '';
        await loadSummary();
        scheduleRefresh();
      });

      logoutBtn.addEventListener('click', () => {
        localStorage.removeItem(STORAGE_KEY);
        token = '';
        if (refreshTimer) clearInterval(refreshTimer);
        showLogin('');
      });

      rangeSelect.addEventListener('change', () => {
        currentRange = rangeSelect.value;
        void loadSummary();
      });
      sourceSelect.addEventListener('change', () => {
        currentSource = sourceSelect.value;
        void loadSummary();
      });
      refreshBtn.addEventListener('click', () => void loadSummary());
      autoRefresh.addEventListener('change', scheduleRefresh);

      if (token) {
        void loadSummary();
        scheduleRefresh();
      } else {
        showLogin('');
      }
    })();
  </script>
</body>
</html>`;
}
