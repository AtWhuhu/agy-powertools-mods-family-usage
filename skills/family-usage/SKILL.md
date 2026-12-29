---
name: family-usage
description: 查询本机 Agy Powertools 用量统计、拉取家庭组全员用量排行与费用汇总，或手动触发一次脱敏小时桶同步。
---

# Family Usage for Powertools

当用户询问本机 Powertools 请求次数/Token/费用、家庭组成员用量排行，或希望立即同步用量到家庭汇总服务时，使用本插件内置的 CLI 脚本（只读读取 Powertools 缓存，零修改本体文件）：

脚本路径（相对本插件根目录）：`scripts/cli.mjs`

```bash
# 查看本机用量（支持 today | 24h | yesterday | week | 7d | month | 30d | all）
node "<plugin-dir>/scripts/cli.mjs" local --range week

# 查看家庭组全员汇总（需已在 Sidecar「同步设置」中配置 Hub URL 与家庭口令）
node "<plugin-dir>/scripts/cli.mjs" family --range week

# 立即触发一次脱敏小时桶同步
node "<plugin-dir>/scripts/cli.mjs" sync
```

说明：
- 默认在 Windows 上 `<plugin-dir>` 为 `%USERPROFILE%\.gemini\config\plugins\agy-powertools-mods-family-usage`。
- 支持 **局域网 P2P 自动发现（免服务器）** 与 **中心汇总服务（Cloudflare / Node）** 及双模混合。
- 也可在 `local` / `family` 子命令后追加 `--source app|cli|all` 筛选来源。
- 输出为结构化 JSON，请整理为清晰的中文表格展示请求次数（成功/错误/重试）、累计 Token（含缓存命中率）、估算费用与成员占比。
- 若返回未配置 `familyToken`（或 `hub` 模式下未配置 `hubUrl`），提醒用户打开右侧栏 **Family Usage → 同步设置** 填写即可。
