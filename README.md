# Family Usage for Powertools (`agy-powertools-mods-family-usage`)

面向 **Agy Powertools** 的独立社区伴生插件（Companion Mod）与轻量汇总服务，用于将多设备/家庭组成员各自的请求次数、成功/错误/重试、累计 Token、缓存命中率与估算费用汇聚到同一个看板。

> Read-only companion plugin for Agy Powertools that aggregates anonymized hourly usage metrics (requests, tokens, cache hit rate, estimated cost) across family/team devices via **zero-server LAN P2P Gossip** or an optional **Node 22 / Cloudflare Workers** hub. Zero external npm dependencies.

## 特性一览

- **零外部依赖**：纯 Node.js ≥ 22 ESM（内置 `node:sqlite`、`node:http`、`node:dgram`、`node:crypto`）
- **完全只读，免装 Powertools 也可独立统计**：优先只读读取 Powertools 缓存；若成员**未安装 Powertools** 或尚无缓存，会自动只读兜底解析 Antigravity 原生会话库（`~/.gemini/antigravity/conversations/*.db` 与 CLI 会话目录，带增量缓存且绝不写入原库），并通过右侧边栏 `Family Usage` 独立使用。
- **隐私友好与匿名默认代号**：固定按 **小时 + 来源 + 模型** 聚合数值，不包含项目路径、对话 ID、报错详情、账号邮箱或任何凭据；新成员默认使用匿名代号（`匿名-xxxx`），绝不读取操作系统用户名或计算机名，排行榜中会在你自己的行旁标注 **`我` / `本机`**。
- **原生融入 Powertools 顶栏**：在 Powertools 管理页顶栏 `概览 / 请求 / 错误 / 额度 / 计费 / 设置` 旁边直接挂载 **「家庭组」** 标签页（也可独立打开右侧边栏），不改动 Powertools 本体或 `app.asar`；设 `PTMOD_FU_DISABLE_INLINE=1` 可关闭顶栏挂载。
- **共享额度池估算（5 小时 & 本周）**：多人共用同一份额度池时，自动汇总全组周期内消耗（近 18h 额外使用 **10 分钟细粒度桶** 提升 5 小时边界精度），反推各池 **100% 满额 ≈ 美元 / Token**、**预计剩余可用** 与 **续航节奏**，并匿名同步额度读数让未装 Powertools 的成员也能看到共享池水位。
- **一键安全热更新（默认固定 GitHub Release + 可选可信内网直传）**：自动比较局域网/中心服务已同步成员的 `pluginVersion`，组内有人升级后顶部弹出提醒横幅，**仅在用户明确点击「一键热更新」后**触发（绝不静默后台更新）。**默认**仅从官方 GitHub Release 固定发布版本拉取 `family-usage-bundle-v<ver>.json`，严格校验 `SHA256SUMS.txt`、GitHub API `digest` 与总清单摘要；**局域网节点直传更新包默认关闭**，仅当用户在可信内网显式开启开关且使用至少 6 位非默认强口令时才允许启用，绝不触碰 `config.json` 与本地数据。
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

## 二、模式一：局域网 P2P 自动发现（免服务器，需配置自定义口令）

