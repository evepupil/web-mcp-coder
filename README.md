<div align="center">

<a href="https://web-mcp-coder.pages.dev">
  <img src="docs/assets/wmc-banner.svg" alt="Web MCP Coder — 让网页版 Gemini 直连本机代码并化身可调度编程子代理" width="100%" />
</a>

<br />

<img src="docs/assets/wmc-icon.svg" alt="Web MCP Coder Icon" width="36" height="36" align="absmiddle" /> &nbsp; **Web MCP Coder** — 网页端 Gemini 本机编程 MCP 网关与子代理调度引擎 · Remote Coding MCP & Web Subagent

[![Website](https://img.shields.io/badge/Website-web--mcp--coder.pages.dev-A8C7FA?style=flat-square&labelColor=0B0F1A)](https://web-mcp-coder.pages.dev)
[![Node Version](https://img.shields.io/badge/Node.js-22.12%2B-4285F4?style=flat-square&logo=nodedotjs&logoColor=white&labelColor=0B0F1A)](https://nodejs.org/)
[![Desktop](https://img.shields.io/badge/Desktop-Tauri%20v2%20%2B%20React%2019-8E75FF?style=flat-square&labelColor=0B0F1A)](#仓库结构与开发测试)
[![Version](https://img.shields.io/badge/Version-v0.1.0-24C1E0?style=flat-square&labelColor=0B0F1A)](https://github.com/evepupil/web-mcp-coder/releases)
[![Protocol](https://img.shields.io/badge/MCP-Streamable%20HTTP%20%7C%20Stdio-0B0F1A?style=flat-square&labelColor=A8C7FA)](#mcp-接口规范)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20macOS%20%7C%20Linux-22B573?style=flat-square&labelColor=0B0F1A)](#快速开始)
[![License: MIT](https://img.shields.io/badge/License-MIT-E86B92?style=flat-square&labelColor=0B0F1A)](LICENSE)

让 **Gemini 网页版（`gemini.google.com` Chat / Work 模式）** 安全读写本机授权项目代码，同时通过 **本地主控 MCP（`wmc mcp-local`）** 与 **`wmc` CLI** 把网页端能力封装成 Antigravity、Claude Code、Cursor 等本机主 Agent 可随时派发和接管的编程子代理。

[项目官网](https://web-mcp-coder.pages.dev) · [快速开始](#快速开始) · [核心特性](#核心特性) · [架构与原理](#架构与原理) · [MCP 接口规范](#mcp-接口规范) · [CLI 命令参考](#cli-命令参考) · [安全与沙箱](#安全边界与沙箱机制)

</div>

---

## 为什么需要 Web MCP Coder？

在多工具协同的 AI 编程日常中，网页版 Gemini（尤其是 Google AI Ultra 等高额度账号）往往拥有独立的庞大对话与 Work 沙箱额度，但直接拿来开发会遇到三道坎：

- **云端沙箱与本机代码仓库隔离**：网页端模型默认只能看手动粘贴的代码片段或自己的云端容器，无法直接检索本机目录、查看 `git diff` 或把修改直接写回本地工作区。
- **公网暴露与权限边界难控制**：直接把本机文件与终端暴露给远程 MCP 时，必须有严格的路径防穿越沙箱、按项目细分的四档权限开关、OAuth 2.1 / 密钥鉴权，以及管理口与公网口的物理隔离。
- **网页端高额度难以自动化编排**：每次让网页端帮忙重构或排查都需要人工打开浏览器复制粘贴、反复点击「允许运行 / Allow」确认框，本机主 Agent 无法以子代理的方式自动派活、轮询进度与续接上下文。

**Web MCP Coder 的解法**：用单核常驻守护进程（`@wmc/daemon`）物理隔离**远端编程端口（`17881`）**与**内部控制端口（`17880`）**，经托管的 **Cloudflare Tunnel** 把 10 个受沙箱保护的项目编程工具与内置 **OAuth 2.1 PKCE** 暴露给 Gemini 官方远程 MCP；同时通过内置 **`webmcp-subagent`** 插件操控本机真实 Chrome / Edge，将网页端（支持 `chat` 与 `task` Work 沙箱模式）封装成可并发、可接管既有网页对话、可只读探测、可自动放行确认弹窗的编程子代理，并配套 **Tauri v2 桌面工作台** 与 **`wmc` CLI** 实时同步状态与毫秒审计日志。

---

## 核心特性

- **双端口物理隔离与单核守护（`@wmc/daemon`）**
  - **远端编程端口（`127.0.0.1:17881`）**：唯一允许被 Cloudflare Tunnel 转发的端口，只注册 `/mcp`、`/mcp/:secret`、自托管 OAuth 2.1 路由及 `/health`，绝不暴露项目增删、权限开关或本地管理控制面。
  - **内部控制端口（`127.0.0.1:17880`）**：严格限定回环地址访问，承载 REST 管理接口、`/ws` 实时日志推送流、本地桌面工作台静态资源及本地主控 MCP（`/local-mcp`）。
  - 桌面端与 `wmc` CLI 共享同一个后台守护进程，任何一端的配置与状态变更实时同步；关闭桌面窗口可最小化到系统托盘，后台服务与隧道保持运行不断线。
- **项目级四档权限与 `realpath` 路径沙箱**
  - 每个受管项目以唯一别名（如 `web-mcp-coder`）接入，并配置四档独立开关：**文件读取（Read，默认开）**、**文件写入（Write，默认开）**、**路径删改（Delete / Move，默认关）**、**命令执行（Exec，默认关，支持 1–300 秒超时）**。
  - 所有文件操作均沿祖先目录执行 `realpath` 与悬空软链接 `lstat` 递归校验，彻底封堵 `../` 目录穿越与符号链接逃逸；文件写入采用同目录临时文件原子替换并生成 Unified Diff 供桌面端抽屉直接高亮审阅。
- **Cloudflare Tunnel 双模托管与三重公网鉴权**
  - 托管 `cloudflared` 二进制（支持自动探测与下载），默认采用兼容性更稳的 `http2` 传输协议，同时支持免配置 **临时域名（`quick`，`*.trycloudflare.com`）** 与 **固定域名 Token（`named`）**。
  - 自托管轻量 **OAuth 2.1 PKCE** 授权服务（`/.well-known/oauth-authorization-server`、`/.well-known/oauth-protected-resource`、`/oauth/register`、`/oauth/authorize`、`/oauth/token`、`/oauth/revoke`），同时兼容专属 URL 密钥路径（`/mcp/<secret>`）与 `Authorization: Bearer <token>` 请求头；支持一键轮换全套密钥并立即吊销旧令牌。
- **内置网页子代理插件：`webmcp-subagent`**
  - **原生干净登录态持久化**：执行 `wmc subagent login` 时以不带任何自动化标志的原生 Chrome / Edge 进程启动并绑定 `~/.web-mcp-coder/profiles/gemini-web`，绕过 Google 账号风控拦截；登录一次即可在 Playwright 持久化上下文中长期复用。
  - **Chat 与 Task（Work 沙箱）双模式 + 模型档位选择**：`chat` 模式默认同步返回，`task` 模式对应 Gemini 网页版云端沙箱长任务默认异步返回 `sessionId` 配合轮询；支持指定 `default` / `auto` / `hydrogen` / `neon` / `carbon` 模型，以及 `headless` / `headed` 窗口热切。
  - **接管既有网页对话与只读实时巡检**：提供 `subagent_attach_session`（传入已有 Gemini 对话 ID 或 URL 直接登记并同步历史）与 `subagent_inspect_session` / `wmc subagent poll --live`（只读抓取页面进度、待确认状态与历史问答）。
  - **自动确认与改动归集**：默认开启 `autoConfirmToolDialog` 自动点击网页端官方 MCP「允许运行 / Allow」与 Work 计划确认框；每轮任务结束自动关联本地 `ActivityLogStore`，把期间在本机产生的文件修改和命令退出码一并归集返回给主 Agent。
- **桌面工作台（Tauri v2 + React 19）与 `wmc` CLI 双端并驾**
  - 高信息密度 Magpie 风格工作台：涵盖「项目与权限」「隧道与接入」「调用概览」「调用日志（含 Unified Diff 与终端输出抽屉）」「子代理会话」「插件」「设置」视图。
  - 配套标准 Agent Skill（[skills/web-mcp-coder/SKILL.md](skills/web-mcp-coder/SKILL.md) 与 [Gemini Work Playbook](skills/web-mcp-coder/references/webmcp-subagent.md)），可在工作台一键拷贝或安装到主流 AI 编程工具。

---

## 架构与原理

<img src="docs/assets/wmc-arch.svg" alt="Web MCP Coder 系统架构图" width="100%" />

<details>
<summary>查看 Mermaid 文本版架构图</summary>

```mermaid
flowchart TB
    subgraph ExternalCloud["公网云端 (Google 官方)"]
        GeminiWeb["Gemini 网页版 (Chat / Work 模式)"]
    end

    subgraph LocalAgents["本机外部主 Agent"]
        HostAgent["Antigravity / Claude Code / Cursor"]
    end

    subgraph UserClients["本机双控制端 (实时同步)"]
        Desktop["桌面工作台 (Tauri v2 + React 19)"]
        CLI["wmc CLI 命令行"]
    end

    subgraph DaemonProcess["本机常驻守护进程 @wmc/daemon"]
        direction TB
        subgraph PublicPort["远端编程端口 (127.0.0.1:17881 - 唯一入隧道端口)"]
            OAuthSvc["OAuth 2.1 PKCE + URL/Bearer 恒时鉴权"]
            CodingMCP["远端编程 MCP Server (10 个项目工具)"]
        end

        subgraph InternalPort["内部控制端口 (127.0.0.1:17880 - 严禁暴露公网)"]
            AdminAPI["管理 REST API + WebSocket 日志流 + Web UI"]
            LocalMCP["本地主控 MCP Server (8 个调度与诊断工具)"]
        end

        TunnelMgr["CF Tunnel 托管器 (Quick / Named)"]
        ProjectGuard["项目注册表 + realpath 沙箱 + 四档权限守卫"]
        PluginHost["插件宿主内核"]
        SubagentPlugin["内置插件: webmcp-subagent (会话池 + Gemini Provider)"]
        Storage["基础设施存储 (config.json + node:sqlite WAL)"]
    end

    subgraph BrowserEnv["本机真实浏览器环境 (Chrome / Edge)"]
        CleanLogin["无自动化标记原生登录窗口"]
        ControlledBrowser["Playwright 持久化会话池 (有头 / 无头多标签)"]
    end

    GeminiWeb <-->|"HTTPS (Streamable HTTP / OAuth 2.1)"| TunnelMgr
    TunnelMgr <-->|"仅转发 17881"| PublicPort
    OAuthSvc --> CodingMCP
    CodingMCP --> ProjectGuard
    ProjectGuard --> Storage

    Desktop <-->|"REST + WebSocket"| AdminAPI
    CLI <-->|"REST + WebSocket / Stdio 桥接"| InternalPort
    HostAgent <-->|"wmc mcp-local (Stdio)"| LocalMCP

    AdminAPI --> PluginHost
    LocalMCP --> PluginHost
    PluginHost --> SubagentPlugin
    SubagentPlugin --> CleanLogin
    SubagentPlugin <--> ControlledBrowser
    ControlledBrowser <-->|"派发指令 / 自动放行允许运行 / 提取回复"| GeminiWeb
```

</details>

### 本地数据目录（`~/.web-mcp-coder/`）

可通过环境变量 `WMC_HOME` 覆盖根目录路径：

```text
~/.web-mcp-coder/
├── config.json           # 受管项目清单、四档权限、隧道模式与 Token、鉴权密钥配置
├── data.sqlite           # 工具调用毫秒日志（WAL）、OAuth 2.1 令牌、子代理会话映射表
├── daemon.json           # 当前运行中守护进程的 PID、internalPort、publicPort 与版本信息
├── bin/                  # 按需自动准备的 cloudflared 可执行文件
└── profiles/
    └── gemini-web/       # 原生 Chrome / Edge 持久化浏览器用户数据目录（保留登录态）
```

---

## 快速开始

### 环境要求

- **Node.js `>= 22.12.0`**（依赖内置稳定的 `node:sqlite` 与现代标准库，无需 C++ 原生编译链）
- **pnpm `>= 9.0.0`**（源码构建与开发时使用）
- **Google Chrome 或 Microsoft Edge**（用于 `webmcp-subagent` 原生登录与会话池运行）
- *可选*：Rust 2021 工具链（仅本地从源码打包 Tauri 桌面安装包时需要）

### 1. 安装与运行

#### 方式一：下载桌面安装包（GitHub Releases）

前往 [GitHub Releases](https://github.com/evepupil/web-mcp-coder/releases/latest) 下载对应平台产物（由 `.github/workflows/release.yml` 自动打包，内置守护进程运行时）：

| 平台 | 架构 | 产物格式 |
| :--- | :--- | :--- |
| Windows | x86_64 | NSIS (`.exe`) / MSI (`.msi`) |
| macOS | Apple Silicon (`aarch64`) / Intel (`x86_64`) | DMG (`.dmg`) |
| Linux | x86_64 | DEB (`.deb`) / AppImage (`.AppImage`) |

#### 方式二：从源码编译与启动（推荐开发者）

```sh
git clone https://github.com/evepupil/web-mcp-coder.git
cd web-mcp-coder
pnpm install --frozen-lockfile
pnpm build
```

构建完成后，即可直接运行守护进程或 `wmc` CLI（CLI 会在守护进程未启动时自动在后台静默拉起它）：

```sh
# 查看或拉起后台守护进程（内部控制端口 17880 同步提供本地 Web UI）
pnpm wmc daemon start
pnpm wmc daemon status

# 在仓库外任意目录便捷使用 wmc 命令，可将 CLI 链接或加入脚本别名
node packages/cli/dist/bin.js --help
```

> 守护进程启动后，直接用浏览器访问 `http://127.0.0.1:17880` 即可打开完整的桌面工作台界面；如需运行独立桌面壳，可执行 `pnpm --filter @wmc/desktop tauri:dev`。

### 2. 托管项目与配置公网隧道

```sh
# 1) 添加一个本地项目（默认开启 read + write，关闭 deleteMove + exec）
pnpm wmc project add my-app /path/to/my-app --desc "核心业务仓库"

# 按需单独放开命令执行权限
pnpm wmc project perm my-app --exec

# 2) 启动 Cloudflare Tunnel（默认 quick 临时域名模式，也可先配置 named 固定域名 Token）
pnpm wmc tunnel start

# 3) 查看生成好的公网 MCP 地址、URL 密钥直连地址及 OAuth 2.1 口令
pnpm wmc auth show
```

随后在 Gemini 网页版（`gemini.google.com`）的远程 MCP 设置中添加 `wmc auth show` 输出的公网 HTTPS 地址（使用内置 OAuth 2.1 口令完成授权，或直接使用带密钥的路径地址），网页端即可实时调用本机 10 个项目编程工具。

### 3. 接入本机主 Agent 作为子代理

#### 第一步：完成一次原生浏览器登录初始化

```sh
# 以无自动化特征的原生 Chrome/Edge 打开 gemini.google.com，手动登录你的 Google 账号后关闭窗口即可持久化
pnpm wmc subagent login

# 验证登录态
pnpm wmc subagent status --verify
```

#### 第二步：在本地 AI 客户端挂载 `wmc mcp-local`

在 Antigravity、Claude Code、Cursor 等支持 Stdio MCP 的主 Agent 中添加如下配置（工作台「隧道与接入」页面也提供一键复制）：

```json
{
  "mcpServers": {
    "web-mcp-coder": {
      "command": "node",
      "args": ["C:/code/web-mcp-coder/packages/cli/dist/bin.js", "mcp-local"]
    }
  }
}
```

并安装/挂载仓库内置 Skill [skills/web-mcp-coder/SKILL.md](skills/web-mcp-coder/SKILL.md)（可在工作台「隧道与接入」中一键安装或复制），主 Agent 即可在需要深度检索、跨文件重构或第二意见评审时自动调度网页端 Gemini：

1. **派发对话或云端沙箱任务**：调用 `subagent_run`（`mode: "chat"` 适合快速审阅与局部改动，`mode: "task"` 对应 Gemini Work 沙箱适合多文件长链路任务）。
2. **复用上下文与接管网页会话**：拿着返回的 `sessionId` 继续追问；或通过 `subagent_attach_session` 直接接管浏览器里已经在跑的 Gemini 对话链接。
3. **实时监工与本地核验**：通过 `wmc logs -f` 或工作台「调用日志」查看每一步文件读取、Unified Diff 与命令耗时；任务返回后在本地执行 `git diff` 与单测核验结果。

---

## MCP 接口规范

系统通过物理隔离的两个端口分别服务「云端网页大模型」与「本机主控 Agent」：

### 1. 远端编程 MCP（Public `127.0.0.1:17881` → `/mcp` / `/mcp/:secret`）

支持 Streamable HTTP 与 SSE 传输协议，仅暴露以下 10 个项目工具（除 `list_projects` 外均须传 `project` 别名并经过四档权限守卫与 `realpath` 沙箱校验）：

| 权限档位 | 默认 | 工具名称 | 关键参数与行为 |
| :--- | :---: | :--- | :--- |
| **Read** | 开启 | `list_projects` | 返回已启用项目别名、简介、权限档位与超时上限（绝不暴露宿主机绝对路径） |
| **Read** | 开启 | `list_directory` | 查看项目内目录树（`path?`, `maxDepth?` 1..6, `maxEntries?` 1..500），自动跳过 `.git`/`node_modules`/`dist` 等 |
| **Read** | 开启 | `read_file` | 读取文件内容（`project`, `path`, `startLine?`, `endLine?`, `maxBytes?`），自动拦截二进制文件 |
| **Read** | 开启 | `search_files` | 关键词或正则检索代码（`project`, `query`, `path?`, `isRegex?`, `filePattern?`, `caseSensitive?`, `maxResults?`） |
| **Read** | 开启 | `git_status_diff` | 通过 `execFile` 安全获取分支状态与工作区/暂存区 Diff（`project`, `path?`, `staged?`），不经过 Shell |
| **Write** | 开启 | `write_file` | 新建或整文件原子覆盖写入（`project`, `path`, `content`），自动建父目录并生成 Unified Diff |
| **Write** | 开启 | `edit_file` | 顺序精确文本局部替换（`project`, `path`, `edits: [{ oldText, newText, replaceAll? }]`），原子落盘并返回 Diff |
| **Delete / Move** | 关闭 | `move_path` | 在同一项目沙箱内移动或重命名路径（`project`, `fromPath`, `toPath`） |
| **Delete / Move** | 关闭 | `delete_path` | 删除沙箱内文件或目录（`project`, `path`, `recursive?`），禁止删除项目根目录 |
| **Exec** | 关闭 | `run_command` | 在项目沙箱内执行受超时约束的终端命令（`project`, `command`, `cwd?`, `timeoutMs?` 1s..300s），返回输出与退出码 |

### 2. 本地主控 MCP（Internal `127.0.0.1:17880` → `/local-mcp` / `wmc mcp-local`）

仅限本机访问，挂载 1 个内置项目发现工具与 7 个 `webmcp-subagent` 调度工具：

| 工具名称 | 作用说明 |
| :--- | :--- |
| `wmc_list_enabled_projects` | 列出所有已启用受管项目的别名、备注与当前四档权限开关 |
| `subagent_provider_status` | 查看网页 Provider 登录状态、Profile 目录与本机 Chrome/Edge 探测结果（可选 `verify` 实时核验） |
| `subagent_run` | 派发 `chat`（默认同步）或 `task`（Work 模式，默认异步）编程任务；可指定 `sessionId`、`model`、`windowMode` |
| `subagent_attach_session` | 将网页端已有 Gemini 对话 ID 或链接登记进本地会话池并同步历史记录 |
| `subagent_inspect_session` | 只读打开网页抓取会话实时运行态、进度步骤、待确认弹窗标记与历史问答（可选 `autoConfirm`） |
| `subagent_poll` | 查询异步 `sessionId` 的实时进度 `progressText`、最终回复与本机工具改动摘要（支持 `live=true` 主动抓网页） |
| `subagent_list_sessions` | 按项目、Provider 或状态（`idle`/`running`/`closed`/`error`）列举子代理会话 |
| `subagent_close_session` | 关闭指定会话的受控浏览器标签页并标记结束 |

---

## CLI 命令参考

所有 CLI 命令（除协议专用的 `mcp-local` 外）均支持 `--json` 机器可读输出，且在守护进程未启动时自动在后台拉起：

```sh
# 守护进程生命周期
wmc daemon start | status | stop

# 项目管理与四档权限
wmc project list
wmc project add <alias> <path> [--desc <text>] [--read|--no-read] [--write|--no-write] [--delete-move|--no-delete-move] [--exec|--no-exec] [--timeout <ms>]
wmc project remove <alias>
wmc project enable <alias>
wmc project disable <alias>
wmc project perm <alias> [--read|--no-read] [--write|--no-write] [--delete-move|--no-delete-move] [--exec|--no-exec]

# Cloudflare Tunnel 管理
wmc tunnel status
wmc tunnel start [--mode quick|named]
wmc tunnel stop
wmc tunnel config [--mode quick|named] [--protocol http2|quic|auto] [--token <token>] [--hostname <host>] [--auto-start|--no-auto-start]

# 公网鉴权凭证查看与轮换
wmc auth show
wmc auth rotate

# 毫秒级工具调用日志与实时流监控
wmc logs [-f|--follow] [--project <alias>] [--tool <name>] [--status success|denied|out_of_bounds|error] [--source remote-coding-mcp|local-control-mcp|cli|subagent] [--search <keyword>] [--limit <n>] [--clear]

# 插件管理与网页子代理调度
wmc plugin list | enable <id> | disable <id>
wmc subagent status [--verify]
wmc subagent login [-p gemini-web]
wmc subagent run --project <alias> --prompt <text> [-s <sessionId>] [-m chat|task] [--model default|auto|hydrogen|neon|carbon] [--async|--sync] [--headed|--headless]
wmc subagent attach <idOrUrl> --project <alias> [-m chat|task] [--model ...] [--title <text>] [--no-sync] [--max-messages <n>] [--headed|--headless]
wmc subagent inspect <sessionIdOrWebId> [--max-messages <n>] [--auto-confirm] [--headed|--headless]
wmc subagent poll <sessionId> [-w|--wait] [--live] [--interval <ms>] [--headed|--headless]
wmc subagent sessions [--project <alias>] [-p <provider>] [--status idle|running|closed|error]
wmc subagent close <sessionId>

# 本地主控 MCP Stdio 桥接
wmc mcp-local
```

### 环境变量

| 变量 | 默认值 | 用途 |
| :--- | :--- | :--- |
| `WMC_HOME` | `~/.web-mcp-coder` | 覆盖配置、SQLite 数据库、浏览器 Profile 与 `cloudflared` 存储根目录 |
| `WMC_DAEMON_BIN` | 自动探测 | 显式指定后台守护进程入口脚本路径（桌面外壳 / CLI 启动时读取） |
| `WMC_NODE_BIN` | 自动探测 | 显式指定 Tauri 桌面外壳拉起守护进程时使用的 Node.js 可执行文件路径 |

---

## 安全边界与沙箱机制

1. **双端口物理隔离**：`PublicServer`（`17881`）与 `InternalServer`（`17880`）在进程内作为两套独立的 Hono 实例启动，`cloudflared` 子进程硬编码仅转发 `17881`；公网端口发生异常时严格截断内部栈信息与宿主机路径，绝不回显到公网响应。
2. **祖先追溯型路径沙箱（`packages/daemon/src/projects/sandbox.ts`）**：先做词法前缀检查，再沿父目录向上执行 `realpath` 与 `lstat` 展开（含悬空符号链接目标校验，防 40 跳以上循环链接与软链逃逸），Windows 下自动统一小写前缀比较，杜绝 `../` 与大小写绕过。
3. **默认最小权限矩阵**：新增项目默认只启用 `read` 与 `write`，高危操作 `deleteMove` 与 `exec` 默认关闭；`git_status_diff` 直接走 `execFile` 参数数组与 `--` 分隔，彻底避免参数注入。
4. **恒时密钥校验与一键吊销**：URL Secret、静态 Bearer 与 OAuth 2.1 访问令牌均通过 `crypto.timingSafeEqual` 恒时比对防时序侧信道；执行 `wmc auth rotate` 立即生成新随机凭证并吊销全部已签发 OAuth 令牌。
5. **原生零标记账号登录**：登录阶段直接拉起未附加任何 WebDriver 开关的真实 Chrome / Edge 进程，保障 Google 账号登录与二次验证安全通过，降低账号风控风险。

---

## 仓库结构与开发测试

```text
web-mcp-coder/
├── .github/workflows/          # CI 门禁 (ci.yml) 与四平台桌面端发版流水线 (release.yml)
├── packages/
│   ├── shared/                 # Zod 契约模型、错误码、默认端口常量与内置 Skill 模板
│   ├── plugin-sdk/             # 插件清单、MCP/CLI/UI 扩展点契约接口
│   ├── daemon/                 # 常驻后台核心（存储、沙箱、权限、OAuth 2.1、双 MCP、CF Tunnel、日志审计）
│   ├── cli/                    # wmc 命令行工具与 Stdio MCP 桥接
│   ├── web-ui/                 # React 19 + Tailwind v4 Magpie 风格工作台前端
│   └── desktop/                # Tauri v2 + Rust 原生桌面壳（系统托盘、自拉起、原生目录选择器）
├── plugins/
│   └── webmcp-subagent/        # 网页版 AI 子代理插件（Playwright 会话池、Gemini Chat/Work Provider）
├── skills/web-mcp-coder/       # 面向本机主 Agent 的使用手册与 Gemini Work Playbook
├── web/                        # 产品官网门户（Vite 静态站点，部署于 Cloudflare Pages）
├── docs/                       # 需求、技术、架构、前端设计、Roadmap 与模块设计归档
└── scripts/                    # 桌面图标生成与 daemon 打包准备脚本
```

### 运行构建、静态检查与单测门禁

```sh
# 根目录全量构建 + Biome 严格检查 + Vitest 核心业务单测
pnpm gate

# 分项执行
pnpm build
pnpm typecheck
pnpm lint
pnpm test

# Tauri 桌面外壳 Rust Clippy 严格检查
pnpm --filter @wmc/desktop stage:daemon
pnpm --filter @wmc/desktop tauri:clippy

# 产品官网门户预览与构建
pnpm --dir web install
pnpm --dir web typecheck
pnpm --dir web build
```

---

## 延伸阅读

- [产品需求设计](docs/需求设计.md)
- [技术选型与工程规范](docs/技术设计.md)
- [五层系统架构设计](docs/架构设计.md)
- [桌面工作台前端设计](docs/前端设计.md)
- [开发路线图 (Roadmap)](docs/roadmap.md)
- [Agent Skill 使用指引](skills/web-mcp-coder/SKILL.md) · [Gemini Work Playbook](skills/web-mcp-coder/references/webmcp-subagent.md)

## 参与贡献

欢迎通过 Issue 或 Pull Request 参与改进或扩展新的网页 Provider：

1. Fork 本仓库并创建特性分支（`git checkout -b feat/your-feature`）。
2. 遵循 `tsconfig.base.json` 严格模式与 `biome.json` 规范，为核心逻辑补充 Vitest 单元测试。
3. 提交前确保 `pnpm gate` 全部通过，并附上清晰的变更说明发起 Pull Request。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
