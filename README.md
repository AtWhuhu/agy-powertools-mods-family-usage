# Family Usage for Powertools (`agy-powertools-mods-family-usage`)

面向 **Agy Powertools** 的独立社区伴生插件（Companion Mod）与轻量汇总服务，用于将多设备/家庭组成员各自的请求次数、成功/错误/重试、累计 Token、缓存命中率与估算费用汇聚到同一个看板。

> Read-only companion plugin for Agy Powertools that aggregates anonymized hourly usage metrics (requests, tokens, cache hit rate, estimated cost) across family/team devices via **zero-server LAN P2P Gossip** or an optional **Node 22 / Cloudflare Workers** hub. Zero external npm dependencies.

## 特性一览

- **零外部依赖**：纯 Node.js ≥ 22 ESM（内置 `node:sqlite`、`node:http`、`node:dgram`、`node:crypto`）
- **完全只读，免装 Powertools 也可独立统计**：优先只读读取 Powertools 缓存；若成员**未安装 Powertools** 或尚无缓存，会自动只读兜底解析 Antigravity 原生会话库（`~/.gemini/antigravity/conversations/*.db` 与 CLI 会话目录，带增量缓存且绝不写入原库），并通过右侧边栏 `Family Usage` 独立使用。
- **隐私友好与匿名默认代号**：固定按 **小时 + 来源 + 模型** 聚合数值，不包含项目路径、对话 ID、报错详情、账号邮箱或任何凭据；新成员默认使用匿名代号（`匿名-xxxx`），绝不读取操作系统用户名或计算机名，排行榜中会在你自己的行旁标注 **`我` / `本机`**。
- **原生融入 Powertools 顶栏**：在 Powertools 管理页顶栏 `概览 / 请求 / 错误 / 额度 / 计费 / 设置` 旁边直接挂载 **「家庭组」** 标签页（也可独立打开右侧边栏），不改动 Powertools 本体或 `app.asar`；设 `PTMOD_FU_DISABLE_INLINE=1` 可关闭顶栏挂载。
- **共享额度池估算（5 小时 & 本周）**：多人共用同一份额度池时，自动汇总全组周期内消耗（近 18h 额外使用 **10 分钟细粒度桶** 提升 5 小时边界精度），反推各池 **100% 满额 ≈ 美元 / Token**、**预计剩余可用** 与 **续航节奏**，并匿名同步额度读数让未装 Powertools 的成员也能看到共享池水位。
- **一键安全热更新（局域网直传 + GitHub 兜底）**：自动比较局域网/中心服务已同步成员的 `pluginVersion`，组内有人升级后顶部弹出提醒横幅，**仅在用户明确点击「一键热更新」后**触发（绝不静默后台更新）：优先从局域网已升级节点经 Bearer 鉴权拉取白名单纯代码包（免翻墙），无可用局域网新版节点时自动回退 GitHub；逐文件校验 SHA-256 与总清单摘要后由独立进程 3~5 秒热重载，绝不触碰 `config.json` 与本地数据。
- **双模式架构（免服务器 P2P + 可选中心服务）**：
  - **局域网 P2P 模式（默认）**：同一 Wi-Fi / 局域网内填写相同的口令即可通过 **UDP 组播 + 子网广播** 自动发现，采用 **LWW Gossip 接力同步**——即使某台设备关机，其他在线节点也会保留并转交其用量。
  - **中心服务模式（Hub）**：内置 **Node 22 + SQLite（含 Docker）** 与 **Cloudflare Workers + D1** 两套等价后端，适合跨公网 / 异地设备汇总，并附带独立全宽 Web 仪表盘。
  - **双模混合（both）**：同时启用局域网 P2P 与中心服务，Hub 不可达时自动回退展示局域网汇总。

---

## 一、安装伴生插件

```bash
git clone https://github.com/AtWhuhu/agy-powertools-mods-family-usage.git
cd agy-powertools-mods-family-usage
```

### Windows (PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

### macOS / Linux

```bash
bash scripts/install.sh
```

安装脚本会以**真实文件复制**（不使用符号链接）的方式将插件并排安装到 `~/.gemini/config/plugins/agy-powertools-mods-family-usage/`，与 `agy-powertools/` 互不干扰。

---

## 二、模式一：局域网 P2P 自动发现（免服务器，装完即连）

1. 在每台设备上安装插件后，重启或刷新 Antigravity。
2. 插件默认已开启 **局域网 P2P 自动发现**，且默认家庭口令为 **`token`**——同一局域网下的设备**无需任何手动配置，打开 Powertools 顶栏「家庭组」即可自动发现并互相同步**！
3. 如需修改昵称、颜色或更换专属私密口令，点击右上角 **同步设置** 修改后保存即可。

> **Windows 防火墙与路由器隔离提示**：
> - 首次启用 P2P 时若弹出 Windows 防火墙提示，请勾选允许「专用网络」通信（`UDP 41234` / `TCP 18787`）。
> - 若路由器开启了「AP 隔离 / 访客 Wi-Fi 隔离」导致无法自动发现，可在 **同步设置 → 手动节点列表** 中填入对方界面上显示的本机地址（例如 `192.168.1.20:18787`），即可直接点对点同步。

