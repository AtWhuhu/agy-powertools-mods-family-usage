import { homedir } from 'node:os';
import { join } from 'node:path';

export const PLUGIN_ID = 'agy-powertools-mods-family-usage';
export const POWERTOOLS_ID = 'agy-powertools';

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
    settingsJson: join(dir, 'settings.json')
  };
}
