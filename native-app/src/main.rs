#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{Fullscreen, WindowBuilder},
};
use wry::WebViewBuilder;

const FW_URL: &str =
    "https://www.friv.com/z/games/fireboyandwatergirlcrystal/index-x.html";
const FF2_URL: &str = "https://puzzle-games.com/game/Farm%20Frenzy%202";
const COOP_MOD_JS: &str = include_str!("../../extension/coop-mod.js");

enum UserEvent {
    ToggleFullscreen,
    Navigate(String),
}

fn main() -> wry::Result<()> {
    let mut url = FW_URL.to_string();
    for arg in std::env::args().skip(1) {
        if arg == "--farm" || arg == "--ff2" {
            url = FF2_URL.to_string();
        } else if let Some(code) = arg.strip_prefix("--coop=") {
            let clean: String = code
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
                .collect();
            if clean.len() >= 3 {
                url = format!("{FW_URL}?coop={clean}");
            }
        }
    }

    let init_script = format!("window.__CRYSTAL_COOP_NATIVE__ = true;\n{COOP_MOD_JS}");

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let window = WindowBuilder::new()
        .with_title("Crystal Co-op — Fireboy & Watergirl + Farm Frenzy 2")
        .with_inner_size(LogicalSize::new(1200.0, 860.0))
        .with_min_inner_size(LogicalSize::new(800.0, 600.0))
        .with_resizable(true)
        .build(&event_loop)
        .expect("failed to create window");

    let builder = WebViewBuilder::new()
        .with_url(&url)
        .with_initialization_script(&init_script)
        .with_autoplay(true)
        .with_ipc_handler(move |req| match req.body().as_str() {
            "toggle-fullscreen" => {
                let _ = proxy.send_event(UserEvent::ToggleFullscreen);
            }
            "nav:fw" => {
                let _ = proxy.send_event(UserEvent::Navigate(FW_URL.to_string()));
            }
            "nav:ff2" => {
                let _ = proxy.send_event(UserEvent::Navigate(FF2_URL.to_string()));
            }
            _ => {}
        })
        .with_new_window_req_handler(|_url, _features| wry::NewWindowResponse::Deny);

    #[cfg(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    ))]
    let webview = builder.build(&window)?;

    #[cfg(not(any(
        target_os = "windows",
        target_os = "macos",
        target_os = "ios",
        target_os = "android"
    )))]
    let webview = {
        use tao::platform::unix::WindowExtUnix;
        use wry::WebViewBuilderExtUnix;
        let vbox = window.default_vbox().expect("GTK vbox unavailable");
        builder.build_gtk(vbox)?
    };

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(UserEvent::ToggleFullscreen) => {
                if window.fullscreen().is_some() {
                    window.set_fullscreen(None);
                } else {
                    window.set_fullscreen(Some(Fullscreen::Borderless(None)));
                }
            }
            Event::UserEvent(UserEvent::Navigate(next_url)) => {
                let _ = webview.load_url(&next_url);
            }
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                *control_flow = ControlFlow::Exit;
            }
            _ => {}
        }
    });
}
