// 独立零依赖热更新执行器（运行在 tmpdir 中，脱离 Sidecar 进程安全替换插件文件并触发热重载）
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PLUGIN_ID = 'agy-powertools-mods-family-usage';
const ALLOWED_REL_PATH_RE = /^(?:plugin\.json|package\.json|README\.md|LICENSE|(?:assets|lib|scripts|sidecars|skills)\/[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*)$/;
const REQUIRED_PATHS = ['plugin.json', 'sidecars/family-usage/sidecar.json', 'sidecars/family-usage/main.mjs'];
const HEX_SHA256_RE = /^[0-9a-f]{64}$/i;
const SIDECAR_REL = 'sidecars/family-usage/sidecar.json';
const MAX_BUNDLE_FILES = 100;
const MAX_SINGLE_FILE_BYTES = 512 * 1024;
const MAX_TOTAL_BUNDLE_BYTES = 2 * 1024 * 1024;

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function isAllowedPath(relPath) {
  if (typeof relPath !== 'string' || !relPath || relPath.includes('\\')) return false;
  if (relPath.includes('..') || relPath.startsWith('/')) return false;
  return ALLOWED_REL_PATH_RE.test(relPath);
}

function writeAtomic(destPath, buf) {
  const parent = dirname(destPath);
  mkdirSync(parent, { recursive: true });
  // 临时文件与目标文件放在同一目录，避免 Windows 跨盘符 EXDEV
  const tmpPath = join(parent, `.${basename(destPath)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
  try {
    writeFileSync(tmpPath, buf);
    renameSync(tmpPath, destPath);
  } catch (err) {
    try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    throw err;
  }
}

function writeState(statePath, payload) {
  if (!statePath) return;
  try {
    writeAtomic(statePath, Buffer.from(JSON.stringify(payload, null, 2) + '\n', 'utf8'));
  } catch { /* ignore */ }
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, Math.max(0, ms)));
}

function parseArgs(argv) {
  const positional = [];
  let delayMs = 350;
  let reloadWaitMs = 1500;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--delay-ms' && argv[i + 1] !== undefined) {
      delayMs = Number(argv[++i]) || 0;
    } else if (argv[i] === '--reload-wait-ms' && argv[i + 1] !== undefined) {
      reloadWaitMs = Number(argv[++i]) || 0;
    } else {
      positional.push(argv[i]);
    }
  }
  return {
    bundlePath: positional[0] || '',
    targetPluginDir: positional[1] || '',
    statePath: positional[2] || '',
    delayMs,
    reloadWaitMs
  };
}

function verifyBundle(bundle) {
  if (!bundle || typeof bundle !== 'object' || bundle.schemaVersion !== 1 || bundle.pluginId !== PLUGIN_ID) {
    throw new Error('Invalid bundle header');
  }
  if (!Array.isArray(bundle.files) || bundle.files.length === 0 || bundle.files.length > MAX_BUNDLE_FILES) {
    throw new Error('Invalid bundle file list');
  }
  if (typeof bundle.bundleSha256 !== 'string' || !HEX_SHA256_RE.test(bundle.bundleSha256)) {
    throw new Error('Invalid bundle manifest hash');
  }
  const seen = new Set();
  const decoded = [];
  let total = 0;
  for (const f of bundle.files) {
    if (!f || !isAllowedPath(f.path) || seen.has(f.path) || !HEX_SHA256_RE.test(String(f.sha256 || ''))) {
      throw new Error(`Invalid bundle entry: ${String(f?.path || '')}`);
    }
    const buf = Buffer.from(String(f.contentBase64 || ''), 'base64');
    if (buf.byteLength > MAX_SINGLE_FILE_BYTES) throw new Error(`File too large: ${f.path}`);
    total += buf.byteLength;
    if (total > MAX_TOTAL_BUNDLE_BYTES) throw new Error('Bundle total size exceeded');
    const actual = sha256Hex(buf);
    if (actual.toLowerCase() !== f.sha256.toLowerCase()) {
      throw new Error(`Checksum mismatch: ${f.path}`);
    }
    seen.add(f.path);
    decoded.push({ path: f.path, sha256: actual, buffer: buf });
  }
  const sorted = [...decoded].sort((a, b) => a.path.localeCompare(b.path));
  const manifestSha = sha256Hex(Buffer.from(sorted.map(f => `${f.path}:${f.sha256}\n`).join(''), 'utf8'));
  if (manifestSha.toLowerCase() !== bundle.bundleSha256.toLowerCase()) {
    throw new Error('Bundle manifest checksum mismatch');
  }
  for (const reqPath of REQUIRED_PATHS) {
    if (!seen.has(reqPath)) throw new Error(`Missing required file: ${reqPath}`);
  }
  return decoded;
}

async function main() {
  const { bundlePath, targetPluginDir, statePath, delayMs, reloadWaitMs } = parseArgs(process.argv.slice(2));
  if (!bundlePath || !targetPluginDir) {
    throw new Error('Usage: apply-update.mjs <bundleJson> <targetPluginDir> [stateJson]');
  }
  const targetDir = resolve(targetPluginDir);
  if (basename(targetDir) !== PLUGIN_ID) {
    throw new Error(`Refusing to modify unexpected directory: ${basename(targetDir)}`);
  }

  const bundle = JSON.parse(readFileSync(bundlePath, 'utf8'));
  const files = verifyBundle(bundle);
  const sidecarEntry = files.find(f => f.path === SIDECAR_REL);
  const otherFiles = files.filter(f => f.path !== SIDECAR_REL);
  const sidecarAbs = join(targetDir, SIDECAR_REL);

  let sidecarBackup = null;
  if (existsSync(sidecarAbs)) {
    sidecarBackup = readFileSync(sidecarAbs);
  }

  await sleep(delayMs);

  let removedSidecar = false;
  try {
    // 先移除 sidecar.json 并等待 1.5s，让 Antigravity sidecar_manager 干净停止旧进程
    if (existsSync(sidecarAbs)) {
      rmSync(sidecarAbs, { force: true });
      removedSidecar = true;
      await sleep(reloadWaitMs);
    }

    for (const f of otherFiles) {
      writeAtomic(join(targetDir, f.path), f.buffer);
    }
    // 最后写入新版 sidecar.json，触发 Antigravity 自动拉起新版 Sidecar
    writeAtomic(sidecarAbs, sidecarEntry.buffer);

    writeState(statePath, {
      status: 'done',
      targetVersion: bundle.version,
      completedAtMs: Date.now()
    });
  } catch (err) {
    if (removedSidecar && sidecarBackup && !existsSync(sidecarAbs)) {
      try { writeAtomic(sidecarAbs, sidecarBackup); } catch { /* ignore */ }
    }
    writeState(statePath, {
      status: 'error',
      error: err?.message || 'apply-failed',
      atMs: Date.now()
    });
    throw err;
  } finally {
    const tmpRoot = resolve(tmpdir());
    const safeBundle = resolve(bundlePath);
    if (safeBundle.startsWith(tmpRoot)) {
      try { rmSync(safeBundle, { force: true }); } catch { /* ignore */ }
    }
    const selfPath = resolve(fileURLToPath(import.meta.url));
    if (selfPath.startsWith(tmpRoot)) {
      try { rmSync(selfPath, { force: true }); } catch { /* ignore */ }
    }
  }
}

main().catch(err => {
  console.error('[apply-update] error:', err?.message || err);
  process.exit(1);
});
