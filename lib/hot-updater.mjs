import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { compareSemver } from './aggregator.mjs';
import { deriveLanHttpToken } from './lan-p2p.mjs';

export const PLUGIN_ID = 'agy-powertools-mods-family-usage';
export const BUNDLE_SCHEMA_VERSION = 1;
export const ALLOWED_TOP_FILES = Object.freeze(['plugin.json', 'package.json', 'README.md', 'LICENSE']);
export const ALLOWED_TOP_DIRS = Object.freeze(['assets', 'lib', 'scripts', 'sidecars', 'skills']);
export const ALLOWED_REL_PATH_RE = /^(?:plugin\.json|package\.json|README\.md|LICENSE|(?:assets|lib|scripts|sidecars|skills)\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)$/;
export const MAX_BUNDLE_FILES = 100;
export const MAX_SINGLE_FILE_BYTES = 512 * 1024;
export const MAX_TOTAL_BUNDLE_BYTES = 2 * 1024 * 1024;

export const GITHUB_OWNER = 'AtWhuhu';
export const GITHUB_REPO = 'agy-powertools-mods-family-usage';
export const GITHUB_BRANCH = 'main';

const REQUIRED_PATHS = Object.freeze([
  'plugin.json',
  'sidecars/family-usage/sidecar.json',
  'sidecars/family-usage/main.mjs'
]);

const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;

export function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

export function computeManifestSha256(files) {
  const sorted = [...files].sort((a, b) => a.path.localeCompare(b.path));
  const payload = sorted.map(f => `${f.path}:${String(f.sha256 || '').toLowerCase()}\n`).join('');
  return sha256Hex(Buffer.from(payload, 'utf8'));
}

export function isAllowedBundlePath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\\')) return false;
  if (relPath.includes('..') || relPath.startsWith('/')) return false;
  return ALLOWED_REL_PATH_RE.test(relPath);
}

function collectAllowedFiles(pluginDir, relDir, out) {
  const absDir = join(pluginDir, relDir);
  let entries;
  try {
    entries = readdirSync(absDir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (!name || name.startsWith('.')) continue;
    const relPath = `${relDir}/${name}`;
    const absPath = join(pluginDir, relPath);
    let st;
    try {
      st = lstatSync(absPath);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      collectAllowedFiles(pluginDir, relPath, out);
    } else if (st.isFile() && isAllowedBundlePath(relPath)) {
      out.push({ relPath, absPath });
    }
  }
}

/**
 * 从本机已安装插件目录构建白名单纯代码更新包（绝不包含 config.json / sqlite / .git / 缓存）
 * @param {object} options
 * @param {string} options.pluginDir
 * @param {string} options.version
 */
export function buildLocalPluginBundle({ pluginDir, version }) {
  const root = resolve(pluginDir);
  const candidates = [];
  for (const topFile of ALLOWED_TOP_FILES) {
    const absPath = join(root, topFile);
    if (!existsSync(absPath)) continue;
    try {
      const st = lstatSync(absPath);
      if (st.isFile() && !st.isSymbolicLink() && isAllowedBundlePath(topFile)) {
        candidates.push({ relPath: topFile, absPath });
      }
    } catch { /* ignore */ }
  }
  for (const topDir of ALLOWED_TOP_DIRS) {
    if (existsSync(join(root, topDir))) {
      collectAllowedFiles(root, topDir, candidates);
    }
  }

  candidates.sort((a, b) => a.relPath.localeCompare(b.relPath));
  if (candidates.length === 0) throw new Error('未找到可打包的插件文件');
  if (candidates.length > MAX_BUNDLE_FILES) throw new Error(`更新包文件数超出上限 (${candidates.length})`);

  const files = [];
  let totalBytes = 0;
  for (const { relPath, absPath } of candidates) {
    const buf = readFileSync(absPath);
    if (buf.byteLength > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`文件体积超出上限: ${relPath}`);
    }
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_TOTAL_BUNDLE_BYTES) {
      throw new Error('更新包总体积超出上限');
    }
    files.push({
      path: relPath,
      sha256: sha256Hex(buf),
      size: buf.byteLength,
      contentBase64: buf.toString('base64')
    });
  }

  let pkgVersion = String(version || '').trim();
  if (!pkgVersion) {
    const pkgFile = files.find(f => f.path === 'plugin.json');
    if (pkgFile) {
      const parsed = JSON.parse(Buffer.from(pkgFile.contentBase64, 'base64').toString('utf8'));
      pkgVersion = String(parsed?.version || '').trim();
    }
  }

  return {
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    pluginId: PLUGIN_ID,
    version: pkgVersion,
    generatedAtMs: Date.now(),
    files,
    bundleSha256: computeManifestSha256(files)
  };
}

/**
 * 严格校验更新包的白名单路径、文件数、体积、逐文件 SHA-256 与总清单摘要
 */
