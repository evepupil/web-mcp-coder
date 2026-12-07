# Web MCP Coder Roadmap

> 项目目标：构建「本地常驻守护进程 + 项目级四档权限远端编程 MCP + CF Tunnel 公网暴露 + Magpie 风格桌面工作台 / CLI 并行 + 插件系统与 `webmcp-subagent` 网页子代理」完整闭环。  
> 上游设计：[需求设计.md](file:///d:/project/web-mcp-coder/docs/需求设计.md) · [技术设计.md](file:///d:/project/web-mcp-coder/docs/技术设计.md) · [架构设计.md](file:///d:/project/web-mcp-coder/docs/架构设计.md) · [前端设计.md](file:///d:/project/web-mcp-coder/docs/前端设计.md)  
> 最近更新时间：2026-12-07

---

## 里程碑总览

| 里程碑 | 目标 | 状态 | 依赖 | 模块文档 | 退出标准 |
| :--- | :--- | :---: | :---: | :--- | :--- |
| **`M0`** | 搭建严格模式 Monorepo 工程基座、共享协议与配置/SQLite 存储底座 | 已完成 | — | [工程基座与共享协议.md](file:///d:/project/web-mcp-coder/docs/模块设计/工程基座与共享协议.md)<br>[配置与日志存储.md](file:///d:/project/web-mcp-coder/docs/模块设计/配置与日志存储.md) | 本地低并发跑通 `pnpm build + biome + vitest` 门禁；配置原子读写与 SQLite 表迁移核心单测通过 |
| **`M1`** | 实现项目真实路径沙箱、四档权限守卫、自托管 OAuth 2.1 与密钥鉴权、远端编程 MCP（10 工具）及 CF Tunnel 托管 | 已完成 | `M0` | [项目沙箱与权限鉴权.md](file:///d:/project/web-mcp-coder/docs/模块设计/项目沙箱与权限鉴权.md)<br>[远端编程MCP与公网隧道.md](file:///d:/project/web-mcp-coder/docs/模块设计/远端编程MCP与公网隧道.md) | 沙箱防越界、四档权限、`edit_file` 与鉴权核心单测全绿；远端编程端口可经 CF Tunnel 暴露并记录毫秒耗时审计日志 |
| **`M2`** | 实现内部控制端口（REST + WebSocket 日志流）、后台守护自拉起与 `wmc` CLI 全套命令（含 `mcp-local` 桥接） | 已完成 | `M1` | [守护进程控制面与CLI.md](file:///d:/project/web-mcp-coder/docs/模块设计/守护进程控制面与CLI.md) | `wmc` CLI 自动拉起后台，独立完成项目/权限/隧道控制、`logs -f` 实时耗时监控及本地主控 MCP 桥接 |
| **`M3`** | 实现插件宿主内核与内置插件 `webmcp-subagent`（原生干净浏览器登录、多标签会话池、`session_id` 复用、Gemini 网页版自动点允许运行与改动归集） | 已完成 | `M2` | [插件宿主内核.md](file:///d:/project/web-mcp-coder/docs/模块设计/插件宿主内核.md)<br>[网页子代理插件.md](file:///d:/project/web-mcp-coder/docs/模块设计/网页子代理插件.md) | 插件注册与会话池并发/回收单测通过；可通过 CLI 与本地主控 MCP 调度子代理并续接会话 |
| **`M4`** | 按 Magpie 风格落地桌面工作台前端（设计令牌、组件库、五大视图与 Diff 抽屉）及 Tauri v2 原生壳 | 已完成 | `M2`、`M3` | [桌面工作台前端.md](file:///d:/project/web-mcp-coder/docs/模块设计/桌面工作台前端.md)<br>[Tauri桌面外壳.md](file:///d:/project/web-mcp-coder/docs/模块设计/Tauri桌面外壳.md) | 桌面端与 CLI 状态实时同步；在本机本地服务完成五大页面交互走查与图文截图验收；Tauri 壳代码静态规范通过 |

---

## 里程碑与架构分层映射

- **`M0`** → [架构设计 · 第 1 层 基础设施与存储层](file:///d:/project/web-mcp-coder/docs/架构设计.md#21-第-1-层基础设施与存储层infrastructure--storage-layer)
- **`M1`** → [架构设计 · 第 2 层 安全边界与项目内核层](file:///d:/project/web-mcp-coder/docs/架构设计.md#22-第-2-层安全边界与项目内核层security--project-core-layer) + [第 3 层 协议接入与隧道层](file:///d:/project/web-mcp-coder/docs/架构设计.md#23-第-3-层协议接入与隧道层protocol--tunnel-layer)
- **`M2`** → [架构设计 · 第 3 层 协议接入与隧道层](file:///d:/project/web-mcp-coder/docs/架构设计.md#23-第-3-层协议接入与隧道层protocol--tunnel-layer) + [第 5 层 交互表现层](file:///d:/project/web-mcp-coder/docs/架构设计.md#25-第-5-层交互表现层presentation-layerdesktop--cli)
- **`M3`** → [架构设计 · 第 4 层 插件宿主与子代理扩展层](file:///d:/project/web-mcp-coder/docs/架构设计.md#24-第-4-层插件宿主与子代理扩展层plugin-host--subagent-layer)
- **`M4`** → [架构设计 · 第 5 层 交互表现层](file:///d:/project/web-mcp-coder/docs/架构设计.md#25-第-5-层交互表现层presentation-layerdesktop--cli) + [前端设计.md](file:///d:/project/web-mcp-coder/docs/前端设计.md)

---

## 进度与变更记录

- `2026-12-07`：完成需求、技术、架构、前端四份上游设计归档；确认 `M0 ~ M4` 里程碑路线图，进入 `M0` 执行阶段。
- `2026-12-07`：全部 `M0 ~ M4` 里程碑开发、核心单测（69/69 通过）、全仓 Biome 静态门禁（217 文件零报错）及本地实机端到端 CLI/MCP/前端图文验收全部完成。