1. 在每台设备上安装插件后，重启或刷新 Antigravity。
2. 为保护公共网络隐私，**新安装的插件默认不预置公开口令 `token`，也不会在 `0.0.0.0` 上监听任何局域网端口**。
3. 第一位成员打开 **家庭组 → 同步设置**，点击 **生成随机口令**（或填写至少 6 位的专属自定义口令），点击 **复制口令** 并保存配置；其他家庭组成员填入**完全相同的口令**保存即可自动发现并互相同步！
4. **选定家庭组共享账号**：若本机 Powertools 记录到了账号，**新安装**需在 **同步设置 → 家庭组共享账号** 中选定哪一个是家庭组账号后才会开始广播与同步（未安装 Powertools、无本地账号记录时自动放行原生兜底）；老版本升级不断连，若检测到多账号会在顶部温和提醒。一台设备对应一个家庭组账号；两台设备登录同一账号可正常使用（各自只上报本机请求，不会重复计算）。
5. 旧版本已配置过 `token` 的用户升级后可继续平滑查看现有数据，但界面会显示弱口令安全提醒，且在更换为自定义强口令前强制禁用局域网直传热更新。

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
     - `usage-history-cache.sqlite|json` 与 `db-events-cache.sqlite|json`（同时兼容旧版 SQLite 与新版 JSON 归档/实时缓存并合并去重）
     - `pricing.json`、`pricing-overrides.json`（缺失时回退至内置基准费率）
     - `settings.json`（仅读取 `language`、`includeCliUsage` 与外部 ACP 开关字段 `includeExternalAcp` / `includeT3Acp` / `includeOrcaAcp` / `includeKettuAcp` / `disabledAcpSourceIds`）
     - `~/.gemini/antigravity-cli/plugin_data/agy-powertools/` 下的 `usage-history-cache.sqlite|json` 与 `db-events-cache.sqlite|json`（仅在 Powertools「合并统计 Antigravity CLI 用量」开关开启时只读合并）
     - `external/<hash>/` 下的 `usage-history-cache.sqlite|json`、`db-events-cache.sqlite|json` 与 `discovered-acp-dirs.json`（仅在 Powertools 对应的外部 ACP 开关开启时按来源只读合并，并遵循 `disabledAcpSourceIds` 禁用列表）
     - `quota-snapshots.json`、`quota-samples.json`（仅提取匿名化的额度池剩余比例、重置时间与周期起点，彻底丢弃邮箱/昵称/头像/账号标识）
     - `account-timeline.json`（仅在用户主动配置 `trackedAccount` 时只读读取，用于在本机按切换时间线归属请求；记录自带 `accountEmail` 时优先采信，外部 ACP 来源若未检测到邮箱则不计入指定账号；完整邮箱仅存本机，绝不上传）
   - Antigravity / Orca 原生会话库（仅当未安装 Powertools、缓存为空，或在开启 Orca 统计时补充尚未刷新到 Powertools 缓存的实时 Orca 会话，以 `immutable=1` 或临时只读副本打开，绝不写入原库）：
     - `~/.gemini/antigravity/conversations/*.db`
     - `~/.gemini/antigravity-cli/conversations/*.db`（若存在）
     - Orca 会话目录（Windows `%APPDATA%\orca\agy-sessions\<32hex>\conversations\*.db`、macOS `~/Library/Application Support/orca/...`、Linux `~/.config/orca/...` 及旧版 `antigravity-chat/antigravity-acp`，支持 `ORCA_ANTIGRAVITY_DATA_DIR`）