---

## 三、模式二：中心汇总服务（可选，适合跨公网 / 异地使用）

### 方式 A：Node 22 自托管 / NAS

```bash
# Windows PowerShell
$env:FAMILY_TOKEN = "your-strong-random-secret"
$env:PORT = "8787"
node server/main.mjs
```

```bash
# macOS / Linux
FAMILY_TOKEN="your-strong-random-secret" PORT=8787 node server/main.mjs
```

或使用 Docker Compose（先编辑 `server/docker-compose.yml` 修改 `FAMILY_TOKEN`）：

```bash
docker compose -f server/docker-compose.yml up -d --build
```

启动后浏览器访问 `http://<server-ip>:8787`，输入 `FAMILY_TOKEN` 即可查看全员汇总仪表盘。

### 方式 B：Cloudflare Workers + D1（免费公网 HTTPS，无需自备服务器）

```bash
cd worker
npx wrangler d1 create family-usage-hub
# 复制 wrangler.toml.example 为 wrangler.toml 并填入返回的 database_id
npx wrangler d1 execute family-usage-hub --remote --file=./schema.sql
npx wrangler secret put FAMILY_TOKEN
npx wrangler deploy
```

部署完成后，在各设备 **Family Usage → 同步设置** 中将同步模式切换为 **中心汇总服务** 或 **双模**，填入生成的 `https://<name>.<subdomain>.workers.dev` 地址与 `FAMILY_TOKEN`，点击 **测试连接 → 保存配置 → 立即同步**。

---

## 四、命令行与对话 Skill 快捷查询

插件内置 `family-usage` Skill 与 `scripts/cli.mjs`：

```bash
# 查询本机用量（默认重置周期，支持 cycle | cycle-5h | today | 24h | yesterday | week | 7d | month | 30d | all）
node ~/.gemini/config/plugins/agy-powertools-mods-family-usage/scripts/cli.mjs local --range cycle

# 手动触发一次同步
node ~/.gemini/config/plugins/agy-powertools-mods-family-usage/scripts/cli.mjs sync

# 查询家庭组全员汇总
node ~/.gemini/config/plugins/agy-powertools-mods-family-usage/scripts/cli.mjs family --range cycle
```

也可直接对 Antigravity 说「看看家庭组本周的用量排行」或「查看我本周的 Powertools 用量与费用」。

---

## 五、安全与隐私透明度披露

