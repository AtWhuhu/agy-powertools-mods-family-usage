import { existsSync, lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const PLUGIN_ID = 'agy-powertools-mods-family-usage';
export const POWERTOOLS_ID = 'agy-powertools';
const ORCA_SESSION_DIR_RE = /^[a-f0-9]{32}$/i;

function normalizePathKey(p, platform = process.platform) {
  const clean = typeof p === 'string' ? p : '';
  return platform === 'win32' ? clean.toLowerCase() : clean;
}

function canonicalRealPath(targetPath, platform = process.platform) {
  try {
    const resolvedReal = typeof realpathSync.native === 'function'
      ? realpathSync.native(targetPath)
      : realpathSync(targetPath);
    return normalizePathKey(resolvedReal, platform);
  } catch {
    return normalizePathKey(resolve(targetPath), platform);
  }
}

function isRealDirectory(dirPath) {
  try {
    return statSync(dirPath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 获取 Antigravity 桌面客户端 userData 目录（仅用于只读定位 DevToolsActivePort）
 * @param {object} [options]
 * @returns {string}
 */
export function getAntigravityUserDataDir({
  platform = process.platform,
  env = process.env,
  home = homedir()
} = {}) {
  if (env.ANTIGRAVITY_USER_DATA_DIR) return env.ANTIGRAVITY_USER_DATA_DIR;
  if (platform === 'win32') {
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Antigravity');
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Antigravity');
  }
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Antigravity');
}

/**
 * 获取 Antigravity 本地 DevToolsActivePort 文件路径（仅只读访问）
 * @param {object} [options]
 * @returns {string}
 */
export function getDevToolsPortFile({
  platform = process.platform,
  env = process.env,
  home = homedir()
} = {}) {
  return env.ANTIGRAVITY_CDP_PORT_FILE
    || env.AGY_BROWSER_ACTIVE_PORT_FILE
    || join(getAntigravityUserDataDir({ platform, env, home }), 'DevToolsActivePort');
}

/**
 * 获取 Antigravity 桌面端与 CLI 数据目录（仅用于无 Powertools 时的只读兜底统计）
 * @param {object} [options]
 * @returns {{ appDir: string, cliDir: string }}
 */
export function getAntigravityDataDirs({
  home = homedir(),
  env = process.env,
  antigravityDataDir,
  antigravityCliDataDir
} = {}) {
  const appDir = antigravityDataDir || join(home, '.gemini', 'antigravity');
  const cliDir = antigravityCliDataDir !== undefined
    ? antigravityCliDataDir
    : (env.ANTIGRAVITY_CLI_DATA_DIR || join(home, '.gemini', 'antigravity-cli'));
  return { appDir, cliDir };
}

/**
 * 获取 Agy Powertools 的数据目录路径（仅只读访问）
 * @param {object} [options]
 * @param {string} [options.home]
 * @returns {string}
 */
export function getPowertoolsDataDir({ home = homedir() } = {}) {
  return join(home, '.gemini', 'antigravity', 'plugin_data', POWERTOOLS_ID);
}

/**
 * 获取 Powertools 对应的 CLI 缓存目录路径（仅只读访问）
 * 仅当显式指定 antigravityCliDataDir / ANTIGRAVITY_CLI_DATA_DIR，或 powertoolsDataDir 位于 antigravity 目录下时返回
 * @param {object} [options]
 * @param {string} [options.powertoolsDataDir]
 * @param {string} [options.home]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.antigravityCliDataDir]
 * @returns {string}
 */
export function getPowertoolsCliDataDir({
  powertoolsDataDir,
  home = homedir(),
  env = process.env,
  antigravityCliDataDir
} = {}) {
  if (typeof antigravityCliDataDir === 'string') {
    const trimmed = antigravityCliDataDir.trim();
    return trimmed ? join(trimmed, 'plugin_data', POWERTOOLS_ID) : '';
  }
  if (typeof env?.ANTIGRAVITY_CLI_DATA_DIR === 'string' && env.ANTIGRAVITY_CLI_DATA_DIR.trim()) {
    return join(env.ANTIGRAVITY_CLI_DATA_DIR.trim(), 'plugin_data', POWERTOOLS_ID);
  }
  const ptDir = powertoolsDataDir || getPowertoolsDataDir({ home });
  const appDir = dirname(dirname(ptDir));
  if (basename(appDir).toLowerCase() === 'antigravity') {
    return join(dirname(appDir), 'antigravity-cli', 'plugin_data', POWERTOOLS_ID);
  }
  return '';
}

/**
 * 获取 Orca 应用数据根目录（仅用于只读发现 Orca 调用 Antigravity 产生的会话目录）
 * 当 home 不是当前系统真实主目录（例如单元测试临时目录）时，不读取宿主 env.APPDATA / XDG_CONFIG_HOME，避免跨环境泄漏。
 * @param {object} [options]
 * @returns {string}
 */
export function getOrcaBaseDir({
  platform = process.platform,
  env = process.env,
  home = homedir()
} = {}) {
  const sameAsRealHome = normalizePathKey(resolve(home), platform) === normalizePathKey(resolve(homedir()), platform);
  if (platform === 'win32') {
    return join((sameAsRealHome && env?.APPDATA) || join(home, 'AppData', 'Roaming'), 'orca');
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'orca');
  }
  return join((sameAsRealHome && env?.XDG_CONFIG_HOME) || join(home, '.config'), 'orca');
}

/**
 * 展开 Orca agy-sessions 父目录下的有效 <32hex> 子会话目录（跳过符号链接，且要求包含 conversations 子目录）
 * @param {string} sessionsRoot
 * @param {string} [platform]
 * @returns {Array<string>}
 */
export function expandOrcaSessionDirs(sessionsRoot, platform = process.platform) {
  if (typeof sessionsRoot !== 'string' || !sessionsRoot.trim()) return [];
  const root = resolve(sessionsRoot.trim());
  if (basename(root).toLowerCase() !== 'agy-sessions') return [];
  try {
    const rootSt = lstatSync(root);
    if (!rootSt.isDirectory() || rootSt.isSymbolicLink()) return [];
    const entries = readdirSync(root, { withFileTypes: true });
    const out = [];
    const seenCanon = new Set();
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || !ORCA_SESSION_DIR_RE.test(entry.name)) continue;
      const childDir = join(root, entry.name);
      try {
        const childSt = lstatSync(childDir);
        if (!childSt.isDirectory() || childSt.isSymbolicLink()) continue;
        if (!isRealDirectory(join(childDir, 'conversations'))) continue;
      } catch {
        continue;
      }
      const canon = canonicalRealPath(childDir, platform);
      if (seenCanon.has(canon)) continue;
      seenCanon.add(canon);
      out.push(childDir);
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * 发现本机 Orca 调用 Antigravity 产生的只读会话数据目录（兼容新版 agy-sessions/<32hex> 与旧版 antigravity-acp）
 * @param {object} [options]
 * @param {string} [options.home]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {string} [options.platform]
 * @param {string | false | null} [options.orcaDataDir]
 * @returns {Array<string>}
 */
export function discoverOrcaDataDirs({
  home = homedir(),
  env = process.env,
  platform = process.platform,
  orcaDataDir
} = {}) {
  if (orcaDataDir === false || orcaDataDir === null) return [];

  const candidates = [];
  if (typeof orcaDataDir === 'string' && orcaDataDir.trim()) {
    candidates.push(resolve(orcaDataDir.trim()));
  } else if (typeof env?.ORCA_ANTIGRAVITY_DATA_DIR === 'string' && env.ORCA_ANTIGRAVITY_DATA_DIR.trim()) {
    candidates.push(resolve(env.ORCA_ANTIGRAVITY_DATA_DIR.trim()));
  } else {
    const orcaBase = getOrcaBaseDir({ home, env, platform });
    candidates.push(resolve(join(orcaBase, 'antigravity-chat', 'antigravity-acp')));
    const sessionsRoot = resolve(join(orcaBase, 'agy-sessions'));
    if (existsSync(sessionsRoot)) {
      candidates.push(...expandOrcaSessionDirs(sessionsRoot, platform));
    }
  }

  const discovered = [];
  const seenCanon = new Set();
  for (const dirPath of candidates) {
    if (!isRealDirectory(dirPath)) continue;
    if (!isRealDirectory(join(dirPath, 'conversations'))) continue;
    const canon = canonicalRealPath(dirPath, platform);
    if (seenCanon.has(canon)) continue;
    seenCanon.add(canon);
    discovered.push(dirPath);
  }
  return discovered;
}

/**
 * 获取本伴生插件的私有持久化数据目录路径
 * @param {object} [options]
 * @param {string} [options.home]
 * @param {string} [options.pluginId]
 * @returns {string}
 */
export function getPluginDataDir({ home = homedir(), pluginId = PLUGIN_ID } = {}) {
  return join(home, '.gemini', 'antigravity', 'plugin_data', pluginId);
}

/**
 * 返回 Powertools 中本插件只读涉及的文件路径集合
 * @param {object} [options]
 * @param {string} [options.home]
 * @param {string} [options.powertoolsDataDir]
 */
export function getPowertoolsFiles({ home = homedir(), powertoolsDataDir } = {}) {
  const dir = powertoolsDataDir || getPowertoolsDataDir({ home });
  return {
    dataDir: dir,
    usageArchiveSqlite: join(dir, 'usage-history-cache.sqlite'),
    usageArchiveJson: join(dir, 'usage-history-cache.json'),
    dbEventsSqlite: join(dir, 'db-events-cache.sqlite'),
    dbEventsJson: join(dir, 'db-events-cache.json'),
    externalDir: join(dir, 'external'),
    discoveredAcpDirsJson: join(dir, 'discovered-acp-dirs.json'),
    pricingJson: join(dir, 'pricing.json'),
    pricingOverridesJson: join(dir, 'pricing-overrides.json'),
    settingsJson: join(dir, 'settings.json'),
    quotaSnapshotsJson: join(dir, 'quota-snapshots.json'),
    quotaSamplesJson: join(dir, 'quota-samples.json'),
    accountTimelineJson: join(dir, 'account-timeline.json')
  };
}
