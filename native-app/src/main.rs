#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoop},
    window::WindowBuilder,
};
use wry::WebViewBuilder;

const GAME_URL: &str =
    "https://www.friv.com/z/games/fireboyandwatergirlcrystal/index-x.html";
const COOP_MOD_JS: &str = include_str!("../../extension/coop-mod.js");

fn main() -> wry::Result<()> {
    let mut url = GAME_URL.to_string();
    for arg in std::env::args().skip(1) {
        if let Some(code) = arg.strip_prefix("--coop=") {
            let clean: String = code
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
                .collect();
            if clean.len() >= 3 {
                url = format!("{GAME_URL}?coop={clean}");
            }
        }
    }

    let init_script = format!("window.__CRYSTAL_COOP_NATIVE__ = true;\n{COOP_MOD_JS}");

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("Crystal Co-op — Fireboy & Watergirl")
        .with_inner_size(LogicalSize::new(1120.0, 820.0))
        .with_min_inner_size(LogicalSize::new(800.0, 600.0))
        .build(&event_loop)
        .expect("failed to create window");

    let builder = WebViewBuilder::new()
        .with_url(&url)
        .with_initialization_script(&init_script)
        .with_autoplay(true)
        .with_new_window_req_handler(|_url, _features| wry::NewWindowResponse::Deny);

    #[cfg(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    ))]
    let _webview = builder.build(&window)?;

    #[cfg(not(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    )))]
    let _webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window.default_vbox().expect("GTK vbox unavailable");
        builder.build_gtk(vbox)?
    };

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let Event::WindowEvent {
            event: WindowEvent::CloseRequested,
            ..
        } = event
        {
            *control_flow = ControlFlow::Exit;
        }
    });
}
