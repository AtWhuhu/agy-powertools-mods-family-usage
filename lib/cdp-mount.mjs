import { readFileSync } from 'node:fs';
import { get as httpGet } from 'node:http';
import { getDevToolsPortFile } from './paths.mjs';
import { buildInlineMountScript } from './powertools-inline-ui.mjs';

const BINDING_NAME = '__ptmodFuRpc';
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/u;

function fetchLocalTargetsViaHttp(port, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const req = httpGet(
      {
        hostname: '127.0.0.1',
        port,
        path: '/json/list',
        method: 'GET',
        timeout: timeoutMs
      },
      res => {
        if (res.statusCode && res.statusCode >= 300 && res.statusCode < 400) {
          res.resume();
          reject(new Error('unexpected redirect'));
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error(`HTTP ${res.statusCode}`));
          return;
        }
        const chunks = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
  });
}

/**
 * 只读读取 Antigravity DevToolsActivePort 第一行的调试端口号
 * @param {string} portFilePath
 * @returns {number | null}
 */
export function readDevToolsPort(portFilePath) {
  try {
    const raw = readFileSync(portFilePath, 'utf8');
    const firstLine = raw.split(/\r?\n/)[0]?.trim() || '';
    if (!/^\d+$/.test(firstLine)) return null;
    const port = Number(firstLine);
    return Number.isInteger(port) && port >= 1 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

/**
 * 严格校验 WebSocket URL 为本机回环地址且端口与 DevToolsActivePort 一致
 * @param {string} rawUrl
 * @param {number} expectedPort
 * @returns {boolean}
 */
export function isLoopbackWsUrl(rawUrl, expectedPort) {
  if (typeof rawUrl !== 'string' || !rawUrl || CONTROL_CHARS_RE.test(rawUrl)) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'ws:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return false;
  const port = parsed.port ? Number(parsed.port) : 80;
  return Number.isInteger(port) && port === expectedPort;
}

/**
 * 判断 CDP target 是否为可挂载「家庭组」标签的 Antigravity 主窗口页面
 * @param {object} target
 * @param {number} expectedPort
 * @returns {boolean}
 */
export function isEligibleAntigravityTarget(target, expectedPort) {
  if (!target || target.type !== 'page') return false;
  if (!isLoopbackWsUrl(target.webSocketDebuggerUrl, expectedPort)) return false;
  const url = String(target.url || '').trim().toLowerCase();
  if (!url) return false;
  if (
    url.startsWith('data:') ||
    url.startsWith('devtools://') ||
    url.startsWith('about:') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('plugin://')
  ) {
    return false;
  }
  return true;
}

/**
 * 启动仅限 127.0.0.1 回环的 CDP 挂载器，在 Powertools 管理页顶栏注入「家庭组」标签
 * 设置环境变量 PTMOD_FU_DISABLE_INLINE=1 可完全禁用。
 */
export function startCdpInlineMount({
  version = '1.0.0',
  onRpc,
  portFile,
  pollIntervalMs = 5000,
  env = process.env,
  fetchImpl,
  WebSocketImpl = globalThis.WebSocket
} = {}) {
  if (env.PTMOD_FU_DISABLE_INLINE === '1') {
    return {
      active: false,
      disabled: true,
      attachedCount: () => 0,
      async close() {}
    };
  }
  if (typeof WebSocketImpl !== 'function') {
    return {
      active: false,
      disabled: true,
      attachedCount: () => 0,
      async close() {}
    };
  }

  const targetPortFile = portFile || getDevToolsPortFile({ env });
  const scriptSource = buildInlineMountScript({ version });
  const attached = new Map(); // targetId -> { ws, send, close }
  let disposed = false;
  let scanning = false;
  let pollTimer = null;

  const attachTarget = target => {
    const id = String(target.id || target.webSocketDebuggerUrl);
    if (attached.has(id) || disposed) return;

    const ws = new WebSocketImpl(target.webSocketDebuggerUrl);
    let msgId = 0;

    const send = (method, params = {}) => {
      if (ws.readyState !== 1) return;
      try {
        ws.send(JSON.stringify({ id: ++msgId, method, params }));
      } catch { /* ignore */ }
    };

    const cleanup = () => {
      attached.delete(id);
    };

    ws.addEventListener('open', () => {
      if (disposed) {
        try { ws.close(); } catch { /* ignore */ }
        return;
      }
      send('Runtime.enable');
      send('Page.enable');
      send('Runtime.addBinding', { name: BINDING_NAME });
      send('Page.addScriptToEvaluateOnNewDocument', { source: scriptSource });
      send('Runtime.evaluate', { expression: scriptSource, awaitPromise: false });
      console.log(`[family-usage cdp] attached target ${id}`);
    });

    ws.addEventListener('message', event => {
      if (disposed) return;
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }
      if (msg?.method !== 'Runtime.bindingCalled') return;
      if (msg?.params?.name !== BINDING_NAME) return;
      let payload;
      try {
        payload = JSON.parse(msg.params.payload || '{}');
      } catch {
        return;
      }
      const { reqId, action, params } = payload;
      if (!reqId || typeof reqId !== 'string') return;

      Promise.resolve()
        .then(() => onRpc(String(action || ''), params && typeof params === 'object' ? params : {}))
        .then(result => {
          const expr = `globalThis.__ptmodFuResolve?.(${JSON.stringify(reqId)}, true, ${JSON.stringify(result ?? {})})`;
          send('Runtime.evaluate', { expression: expr, awaitPromise: false });
        })
        .catch(err => {
          const errObj = { error: err?.message || String(err || 'RPC error') };
          const expr = `globalThis.__ptmodFuResolve?.(${JSON.stringify(reqId)}, false, ${JSON.stringify(errObj)})`;
          send('Runtime.evaluate', { expression: expr, awaitPromise: false });
        });
    });

    ws.addEventListener('close', cleanup);
    ws.addEventListener('error', err => {
      console.warn(`[family-usage cdp] socket error on ${id}:`, err?.message || 'error');
      cleanup();
    });

    attached.set(id, {
      ws,
      send,
      disposeAndClose() {
        try {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({
              id: ++msgId,
              method: 'Runtime.evaluate',
              params: { expression: 'globalThis.__ptmodFuInline?.dispose?.()', awaitPromise: false }
            }));
          }
        } catch { /* ignore */ }
        try { ws.close(); } catch { /* ignore */ }
      }
    });
  };

  const scanOnce = async () => {
    if (disposed || scanning) return;
    scanning = true;
    try {
      const port = readDevToolsPort(targetPortFile);
      if (!port) return;
      let list;
      if (typeof fetchImpl === 'function') {
        const res = await fetchImpl(`http://127.0.0.1:${port}/json/list`, {
          method: 'GET',
          redirect: 'error',
          signal: AbortSignal.timeout(3000)
        });
        if (!res.ok) return;
        list = await res.json().catch(() => null);
      } else {
        list = await fetchLocalTargetsViaHttp(port, 3000);
      }
      if (!Array.isArray(list)) return;
      for (const target of list) {
        if (isEligibleAntigravityTarget(target, port)) {
          attachTarget(target);
        }
      }
    } catch {
      // 客户端调试端口未开启或暂不可达时静默等待下轮重试
    } finally {
      scanning = false;
    }
  };

  void scanOnce();
  pollTimer = setInterval(() => void scanOnce(), Math.max(2000, pollIntervalMs));
  pollTimer.unref?.();

  return {
    active: true,
    disabled: false,
    attachedCount: () => attached.size,
    scanOnce,
    async close() {
      disposed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      for (const entry of attached.values()) {
        entry.disposeAndClose();
      }
      attached.clear();
    }
  };
}
