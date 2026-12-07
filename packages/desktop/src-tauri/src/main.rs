#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
#![deny(clippy::unwrap_used)]
#![deny(clippy::expect_used)]

fn main() {
    web_mcp_coder_desktop_lib::run();
}
