use serde::{Deserialize, Serialize};
use std::env;
use std::fs;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

pub const DEFAULT_BIND_HOST: &str = "127.0.0.1";
pub const DEFAULT_INTERNAL_PORT: u16 = 17880;

const APP_DIR_NAME: &str = ".web-mcp-coder";
const DAEMON_INFO_FILE_NAME: &str = "daemon.json";
const ENV_WMC_HOME: &str = "WMC_HOME";
const ENV_WMC_DAEMON_BIN: &str = "WMC_DAEMON_BIN";
const ENV_WMC_NODE_BIN: &str = "WMC_NODE_BIN";
const TCP_PROBE_TIMEOUT: Duration = Duration::from_millis(600);
const STARTUP_TIMEOUT: Duration = Duration::from_secs(5);
const STARTUP_POLL_INTERVAL: Duration = Duration::from_millis(150);
const MAX_ANCESTOR_SEARCH_DEPTH: usize = 6;

// Windows 下以无控制台窗口且独立进程组的方式拉起后台节点，防止闪黑框及随桌面壳退出被误杀
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

/// 返回给前端工作台的本机守护进程连接信息（严格仅指向 127.0.0.1 内部控制端口）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DaemonConnectionInfo {
    pub base_url: String,
    pub ws_url: String,
    pub internal_port: u16,
    pub pid: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DaemonRuntimeFile {
    pid: Option<u32>,
    internal_port: Option<u16>,
}

/// 解析本机数据目录：优先使用 WMC_HOME，未设置时落回 ~/.web-mcp-coder
pub fn resolve_wmc_home() -> Result<PathBuf, String> {
    if let Ok(raw_env) = env::var(ENV_WMC_HOME) {
        let trimmed = raw_env.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }

    let user_home = dirs::home_dir()
        .ok_or_else(|| "无法解析当前操作系统用户主目录，请设置 WMC_HOME 环境变量".to_string())?;
    Ok(user_home.join(APP_DIR_NAME))
}

fn read_daemon_runtime(home_dir: &Path) -> Option<DaemonRuntimeFile> {
    let info_path = home_dir.join(DAEMON_INFO_FILE_NAME);
    let raw = fs::read_to_string(info_path).ok()?;
    serde_json::from_str::<DaemonRuntimeFile>(&raw).ok()
}

fn probe_tcp_port(port: u16) -> bool {
    if port == 0 {
        return false;
    }
    let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    TcpStream::connect_timeout(&addr, TCP_PROBE_TIMEOUT).is_ok()
}

fn try_probe_running_daemon(home_dir: &Path) -> Option<DaemonConnectionInfo> {
    let runtime = read_daemon_runtime(home_dir);
    let port = runtime
        .as_ref()
        .and_then(|info| info.internal_port)
        .filter(|&p| p > 0)
        .unwrap_or(DEFAULT_INTERNAL_PORT);

    if !probe_tcp_port(port) {
        return None;
    }

    let pid = runtime.and_then(|info| info.pid).filter(|&p| p > 0);
    Some(DaemonConnectionInfo {
        base_url: format!("http://{DEFAULT_BIND_HOST}:{port}"),
        ws_url: format!("ws://{DEFAULT_BIND_HOST}:{port}/ws"),
        internal_port: port,
        pid,
    })
}

fn find_daemon_bin_from_root(start: &Path) -> Option<PathBuf> {
    let mut current = Some(start);
    for _ in 0..=MAX_ANCESTOR_SEARCH_DEPTH {
        let Some(dir) = current else {
            break;
        };

        let workspace_candidate = dir.join("packages").join("daemon").join("dist").join("bin.js");
        if workspace_candidate.is_file() {
            return Some(workspace_candidate);
        }

        let sibling_candidate = dir.join("daemon").join("dist").join("bin.js");
        if sibling_candidate.is_file() {
            return Some(sibling_candidate);
        }

        let bundled_candidate = dir.join("resources").join("daemon").join("bin.js");
        if bundled_candidate.is_file() {
            return Some(bundled_candidate);
        }

        let flat_bundled_candidate = dir.join("daemon").join("bin.js");
        if flat_bundled_candidate.is_file() {
            return Some(flat_bundled_candidate);
        }

        current = dir.parent();
    }
    None
}

