import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PLUGIN_ID,
  buildLocalPluginBundle,
  computeManifestSha256,
  fetchBundleFromLanPeer,
  isAllowedBundlePath,
  sha256Hex,
  validatePluginBundle
} from '../lib/hot-updater.mjs';
import { createLanP2PNode, deriveLanHttpToken } from '../lib/lan-p2p.mjs';
import { createLanMeshStore } from '../lib/lan-store.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));
const APPLIER_SCRIPT = fileURLToPath(new URL('../scripts/apply-update.mjs', import.meta.url));

test('buildLocalPluginBundle and validatePluginBundle enforce whitelist, SHA-256, and semver', () => {
  assert.equal(isAllowedBundlePath('plugin.json'), true);
  assert.equal(isAllowedBundlePath('lib/hot-updater.mjs'), true);
  assert.equal(isAllowedBundlePath('sidecars/family-usage/main.mjs'), true);
  assert.equal(isAllowedBundlePath('../evil.js'), false);
  assert.equal(isAllowedBundlePath('config.json'), false);
  assert.equal(isAllowedBundlePath('test/foo.mjs'), false);
  assert.equal(isAllowedBundlePath('.git/config'), false);

  const bundle = buildLocalPluginBundle({ pluginDir: REPO_ROOT, version: '9.9.9' });
  const paths = bundle.files.map(f => f.path);
  assert.equal(paths.includes('plugin.json'), true);
  assert.equal(paths.includes('sidecars/family-usage/sidecar.json'), true);
  assert.equal(paths.includes('sidecars/family-usage/main.mjs'), true);
  assert.equal(paths.some(p => p.startsWith('test/') || p.startsWith('server/') || p.startsWith('worker/')), false);

  // 允许与 plugin.json 版本一致时通过校验，测试升级到更高版本
  const upgradedPkg = JSON.stringify({ name: PLUGIN_ID, version: '9.9.9' }, null, 2);
  const upgradedBuf = Buffer.from(upgradedPkg, 'utf8');
  const upgradedFiles = bundle.files.map(f =>
    f.path === 'plugin.json'
      ? { path: 'plugin.json', sha256: sha256Hex(upgradedBuf), size: upgradedBuf.byteLength, contentBase64: upgradedBuf.toString('base64') }
      : f
  );
  const validUp = {
    ...bundle,
    version: '9.9.9',
    files: upgradedFiles,
    bundleSha256: computeManifestSha256(upgradedFiles)
  };
  assert.equal(validatePluginBundle(validUp, { currentVersion: '1.2.1' }).ok, true);

  // 拒绝同版本/降级
  assert.equal(validatePluginBundle(validUp, { currentVersion: '9.9.9' }).ok, false);
  assert.equal(validatePluginBundle(validUp, { currentVersion: '10.0.0' }).ok, false);

  // 拒绝单文件篡改
  const tampered = structuredClone(validUp);
  tampered.files[0].contentBase64 = Buffer.from('tampered', 'utf8').toString('base64');
  assert.equal(validatePluginBundle(tampered, { currentVersion: '1.0.0' }).ok, false);

  // 拒绝非白名单路径
  const evilBuf = Buffer.from('evil', 'utf8');
  const evilFiles = [...upgradedFiles, { path: '../evil.mjs', sha256: sha256Hex(evilBuf), size: evilBuf.byteLength, contentBase64: evilBuf.toString('base64') }];
  const withEvil = {
    ...validUp,
    files: evilFiles,
    bundleSha256: computeManifestSha256(evilFiles)
  };
  assert.equal(validatePluginBundle(withEvil, { currentVersion: '1.0.0' }).ok, false);
});