export function validatePluginBundle(bundle, { currentVersion = '0.0.0', allowSameOrOlder = false } = {}) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) {
    return { ok: false, error: '更新包格式无效' };
  }
  if (bundle.schemaVersion !== BUNDLE_SCHEMA_VERSION) {
    return { ok: false, error: `不支持的更新包 schemaVersion: ${bundle.schemaVersion}` };
  }
  if (bundle.pluginId !== PLUGIN_ID) {
    return { ok: false, error: `插件 ID 不匹配: ${bundle.pluginId}` };
  }
  const version = typeof bundle.version === 'string' ? bundle.version.trim() : '';
  const cmp = compareSemver(version, currentVersion);
  if (cmp === null) {
    return { ok: false, error: `更新包版本号无效: ${version}` };
  }
  if (!allowSameOrOlder && cmp <= 0) {
    return { ok: false, error: `更新包版本 (v${version}) 不高于当前版本 (v${currentVersion})` };
  }
  if (!Array.isArray(bundle.files) || bundle.files.length === 0 || bundle.files.length > MAX_BUNDLE_FILES) {
    return { ok: false, error: '更新包文件列表为空或超出数量上限' };
  }
  if (typeof bundle.bundleSha256 !== 'string' || !HEX_SHA256_RE.test(bundle.bundleSha256)) {
    return { ok: false, error: '更新包清单摘要格式无效' };
  }

  const seen = new Set();
  const decodedFiles = [];
  let totalBytes = 0;

  for (const f of bundle.files) {
    if (!f || typeof f !== 'object' || Array.isArray(f)) {
      return { ok: false, error: '更新包包含无效文件项' };
    }
    if (!isAllowedBundlePath(f.path)) {
      return { ok: false, error: `更新包包含非白名单路径: ${String(f.path || '')}` };
    }
    if (seen.has(f.path)) {
      return { ok: false, error: `更新包存在重复路径: ${f.path}` };
    }
    if (typeof f.sha256 !== 'string' || !HEX_SHA256_RE.test(f.sha256)) {
      return { ok: false, error: `文件摘要无效: ${f.path}` };
    }
    if (typeof f.contentBase64 !== 'string') {
      return { ok: false, error: `文件内容缺失: ${f.path}` };
    }
    const buf = Buffer.from(f.contentBase64, 'base64');
    if (buf.byteLength > MAX_SINGLE_FILE_BYTES) {
      return { ok: false, error: `文件超出单文件大小上限: ${f.path}` };
    }
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_TOTAL_BUNDLE_BYTES) {
      return { ok: false, error: '更新包总大小超出上限' };
    }
    const actualSha = sha256Hex(buf);
    if (actualSha.toLowerCase() !== f.sha256.toLowerCase()) {
      return { ok: false, error: `文件 SHA-256 校验失败: ${f.path}` };
    }
    seen.add(f.path);
    decodedFiles.push({
      path: f.path,
      sha256: actualSha,
      buffer: buf,
      contentBase64: f.contentBase64
    });
  }

  const actualManifestSha = computeManifestSha256(decodedFiles);
  if (actualManifestSha.toLowerCase() !== bundle.bundleSha256.toLowerCase()) {
    return { ok: false, error: '更新包总清单 SHA-256 校验失败' };
  }

  for (const reqPath of REQUIRED_PATHS) {
    if (!seen.has(reqPath)) {
      return { ok: false, error: `更新包缺少关键文件: ${reqPath}` };
    }
  }

  const pkgEntry = decodedFiles.find(f => f.path === 'plugin.json');
  let parsedPkg;
  try {
    parsedPkg = JSON.parse(pkgEntry.buffer.toString('utf8'));
  } catch {
    return { ok: false, error: '更新包内 plugin.json 解析失败' };
  }
  if (parsedPkg?.name !== PLUGIN_ID || parsedPkg?.version !== version) {
    return { ok: false, error: '更新包 plugin.json 与清单版本不一致' };
  }

  return { ok: true, version, files: decodedFiles };
}

/**
 * 从局域网内已升级的伙伴节点拉取更新包（使用 familyToken 派生的 Bearer 令牌鉴权）
 */