2. **仅写入的私有路径**（位于 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-family-usage/`）：
   - `config.json`（成员配置、同步模式、口令、管理员本地私钥/信任公钥与同步状态；POSIX 下权限 `0600`；`adminPrivateKey` 绝不同步）
   - `lan-mesh.sqlite`（局域网 P2P Gossip 接力缓存的脱敏小时桶与可选的已验签限额策略 `quotaPolicy`）
   - `native-usage-cache.json`（仅保存已脱敏的原生会话统计数值与文件时间戳缓存）
   - `update-state.json`（仅记录用户手动触发「一键热更新」时的状态与结果；更新执行期间会临时在系统临时目录暂存校验通过的白名单更新包与独立应用脚本，应用完成后立即清理）
3. **注册组件与界面挂载**：
   - **1 个 Sidecar**（`sidecars/family-usage/`）：管理面板仅监听 `127.0.0.1` 回环地址，所有 `/api/*` 接口均通过 `timingSafeEqual` 校验会话令牌。
   - **1 个 Skill**（`skills/family-usage/SKILL.md`）：配合 `scripts/cli.mjs` 提供查询与同步能力。
   - **Powertools 顶栏「家庭组」标签挂载**：只读本机 `DevToolsActivePort` 并通过严格校验的 `127.0.0.1` 回环 CDP 绑定（`Runtime.addBinding`）挂载纯 DOM 标签页与面板，零令牌暴露、不修改 React 内部子节点、不注入外部脚本。设置环境变量 `PTMOD_FU_DISABLE_INLINE=1` 可完全禁用。
   - 不注册 Hook，全部前端渲染使用安全 DOM API 与 `createElementNS`（无危险 HTML 注入或动态代码执行）。
4. **网络范围、监听端口与成员共享数据**：
   - **新装默认不监听**：新安装插件 `familyToken` 默认为空，不会绑定任何局域网端口，也不会发送任何广播/网络请求；直到用户主动填写自定义口令（且在本机 Powertools 存在账号记录时先选定「家庭组共享账号」）并保存配置后才会启动局域网监听。老版本升级不断连（若本机检测到多个账号，仅在顶部提醒选择）；一台设备对应一个家庭组账号，多台设备登录同一账号时各自只上报本机请求，不会重复计算。旧版已保存弱口令 `token` 的用户会收到明确安全提醒，且在更换为至少 6 位自定义强口令前强制禁用局域网直传更新。
   - **局域网监听端口（`lan` / `both`，配置口令后监听 `0.0.0.0`）**：
     - UDP 发现：绑定 **`0.0.0.0:41234`**，组播 `239.255.77.77:41234`（`TTL=1`，限本地子网）+ 子网广播；信标仅含成员代号/颜色/端口/时间戳/组指纹及 **HMAC-SHA256 签名**，不广播明文口令。
     - TCP Gossip：绑定 **`0.0.0.0:18787`**（端口占用时自动回退随机端口），开放 `/lan/snapshot` 与 `/lan/gossip`（使用由口令派生的 **SHA-256 Bearer 令牌** 鉴权）；`/lan/bundle` **默认返回 `403` 关闭**，仅在用户显式开启「允许局域网直传热更新」且使用至少 6 位非默认自定义口令时才对外提供。
   - **成员之间共享的具体字段**：
     - 成员资料：`memberId`、`memberName`（默认匿名代号 `匿名-xxxx`）、`memberColor`、`pluginVersion`、`updatedAtMs`；以及**默认关闭**的可选字段 `accountLabel`（仅在用户手动勾选「向家庭组展示筛选账号」时共享脱敏短标签，如 `ab***@example.com` 或 `全部账号`）
     - 小时与 10 分钟聚合用量桶：`bucketStartMs`、`source`、`model`、`requests`、`success`、`errors`、`retryErrors`、`inputTokens`、`cacheReadTokens`、`outputTokens`、`cost`
     - 匿名化额度池水位：`poolKey`、`window`、`remainingFraction`、`resetTimeMs`、`cycleStartMs`、`sampledAtMs`（彻底剥离邮箱、昵称、头像与订阅等级）
     - 可选限额提醒策略（`quotaPolicy`，默认不存在；仅当组内管理员手动生成 Ed25519 密钥并签发后共享）：`version`、`updatedAtMs`、`adminPublicKey`、`signature`、`rules`（全局默认周上限 %、预警比例、各成员单独周上限 %；仅做看板内温和提示，绝不拦截请求，管理员私钥 `adminPrivateKey` 仅存本机绝不上传）。仅管理员本人可在设置页经二次确认签发撤销并同步解除全组绑定（若管理员重装系统丢失私钥，各设备也可执行 `node ~/.gemini/config/plugins/agy-powertools-mods-family-usage/scripts/cli.mjs reset-quota-admin --confirm` 做本机恢复）
   - **中心服务（`hub` / `both`）**：仅访问用户手动填写的 `Hub URL`（`/api/health`、`/api/sync`、`/api/summary`）。
   - **手动一键热更新（仅用户点击触发，绝不静默更新）**：
     - **默认来源**：固定从官方 GitHub Release（`https://api.github.com/repos/AtWhuhu/agy-powertools-mods-family-usage/releases/latest` -> `https://github.com/AtWhuhu/agy-powertools-mods-family-usage/releases/download/v<ver>/`）下载 `family-usage-bundle-v<ver>.json` 与 `SHA256SUMS.txt`（不读取流动的 `main` 分支），强制校验 `SHA256SUMS.txt`、GitHub API `digest`（如有）、逐文件 SHA-256 与总清单摘要；拒绝草稿、预发布与降级版本。
     - **可选局域网直传（默认关闭）**：仅当用户在「同步设置」中手动开启「允许局域网直传热更新」、确认安全风险提示且组内口令一致（≥ 6 位且非 `token`）时，才尝试从同口令局域网节点拉取更新包；局域网直传仅能验证口令鉴权与传输完整性，无法验证官方签名，请仅在完全可信的家庭/办公内网开启。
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
- **Read-only Local Scope**: Reads Powertools caches under `~/.gemini/antigravity/plugin_data/agy-powertools/` (`usage-history-cache.sqlite|json`, `db-events-cache.sqlite|json`) read-only (stripping email/name/avatar/tier metadata), reads `~/.gemini/antigravity-cli/plugin_data/agy-powertools/` (`*.sqlite|json`) read-only when `includeCliUsage` is enabled, and reads `external/<hash>/` (`usage-history-cache.sqlite|json`, `db-events-cache.sqlite|json`) read-only per enabled external ACP toggle (`includeExternalAcp` / `includeT3Acp` / `includeOrcaAcp` / `includeKettuAcp`, honoring `disabledAcpSourceIds`). Also reads `account-timeline.json` read-only solely when the user configures local `trackedAccount` filtering (recorded `accountEmail` takes precedence; unattributed external ACP records stay excluded from account-filtered views, and raw emails stay strictly local and are never uploaded). When Powertools is absent/empty, or when Orca is enabled to supplement un-flushed Orca sessions, reads `~/.gemini/antigravity/conversations/*.db`, CLI DBs, and Orca `agy-sessions/*/conversations/*.db` strictly read-only using `immutable=1` / temporary read-only copies.
- **Private Write Scope**: Writes only to `~/.gemini/antigravity/plugin_data/agy-powertools-mods-family-usage/` (`config.json`, `lan-mesh.sqlite`, `native-usage-cache.json`, `update-state.json`).
- **UI & Components**: Registers 1 token-authenticated `127.0.0.1` Sidecar (listening on `ANTIGRAVITY_SIDECAR_WEB_PORT`) and 1 Skill (`skills/family-usage/SKILL.md`). Optionally mounts a pure-DOM tab into Powertools via loopback-only CDP (`PTMOD_FU_DISABLE_INLINE=1` disables it). Zero hooks, zero `innerHTML`/`eval`, zero keyring/OAuth/Refresh Token access.
- **Network & Shared Data Disclosure**:
  - **Fresh installs ship with an empty `familyToken` and bind NO LAN ports** until the user sets a custom token (recommended >= 6 chars; one-click random token generator built in) and, when local Powertools accounts are present, explicitly selects which account belongs to the family group. Legacy upgrades stay connected (with a gentle banner when multiple local accounts are detected); one device maps to one family group account, and multiple devices on the same account only report their own local requests.
  - Once configured in `lan` / `both` mode, listens on **`0.0.0.0:41234`** (UDP multicast `239.255.77.77` `TTL=1` + broadcast HMAC-SHA256 beacons) and **`0.0.0.0:18787`** (TCP fallback random port, Bearer-auth `/lan/snapshot` and `/lan/gossip`).
  - **Shared fields between members**: anonymous member profile (`memberId`, `memberName`, `memberColor`, `pluginVersion`, `updatedAtMs`, plus opt-in `accountLabel` which is **OFF by default** and only shares a strictly validated masked label such as `ab***@example.com` when explicitly enabled by the user), hourly/10-minute aggregated usage buckets (`bucketStartMs`, `source`, `model`, request/success/error/retry counts, input/cacheRead/output tokens, estimated cost), anonymized quota pool snapshots (`poolKey`, `window`, `remainingFraction`, `resetTimeMs`, `cycleStartMs`, `sampledAtMs`), and optional Ed25519-signed `quotaPolicy` (absent until an admin generates a keypair and publishes soft visual-warning weekly share limits; only the admin can revoke/reset and unbind peers via signed tombstone, with `cli.mjs reset-quota-admin --confirm` strictly as a lost-key recovery fallback; `adminPrivateKey` stays strictly local and never leaves the device, and warnings never block or intercept requests). Never shares paths, conversation IDs, error text, raw emails, or credentials.
  - Optional Hub mode contacts only the user-configured `Hub URL`.
  - **Explicit user-click updates (never silent)**: Defaults strictly to fixed GitHub Releases (`api.github.com/.../releases/latest` -> `family-usage-bundle-v<ver>.json` + `SHA256SUMS.txt` + API `digest` verification, never reading floating `main`). Optional LAN `/lan/bundle` direct transfer is **OFF by default** (`403`), requires explicit opt-in with an inline risk warning and a matching non-default custom token (>= 6 chars), and should only be enabled on trusted private networks.
- **Uninstall**: Run `powershell -ExecutionPolicy Bypass -File .\scripts\uninstall.ps1 -PurgeData` (Windows) or `bash scripts/uninstall.sh --purge-data` (macOS/Linux).
