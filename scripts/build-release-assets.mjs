import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUNDLE_ASSET_PREFIX,
  SHA256SUMS_ASSET_NAME,
  buildLocalPluginBundle,
  sha256Hex,
  validatePluginBundle
} from '../lib/hot-updater.mjs';

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url));

function parseOutDir(argv) {
  const idx = argv.indexOf('--out');
  if (idx >= 0 && argv[idx + 1]) {
    return resolve(argv[idx + 1]);
  }
  return join(REPO_ROOT, 'dist-release');
}

const outDir = parseOutDir(process.argv.slice(2));
const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'plugin.json'), 'utf8'));
const version = String(pkg.version || '').trim();
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(`Invalid plugin.json version: ${version}`);
}

const bundle = buildLocalPluginBundle({ pluginDir: REPO_ROOT, version });
const check = validatePluginBundle(bundle, { currentVersion: version, allowSameOrOlder: true });
if (!check.ok) {
  throw new Error(`Bundle self-validation failed: ${check.error}`);
}

mkdirSync(outDir, { recursive: true });
const bundleFile = `${BUNDLE_ASSET_PREFIX}${version}.json`;
const bundlePath = join(outDir, bundleFile);
const bundleBuf = Buffer.from(JSON.stringify(bundle), 'utf8');
writeFileSync(bundlePath, bundleBuf);

const assetSha256 = sha256Hex(bundleBuf);
const sumsFile = SHA256SUMS_ASSET_NAME;
const sumsPath = join(outDir, sumsFile);
writeFileSync(sumsPath, `${assetSha256}  ${bundleFile}\n`, 'utf8');

console.log(JSON.stringify({
  ok: true,
  version,
  outDir,
  bundleFile,
  bundlePath,
  bundleBytes: bundleBuf.byteLength,
  bundleSha256: assetSha256,
  sumsFile,
  sumsPath,
  fileCount: bundle.files.length
}, null, 2));