/// 定位后台守护进程入口脚本：优先采用 WMC_DAEMON_BIN，其次检查安装包资源目录，再沿工作区与可执行文件目录向上探测
pub fn resolve_daemon_bin_path(resource_dir: Option<&Path>) -> Result<PathBuf, String> {
    if let Ok(raw_bin) = env::var(ENV_WMC_DAEMON_BIN) {
        let trimmed = raw_bin.trim();
        if !trimmed.is_empty() {
            let candidate = PathBuf::from(trimmed);
            if candidate.is_file() {
                return Ok(candidate);
            }
            return Err(format!(
                "环境变量 {ENV_WMC_DAEMON_BIN} 指向的守护进程入口不存在: {}",
                candidate.display()
            ));
        }
    }

    if let Some(res_dir) = resource_dir {
        let nested = res_dir.join("resources").join("daemon").join("bin.js");
        if nested.is_file() {
            return Ok(nested);
        }
        let direct = res_dir.join("daemon").join("bin.js");
        if direct.is_file() {
            return Ok(direct);
        }
    }

    if let Some(found) = env::current_dir()
        .ok()
        .and_then(|cwd| find_daemon_bin_from_root(&cwd))
    {
        return Ok(found);
    }

    if let Some(found) = env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().and_then(find_daemon_bin_from_root))
    {
        return Ok(found);
    }

    Err(format!(
        "未找到守护进程入口 bin.js，请先构建 @wmc/daemon 或设置 {ENV_WMC_DAEMON_BIN}"
    ))
}

fn find_node_in_path() -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    let bin_name = if cfg!(windows) { "node.exe" } else { "node" };
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(bin_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn find_node_in_common_locations() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();

    #[cfg(windows)]
    {
        candidates.push(PathBuf::from(r"C:\Program Files\nodejs\node.exe"));
        candidates.push(PathBuf::from(r"C:\Program Files (x86)\nodejs\node.exe"));
        if let Ok(nvm_symlink) = env::var("NVM_SYMLINK") {
            candidates.push(PathBuf::from(nvm_symlink).join("node.exe"));
        }
        if let Ok(local_app_data) = env::var("LOCALAPPDATA") {
            let local_path = PathBuf::from(local_app_data);
            candidates.push(local_path.join("Programs").join("nodejs").join("node.exe"));
            candidates.push(local_path.join("fnm").join("aliases").join("default").join("node.exe"));
        }
        if let Ok(app_data) = env::var("APPDATA") {
            candidates.push(
                PathBuf::from(app_data)
                    .join("fnm")
                    .join("aliases")
                    .join("default")
                    .join("node.exe"),
            );
        }
        if let Some(home) = dirs::home_dir() {
            candidates.push(home.join(".fnm").join("aliases").join("default").join("node.exe"));
            candidates.push(home.join("scoop").join("apps").join("nodejs").join("current").join("node.exe"));
            candidates.push(home.join("scoop").join("apps").join("nodejs-lts").join("current").join("node.exe"));
        }
    }

    #[cfg(not(windows))]
    {
        candidates.push(PathBuf::from("/opt/homebrew/bin/node"));
        candidates.push(PathBuf::from("/usr/local/bin/node"));
        candidates.push(PathBuf::from("/usr/bin/node"));
        if let Some(home) = dirs::home_dir() {
            candidates.push(home.join(".local").join("share").join("fnm").join("aliases").join("default").join("bin").join("node"));
            candidates.push(home.join(".nvm").join("current").join("bin").join("node"));
        }
    }

    candidates.into_iter().find(|path| path.is_file())
}

