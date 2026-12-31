import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const PLUGIN_ID = 'agy-powertools-mods-family-usage';
export const POWERTOOLS_ID = 'agy-powertools';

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
    pricingJson: join(dir, 'pricing.json'),
    pricingOverridesJson: join(dir, 'pricing-overrides.json'),
    settingsJson: join(dir, 'settings.json'),
    quotaSnapshotsJson: join(dir, 'quota-snapshots.json'),
    quotaSamplesJson: join(dir, 'quota-samples.json'),
    accountTimelineJson: join(dir, 'account-timeline.json')
  };
}
