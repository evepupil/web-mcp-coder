# 守护进程控制面与 CLI

> 模块定位：承载仅绑定回环地址的内部控制端口（REST API + WebSocket 实时事件中心 + 本地主控 MCP）、守护进程统一装配启动入口以及 `wmc` 命令行工具（含后台自拉起与本地主控 MCP Stdio 桥接）  
> 对应代码：`packages/daemon/src/server/internal-server.ts`、`packages/daemon/src/server/ws-hub.ts`、`packages/daemon/src/server/routes/`、`packages/daemon/src/skill/`、`packages/daemon/src/local-mcp/`、`packages/daemon/src/runtime/`、`packages/daemon/src/bin.ts`、`packages/cli/`  
> 所属 M 里程碑：[M2](../roadmap.md#里程碑总览)  
> 对应架构分层：[架构设计 · 第 3 层 协议接入与隧道层](../架构设计.md#23-第-3-层协议接入与隧道层protocol--tunnel-layer) · [架构设计 · 第 5 层 交互表现层](../架构设计.md#25-第-5-层交互表现层presentation-layerdesktop--cli)  
> 当前状态：已完成  
> 最近更新时间：2026-12-08

---

## 1. 职责与边界

本模块打通守护进程（`@wmc/daemon`）对本机控制端的全部能力入口，并提供与之完全对等的命令行客户端（`@wmc/cli`，命令名 `wmc`），使开发者与本机主 Agent（Antigravity、Claude Code、Cursor 等）无需打开桌面界面即可完成守护进程启停、项目与四档权限配置、公网隧道控制、实时耗时日志跟踪、子代理调度与本地主控 MCP 接入。

### 负责范围
1. **内部控制端口 HTTP 容器（`packages/daemon/src/server/internal-server.ts` 与 `routes/`）**：
   - 默认仅绑定 `127.0.0.1:17880`，与公网编程端口（`127.0.0.1:17881`）物理隔离，严禁接入 Cloudflare Tunnel。
   - 统一校验回环来源 CORS 与 `daemon.token`（支持 `X-Wmc-Token` 或 `Authorization: Bearer` 常量时间比对），仅对免鉴权探活端点 `GET /api/health` 放行。
   - 按领域拆分 9 组 REST 路由：健康探活、调用概览、项目管理、隧道托管、公网鉴权凭证与轮换、调用日志查询清理、插件控制与动作派发、子代理会话管理、系统设置与优雅停机。
   - 支持挂载可选静态前端产物目录与开发态回环引导配置（`/ui-config.json`）。
2. **WebSocket 实时事件中心（`packages/daemon/src/server/ws-hub.ts`）**：
   - 在内部控制端口的 `/ws` 路径处理 HTTP Upgrade 握手，强制校验本地 Origin 与 `daemon.token`（支持 `?token=`、`X-Wmc-Token` 或 `Bearer`）。
   - 订阅进程内 `DaemonEventBus`，实时向桌面端与 `wmc logs -f` 广播 `activity_log`、`tunnel_status`、`projects_updated`、`sessions_updated`、`plugin_updated` 事件，并周期下发心跳帧与连接活性检测。
3. **本地主控 MCP 服务（`packages/daemon/src/local-mcp/`）**：
   - 在内部控制端口暴露 `/local-mcp`（Streamable HTTP），挂载内置项目发现工具 `wmc_list_enabled_projects` 与所有已启用插件声明的 `local` 目标 MCP 工具，全链路接入 `ToolAuditor` 耗时审计。
4. **守护进程总装配与独立入口（`packages/daemon/src/runtime/` 与 `bin.ts`）**：
   - 负责数据目录初始化、配置与 SQLite 加载、异常遗留会话兜底修复、旧日志裁剪、内置插件注册、双端口独立监听、`daemon.json` 原子写入以及 `SIGINT` / `SIGTERM` / HTTP 停机的幂等优雅清理。
5. **`wmc` CLI 与本地主控 MCP Stdio 桥接（`packages/cli/`）**：
   - **后台自拉起客户端（`client/daemon-launcher.ts`）**：读取 `daemon.json` 与 `daemon.token` 并对 `GET /api/health` 探活；未运行时自动定位 `@wmc/daemon` 的 `dist/bin.js`，以脱离终端方式静默启动并轮询等待就绪。
   - **强类型 REST 客户端（`client/api-client.ts`）**：封装全套内部控制接口，自动附带 `X-Wmc-Token` 并还原结构化 `WmcError`。
   - **领域子命令集（`commands/`）**：覆盖 `daemon`、`project`、`tunnel`、`auth`、`logs`（含 `-f` WebSocket 实时流）、`plugin`、`subagent`、`mcp-local`，全部业务命令支持 `--json` 输出。
   - **Stdio 桥接器（`mcp-bridge/stdio-bridge.ts`）**：`wmc mcp-local` 从 `stdin` 逐行读取 JSON-RPC 转发到 `POST /local-mcp`，同时兼容 `application/json`、`text/event-stream` 流式事件与 `202` 通知响应，将结果按行写回 `stdout`。

### 明确边界（不负责的内容）
- 不承担公网 OAuth 2.1 授权页、远端编程 10 工具实现或 `cloudflared` 日志解析细节（由 `M1` [项目沙箱与权限鉴权.md](./项目沙箱与权限鉴权.md) 与 [远端编程MCP与公网隧道.md](./远端编程MCP与公网隧道.md) 负责）。
- 不承担受控浏览器自动化与网页子代理会话池内部实现（由 `M3` 插件层负责，CLI 仅通过 `/api/plugins/webmcp-subagent/actions/*` 分发）。
- 不承担桌面工作台视觉界面与 Tauri 原生系统托盘外壳（由 `M4` 负责）。

---

## 2. 结构与数据流

### 2.1 控制面与 CLI 交互数据流

```mermaid
flowchart LR
    User["开发者终端"]
    HostAgent["本机主 Agent<br/>(Antigravity / Claude Code / Cursor)"]

    subgraph CliPkg["packages/cli (wmc)"]
        Commands["commands/<br/>daemon / project / tunnel / auth / logs / plugin / subagent"]
        StdioBridge["mcp-bridge/stdio-bridge.ts<br/>wmc mcp-local"]
        Launcher["client/daemon-launcher.ts<br/>探活 + 脱离终端自拉起"]
        ApiClient["client/api-client.ts<br/>DaemonApiClient (X-Wmc-Token)"]
    end

    subgraph InternalPort["packages/daemon 内部控制端口 (127.0.0.1:17880)"]
        TokenGuard["本地 Token 鉴权中间件"]
        RestRoutes["REST 路由 (/api/*)<br/>health / overview / projects / tunnel / auth / logs / plugins / sessions / settings"]
        WsHub["ws-hub.ts (/ws)<br/>WebSocket 实时广播"]
        LocalMcp["local-mcp (/local-mcp)<br/>Streamable HTTP MCP"]
    end

    Runtime["runtime/daemon-app.ts<br/>双端口装配 + 优雅停机"]
    Services["核心服务与存储<br/>ProjectService / TunnelManager / PluginHost / ActivityLogStore / EventBus"]

    User --> Commands
    HostAgent <-->|"JSON-RPC (stdin / stdout)"| StdioBridge
    Commands --> Launcher
    StdioBridge --> Launcher
    Launcher -.->|"未运行时 detached 拉起"| Runtime
    Commands --> ApiClient
    ApiClient <-->|"HTTP JSON + X-Wmc-Token"| TokenGuard
    Commands <-->|"WebSocket /ws?token=..."| WsHub
    StdioBridge <-->|"POST /local-mcp (JSON / SSE)"| TokenGuard
    TokenGuard --> RestRoutes
    TokenGuard --> LocalMcp
    RestRoutes --> Services
    LocalMcp --> Services
    Services -->|"DaemonEventBus"| WsHub
```

### 2.2 文件目录拆分

```text
packages/daemon/src/
├── bin.ts                           # 守护进程独立 CLI 入口（信号处理与进程日志输出）
├── runtime/
│   ├── daemon-app.ts                # startDaemon() 双端口装配、插件加载与幂等停机
│   ├── http-lifecycle.ts            # Hono/Node HTTP 监听封装与远端插件工具绑定
│   └── index.ts
├── local-mcp/
│   ├── server-factory.ts            # 本地主控 MCP Server 装配（项目发现 + 插件 local 工具）
│   └── index.ts
└── server/
    ├── internal-server.ts           # 内部控制端口 Hono 容器（CORS、Token 中间件、路由与静态页挂载）
    ├── ws-hub.ts                    # DaemonWsHub WebSocket 握手鉴权、事件广播与心跳保活
    └── routes/
        ├── health.ts                # GET /api/health
        ├── overview.ts              # GET /api/overview
        ├── projects.ts              # /api/projects CRUD
        ├── tunnel.ts                # /api/tunnel 配置与启停
        ├── auth.ts                  # /api/auth 查看、修改与轮换
        ├── logs.ts                  # /api/logs 筛选查询、单条详情与清空
        ├── plugins.ts               # /api/plugins 列表、配置、面板与动作分发
        ├── sessions.ts              # /api/sessions 会话列表与删除
        ├── settings.ts              # /api/settings 与 POST /api/daemon/shutdown
        ├── static-ui.ts             # 可选静态前端目录托管与路径穿越防护
        ├── helpers.ts               # Origin/Host 校验、Zod 解析与统一错误响应
        └── index.ts

packages/cli/
├── package.json                     # @wmc/cli 包定义与 wmc 可执行入口
├── tsconfig.json                    # 严格模式编译配置
└── src/
    ├── bin.ts                       # #!/usr/bin/env node 入口与结构化错误退出处理
    ├── index.ts                     # 包公开 API 导出
    ├── client/
    │   ├── types.ts                 # 控制面 REST 请求/响应强类型定义
    │   ├── http-helpers.ts          # 响应解包、查询串构造与 WmcError 错误映射
    │   ├── daemon-launcher.ts       # 路径解析、/api/health 探活、detached 自拉起与轮询就绪
    │   ├── api-client.ts            # DaemonApiClient 全套强类型控制面 REST 方法
    │   └── index.ts
    ├── formatters/
    │   ├── output.ts                # 终端等宽表格（支持中英文对齐）、日志行、耗时与 --json 输出
    │   └── subagent.ts              # 子代理状态、会话表与任务执行结果格式化器
    ├── mcp-bridge/
    │   └── stdio-bridge.ts          # Stdio <-> Streamable HTTP (/local-mcp) 双向桥接器
    └── commands/
        ├── context.ts               # 全局 --json 解析、显式布尔选项读取与正整数校验
        ├── daemon.ts                # wmc daemon status | start | stop
        ├── project.ts               # wmc project list | add | remove | enable | disable | perm
        ├── tunnel.ts                # wmc tunnel status | start | stop | config
        ├── auth.ts                  # wmc auth show | rotate
        ├── logs.ts                  # wmc logs [-f] [--project/--tool/--status/--limit/--clear]
        ├── plugin.ts                # wmc plugin list | enable | disable
        ├── subagent.ts              # wmc subagent status | login | run | sessions | close
        ├── mcp-local.ts             # wmc mcp-local
        └── index.ts                 # Commander 程序装配与递归挂载 --json
```

### 2.3 内部控制面端点清单

| 路径 | 方法 / 协议 | 鉴权 | 用途说明 |
| :--- | :---: | :---: | :--- |
| `/api/health` | `GET` | 免鉴权 | 返回 `{ ok, pid, internalPort, publicPort, startedAt, version }`，供 CLI / 桌面端探活 |
| `/api/overview` | `GET` | `X-Wmc-Token` | 按时间范围与可选项目返回调用概览 KPI、P95、分时桶与排行 |
| `/api/projects` | `GET` / `POST` | `X-Wmc-Token` | 列出或新增受管项目 |
| `/api/projects/:alias` | `PATCH` / `DELETE` | `X-Wmc-Token` | 更新项目路径/启用态/四档权限，或移除项目配置 |
| `/api/tunnel` | `GET` / `PATCH` | `X-Wmc-Token` | 查询或修改隧道配置（`mode`、`protocol`、`namedToken`、`publicHostname`、`autoStart`） |
| `/api/tunnel/start`、`/api/tunnel/stop` | `POST` | `X-Wmc-Token` | 启动或停止 Cloudflare Tunnel 子进程 |
| `/api/auth`、`/api/auth/rotate` | `GET` / `PATCH` / `POST` | `X-Wmc-Token` | 查询/修改公网鉴权配置，或一键轮换全部密钥并吊销旧 OAuth 令牌 |
| `/api/logs`、`/api/logs/:id` | `GET` / `DELETE` | `X-Wmc-Token` | 多条件分页检索调用耗时日志、查看单条详情或一键清空 |
| `/api/plugins`、`/api/plugins/:id` | `GET` / `PATCH` | `X-Wmc-Token` | 列出已注册插件、启停插件或修改插件配置 |
| `/api/plugins/:id/panel` | `GET` | `X-Wmc-Token` | 获取插件声明式桌面面板快照 |
| `/api/plugins/:id/actions/:actionId` | `POST` | `X-Wmc-Token` | 调用指定插件动作（如 `webmcp-subagent` 的 `provider_status`、`login`、`run`、`list_sessions`、`close_session`） |
| `/api/sessions`、`/api/sessions/:sessionId` | `GET` / `DELETE` | `X-Wmc-Token` | 查询或删除子代理会话记录 |
| `/api/settings` | `GET` / `PATCH` | `X-Wmc-Token` | 查询或修改端口与日志保留策略 |
| `/api/skill`、`/api/skill/raw`、`/api/skill/references/:name`、`/api/skill/install` | `GET` / `POST` | 回环无密钥 | 查询主 Skill 与已挂载插件子 Skill 安装状态、下载原始文件及一键原子安装到本机目录 |
| `/api/daemon/shutdown` | `POST` | `X-Wmc-Token` | 异步触发守护进程优雅停机 |
| `/ws` | `WebSocket` | `token` / Header | 实时推送 `activity_log`、`tunnel_status`、`projects_updated` 等事件 |
| `/local-mcp` | `ALL` (Streamable HTTP) | `X-Wmc-Token` | 仅限本机访问的本地主控 MCP 入口，供本机主 Agent 调度子代理 |

### 2.4 `wmc` CLI 命令清单

| 命令组 | 子命令与常用参数 | 说明 |
| :--- | :--- | :--- |
| `daemon` | `status` / `start` / `stop` | 查看运行状态、脱离终端启动后台或发送停机指令并等待退出 |
| `project` | `list` / `add <alias> <path> [--desc] [--read/--no-read ...]` / `remove <alias>` / `enable <alias>` / `disable <alias>` / `perm <alias> [--read/--no-read ...]` | 完整管理受管项目与四档权限，相对路径自动转为绝对路径 |
| `tunnel` | `status` / `start [--mode quick\|named]` / `stop` / `config [--mode] [--protocol] [--token] [--hostname] [--auto-start/--no-auto-start]` | 托管 Cloudflare Tunnel 与查看一键复制接入地址 |
| `auth` | `show` / `rotate` | 查看公网接入凭证或轮换全部密钥并吊销旧 OAuth 令牌 |
| `logs` | `[-f\|--follow] [--project] [--tool] [--status] [--source] [--search] [--limit] [--clear]` | 查询历史耗时日志；`-f` 先输出最近匹配记录再接入 `/ws` 实时流 |
| `plugin` | `list` / `enable <id>` / `disable <id>` | 列出插件与启停开关 |
| `subagent` | `status [--verify]` / `login [--provider]` / `run --project --prompt [...]` / `attach <conversation> --project <alias> [...]` / `inspect <target> [...]` / `poll <sessionId> [--live] [--wait]` / `sessions [...]` / `close <sessionId>` | 经 `/api/plugins/webmcp-subagent/actions/*` 控制与接管网页子代理会话 |
| `mcp-local` | `wmc mcp-local` | 启动 Stdio ↔ Streamable HTTP 桥接器接入本地主控 MCP |

---

## 3. 关键决策

1. **CLI 保持轻量零重依赖启动，按需脱离终端自拉起守护进程**
   - `packages/cli` 启动路径只加载 `@wmc/shared`、`commander` 与 `ws`，不直接导入 `@wmc/daemon` 的 SQLite / Hono / MCP 运行时，既缩短每次命令启动耗时，也避免 `wmc mcp-local` 模式下产生非预期的控制台告警输出。
   - 自拉起时通过 `import.meta.resolve('@wmc/daemon')` 定位 `dist/bin.js`，使用 `detached: true`、`stdio: 'ignore'`、`windowsHide: true` 与 `child.unref()` 在后台常驻运行，并以 150ms 间隔轮询 `/api/health`（上限 6 秒）直到双端口与 `daemon.json` 就绪。
2. **显式布尔选项检测，杜绝 `--no-*` 默认值误覆盖未传字段**
   - Commander 对 `--no-<flag>` 会自动注入默认 `true`。CLI 统一通过 `command.getOptionValueSource(key) === 'cli'` 判断用户是否显式传入开关，确保 `wmc project perm foo --exec` 只修改 `exec` 一项，不会误改其余权限位或覆盖新建项目的安全默认策略。
3. **全局 `--json` 兼容根级与任意子命令位置**
   - `createCliProgram()` 在根命令挂载 `--json` 的同时递归挂到各业务子命令（跳过 `mcp-local`），`isJsonOutput()` 沿父级链路检查，保证 `wmc --json project list` 与 `wmc project list --json` 效果一致；在 `wmc logs -f --json` 模式下按行输出 NDJSON，便于管道脚本处理。
4. **Stdio 桥接器严格保障 `stdout` 纯净与并发请求不阻塞**
   - `runLocalMcpStdioBridge()` 仅向 `stdout` 写入单行合法 JSON-RPC 帧，所有诊断信息走 `stderr`。
   - 同时支持 `application/json`、`text/event-stream` 流式逐事件转发以及 HTTP `202`/`204` 通知静默放行；传输失败或非 2xx 错误对带 `id` 的请求回写标准 JSON-RPC error 帧，防止主 Agent 客户端永久挂起。
   - 多个请求通过 `inFlight` 集合并发转发并在 `stdin` 关闭时等待全部完成，既允许长耗时子代理任务与探活请求并发执行，也确保管道单次调用不会提前退出丢帧。
5. **内部控制面纵深防线：回环绑定 + Origin 校验 + 常量时间 Token 鉴权**
   - 内部控制端口与 WebSocket 中心强制校验回环 `Origin` 与 `timingSafeEqualString` 常量时间比对 `daemon.token`，在端口物理隔离之外进一步阻断恶意网页跨站探测。

---

## 4. 当前实现

- **守护进程控制面与运行装配（`packages/daemon`）**：
  - 已完成 `server/internal-server.ts`、`server/ws-hub.ts` 与 `server/routes/*` 全部 9 组 REST 路由及静态前端托管。
  - 已完成 `local-mcp/server-factory.ts`（本地主控 MCP 装配器，支持 `wmc_list_enabled_projects` 与插件 `local` 工具动态注册及 `ToolAuditor` 耗时审计）。
  - 已完成 `runtime/daemon-app.ts`、`runtime/http-lifecycle.ts` 与 `bin.ts` 后台进程入口。
- **`wmc` CLI（`packages/cli`）**：
  - 已完成 `package.json`、`tsconfig.json`、`client/daemon-launcher.ts`、`client/api-client.ts`、`formatters/output.ts`、`mcp-bridge/stdio-bridge.ts`、`commands/*`（8 组子命令 + 全局 `--json`）及 `index.ts` / `bin.ts`。
  - `wmc subagent` 已与内置插件 `webmcp-subagent` 的实际动作 ID（`provider_status`、`login`、`run`、`list_sessions`、`close_session`）精确对齐。

---

## 5. 验证方式

按技术设计第 4.2 节与第 4.3 节约定，HTTP 路由绑定与 CLI 参数透传胶水不单独新增展示性单测，重点通过本机低并发全量门禁与真实端到端联调验证：

1. **全仓低并发质量门禁（本机执行）**：
   ```bash
   pnpm gate
   ```
   依次校验 `pnpm build`（含 `@wmc/daemon` 与 `@wmc/cli` TypeScript 严格模式编译）、`biome check .` 静态规范及 `vitest run --maxWorkers=2` 核心单测。
2. **端到端功能联调清单**：
   - 使用独立临时目录 `WMC_HOME` 运行 `wmc daemon status`（未运行）→ `wmc project list`（触发后台自动拉起）→ `wmc project add / perm / enable / disable / remove` → `wmc auth show / rotate` → `wmc tunnel status / config` → `wmc daemon stop`。
   - 开启 `wmc logs -f` 并触发工具调用，验证终端实时毫秒级打印日志且 `Ctrl+C` 干净退出。
   - 通过管道向 `wmc mcp-local` 发送标准 JSON-RPC `initialize` 与 `tools/list`，验证 `stdout` 返回干净的单行 JSON-RPC 响应。

---

## 6. 待扩展项

- **插件 CLI 子命令动态发现挂载**：当前已通过 `GET /api/plugins` 返回 `cliCommands` 元数据，后续可在 `wmc` 启动或子命令未命中内置命令时按需向守护进程拉取第三方插件声明的动态 CLI 子命令，无需修改 `@wmc/cli` 源码即可扩展新插件命令。
- **`wmc overview` 概览速查命令**：内部控制面已提供 `GET /api/overview`，后续可按需补充终端汇总视图展示当日调用量、成功率与 P95 耗时。
- **Shell 自动补全脚本导出**：后续可补充 `wmc completion bash|zsh|powershell`，提升终端高频操作体验。

---

## 7. 改动历史

- `2026-12-07`：完成 `M2` 守护进程内部控制面（REST API、WebSocket 实时事件中心、本地主控 MCP、双端口装配入口）与 `@wmc/cli` 全套命令、后台自拉起客户端、Stdio 桥接器及本模块设计归档文档。
- `2026-12-08`：守护进程入口 `packages/daemon/src/bin.ts` 支持自动探测同仓 `packages/web-ui/dist`；根目录 `package.json` 新增 `pnpm start` 与 `pnpm wmc` 一键启动脚本。
- `2026-12-08`：按用户决策移除内部回环管理端口（`127.0.0.1:17880`）的 `daemon.token` 鉴权与 `/ui-config.json` 引导机制，保留本机回环绑定与 localhost/Tauri 来源 CORS 隔离；公网编程端口（`17881`）鉴权不受影响。
- `2026-12-08`：修正停机释放顺序（先关停 WebSocket 与双端口 HTTP 并断开活跃 Keep-Alive 连接，再销毁插件宿主），防止停机窗口内出现「插件未注册」僵尸响应；同时使 `startDaemon()` 在未显式传入 `plugins` 时默认自动注册内置 `webmcp-subagent` 插件。
- `2026-12-08`：在 `listenHonoServer` 中将 Node HTTP `requestTimeout` 设为 `0`，避免长耗时网页子代理任务（默认 10 分钟上限）在 5 分钟时被 Node 默认请求超时提前中断。
- `2026-12-08`：`wmc subagent run` 新增 `--mode <chat|task>`、`--model`、`--async` / `--sync` 参数，新增 `wmc subagent poll <sessionId> [--wait] [--interval <ms>]` 命令与格式化器，支持异步派发并轮询追踪云端沙箱任务进度与结果。
- `2026-12-08`：`/api/tunnel` 与 `wmc tunnel config` 新增 `protocol`（`http2` / `quic` / `auto`，默认 `http2`）传输协议字段支持，`wmc tunnel status` 同步展示当前传输协议。
- `2026-12-08`：`wmc subagent` 新增 `attach`（接管已有网页对话并登记到本地会话列表）与 `inspect`（只读抓网页实时进度与历史问答）子命令及格式化展示，`wmc subagent poll` 新增 `--live` 实时拉取网页进度选项。
- `2026-12-09`：`wmc subagent run` 与 `wmc subagent attach` 新增 `--pure`（及 `run --no-pure`）纯净模式开关，格式化器同步展示纯净模式标识。
- `2026-12-08`：新增 `packages/daemon/src/skill/` 与 `/api/skill`、`/api/skill/raw`、`/api/skill/install` 内部控制面路由，支持工作台检测本机主 AI 技能目录状态并原子安装 `SKILL.md`。