test('LAN /lan/bundle requires Bearer auth and serves validated bundle', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-lan-bundle-'));
  const mesh = createLanMeshStore({ dataDir: root });
  const token = 'bundle-test-secret';
  const bundle = buildLocalPluginBundle({ pluginDir: REPO_ROOT });
  const node = await createLanP2PNode({
    getConfig: () => ({ memberId: 'host-a', memberName: '匿名-aaaa', memberColor: '#ec4899', familyToken: token, manualPeers: [] }),
    meshStore: mesh,
    getBundle: () => bundle,
    discoveryPort: 41990 + Math.floor(Math.random() * 500),
    peerPort: 0,
    bindHost: '127.0.0.1',
    enableUdp: false
  });
  try {
    const unauth = await fetch(`http://127.0.0.1:${node.listenPort}/lan/bundle`);
    assert.equal(unauth.status, 401);

    const wrong = await fetch(`http://127.0.0.1:${node.listenPort}/lan/bundle`, {
      headers: { Authorization: `Bearer ${deriveLanHttpToken('wrong-secret')}` }
    });
    assert.equal(wrong.status, 401);

    const fetched = await fetchBundleFromLanPeer({ host: '127.0.0.1', port: node.listenPort, familyToken: token });
    assert.equal(fetched.pluginId, PLUGIN_ID);
    assert.equal(fetched.bundleSha256, bundle.bundleSha256);
    assert.equal(validatePluginBundle(fetched, { currentVersion: '0.0.1' }).ok, true);
  } finally {
    await node.close();
    mesh.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('apply-update.mjs replaces plugin files atomically, restores sidecar.json last, and never touches plugin_data', () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-apply-'));
  const targetDir = join(root, PLUGIN_ID);
  const pluginDataDir = join(root, 'plugin_data');
  mkdirSync(join(targetDir, 'sidecars', 'family-usage'), { recursive: true });
  mkdirSync(pluginDataDir, { recursive: true });

  writeFileSync(join(targetDir, 'plugin.json'), JSON.stringify({ name: PLUGIN_ID, version: '1.0.0' }), 'utf8');
  writeFileSync(join(targetDir, 'sidecars', 'family-usage', 'sidecar.json'), '{"env":{"PTMOD_FU_VERSION":"1.0.0"}}', 'utf8');
  writeFileSync(join(targetDir, 'sidecars', 'family-usage', 'main.mjs'), '// old\n', 'utf8');
  writeFileSync(join(pluginDataDir, 'config.json'), '{"memberName":"keep-me"}', 'utf8');

  const files = [
    ['plugin.json', JSON.stringify({ name: PLUGIN_ID, version: '2.0.0' }, null, 2)],
    ['sidecars/family-usage/sidecar.json', JSON.stringify({ env: { PTMOD_FU_VERSION: '2.0.0' } }, null, 2)],
    ['sidecars/family-usage/main.mjs', '// new main\n'],
    ['lib/hello.mjs', 'export const hi = 1;\n']
  ].map(([path, text]) => {
    const buf = Buffer.from(text, 'utf8');
    return { path, sha256: sha256Hex(buf), size: buf.byteLength, contentBase64: buf.toString('base64') };
  });
  const bundle = {
    schemaVersion: 1,
    pluginId: PLUGIN_ID,
    version: '2.0.0',
    generatedAtMs: Date.now(),
    files,
    bundleSha256: computeManifestSha256(files)
  };
  const bundlePath = join(root, 'bundle.json');
  const statePath = join(pluginDataDir, 'update-state.json');
  writeFileSync(bundlePath, JSON.stringify(bundle), 'utf8');

  try {
    execFileSync(process.execPath, [APPLIER_SCRIPT, bundlePath, targetDir, statePath, '--delay-ms', '0', '--reload-wait-ms', '30']);

    const newPkg = JSON.parse(readFileSync(join(targetDir, 'plugin.json'), 'utf8'));
    assert.equal(newPkg.version, '2.0.0');
    assert.equal(readFileSync(join(targetDir, 'sidecars', 'family-usage', 'main.mjs'), 'utf8'), '// new main\n');
    assert.equal(readFileSync(join(targetDir, 'lib', 'hello.mjs'), 'utf8'), 'export const hi = 1;\n');
    assert.equal(JSON.parse(readFileSync(join(targetDir, 'sidecars', 'family-usage', 'sidecar.json'), 'utf8')).env.PTMOD_FU_VERSION, '2.0.0');

    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.equal(state.status, 'done');
    assert.equal(state.targetVersion, '2.0.0');

    // 用户配置目录完全未受影响
    assert.equal(readFileSync(join(pluginDataDir, 'config.json'), 'utf8'), '{"memberName":"keep-me"}');
    // 临时包已自动清理
    assert.equal(existsSync(bundlePath), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
