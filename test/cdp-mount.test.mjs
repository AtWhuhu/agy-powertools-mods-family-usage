import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  isEligibleAntigravityTarget,
  isLoopbackWsUrl,
  readDevToolsPort,
  startCdpInlineMount
} from '../lib/cdp-mount.mjs';
import { buildInlineMountScript } from '../lib/powertools-inline-ui.mjs';
import { renderHubDashboardHtml } from '../server/web-ui.mjs';
import { startSidecarServer } from '../sidecars/family-usage/main.mjs';
import { renderSidecarHtml } from '../sidecars/family-usage/ui.mjs';

test('readDevToolsPort validates integer port from first line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fu-cdp-port-'));
  try {
    const f = join(dir, 'DevToolsActivePort');
    writeFileSync(f, '1959\n/devtools/browser/abc\n', 'utf8');
    assert.equal(readDevToolsPort(f), 1959);

    writeFileSync(f, 'not-a-port\n', 'utf8');
    assert.equal(readDevToolsPort(f), null);

    writeFileSync(f, '70000\n', 'utf8');
    assert.equal(readDevToolsPort(f), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isLoopbackWsUrl and isEligibleAntigravityTarget enforce loopback safety', () => {
  assert.equal(isLoopbackWsUrl('ws://127.0.0.1:1959/devtools/page/ABC', 1959), true);
  assert.equal(isLoopbackWsUrl('ws://localhost:1959/devtools/page/ABC', 1959), true);
  assert.equal(isLoopbackWsUrl('ws://192.168.1.10:1959/devtools/page/ABC', 1959), false);
  assert.equal(isLoopbackWsUrl('ws://127.0.0.1:9999/devtools/page/ABC', 1959), false);
  assert.equal(isLoopbackWsUrl('wss://127.0.0.1:1959/devtools/page/ABC', 1959), false);
  assert.equal(isLoopbackWsUrl('ws://user:pass@127.0.0.1:1959/devtools/page/ABC', 1959), false);

  assert.equal(isEligibleAntigravityTarget({
    type: 'page',
    url: 'vscode-file://vscode-app/index.html',
    webSocketDebuggerUrl: 'ws://127.0.0.1:1959/devtools/page/1'
  }, 1959), true);

  assert.equal(isEligibleAntigravityTarget({
    type: 'page',
    url: 'data:text/html,<h1>blank</h1>',
    webSocketDebuggerUrl: 'ws://127.0.0.1:1959/devtools/page/2'
  }, 1959), false);

  assert.equal(isEligibleAntigravityTarget({
    type: 'iframe',
    url: 'plugin://agy-powertools-mods-family-usage/',
    webSocketDebuggerUrl: 'ws://127.0.0.1:1959/devtools/page/3'
  }, 1959), false);
});

test('buildInlineMountScript parses cleanly and contains zero forbidden DOM/eval APIs', () => {
  const script = buildInlineMountScript({ version: '1.0.0' });
  assert.doesNotThrow(() => new vm.Script(script));
  assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(|new\s+Function/.test(script), false);
  assert.match(script, /ptmod-fu-inline-tab-btn/);
  assert.match(script, /__ptmodFuRpc/);
  assert.match(script, /家庭组/);
  assert.match(script, /max-width:880px/);
  assert.match(script, /\.pt-content:has\(>\[data-ptmod-fu-root\]:not\(\[hidden\]\)\)/);
  assert.match(script, /overflow:auto!important/);
  assert.match(script, /\.ptmod-fu-inline-select option/);
  assert.match(script, /background-color:var\(--background\)/);
});

test('renderSidecarHtml and renderHubDashboardHtml inline scripts parse cleanly with zero forbidden APIs', () => {
  for (const [name, html] of [
    ['sidecar', renderSidecarHtml({ version: '1.2.1', language: 'zh-CN' })],
    ['hub', renderHubDashboardHtml({ version: '1.2.1' })]
  ]) {
    const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
    assert.ok(scripts.length >= 1, `${name} should contain inline script`);
    for (const code of scripts) {
      assert.doesNotThrow(() => new vm.Script(code), `${name} inline script syntax error`);
      assert.equal(/innerHTML|outerHTML|insertAdjacentHTML|\beval\s*\(|new\s+Function/.test(code), false);
    }
  }
});

test('startCdpInlineMount respects PTMOD_FU_DISABLE_INLINE=1 opt-out', async () => {
  const handle = startCdpInlineMount({
    version: '1.0.0',
    onRpc: async () => ({ ok: true }),
    env: { PTMOD_FU_DISABLE_INLINE: '1' }
  });
  assert.equal(handle.active, false);
  assert.equal(handle.disabled, true);
  assert.equal(handle.attachedCount(), 0);
  await handle.close();
});

test('Sidecar dispatchRpc shares config/family/lan-status handlers with HTTP API', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-rpc-'));
  const ptDir = join(root, 'pt');
  const dataDir = join(root, 'data');
  mkdirSync(ptDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });

  const sidecar = await startSidecarServer({
    port: 0,
    token: 'rpc-test-token',
    powertoolsDataDir: ptDir,
    pluginDataDir: dataDir,
    enableScheduler: false,
    enableLanUdp: false,
    enableCdpInline: false
  });
  try {
    const cfg = await sidecar.dispatchRpc('config', {});
    assert.equal(cfg.ok, true);
    assert.equal(cfg.lan.cdpAttachedCount, 0);
    assert.equal(cfg.config.hasFamilyToken, false);
    assert.equal(cfg.lan.active, false);

    const famDefault = await sidecar.dispatchRpc('family', { range: 'week', source: 'all' });
    assert.equal(famDefault.ok, true);
    assert.equal(famDefault.configured, false);

    await sidecar.dispatchRpc('save-config', { clearFamilyToken: true });
    const famCleared = await sidecar.dispatchRpc('family', { range: 'week', source: 'all' });
    assert.equal(famCleared.ok, true);
    assert.equal(famCleared.configured, false);

    const saved = await sidecar.dispatchRpc('save-config', {
      syncMode: 'lan',
      memberName: 'Alice',
      memberId: 'alice-rpc',
      memberColor: '#ec4899',
      familyToken: 'rpc-family-secret',
      lanPeerPort: 0
    });
    assert.equal(saved.ok, true);
    assert.equal(saved.config.memberId, 'alice-rpc');

    const status = await sidecar.dispatchRpc('lan-status', {});
    assert.equal(status.ok, true);
    assert.equal(status.lan.active, true);

    await assert.rejects(() => sidecar.dispatchRpc('nonexistent-action', {}), /未知操作/);
  } finally {
    await sidecar.close();
    rmSync(root, { recursive: true, force: true });
  }
});
