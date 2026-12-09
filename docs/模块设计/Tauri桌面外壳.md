# Tauri 桌面外壳

> 模块定位：承载 `@wmc/web-ui` 桌面工作台的 Tauri v2 原生薄外壳，提供守护进程探活与脱离终端自拉起、系统托盘常驻、关闭最小化到托盘以及操作系统原生目录选择器  
> 对应代码：`packages/desktop/`（`package.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`、`src-tauri/icons/`、`src-tauri/src/`）、`scripts/generate-desktop-icon.mjs`、`scripts/stage-desktop-daemon.mjs`  
> 所属 M 里程碑：[M4](../roadmap.md#里程碑总览)  
> 对应架构分层：[架构设计 · 第 5 层 交互表现层](../架构设计.md#25-第-5-层交互表现层presentation-layerdesktop--cli)  
> 关联前端设计：[前端设计.md](../前端设计.md)  
> 当前状态：已完成  
> 最近更新时间：2026-12-09

---

## 1. 职责与边界

本模块作为 `@wmc/desktop` 位于最外层交互表现层，以极薄的 Rust 原生壳托管基于 WebView2 / 系统 WebView 的 `@wmc/web-ui` 工作台界面，补齐浏览器沙箱无法直接提供的操作系统集成能力，并确保桌面客户端启动即可自动连通本机常驻守护进程。

### 负责范围
1. **桌面窗口与安全策略配置（`tauri.conf.json`、`capabilities/default.json`）**：
   - 对齐 [前端设计.md](../前端设计.md) 的桌面骨架规格：默认主窗口 `1280 × 820`，最小尺寸 `920 × 620`，居中可调整。
   - 配置严格 CSP，仅放行自身资源与回环地址（`127.0.0.1` / `localhost`）的 HTTP 与 WebSocket 连接，阻断外部远程脚本注入。
   - 最小化声明 Tauri v2 Capability 权限，仅授予 `main` 窗口核心窗口控制与系统对话框权限。
2. **守护进程探测与脱离终端自拉起（`src-tauri/src/daemon_bridge.rs`）**：
   - 解析本机数据目录（优先 `WMC_HOME` 环境变量，默认 `~/.web-mcp-coder`），读取 `daemon.json`。
   - 对 `127.0.0.1:<internalPort>`（默认 `17880`）发起 `600ms` 短超时 TCP 探活。
   - 若守护进程未运行，定位入口脚本（优先 `WMC_DAEMON_BIN`，其次检查安装包内嵌资源目录 `resources/daemon/bin.js`，再沿工作区及可执行文件祖先目录查找 `packages/daemon/dist/bin.js`）及本机 Node.js 可执行文件（优先 `WMC_NODE_BIN` 与 `PATH`，回落检索 `Program Files\nodejs`、`fnm`、`nvm` 等常见安装路径），以无控制台窗口且独立进程组的方式（Windows 下使用 `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP`）后台拉起 `node <daemon_bin>`，随后以 `150ms` 间隔轮询 TCP 最长 `5` 秒直到就绪。
3. **系统托盘与关闭隐藏常驻（`src-tauri/src/tray.rs`）**：
   - 创建系统托盘图标与右键菜单（`显示工作台`、`隐藏窗口`、`退出客户端`）；未打包图标资源时自动回落至 `16×16` 翠青绿（`#059669`）内存图标，避免启动报错。
   - 左键单击托盘图标直接还原、显示并聚焦 `main` 窗口。
   - 拦截 `main` 窗口的 `CloseRequested` 事件，改为隐藏到系统托盘，确保关闭窗口不会中断后台守护进程、公网隧道与 MCP 调用；点击 `退出客户端` 仅退出桌面外壳进程，后台守护进程继续独立运行。
4. **前端 IPC 命令桥接（`src-tauri/src/commands.rs`）**：
   - 暴露 `get_daemon_connection` 异步命令：在阻塞线程池执行探活与自拉起，返回 `baseUrl`、`wsUrl`、`internalPort`、`pid` 给 `@wmc/web-ui`。
   - 暴露 `pick_directory` 异步命令：通过 `tauri-plugin-dialog` 唤起系统原生目录选择弹窗，将选中路径转为字符串返回（取消选择返回 `null`）。

### 明确边界（不负责的内容）
- 不直接访问 SQLite、不实现项目沙箱/权限校验、不托管 `cloudflared` 隧道或浏览器子代理（所有业务状态统一收口在 `@wmc/daemon` 进程中）。
- 不承载工作台页面布局、设计令牌与业务组件（由同里程碑的 `@wmc/web-ui` 与 [桌面工作台前端.md](./桌面工作台前端.md) 负责）。
- 不拦截或强制关闭后台守护进程；用户需要彻底停止守护进程时，通过工作台设置接口（`POST /api/daemon/shutdown`）或 `wmc daemon stop` 显式执行。

---

## 2. 结构与数据流

### 2.1 桌面壳启动与 IPC 交互数据流

```mermaid
flowchart LR
    User["桌面用户"]
    WebUI["@wmc/web-ui<br/>(WebView 主窗口 main)"]

    subgraph DesktopShell["packages/desktop/src-tauri (Tauri v2 Rust 外壳)"]
        Entry["main.rs -> lib.rs<br/>Builder 装配 + 窗口事件钩子"]
        Tray["tray.rs<br/>系统托盘菜单 + 关闭最小化"]
        Commands["commands.rs<br/>get_daemon_connection / pick_directory"]
        Bridge["daemon_bridge.rs<br/>WMC_HOME 解析 + TCP 探活 + detached 自拉起"]
        Dialog["tauri-plugin-dialog<br/>系统原生目录选择器"]
    end

    HomeDir["~/.web-mcp-coder/<br/>daemon.json"]
    Daemon["@wmc/daemon 独立后台进程<br/>127.0.0.1:17880 (REST + WS)"]

    User -->|"点击托盘 / 关闭窗口"| Tray
    Tray -->|"show / hide / exit"| Entry
    WebUI -->|"invoke('get_daemon_connection')"| Commands
    WebUI -->|"invoke('pick_directory')"| Commands
    Commands -->|"spawn_blocking"| Bridge
    Commands --> Dialog
    Bridge -->|"读取运行端口"| HomeDir
    Bridge -->|"TCP 600ms 探活"| Daemon
    Bridge -.->|"未运行时 detached 拉起 node bin.js"| Daemon
    WebUI <-->|"HTTP REST + WebSocket (回环无密钥)"| Daemon
```

### 2.2 文件目录拆分

```text
packages/desktop/
├── package.json                           # @wmc/desktop 包声明、@tauri-apps/cli 与 stage:daemon / tauri:* 脚本
└── src-tauri/
    ├── Cargo.toml                         # Rust 2021 依赖清单与 web_mcp_coder_desktop_lib 库声明
    ├── Cargo.lock                         # Rust 依赖锁定文件，确保本地与 CI 打包版本一致
    ├── build.rs                           # Tauri v2 构建期元数据生成入口
    ├── tauri.conf.json                    # 窗口规格 (1280x820 / min 920x620)、构建钩子、图标与内嵌资源配置
    ├── icons/                             # 多分辨率应用图标（icon.ico / icon.icns / 32x32 / 64x64 / 128x128）
    ├── resources/daemon/                  # 打包期自动生成的自包含守护进程运行时暂存目录（仅保留 .gitkeep 入库）
    ├── capabilities/
    │   └── default.json                   # main 窗口最小权限集 (core window + dialog)
    └── src/
        ├── main.rs                        # 桌面二进制极简入口（Windows release 隐藏控制台）
        ├── lib.rs                         # 模块导出、插件注册、托盘与关闭事件挂载、IPC Handler
        ├── daemon_bridge.rs               # 守护进程与 Node 路径解析、TCP 探活、脱离终端自拉起与连接信息构造
        ├── tray.rs                        # 系统托盘构建、兜底图标、菜单交互与关闭隐藏逻辑
        └── commands.rs                    # get_daemon_connection（传资源目录）与 pick_directory 异步命令
```

### 2.3 Tauri IPC 命令契约

| 命令名 | 入参 | 返回 JSON 结构（`camelCase`） | 说明 |
| :--- | :--- | :--- | :--- |
| `get_daemon_connection` | 无 | `{ baseUrl: string, wsUrl: string, internalPort: number, pid: number \| null }` | 探活并在必要时自拉起本地守护进程，返回内部控制端口连接地址 |
| `pick_directory` | 无 | `string \| null` | 打开操作系统原生目录选择器，选中后返回物理路径字符串，用户取消返回 `null` |

---

## 3. 关键决策

1. **脚本命名与 Monorepo 根 `pnpm build` 解耦**
   - 根仓库 `pnpm build` 通过 `pnpm -r --if-present build` 遍历所有子包。为确保未安装 Rust / Cargo 工具链的机器仍能顺畅跑通全仓 TypeScript 构建与前端门禁，`packages/desktop/package.json` 刻意将原生编译与检查脚本命名为 `tauri:dev`、`tauri:build`、`tauri:clippy`，不声明会触发 Cargo 编译的 `build` 脚本。
2. **全链路禁绝 `unwrap()` / `expect()`，错误统一转为可读中文 `Result<T, String>`**
   - 在 `lib.rs` 与 `main.rs` 顶部显式开启 `#![deny(clippy::unwrap_used)]` 与 `#![deny(clippy::expect_used)]`，配合 `cargo clippy --all-targets -- -D warnings`，从编译期杜绝因配置缺失、目录异常或通道中断引发的桌面壳崩溃。
3. **阻塞探测与原生弹窗异步卸载，避免卡住主线程与运行时工作线程**
   - `get_daemon_connection` 内部的 TCP 探活与 5 秒轮询以及 `pick_directory` 等待系统弹窗回传通道，全部放入 `tauri::async_runtime::spawn_blocking` 执行，防止 WebView 渲染或异步调度线程发生阻塞。
4. **轻量依赖与内存兜底托盘图标**
   - `Cargo.toml` 仅引入 `tauri`（启用 `tray-icon`）、`tauri-plugin-dialog`、`serde`、`serde_json` 与 `dirs` 五个基础 crate，保持编译体积与常驻内存精简。
   - `tray.rs` 优先读取打包后的默认窗口图标；在尚未放入 `.ico` / `.png` 图标资源的开发阶段，使用 `Image::new_owned` 生成 `16×16` 翠青绿图标兜底，保证托盘功能随时可运行。
5. **关闭窗口隐藏托盘与守护进程生命周期解耦**
   - 桌面壳作为控制面板，仅在点击窗口右上角关闭时隐藏至托盘；即使通过托盘菜单选择 `退出客户端`，已以独立进程组运行的 `@wmc/daemon` 仍继续为公网 MCP 与 `wmc` CLI 提供服务，下次打开桌面客户端即可无缝重连。

---

## 4. 当前实现

- **包配置与多平台图标、内嵌守护进程资源**：已完成 `packages/desktop/package.json`（含 `@tauri-apps/cli`、`esbuild` 与 `stage:daemon`）、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/build.rs`、`src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`、`src-tauri/icons/`（由 `scripts/generate-desktop-icon.mjs` + `tauri icon` 生成），以及 `scripts/stage-desktop-daemon.mjs` 将 `@wmc/daemon` 与 `playwright-core` 打包进安装包 `resources/daemon/`。
- **守护进程桥接（`daemon_bridge.rs`）**：已完成 `WMC_HOME` 解析、`daemon.json` 读取、`127.0.0.1:<port>` 600ms TCP 探活、资源目录内嵌守护进程与工作区入口脚本定位、多路径 Node.js 探测、Windows 无窗口脱离进程拉起与 5 秒轮询就绪；同时在后台内部控制面放行 Windows Tauri 默认来源 `http://tauri.localhost`。
- **系统托盘与窗口行为（`tray.rs`）**：已完成三项中文菜单、左键单击唤起聚焦主窗口、关闭请求拦截隐藏至托盘及兜底图标生成。
- **IPC 命令与装配（`commands.rs`、`lib.rs`、`main.rs`）**：已完成 `get_daemon_connection`（注入 `resource_dir`）与 `pick_directory` 两个异步命令注册及无 `unwrap`/`expect` 启动错误处理。
- **GitHub Actions CI/CD 流水线**：已在 `.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 配置提交门禁（Node/TS 门禁、三端 `cargo clippy` 与官网门户构建检查）与跨平台桌面安装包自动构建发布（按平台显式指定 Windows NSIS/MSI、macOS arm64/x64 DMG、Linux deb/AppImage，并统一归档产物与生成 `SHA256SUMS.txt` 发布至 GitHub Release）。

---

## 5. 验证方式

1. **Monorepo 静态格式与门禁兼容性检查**：
   - 运行 `pnpm gate`（`pnpm build && pnpm lint && pnpm test`），验证根 `pnpm build` 不会因未安装 Cargo 而失败，同时 `biome check .` 对 `packages/desktop/package.json`、`tauri.conf.json` 与 `capabilities/default.json` 校验通过。
2. **Rust / Tauri 编译与严格 Clippy 门禁（需具备 Rust 工具链与系统 WebView 依赖环境）**：
   - 在已安装 `rustc`、`cargo`（及对应平台 WebView 构建依赖）的环境中先执行前端构建产出 `packages/web-ui/dist`，再执行：
     ```bash
     pnpm --filter @wmc/desktop tauri:clippy
     pnpm --filter @wmc/desktop tauri:build
     ```
   - 确认零警告通过 `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`，且 `unwrap_used` / `expect_used` 约束生效。
3. **桌面交互联调清单（编译出桌面可执行文件后执行）**：
   - 在守护进程未启动状态下启动桌面客户端，确认自动后台拉起 `@wmc/daemon` 且工作台正常展示数据、无黑色命令行窗口闪现。
   - 点击主窗口关闭按钮，确认窗口隐藏至系统托盘且 `wmc daemon status` 仍在线；左键单击托盘图标重新唤起窗口。
   - 在「项目与权限」页面触发添加项目目录选择，验证原生目录弹窗正常返回所选路径，取消时安全返回 `null`。

---

## 6. 待扩展项

- **单实例互斥保护（`tauri-plugin-single-instance`）**：后续接入单实例插件，防止用户重复双击启动多个桌面窗口，并在二次启动时自动唤起已有托盘窗口。
- **系统剪贴板与外部链接打开原生命令**：按需接入 `tauri-plugin-opener` 与剪贴板能力，统一处理外部文档与公网地址打开体验。
- **开机自启动选项**：接入 `tauri-plugin-autostart`，与工作台「设置」页开关联动。
- **内置轻量 Node.js 运行时（可选）**：当前桌面版默认复用用户本机已安装的 Node.js（`>= 22.12`）；若面向未安装 Node.js 的纯终端用户分发，后续可将便携版 Node.js 二进制纳入安装包资源目录。

---

## 7. 改动历史

- `2026-12-07`：初始化 `M4` Tauri v2 原生桌面壳工程配置、守护进程桥接（`daemon_bridge.rs`）、系统托盘常驻（`tray.rs`）、IPC 命令（`commands.rs`）及本模块设计归档文档。
- `2026-12-07`：补齐多平台桌面图标资产、内嵌守护进程打包装备脚本（`stage-desktop-daemon.mjs`）、`resource_dir` 与常见 Node 路径兜底探测、`http://tauri.localhost` 来源放行，完成 Windows 本地可执行文件与 MSI/NSIS 安装包验证，并配置 `.github/workflows/ci.yml` 与 `.github/workflows/release.yml` 自动打包流水线。
- `2026-12-08`：同步移除 `daemon_bridge.rs` 中的 `daemon.token` 读取与返回字段，探活 `127.0.0.1` 内部端口后直接返回控制面地址。
- `2026-12-09`：加固 `.github/workflows/release.yml` 与 `.github/workflows/ci.yml`，按平台显式限定 `--bundles`（避开 Linux 未装 `rpmbuild` 风险并补全 `xdg-utils`）、规范化发布文件名并生成 `SHA256SUMS.txt`、补充 `web` 官网构建门禁。