export async function fetchBundleFromLanPeer({ host, port, familyToken, fetchImpl = fetch, timeoutMs = 10000 }) {
  const res = await fetchImpl(`http://${host}:${port}/lan/bundle`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${deriveLanHttpToken(familyToken)}`
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.ok || !data?.bundle) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data.bundle;
}

/**
 * 从 GitHub 官方仓库拉取白名单源码并组装成可校验更新包（无代理/无新版时清晰报错）
 */
export async function fetchBundleFromGitHub({ currentVersion, fetchImpl = fetch, timeoutMs = 12000 }) {
  const rawBase = `https://raw.githubusercontent.com/${GITHUB_OWNER}/${GITHUB_REPO}/${GITHUB_BRANCH}`;
  const pkgRes = await fetchImpl(`${rawBase}/plugin.json`, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!pkgRes.ok) {
    throw new Error(`无法读取 GitHub plugin.json (HTTP ${pkgRes.status})`);
  }
  const remotePkg = await pkgRes.json();
  const remoteVer = String(remotePkg?.version || '').trim();
  const cmp = compareSemver(remoteVer, currentVersion);
  if (cmp === null) throw new Error(`GitHub 仓库版本号无效: ${remoteVer}`);
  if (cmp <= 0) throw new Error(`GitHub 仓库当前版本 (v${remoteVer}) 不高于本机版本 (v${currentVersion})`);

  const treeRes = await fetchImpl(
    `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/git/trees/${GITHUB_BRANCH}?recursive=1`,
    {
      method: 'GET',
      headers: {
        'User-Agent': PLUGIN_ID,
        Accept: 'application/vnd.github+json'
      },
      signal: AbortSignal.timeout(timeoutMs)
    }
  );
  if (!treeRes.ok) {
    throw new Error(`无法获取 GitHub 文件清单 (HTTP ${treeRes.status})`);
  }
  const treeDoc = await treeRes.json();
  const tree = Array.isArray(treeDoc?.tree) ? treeDoc.tree : [];
  const targets = tree
    .filter(item => item && item.type === 'blob' && isAllowedBundlePath(item.path))
    .map(item => item.path)
    .sort();
  if (!targets.length || targets.length > MAX_BUNDLE_FILES) {
    throw new Error('GitHub 文件清单为空或超出上限');
  }

  const files = [];
  let totalBytes = 0;
  for (const relPath of targets) {
    const fRes = await fetchImpl(`${rawBase}/${relPath}`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!fRes.ok) {
      throw new Error(`下载失败: ${relPath} (HTTP ${fRes.status})`);
    }
    const buf = Buffer.from(await fRes.arrayBuffer());
    if (buf.byteLength > MAX_SINGLE_FILE_BYTES) {
      throw new Error(`文件体积超出上限: ${relPath}`);
    }
    totalBytes += buf.byteLength;
    if (totalBytes > MAX_TOTAL_BUNDLE_BYTES) {
      throw new Error('更新包总体积超出上限');
    }
    files.push({
      path: relPath,
      sha256: sha256Hex(buf),
      size: buf.byteLength,
      contentBase64: buf.toString('base64')
    });
  }

  return {
    schemaVersion: BUNDLE_SCHEMA_VERSION,
    pluginId: PLUGIN_ID,
    version: remoteVer,
    generatedAtMs: Date.now(),
    files,
    bundleSha256: computeManifestSha256(files)
  };
}

function atomicWriteJson(filePath, data) {
  mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    renameSync(tmpPath, filePath);
  } catch (err) {
    try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

export function readUpdateState(dataDir) {
  try {
    const p = join(dataDir, 'update-state.json');
    if (!existsSync(p)) return { status: 'idle' };
    return JSON.parse(readFileSync(p, 'utf8'));
  } catch {
    return { status: 'idle' };
  }
}

/**
 * 暂存校验通过的更新包并拉起脱离 Sidecar 的独立短命热更新进程。
 * 绝不覆写带 .git 的源码开发目录，也绝不触碰 plugin_data/ 下的用户配置与数据。
 */
export function stageAndSpawnHotUpdate({
  bundle,
  pluginDir,
  dataDir,
  currentVersion,
  sourceLabel = 'lan-peer',
  spawnImpl = spawn,
  allowGitRepoForTest = false
}) {
  const targetDir = resolve(pluginDir);
  if (basename(targetDir) !== PLUGIN_ID) {
    throw new Error(`目标安装目录名校验失败: ${basename(targetDir)}`);
  }
  if (!allowGitRepoForTest && existsSync(join(targetDir, '.git'))) {
    throw new Error('当前运行在 Git 源码开发目录中，请使用 git pull 后运行 install 脚本升级');
  }
  const check = validatePluginBundle(bundle, { currentVersion });
  if (!check.ok) {
    throw new Error(check.error);
  }

  const runId = randomUUID();
  const stagedBundle = join(tmpdir(), `fu-update-bundle-${runId}.json`);
  const stagedApplier = join(tmpdir(), `fu-apply-update-${runId}.mjs`);
  const statePath = join(dataDir, 'update-state.json');
  const applierSrc = new URL('../scripts/apply-update.mjs', import.meta.url);

  writeFileSync(stagedBundle, JSON.stringify(bundle), { encoding: 'utf8', mode: 0o600 });
  copyFileSync(applierSrc, stagedApplier);

  atomicWriteJson(statePath, {
    status: 'applying',
    fromVersion: currentVersion,
    targetVersion: check.version,
    source: sourceLabel,
    startedAtMs: Date.now()
  });

  const child = spawnImpl(
    process.execPath,
    [stagedApplier, stagedBundle, targetDir, statePath],
    {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    }
  );
  child.unref?.();

  return {
    ok: true,
    status: 'applying',
    targetVersion: check.version,
    source: sourceLabel
  };
}
