use crate::daemon_bridge::{self, DaemonConnectionInfo};
use std::sync::mpsc;
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, FilePath};

fn file_path_to_string(path: FilePath) -> Result<String, String> {
    let resolved = path
        .into_path()
        .map_err(|err| format!("解析所选目录路径失败: {err}"))?;
    Ok(resolved.to_string_lossy().into_owned())
}

/// 获取本机守护进程内部控制端口连接信息；若后台未启动则自动拉起并等待就绪
#[tauri::command]
pub async fn get_daemon_connection(app: tauri::AppHandle) -> Result<DaemonConnectionInfo, String> {
    let resource_dir = app.path().resource_dir().ok();
    tauri::async_runtime::spawn_blocking(move || {
        daemon_bridge::ensure_daemon_connection(resource_dir.as_deref())
    })
    .await
    .map_err(|err| format!("后台探测守护进程任务异常中止: {err}"))?
}

/// 唤起操作系统原生文件夹选择器，取消选择时返回 None
#[tauri::command]
pub async fn pick_directory(app: tauri::AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = mpsc::sync_channel(1);
    app.dialog()
        .file()
        .set_title("选择项目根目录")
        .pick_folder(move |selected| {
            let _ = tx.send(selected);
        });

    let selected = tauri::async_runtime::spawn_blocking(move || rx.recv())
        .await
        .map_err(|err| format!("目录选择任务异常中止: {err}"))?
        .map_err(|err| format!("读取系统目录选择结果失败: {err}"))?;

    selected.map(file_path_to_string).transpose()
}
