use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager, Window, WindowEvent};

pub const MAIN_WINDOW_LABEL: &str = "main";

const TRAY_ID: &str = "wmc-main-tray";
const MENU_SHOW_ID: &str = "tray-show";
const MENU_HIDE_ID: &str = "tray-hide";
const MENU_QUIT_ID: &str = "tray-quit";
const FALLBACK_ICON_SIZE: u32 = 16;
const FALLBACK_ICON_BYTES: usize =
    (FALLBACK_ICON_SIZE as usize) * (FALLBACK_ICON_SIZE as usize) * 4;

/// 兜底 16x16 翠青绿 (#059669) 托盘图标，确保未配置打包图标资源时仍可正常创建托盘
fn fallback_tray_icon() -> Image<'static> {
    let mut rgba = Vec::with_capacity(FALLBACK_ICON_BYTES);
    for y in 0..FALLBACK_ICON_SIZE {
        for x in 0..FALLBACK_ICON_SIZE {
            let is_corner = (x == 0 || x == FALLBACK_ICON_SIZE - 1)
                && (y == 0 || y == FALLBACK_ICON_SIZE - 1);
            if is_corner {
                rgba.extend_from_slice(&[0x00, 0x00, 0x00, 0x00]);
            } else {
                rgba.extend_from_slice(&[0x05, 0x96, 0x69, 0xFF]);
            }
        }
    }
    Image::new_owned(rgba, FALLBACK_ICON_SIZE, FALLBACK_ICON_SIZE)
}

fn resolve_tray_icon(app: &App) -> Image<'static> {
    match app.default_window_icon() {
        Some(default_icon) => Image::new_owned(
            default_icon.rgba().to_vec(),
            default_icon.width(),
            default_icon.height(),
        ),
        None => fallback_tray_icon(),
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn hide_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
        let _ = window.hide();
    }
}

/// 初始化系统托盘菜单与左键点击唤起逻辑
pub fn setup_tray(app: &App) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, MENU_SHOW_ID, "显示工作台", true, None::<&str>)?;
    let hide_item = MenuItem::with_id(app, MENU_HIDE_ID, "隐藏窗口", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, MENU_QUIT_ID, "退出客户端", true, None::<&str>)?;

    let menu = Menu::with_items(app, &[&show_item, &hide_item, &separator, &quit_item])?;
    let icon = resolve_tray_icon(app);

    let _tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip("Web MCP Coder")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id().as_ref() {
            MENU_SHOW_ID => show_main_window(app_handle),
            MENU_HIDE_ID => hide_main_window(app_handle),
            // 仅退出桌面外壳进程，已脱离终端运行的后台守护进程保持常驻
            MENU_QUIT_ID => app_handle.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;

    Ok(())
}

/// 主窗口收到关闭请求时隐藏到系统托盘，避免误关窗口打断后台守护与公网隧道
pub fn handle_window_event(window: &Window, event: &WindowEvent) {
    if window.label() != MAIN_WINDOW_LABEL {
        return;
    }
    if let WindowEvent::CloseRequested { api, .. } = event {
        api.prevent_close();
        let _ = window.hide();
    }
}