fn resolve_node_executable() -> String {
    if let Some(explicit) = env::var(ENV_WMC_NODE_BIN)
        .ok()
        .map(|raw| raw.trim().to_string())
        .filter(|val| !val.is_empty())
    {
        return explicit;
    }

    if let Some(path_node) = find_node_in_path() {
        return path_node.to_string_lossy().into_owned();
    }

    if let Some(common_node) = find_node_in_common_locations() {
        return common_node.to_string_lossy().into_owned();
    }

    "node".to_string()
}

/// 去掉 Windows 扩展长度路径前缀（\\?\ 或 \\?\UNC\）。
///
/// Tauri 的 `resource_dir()` 在 Windows 上返回 Verbose 路径（`\\?\E:\...`），
/// 可直接用于文件系统 API，但把它作为命令行参数传给 node.exe 时，Node 的模块
/// 加载器无法解析该前缀（`EISDIR: illegal operation on a directory, lstat 'E:'`），
/// 导致守护进程子进程瞬间退出、桌面壳报“启动超时”。这里统一还原为普通路径。
#[cfg(windows)]
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    let raw = path.as_os_str().to_string_lossy();
    if let Some(rest) = raw.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = raw.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

#[cfg(not(windows))]
fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    path.to_path_buf()
}

fn spawn_detached_daemon(home_dir: &Path, resource_dir: Option<&Path>) -> Result<(), String> {
    let daemon_bin = strip_verbatim_prefix(&resolve_daemon_bin_path(resource_dir)?);
    let node_bin = strip_verbatim_prefix(Path::new(&resolve_node_executable()))
        .to_string_lossy()
        .into_owned();

    let mut command = Command::new(&node_bin);
    command
        .arg(&daemon_bin)
        .env(ENV_WMC_HOME, home_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    if let Some(work_dir) = daemon_bin.parent() {
        command.current_dir(work_dir);
    }

    #[cfg(windows)]
    {
        command.creation_flags(CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP);
    }

    command.spawn().map_err(|err| {
        format!(
            "拉起后台守护进程失败（命令: {node_bin} {}）: {err}",
            daemon_bin.display()
        )
    })?;

    Ok(())
}

/// 探测本机守护进程并按需脱离终端静默拉起，最多等待 5 秒直到内部控制端口可连通
pub fn ensure_daemon_connection(resource_dir: Option<&Path>) -> Result<DaemonConnectionInfo, String> {
    let home_dir = resolve_wmc_home()?;

    if let Some(connection) = try_probe_running_daemon(&home_dir) {
        return Ok(connection);
    }

    spawn_detached_daemon(&home_dir, resource_dir)?;

    let deadline = Instant::now() + STARTUP_TIMEOUT;
    while Instant::now() < deadline {
        thread::sleep(STARTUP_POLL_INTERVAL);
        if let Some(connection) = try_probe_running_daemon(&home_dir) {
            return Ok(connection);
        }
    }

    Err(format!(
        "后台守护进程启动超时（{} 秒内未监听内部控制端口），请检查端口占用或 Node.js 运行环境",
        STARTUP_TIMEOUT.as_secs()
    ))
}

#[cfg(all(test, windows))]
mod tests {
    use super::strip_verbatim_prefix;
    use std::path::{Path, PathBuf};

    #[test]
    fn strips_drive_verbatim_prefix() {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\E:\Web MCP Coder\resources\daemon\bin.js")),
            PathBuf::from(r"E:\Web MCP Coder\resources\daemon\bin.js")
        );
    }

    #[test]
    fn strips_unc_verbatim_prefix() {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"\\?\UNC\server\share\daemon\bin.js")),
            PathBuf::from(r"\\server\share\daemon\bin.js")
        );
    }

    #[test]
    fn leaves_plain_paths_untouched() {
        assert_eq!(
            strip_verbatim_prefix(Path::new(r"E:\Web MCP Coder\resources\daemon\bin.js")),
            PathBuf::from(r"E:\Web MCP Coder\resources\daemon\bin.js")
        );
    }
}
