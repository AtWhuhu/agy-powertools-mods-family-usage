import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  BUNDLE_ASSET_PREFIX,
  PLUGIN_ID,
  SHA256SUMS_ASSET_NAME,
  buildLocalPluginBundle,
  computeManifestSha256,
  fetchBundleFromGitHubRelease,
  fetchBundleFromLanPeer,
  isAllowedBundlePath,
  parseSha256Sums,
  resolveApplierSource,
  sha256Hex,
  validatePluginBundle
} from '../lib/hot-updater.mjs';
import { createLanP2PNode, deriveLanHttpToken } from '../lib/lan-p2p.mjs';
import { createLanMeshStore } from '../lib/lan-store.mjs';
import { startSidecarServer } from '../sidecars/family-usage/main.mjs';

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
  assert.equal(paths.includes('scripts/apply-update.mjs'), true);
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

  // 拒绝缺少关键文件 scripts/apply-update.mjs 的残缺更新包
  const noApplierFiles = upgradedFiles.filter(f => f.path !== 'scripts/apply-update.mjs');
  const withoutApplier = {
    ...validUp,
    files: noApplierFiles,
    bundleSha256: computeManifestSha256(noApplierFiles)
  };
  const noApplierRes = validatePluginBundle(withoutApplier, { currentVersion: '1.0.0' });
  assert.equal(noApplierRes.ok, false);
  assert.match(noApplierRes.error, /scripts\/apply-update\.mjs/);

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

test('resolveApplierSource falls back to bundled scripts/apply-update.mjs when local copy is missing', () => {
  const existing = resolveApplierSource({ localApplierPath: APPLIER_SCRIPT, files: [] });
  assert.equal(existing.kind, 'local');
  assert.equal(existing.path, APPLIER_SCRIPT);

  const missingPath = join(tmpdir(), `fu-nonexistent-applier-${Date.now()}.mjs`);
  const buf = Buffer.from('// bundled applier\n', 'utf8');
  const fromBundle = resolveApplierSource({
    localApplierPath: missingPath,
    files: [{ path: 'scripts/apply-update.mjs', buffer: buf }]
  });
  assert.equal(fromBundle.kind, 'bundle');
  assert.deepEqual(fromBundle.buffer, buf);

  assert.throws(
    () => resolveApplierSource({ localApplierPath: missingPath, files: [] }),
    /复制指令/
  );
});