遵循 [Agy Powertools Companion Plugin 规范](https://github.com/WhiteBr1ck/agy-powertools/blob/main/docs/COMPANION_PLUGINS.md)：

1. **只读读取的本地路径**：
   - Powertools 缓存（位于 `~/.gemini/antigravity/plugin_data/agy-powertools/`，优先读取）：
     - `usage-history-cache.sqlite`（缺失时回退只读 `usage-history-cache.json`）
     - `db-events-cache.sqlite`（与归档表合并去重，即时包含最新请求）
     - `pricing.json`、`pricing-overrides.json`（缺失时回退至内置基准费率）
     - `settings.json`（仅读取 `language` 字段）
     - `quota-snapshots.json`、`quota-samples.json`（仅提取匿名化的额度池剩余比例、重置时间与周期起点，彻底丢弃邮箱/昵称/头像/账号标识）
   - Antigravity 原生会话库（仅当未安装 Powertools 或缓存为空时自动兜底，以 `immutable=1` 或临时只读副本打开，绝不写入原库）：
     - `~/.gemini/antigravity/conversations/*.db`
     - `~/.gemini/antigravity-cli/conversations/*.db`（若存在）
2. **仅写入的私有路径**（位于 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-family-usage/`）：
   - `config.json`（成员配置、同步模式、口令与同步状态；POSIX 下权限 `0600`）
   - `lan-mesh.sqlite`（局域网 P2P Gossip 接力缓存的脱敏小时桶）
   - `native-usage-cache.json`（仅保存已脱敏的原生会话统计数值与文件时间戳缓存）
   - `update-state.json`（仅记录用户手动触发「一键热更新」时的状态与结果；更新执行期间会临时在系统临时目录暂存校验通过的白名单更新包与独立应用脚本，应用完成后立即清理）
3. **注册组件与界面挂载**：
   - **1 个 Sidecar**（`sidecars/family-usage/`）：管理面板仅监听 `127.0.0.1` 回环地址，所有 `/api/*` 接口均通过 `timingSafeEqual` 校验会话令牌。
   - **1 个 Skill**（`skills/family-usage/SKILL.md`）：配合 `scripts/cli.mjs` 提供查询与同步能力。
   - **Powertools 顶栏「家庭组」标签挂载**：只读本机 `DevToolsActivePort` 并通过严格校验的 `127.0.0.1` 回环 CDP 绑定（`Runtime.addBinding`）挂载纯 DOM 标签页与面板，零令牌暴露、不修改 React 内部子节点、不注入外部脚本。设置环境变量 `PTMOD_FU_DISABLE_INLINE=1` 可完全禁用。
   - 不注册 Hook，全部前端渲染使用安全 DOM API 与 `createElementNS`（无危险 HTML 注入或动态代码执行）。
4. **网络范围与鉴权**：
   - **默认零配置即连**：新装插件默认开启局域网 P2P 模式并使用默认口令 `token`；**在公共 Wi-Fi 或不信任网络中，强烈建议前往「同步设置」将默认口令修改为专属私密口令**（或清空口令 / 切换至 `hub` 模式关闭局域网监听）。
   - **局域网 P2P（`lan` / `both`）**：
     - UDP 发现：`239.255.77.77:41234`（组播 `TTL=1`，限本地子网）+ 子网广播，信标仅含昵称/颜色/端口/时间戳/组指纹及 **HMAC-SHA256 签名**，不广播明文口令。
     - TCP Gossip：`18787`（端口占用时自动回退随机端口），仅开放 `/lan/snapshot`、`/lan/gossip` 与 `/lan/bundle`，使用由口令派生的 **SHA-256 Bearer 令牌** 鉴权。其中 `/lan/bundle` 仅在用户明确点击「一键热更新」时由目标节点按需拉取，并严格校验白名单路径、逐文件 SHA-256 与总清单摘要。
   - **中心服务（`hub` / `both`）**：仅访问用户手动填写的 `Hub URL`（`/api/health`、`/api/sync`、`/api/summary`）。
   - **手动一键热更新（仅用户点击触发，绝不静默更新）**：无可用局域网新版节点时，仅在用户主动点击「一键热更新」后回退访问 `https://api.github.com` 与 `https://raw.githubusercontent.com` 拉取本仓库（`AtWhuhu/agy-powertools-mods-family-usage`）的白名单源码文件，逐文件及总清单 SHA-256 校验通过后才交由独立进程原子替换；不存在任何静默后台下载或自动执行远端脚本行为。
5. **绝不上报的字段**：
   - `projectName`、`projectPath`、`conversationId`、`error`、`retryErrors`、`accountEmail`、`deviceId`、Refresh Token 及任何系统钥匙串内容。

---

## 六、完整卸载

### Windows (PowerShell)

```powershell
# 仅卸载插件（保留本地配置）
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1

# 彻底卸载并清除本地配置与缓存
powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -PurgeData
```

### macOS / Linux

```bash
bash scripts/uninstall.sh --purge-data
```

## License

[MIT](./LICENSE)

---

## English Summary

**Family Usage for Powertools** (`agy-powertools-mods-family-usage`) is a zero-dependency Node.js 22+ companion plugin that aggregates anonymized hourly usage metrics (requests, tokens, cache hit rate, estimated cost, and shared 5h/weekly quota pool estimates) across family or small-team devices.

- **Install**: Run `powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1` (Windows) or `bash scripts/install.sh` (macOS/Linux) to copy the plugin side-by-side into `~/.gemini/config/plugins/agy-powertools-mods-family-usage/`. Never modifies `agy-powertools/` or `app.asar`.
- **Read-only Local Scope**: Reads Powertools caches under `~/.gemini/antigravity/plugin_data/agy-powertools/` read-only (stripping email/name/avatar/tier metadata). If Powertools is absent or empty, falls back read-only to `~/.gemini/antigravity/conversations/*.db` (and CLI DBs) using `immutable=1` / temporary read-only copies.
- **Private Write Scope**: Writes only to `~/.gemini/antigravity/plugin_data/agy-powertools-mods-family-usage/` (`config.json`, `lan-mesh.sqlite`, `native-usage-cache.json`, `update-state.json`).
- **UI & Components**: Registers 1 token-authenticated `127.0.0.1` Sidecar (listening on `ANTIGRAVITY_SIDECAR_WEB_PORT`) and 1 Skill (`skills/family-usage/SKILL.md`). Optionally mounts a pure-DOM tab into Powertools via loopback-only CDP (`PTMOD_FU_DISABLE_INLINE=1` disables it). Zero hooks, zero `innerHTML`/`eval`, zero keyring/OAuth/Refresh Token access.
- **Network Disclosure**:
  - LAN P2P (default, `UDP 41234` multicast `TTL=1` + broadcast HMAC-SHA256 beacons; `TCP 18787` Bearer-auth `/lan/snapshot`, `/lan/gossip`, `/lan/bundle`). Change the default `token` on untrusted or public Wi-Fi.
  - Optional Hub mode contacts only the user-configured `Hub URL`.
  - Explicit user-click one-click update (never silent) fetches allowlisted code paths from a newer LAN peer or falls back to `https://api.github.com` and `https://raw.githubusercontent.com` (`AtWhuhu/agy-powertools-mods-family-usage`) with strict per-file and manifest SHA-256 verification.
- **Uninstall**: Run `powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -PurgeData` (Windows) or `bash scripts/uninstall.sh --purge-data` (macOS/Linux).
