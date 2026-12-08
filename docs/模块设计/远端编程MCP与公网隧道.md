# 远端编程 MCP 与公网隧道

> 模块定位：承载远端编程 MCP 工具装配与 Streamable HTTP 接入、物理隔离的远端编程公开端口（`PublicServer`）以及 Cloudflare Tunnel（`cloudflared`）子进程托管器  
> 对应代码：`packages/daemon/src/coding-mcp/`、`packages/daemon/src/tunnel/`、`packages/daemon/src/server/public-server.ts`  
> 所属 M 里程碑：[M1](../roadmap.md#里程碑总览)  
> 对应架构分层：[架构设计 · 第 3 层 协议接入与隧道层](../架构设计.md#23-第-3-层协议接入与隧道层protocol--tunnel-layer)  
> 当前状态：已完成  
> 最近更新时间：2026-12-08

---

## 1. 职责与边界

本模块位于守护进程（`@wmc/daemon`）的第 3 层「协议接入与隧道层」，把第 2 层的项目沙箱、四档权限守卫与公网鉴权能力安全地封装为标准远程 MCP 服务，并经由 `cloudflared` 暴露为可供 Gemini 网页版等远程 MCP 客户端直连的公网 HTTPS 地址。

### 负责范围
1. **Cloudflare Tunnel 子进程托管（`packages/daemon/src/tunnel/`）**：
   - `binary-locator.ts`：按「`~/.web-mcp-coder/bin` → 系统 `PATH` → 各系统常见安装目录」顺序探测 `cloudflared` 可执行文件并读取其版本号。
   - `output-parser.ts`：纯函数解析 `cloudflared` 标准输出与错误流，负责提取临时域名（Quick Tunnel 的 `https://<subdomain>.trycloudflare.com`）、检测边缘节点连接注册成功信号、识别致命错误（无效 Token、未授权、隧道启动失败等）以及规范化固定域名（Named Tunnel）的 `https://` 基准地址。
   - `process-spawner.ts`：定义可注入的 `TunnelProcessHandle` / `TunnelProcessSpawner` 抽象，默认封装 `node:child_process.spawn` 与 `node:readline` 按行流式读取，并隐藏 Windows 子进程控制台窗口。
   - `endpoints.ts` & `tunnel-manager.ts`：实现 `TunnelManager` 生命周期状态机（`stopped` / `starting` / `running` / `reconnecting` / `error`），支持 Quick Tunnel 与 Named Tunnel 双模式启动、防重复启动、异常退出指数退避重连（最多 5 次：`2s -> 4s -> 8s -> 16s -> 30s`）、优雅停止、通过 `DaemonEventBus` 广播 `tunnel_status` 事件，以及生成一键复制的接入地址集合。
2. **物理隔离的远端编程公开端口（`packages/daemon/src/server/public-server.ts`）**：
   - 构建独立 Hono HTTP 应用（默认绑定 `127.0.0.1:17881`，且全进程只有该端口接入 `cloudflared` 隧道）。
   - 仅暴露三类公开端点：零敏感信息健康检查（`GET /health`）、自托管 OAuth 2.1 发现与授权路由（`/` 下挂载 `createOAuthRouter`）以及受鉴权保护的远端编程 MCP 端点（`ALL /mcp` 与 `ALL /mcp/:secret`）。
   - 鉴权未通过时统一返回 HTTP `401` 并附带符合 RFC 9728 规范的 `WWW-Authenticate: Bearer resource_metadata="<issuer>/.well-known/oauth-protected-resource"` 响应头，引导官方远程 MCP 客户端自动发起 OAuth 2.1 发现流程。
3. **远端编程 MCP 协议与 10 工具集（`packages/daemon/src/coding-mcp/`）**：
   - 暴露 10 个按项目隔离的编程工具（`list_projects`、`list_directory`、`read_file`、`search_files`、`git_status_diff`、`write_file`、`edit_file`、`move_path`、`delete_path`、`run_command`），按 `read/`、`write/`、`path/`、`exec/`、`git/` 目录拆分。
   - 通过 `handleCodingMcpWebRequest` 对接 MCP Streamable HTTP（基于标准 Web Fetch `Request`/`Response` 的无状态/流式传输协议），并预留插件注册远端 MCP 工具的挂载槽位。

### 明确边界（不负责的内容）
- 公开端口严禁挂载任何内部管理 REST API、WebSocket 实时日志流或本地子代理 MCP 路由（这些路由由 `M2` 独立的内部控制端口 `127.0.0.1:17880` 承载）。
- 不负责实现路径越界算法、四档权限判定或 OAuth 令牌签发细节，直接复用第 2 层 `projects/` 与 `auth/` 模块契约。
- 不直接执行桌面托盘、CLI 参数解析或浏览器子代理操控逻辑。

---

## 2. 结构与数据流

### 2.1 公网请求与隧道托管数据流

```mermaid
flowchart TB
    RemoteClient["远程 MCP 客户端<br/>(Gemini 网页版 / 官方远程 MCP)"]
    Cloudflared["cloudflared 子进程<br/>(Quick Tunnel 或 Named Tunnel)"]

    subgraph TunnelLayer["packages/daemon/src/tunnel/"]
        Locator["binary-locator.ts<br/>探测二进制与版本"]
        Parser["output-parser.ts<br/>URL / 连接就绪 / 致命错误解析"]
        Spawner["process-spawner.ts<br/>可注入进程适配器"]
        TunnelMgr["tunnel-manager.ts<br/>状态机 + 指数退避重连 + 接入地址计算"]
    end

    subgraph PublicServerBox["packages/daemon/src/server/public-server.ts (127.0.0.1:17881)"]
        Health["GET /health<br/>零敏感信息探活"]
        OAuthRoutes["OAuth 2.1 路由<br/>/.well-known/* & /oauth/*"]
        AuthGuard["verifyPublicRequestAuth<br/>URL 密钥 / Bearer / OAuth 令牌"]
        McpEntry["ALL /mcp 与 /mcp/:secret<br/>handleCodingMcpWebRequest"]
    end

    CodingTools["coding-mcp (10 项目工具 + 可选插件远端工具)"]
    EventBus["DaemonEventBus<br/>广播 tunnel_status"]

    RemoteClient <-->|"公网 HTTPS"| Cloudflared
    Cloudflared <-->|"仅转发 127.0.0.1:17881"| PublicServerBox
    TunnelMgr --> Locator
    TunnelMgr --> Spawner
    Spawner <-->|"stdout / stderr 行流"| Cloudflared
    Spawner --> Parser
    Parser --> TunnelMgr
    TunnelMgr -->|"实时状态推送"| EventBus
    TunnelMgr -.->|"getTunnelPublicUrl()"| PublicServerBox

    AuthGuard -->|"未授权 -> 401 + WWW-Authenticate"| RemoteClient
    AuthGuard -->|"放行"| McpEntry
    McpEntry --> CodingTools
```

### 2.2 文件目录拆分

```text
packages/daemon/src/
├── tunnel/
│   ├── binary-locator.ts          # cloudflared 多路径探测与 --version 版本提取
│   ├── output-parser.ts           # 纯函数：Quick URL、连接就绪、致命错误与域名规范化
│   ├── process-spawner.ts         # TunnelProcessHandle / Spawner 接口与 Node 子进程默认实现
│   ├── reconnect-controller.ts    # BackoffReconnectController 指数退避重试与定时器取消
│   ├── endpoints.ts               # 启动参数组装、退出文案格式化与一键复制接入地址计算
│   ├── tunnel-manager.ts          # TunnelManager 状态机与事件广播
│   ├── index.ts                   # 隧道子模块统一导出
│   └── __tests__/
│       └── output-parser.test.ts  # 隧道日志解析与域名规范化核心单测
├── server/
│   └── public-server.ts           # 物理隔离公开端口 Hono 应用与 issuer 基准地址解析
└── coding-mcp/                    # 远端编程 MCP Server 与 10 个项目工具（同属 M1）
    ├── index.ts
    ├── server-factory.ts          # createCodingMcpServer / handleCodingMcpWebRequest
    ├── types.ts
    ├── helpers/
    └── tools/
        ├── read/
        ├── write/
        ├── path/
        ├── exec/
        └── git/
```

### 2.3 公开端口路由清单

| 路径 | 方法 | 鉴权策略 | 用途说明 |
| :--- | :---: | :--- | :--- |
| `/health` | `GET` | 公开无鉴权 | 返回 `{ ok: true, service: 'web-mcp-coder-public' }`，不输出端口、本机路径或版本信息 |
| `/.well-known/oauth-authorization-server` | `GET` | 公开无鉴权 | OAuth 2.1 服务端元数据发现（由 `createOAuthRouter` 提供） |
| `/.well-known/oauth-protected-resource`（及子路径） | `GET` | 公开无鉴权 | 受保护资源元数据发现，指示授权服务器基准地址 |
| `/oauth/register`、`/oauth/authorize`、`/oauth/token`、`/oauth/revoke` | `GET` / `POST` | OAuth 协议校验 | 动态客户端注册、访问口令授权页、PKCE 令牌兑换刷新与吊销 |
| `/mcp` | `ALL` | `Bearer` 或 OAuth 令牌 | 标准远程 MCP Streamable HTTP 入口，未授权返回 `401` 与 `WWW-Authenticate` |
| `/mcp/:secret` | `ALL` | URL 密钥（或 `Bearer`/OAuth） | URL 专属密钥路径兼容入口，便于不支持 OAuth 的客户端一键接入 |

---

## 3. 关键决策

1. **公网端口与内部控制端口物理分离**
   - `createPublicServerApp` 单独创建一个全新的 Hono 实例，且 `buildTunnelArgs` 在 Quick Tunnel 模式下硬编码仅转发 `http://127.0.0.1:<publicPort>`。即使公网访问密钥泄露，公网请求在端口与路由层面也完全接触不到配置修改、权限开关、WebSocket 日志流和本地子代理接口。
2. **日志解析纯函数与子进程托管彻底解耦**
   - 把 `cloudflared` 日志文本解析（含 ANSI 颜色码剥离、JSON/文本双格式支持、`api.trycloudflare.com` 误报过滤、连接就绪判定及致命错误识别）全部抽离到无副作用的 `output-parser.ts`，并把子进程创建抽象为可注入的 `TunnelProcessSpawner`，既降低维护复杂度，也方便后续单测与扩展。
3. **代数计数（Generation）防并发竞态 + 指数退避重连**
   - `TunnelManager` 为每次启停维护递增的 `generation` 代数标记。当用户快速连续操作「启动 → 停止 → 再启动」时，旧子进程尚未结束时发出的延迟日志、错误事件或退出回调都会因为代数不匹配被直接丢弃，杜绝状态回滚或僵尸重连。
   - 非主动停止导致的异常退出触发指数退避重连（`2s -> 4s -> 8s -> 16s -> 30s`，最多 5 次）；一旦用户调用 `stop()` 立即取消重连定时器；成功恢复到 `running` 后自动清零重试计数。
   - 底层默认使用 Node `ChildProcess` 的 `close` 事件（在 `stdout`/`stderr` 管道刷完后触发）替代 `exit` 事件，确保进程崩溃前打印的最后一行致命错误（如无效 Token）已被写入 `lastError`。
4. **OAuth 发行方基准地址（`resolveIssuerBaseUrl`）三层优先级解析**
   - 远程客户端访问公开端口时，OAuth 元数据与 `401 WWW-Authenticate` 响应头里的 URL 必须是公网可达地址。解析顺序固定为：`当前运行中隧道公网地址` > `反向代理头（x-forwarded-proto + x-forwarded-host 或 host）` > `请求 URL 的 origin`，既适配 Quick/Named Tunnel，也兼容本地反代或直连调试。
5. **公开端口错误脱敏**
   - `PublicServer` 的 `notFound` 与 `onError` 统一返回结构化 JSON（`{ error, message }`），未识别异常固定返回 `500 INTERNAL_ERROR`，绝不向公网泄露堆栈追踪或本机文件路径。

---

## 4. 当前实现

- **`packages/daemon/src/tunnel/binary-locator.ts`**：实现 `locateCloudflared()` 与 `parseCloudflaredVersion()`，支持 `binDir`、`PATH` 与 macOS/Linux/Windows 常见安装目录探测，并通过 `--version`（5 秒超时）读取版本。
- **`packages/daemon/src/tunnel/output-parser.ts`**：实现 `extractQuickTunnelUrl()`、`detectTunnelConnectionReady()`、`extractTunnelError()`、`extractTunnelStartupWarning()` 与 `normalizePublicBaseUrl()`，覆盖 ASCII 横幅、ANSI 转义码、启动期 QUIC/网络超时告警与 JSON 结构化日志。
- **`packages/daemon/src/tunnel/process-spawner.ts`**：定义 `TunnelProcessHandle` 与 `TunnelProcessSpawner`，实现基于 `child_process.spawn` + `readline` 的默认适配器 `spawnNodeTunnelProcess`。
- **`packages/daemon/src/tunnel/endpoints.ts`**：实现 `buildTunnelArgs()`（默认指定 `--protocol http2`，并支持按配置切换 `quic` / `auto`）、`formatUnexpectedExitReason()` 与 `buildTunnelAccessEndpoints()`，输出 `publicBaseUrl`、`mcpUrl`、`secretMcpUrl`、`oauthMetadataUrl` 与 `localMcpUrl`。
- **`packages/daemon/src/tunnel/tunnel-manager.ts`**：实现 `TunnelManager`（`getStatus`、`getPublicUrl`、`detectBinary`、`start`、`stop`、`getAccessEndpoints`），完整支持 Quick/Named 双模式、防重复启动、异常指数退避重连及 `DaemonEventBus` 的 `tunnel_status` 事件推送。
- **`packages/daemon/src/server/public-server.ts`**：实现 `resolveIssuerBaseUrl()` 与 `createPublicServerApp()`，完成 `/health`、OAuth 2.1 路由及 `/mcp`、`/mcp/:secret` 鉴权与 `handleCodingMcpWebRequest` 转发。
- **`packages/daemon/src/coding-mcp/`**：已完成 10 个远端编程工具（`read/`、`git/`、`write/`、`path/`、`exec/`）与 `handleCodingMcpWebRequest` 协议装配、`ToolAuditor` 耗时审计拦截管道。

---

## 5. 验证方式

核心业务逻辑已编写 Vitest 单元测试，通过本机低并发全量门禁（`pnpm build && pnpm lint && pnpm test`）验证通过：

1. **`packages/daemon/src/tunnel/__tests__/output-parser.test.ts`**：
   - 验证 Quick Tunnel ASCII 横幅、ANSI 颜色码、JSON 日志的 URL 提取与小写规范化，以及对 `api.trycloudflare.com`、非 HTTPS、域名后缀伪造的过滤。
   - 验证 `Registered tunnel connection` 与 `Connection ... registered` 的连接就绪识别，以及对 `Unregistered`、`not registered`、`Failed to register` 的拒绝。
   - 验证无效 Token、未授权、`FTL` 致命日志与 JSON fatal 错误提取，并确认普通警告和瞬态网络重试日志不误报。
   - 验证 Named Tunnel 域名规范化（裸域名、尾部斜杠、`http://` 升级为 `https://` 与非法主机名兜底）。
2. **`coding-mcp` 核心工具单测**：覆盖 `edit_file` 局部精确替换与 Diff 生成纯函数等核心规则。

---

## 6. 待扩展项

- **一键自动下载 `cloudflared`**：当前未检测到二进制时返回可操作安装提示；后续可在 `tunnel/` 补充下载器，按操作系统与架构将官方二进制落盘至 `~/.web-mcp-coder/bin/` 并做校验。
- **独立公网限流与异常熔断**：后续若面向长期公网暴露，可在 `public-server.ts` 增加按 IP / 令牌的轻量速率限制，防止暴力探测密钥。
- **自定义隧道健康探测**：Named Tunnel 模式下可在连接注册后按需增加公网 `/health` 反向探活，用于检测 DNS 解析是否生效。

---

## 7. 改动历史

- `2026-12-07`：完成 `M1` Cloudflare Tunnel 托管器（`binary-locator`、`output-parser`、`process-spawner`、`endpoints`、`tunnel-manager`）、日志解析核心单测、物理隔离公开端口 `public-server.ts` 及本模块设计归档文档。
- `2026-12-08`：Quick Tunnel 改为先记录公网 URL、待 `Registered tunnel connection` 就绪后再切换 `running` 以消除边缘传播 1033 竞态；补充识别 Cloudflare `429 / 1015` 临时域名限流与 `failed to parse/unmarshal quick Tunnel` 错误并停止高频重试。
- `2026-12-08`：隧道配置新增 `protocol` 传输协议项（默认 `http2`，支持 `quic` / `auto`），`buildTunnelArgs` 默认附加 `--protocol http2` 规避代理/虚拟网卡环境 QUIC UDP 长时间超时卡死问题；新增 `extractTunnelStartupWarning` 在 `starting` / `reconnecting` 阶段将 QUIC 与网络建连超时实时透出至 `lastError`（建连成功后自动清除），并补齐对应单测。
