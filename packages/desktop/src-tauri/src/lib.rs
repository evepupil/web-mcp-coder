#![deny(clippy::unwrap_used)]
#![deny(clippy::expect_used)]

pub mod commands;
pub mod daemon_bridge;
pub mod tray;

pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            tray::setup_tray(app)?;
            Ok(())
        })
        .on_window_event(|window, event| {
            tray::handle_window_event(window, event);
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_daemon_connection,
            commands::pick_directory,
        ])
        .run(tauri::generate_context!());

    if let Err(err) = result {
        eprintln!("Web MCP Coder 桌面外壳启动失败: {err}");
        std::process::exit(1);
    }
}
