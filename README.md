# Family Usage for Powertools (`agy-powertools-mods-family-usage`)

面向 **Agy Powertools** 的独立社区伴生插件（Companion Mod）与轻量家庭组汇总服务，用于把家庭成员各自设备上的请求次数、成功/错误/重试、累计 Token、缓存命中率与估算费用汇总到一个共享看板。

- **零外部 npm 依赖**：纯 Node.js ≥ 22 ESM（使用内置 `node:sqlite`、`node:http`、`node:crypto`）
- **完全只读读取 Powertools**：绝不修改 `app.asar`、`agy-powertools/` 或 Powertools 的任何配置与数据库
- **隐私友好聚合**：上报粒度固定为 **小时 + 来源 + 模型**，仅含数值统计，绝不包含项目路径、对话 ID、报错详情、账号邮箱或任何凭据
- **双模式架构（免服务器 P2P + 可选中心服务）**：
  - **局域网 P2P 模式（默认推荐）**：同一 Wi-Fi / 局域网内只需填相同的家庭口令，自动通过 **UDP 组播 + 子网广播** 相互发现，并采用 **LWW Gossip 接力同步**，即使某台设备关机，其他在线节点也会保留并转交他的用量。
  - **中心服务模式**：提供 **Node 22 + SQLite（含 Docker）** 与 **Cloudflare Workers + D1** 两套等价后端，适合跨公网/异地家庭成员汇总。
  - **双模混合（both）**：同时开启局域网 P2P 与中心服务。

---

## 运行时范围与安全透明度披露（COMPANION_PLUGINS.md 规范）

1. **只读读取的本地路径**（位于 `~/.gemini/antigravity/plugin_data/agy-powertools/`）：
   - `usage-history-cache.sqlite`（若不存在则回退只读 `usage-history-cache.json`）
   - `db-events-cache.sqlite`（与归档表合并去重，确保最新请求即时可见）
   - `pricing.json`、`pricing-overrides.json`（缺失时自动回退至内置基准费率）
   - `settings.json`（仅读取 `language` 字段）
2. **仅写入的私有路径**（位于 `~/.gemini/antigravity/plugin_data/agy-powertools-mods-family-usage/`）：
   - `config.json`（保存成员昵称、ID、颜色、同步模式、Hub 地址、家庭口令与同步状态；POSIX 下文件权限 `0600`）
   - `lan-mesh.sqlite`（局域网 P2P Gossip 接力缓存的脱敏小时桶）
3. **注册的组件**：
   - **1 个 Sidecar**：`sidecars/family-usage/`，管理界面仅监听 `127.0.0.1` 回环地址，所有 `/api/*` 接口均采用 `timingSafeEqual` 令牌鉴权。
   - **1 个 Skill**：`skills/family-usage/SKILL.md`，配合 `scripts/cli.mjs` 支持通过对话指令查询本机用量、家庭排行或触发同步。
   - 不注册 Hook，不注入 CDP，不使用危险 HTML 注入或动态代码执行。
4. **网络范围**：
   - **未填写家庭口令前**，绝不开启任何局域网监听端口或发送任何网络包。
   - **局域网 P2P 模式（`lan` / `both`）**：
     - UDP 发现：`239.255.77.77:41234`（组播 `TTL=1` 严格限制在本地子网）+ 子网定向广播。信标仅含成员昵称/颜色/端口/时间戳/组指纹与 **HMAC-SHA256 签名**，绝不广播明文口令。
     - TCP Gossip：`18787`（冲突时自动回退随机端口），仅开放 `/lan/snapshot` 与 `/lan/gossip` 两个接口，使用由口令派生的 `SHA-256` Bearer 令牌（`timingSafeEqual` 校验）通信，不暴露管理界面、配置或明文口令。
   - **中心服务模式（`hub` / `both`）**：仅访问你在「同步设置」中手动填写的 `Hub URL`（`/api/health`、`/api/sync`、`/api/summary`）。
5. **从不上报的字段**：
   - 不读取也不上报 `projectName`、`projectPath`、`conversationId`、`error`、`retryErrors`、`accountEmail`、`deviceId`、Refresh Token 或任何系统钥匙串内容。

---

## 一、快速上手：局域网 P2P 自动发现（零服务器，推荐居家使用）