test('LAN /lan/bundle is disabled (403) by default and on weak token, and requires opt-in + strong Bearer auth', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-lan-bundle-'));
  const mesh = createLanMeshStore({ dataDir: root });
  const bundle = buildLocalPluginBundle({ pluginDir: REPO_ROOT });
  const cfgState = {
    memberId: 'host-a',
    memberName: '匿名-aaaa',
    memberColor: '#ec4899',
    familyToken: 'bundle-test-secret',
    allowLanBundleUpdate: false,
    manualPeers: []
  };
  const node = await createLanP2PNode({
    getConfig: () => cfgState,
    meshStore: mesh,
    getBundle: () => bundle,
    discoveryPort: 41990 + Math.floor(Math.random() * 500),
    peerPort: 0,
    bindHost: '127.0.0.1',
    enableUdp: false
  });
  try {
    const authHeader = { Authorization: `Bearer ${deriveLanHttpToken('bundle-test-secret')}` };

    // 未鉴权 -> 401
    const unauth = await fetch(`http://127.0.0.1:${node.listenPort}/lan/bundle`);
    assert.equal(unauth.status, 401);

    // 错令牌 -> 401
    const wrong = await fetch(`http://127.0.0.1:${node.listenPort}/lan/bundle`, {
      headers: { Authorization: `Bearer ${deriveLanHttpToken('wrong-secret')}` }
    });
    assert.equal(wrong.status, 401);

    // 默认 allowLanBundleUpdate=false -> 403
    const disabled = await fetch(`http://127.0.0.1:${node.listenPort}/lan/bundle`, { headers: authHeader });
    assert.equal(disabled.status, 403);

    // 即使强行把开关置 true，只要是弱口令 token -> 依然 403
    cfgState.allowLanBundleUpdate = true;
    cfgState.familyToken = 'token';
    const weakRes = await fetch(`http://127.0.0.1:${node.listenPort}/lan/bundle`, {
      headers: { Authorization: `Bearer ${deriveLanHttpToken('token')}` }
    });
    assert.equal(weakRes.status, 403);

    // 强口令 + 显式开启 + 匹配 Bearer -> 200
    cfgState.familyToken = 'bundle-test-secret';
    const fetched = await fetchBundleFromLanPeer({ host: '127.0.0.1', port: node.listenPort, familyToken: 'bundle-test-secret' });
    assert.equal(fetched.pluginId, PLUGIN_ID);
    assert.equal(fetched.bundleSha256, bundle.bundleSha256);
    assert.equal(validatePluginBundle(fetched, { currentVersion: '0.0.1' }).ok, true);
  } finally {
    await node.close();
    mesh.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('fetchBundleFromGitHubRelease enforces fixed release tag, SHA256SUMS.txt, API digest, and downgrade rejection', async () => {
  const baseBundle = buildLocalPluginBundle({ pluginDir: REPO_ROOT });
  const upgradedPkg = Buffer.from(JSON.stringify({ name: PLUGIN_ID, version: '2.0.0' }, null, 2), 'utf8');
  const files = baseBundle.files.map(f =>
    f.path === 'plugin.json'
      ? { path: 'plugin.json', sha256: sha256Hex(upgradedPkg), size: upgradedPkg.byteLength, contentBase64: upgradedPkg.toString('base64') }
      : f
  );
  const validBundle = {
    schemaVersion: 1,
    pluginId: PLUGIN_ID,
    version: '2.0.0',
    generatedAtMs: Date.now(),
    files,
    bundleSha256: computeManifestSha256(files)
  };
  const bundleBuf = Buffer.from(JSON.stringify(validBundle), 'utf8');
  const bundleSha = sha256Hex(bundleBuf);
  const bundleName = `${BUNDLE_ASSET_PREFIX}2.0.0.json`;
  const dlBase = 'https://github.com/AtWhuhu/agy-powertools-mods-family-usage/releases/download/v2.0.0';
  const sumsText = `${bundleSha}  ${bundleName}\n`;
  assert.equal(parseSha256Sums(sumsText).get(bundleName), bundleSha);

  const makeMockFetch = ({
    tag = 'v2.0.0',
    digest = `sha256:${bundleSha}`,
    sums = sumsText,
    bundleBytes = bundleBuf,
    bundleUrl = `${dlBase}/${bundleName}`,
    includeSums = true
  } = {}) => async url => {
    if (url.endsWith('/releases/latest')) {
      const assets = [{ name: bundleName, browser_download_url: bundleUrl, digest }];
      if (includeSums) assets.push({ name: SHA256SUMS_ASSET_NAME, browser_download_url: `${dlBase}/${SHA256SUMS_ASSET_NAME}` });
      return new Response(JSON.stringify({ tag_name: tag, draft: false, prerelease: false, assets }), { status: 200 });
    }
    if (url === `${dlBase}/${SHA256SUMS_ASSET_NAME}`) {
      return new Response(sums, { status: 200 });
    }
    if (url === bundleUrl) {
      return new Response(bundleBytes, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  // 正常固定版本 Release 通过校验
  const okBundle = await fetchBundleFromGitHubRelease({ currentVersion: '1.4.0', fetchImpl: makeMockFetch() });
  assert.equal(okBundle.version, '2.0.0');

  // 同版本/降级拒绝
  await assert.rejects(() => fetchBundleFromGitHubRelease({ currentVersion: '2.0.0', fetchImpl: makeMockFetch() }), /不高于/);
  await assert.rejects(() => fetchBundleFromGitHubRelease({ currentVersion: '2.1.0', fetchImpl: makeMockFetch() }), /不高于/);

  // 篡改包内容 (SHA256SUMS 不匹配) 拒绝
  await assert.rejects(() => fetchBundleFromGitHubRelease({ currentVersion: '1.4.0', fetchImpl: makeMockFetch({ bundleBytes: Buffer.from('corrupted') }) }), /SHA256SUMS/);

  // API digest 不匹配拒绝
  await assert.rejects(() => fetchBundleFromGitHubRelease({ currentVersion: '1.4.0', fetchImpl: makeMockFetch({ digest: `sha256:${'0'.repeat(64)}` }) }), /digest/);

  // 缺少 SHA256SUMS.txt 拒绝
  await assert.rejects(() => fetchBundleFromGitHubRelease({ currentVersion: '1.4.0', fetchImpl: makeMockFetch({ includeSums: false }) }), /SHA256SUMS/);

  // 非官方下载地址拒绝
  await assert.rejects(() => fetchBundleFromGitHubRelease({ currentVersion: '1.4.0', fetchImpl: makeMockFetch({ bundleUrl: 'https://evil.example.com/bundle.json' }) }), /官方仓库/);
});

test('Sidecar apply-update skips LAN peers when allowLanBundleUpdate is false', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fu-skip-lan-'));
  const ptDir = join(root, 'pt');
  const dataDir = join(root, 'data');
  mkdirSync(ptDir, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const requestedUrls = [];
  const mockFetch = async url => {
    requestedUrls.push(String(url));
    if (String(url).endsWith('/releases/latest')) {
      return new Response(JSON.stringify({ tag_name: 'v1.4.0', draft: false, prerelease: false, assets: [] }), { status: 200 });
    }
    return new Response('nope', { status: 404 });
  };
  const s = await startSidecarServer({
    port: 0,
    token: 'upd-tok',
    home: root,
    powertoolsDataDir: ptDir,
    pluginDataDir: dataDir,
    enableScheduler: false,
    enableLanUdp: false,
    enableCdpInline: false,
    lanBindHost: '127.0.0.1',
    fetchImpl: mockFetch
  });
  try {
    await s.dispatchRpc('save-config', {
      syncMode: 'lan',
      familyToken: 'fu-strong-1234',
      allowLanBundleUpdate: false,
      lanPeerPort: 0
    });
    await assert.rejects(() => s.dispatchRpc('apply-update', {}), /GitHub Release/);
    assert.equal(requestedUrls.some(u => u.includes('/lan/bundle')), false);
    assert.equal(requestedUrls.some(u => u.includes('/releases/latest')), true);
  } finally {
    await s.close();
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