1. 按下方「安装伴生插件」步骤在每台家人电脑上安装插件并重启/刷新 Antigravity。
2. 在每台电脑右侧栏打开 **Family Usage → 同步设置**：
   - 同步模式保持默认 **局域网 P2P 自动发现（免服务器）**；
   - 设置各自的 **成员昵称**（如 `爸爸` / `妈妈` / `流万`）和颜色；
   - 填入**完全相同的家庭口令（Family Token）**，点击 **保存配置**。
3. 切回 **家庭总览**，几秒内即可看到在线的家人节点，自动双向汇总全部用量！

> **Windows 防火墙与路由器隔离提示**：
> - 首次开启 P2P 时，若 Windows 防火墙弹窗，请勾选允许「专用网络」通信（`UDP 41234` / `TCP 18787`）。
> - 如果家里路由器开启了「AP 隔离 / 访客 Wi-Fi 隔离」导致无法自动发现，可在「同步设置 → 手动节点列表」中填入家人面板上显示的本机地址（例如 `192.168.1.20:18787`），即可直接点对点同步。

---

## 二、可选：部署跨公网中心汇总服务（二选一）

### 方式 A：Node 22 自托管 / 局域网 / NAS

```bash
cd F:\agy-powertools-mods-family-usage
# Windows PowerShell
$env:FAMILY_TOKEN = "换成你的强随机家庭口令"
$env:PORT = "8787"
node server/main.mjs
```

或使用 Docker Compose：

```bash
# 先编辑 server/docker-compose.yml 修改 FAMILY_TOKEN
docker compose -f server/docker-compose.yml up -d --build
```

启动后浏览器访问 `http://<服务器IP>:8787`，输入 `FAMILY_TOKEN` 即可查看全员汇总仪表盘。

### 方式 B：Cloudflare Workers + D1（免费公网 HTTPS，无需自备服务器）

```bash
cd F:\agy-powertools-mods-family-usage\worker
npx wrangler d1 create family-usage-hub
# 复制 wrangler.toml.example 为 wrangler.toml 并填入返回的 database_id
npx wrangler d1 execute family-usage-hub --remote --file=./schema.sql
npx wrangler secret put FAMILY_TOKEN
npx wrangler deploy
```

部署完成后将生成的 `https://<name>.<subdomain>.workers.dev` 地址与 `FAMILY_TOKEN` 发给家庭成员即可。

---

## 二、安装伴生插件到本机

### Windows (PowerShell)

```powershell
powershell -ExecutionPolicy Bypass -File F:\agy-powertools-mods-family-usage\scripts\install.ps1
```

### macOS / Linux

```bash
bash scripts/install.sh
```

安装脚本会以**真实文件复制**（不使用符号链接）方式将插件并排安装到 `~/.gemini/config/plugins/agy-powertools-mods-family-usage/`，与 `agy-powertools/` 互不干扰。

---

## 三、成员配置与使用

1. 重启或刷新 Antigravity，在右侧栏打开 **Family Usage** 面板。
2. 切换到 **同步设置**，填写：
   - **成员昵称**（如 `爸爸` / `妈妈` / `流万`）与唯一 **成员 ID**（同一人多台电脑可用不同 ID，如 `liuwan-pc`、`liuwan-mac`）
   - **代表颜色**
   - **汇总服务地址（Hub URL）**
   - **家庭口令（FAMILY_TOKEN）**
3. 点击 **测试连接** 确认连通，再点击 **保存配置** 与右上角 **立即同步**。
4. 之后插件会按你设定的间隔（默认 5 分钟）在后台幂等上报过去 30 天的小时聚合桶，反复同步不会重复计数。

### CLI 快捷命令

```bash
node ~/.gemini/config/plugins/agy-powertools-mods-family-usage/scripts/cli.mjs local --range week
node ~/.gemini/config/plugins/agy-powertools-mods-family-usage/scripts/cli.mjs sync
node ~/.gemini/config/plugins/agy-powertools-mods-family-usage/scripts/cli.mjs family --range week
```

---

## 四、完整卸载

### Windows (PowerShell)

```powershell
# 仅卸载插件（保留本地配置）
powershell -ExecutionPolicy Bypass -File F:\agy-powertools-mods-family-usage\scripts\uninstall.ps1

# 彻底卸载并清除本地配置
powershell -ExecutionPolicy Bypass -File F:\agy-powertools-mods-family-usage\scripts\uninstall.ps1 -PurgeData
```

### macOS / Linux

```bash
bash scripts/uninstall.sh --purge-data
```
