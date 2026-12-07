mod adblock;
mod save_import;

use serde::Deserialize;
use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tao::{
    dpi::LogicalSize,
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder},
    window::{Fullscreen, WindowBuilder},
};
use wry::{WebContext, WebViewBuilder};

const GITHUB_LATEST_API: &str =
    "https://api.github.com/repos/YUST777/crystal-coop/releases/latest";

pub struct AppConfig {
    pub app_id: &'static str,
    pub title: &'static str,
    pub game_url: &'static str,
    pub ota_url: &'static str,
    pub save_hosts: &'static [&'static str],
    pub asset_name_win: &'static str,
    pub asset_name_linux: &'static str,
    pub fallback_mod_js: &'static str,
    pub version: &'static str,
}

enum UserEvent {
    LoadStartUrl,
    ToggleFullscreen,
    CheckUpdateNow,
    UpdateAvailable { tag: String, url: String },
    ApplyUpdate,
    UpdateFailed,
    SyncBrowserSave,
    BrowserSavesReady { json: String, overwrite: bool },
    Quit,
}

#[derive(Deserialize)]
struct GitHubRelease {
    tag_name: String,
    assets: Vec<GitHubAsset>,
}

#[derive(Deserialize)]
struct GitHubAsset {
    name: String,
    browser_download_url: String,
}

fn ensure_secure_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o700));
    }
    Ok(())
}

/// Returns a permanent, user-private app-data directory outside Downloads/Desktop/tmp:
/// - Linux:   ~/.local/share/crystal-coop (mode 0700)
/// - Windows: %LOCALAPPDATA%\CrystalCoop
pub fn secure_data_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    let base = std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .map(|p| PathBuf::from(p).join("AppData").join("Local"))
        })
        .unwrap_or_else(std::env::temp_dir)
        .join("CrystalCoop");

    #[cfg(not(target_os = "windows"))]
    let base = std::env::var_os("XDG_DATA_HOME")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("share")))
        .unwrap_or_else(std::env::temp_dir)
        .join("crystal-coop");

    let _ = ensure_secure_dir(&base);
    let _ = ensure_secure_dir(&base.join("cache"));
    let _ = ensure_secure_dir(&base.join("updates"));
    let _ = ensure_secure_dir(&base.join("webview"));
    base
}

fn is_valid_mod_script(src: &str) -> bool {
    src.len() > 500 && src.trim_start().starts_with("(() => {")
}

/// Tier 1 Global OTA Update:
/// Fetches the latest co-op script from Cloudflare on every launch, caches it
/// atomically in secure app-data, and falls back to cache -> built-in copy if offline.
fn load_mod_script(config: &AppConfig, data_dir: &Path) -> String {
    let cache_dir = data_dir.join("cache");
    let cache_path = cache_dir.join(format!("{}.js", config.app_id));

    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(2))
        .timeout_read(Duration::from_secs(3))
        .build();

    let cache_bust = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let ota_req_url = format!("{}?t={}", config.ota_url, cache_bust);

    if let Ok(resp) = agent
        .get(&ota_req_url)
        .set("User-Agent", &format!("crystal-coop/{}", config.version))
        .set("Cache-Control", "no-cache")
        .call()
    {
        if let Ok(body) = resp.into_string() {
            if is_valid_mod_script(&body) {
                let tmp = cache_dir.join(format!("{}.js.tmp", config.app_id));
                if fs::write(&tmp, &body).is_ok() {
                    let _ = fs::rename(&tmp, &cache_path);
                }
                return body;
            }
        }
    }

    if let Ok(cached) = fs::read_to_string(&cache_path) {
        if is_valid_mod_script(&cached) {
            return cached;
        }
    }

    config.fallback_mod_js.to_string()
}

fn parse_semver(raw: &str) -> (u32, u32, u32) {
    let clean = raw.trim().trim_start_matches(['v', 'V']);
    let core = clean.split('-').next().unwrap_or(clean);
    let mut parts = core.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
        parts.next().unwrap_or(0),
    )
}

fn is_newer_version(latest_tag: &str, current_version: &str) -> bool {
    parse_semver(latest_tag) > parse_semver(current_version)
}

/// Tier 2 Global Binary Update Check:
/// Queries GitHub Releases latest tag and locates the matching platform binary.
fn check_latest_release(config: &AppConfig) -> Option<(String, String)> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(4))
        .timeout_read(Duration::from_secs(6))
        .build();

    let resp = agent
        .get(GITHUB_LATEST_API)
        .set("User-Agent", &format!("crystal-coop/{}", config.version))
        .set("Accept", "application/vnd.github+json")
        .call()
        .ok()?;

    let body = resp.into_string().ok()?;
    let release: GitHubRelease = serde_json::from_str(&body).ok()?;

    if !is_newer_version(&release.tag_name, config.version) {
        return None;
    }

    #[cfg(target_os = "windows")]
    let wanted = config.asset_name_win;
    #[cfg(not(target_os = "windows"))]
    let wanted = config.asset_name_linux;

    let asset = release.assets.into_iter().find(|a| a.name == wanted)?;
    Some((release.tag_name, asset.browser_download_url))
}

fn download_to_file(url: &str, dest: &Path, version: &str) -> io::Result<()> {
    let agent = ureq::AgentBuilder::new()
        .timeout_connect(Duration::from_secs(6))
        .timeout_read(Duration::from_secs(90))
        .build();

    let resp = agent
        .get(url)
        .set("User-Agent", &format!("crystal-coop/{version}"))
        .call()
        .map_err(|e| io::Error::new(io::ErrorKind::Other, e.to_string()))?;

    let mut reader = resp.into_reader();
    let mut file = File::create(dest)?;
    let bytes = io::copy(&mut reader, &mut file)?;
    file.sync_all()?;

    // Reject truncated downloads or HTML error pages
    if bytes < 200_000 {
        let _ = fs::remove_file(dest);
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "downloaded binary too small",
        ));
    }
    Ok(())
}

#[cfg(unix)]
fn install_and_relaunch(
    download_url: &str,
    data_dir: &Path,
    app_id: &str,
    version: &str,
) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;

    // If running inside an AppImage, replace the AppImage file itself; else current_exe.
    let target = std::env::var_os("APPIMAGE")
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
        .unwrap_or(std::env::current_exe()?);

    let staged = data_dir.join("updates").join(format!("{app_id}.part"));
    download_to_file(download_url, &staged, version)?;
    fs::set_permissions(&staged, fs::Permissions::from_mode(0o755))?;

    if fs::rename(&staged, &target).is_err() {
        // Cross-filesystem fallback: stage beside target, then atomic rename
        let parent = target
            .parent()
            .ok_or_else(|| io::Error::new(io::ErrorKind::Other, "no target parent"))?;
        let sibling = parent.join(format!(".{app_id}.updating"));
        fs::copy(&staged, &sibling)?;
        fs::set_permissions(&sibling, fs::Permissions::from_mode(0o755))?;
        let _ = fs::remove_file(&staged);
        fs::rename(&sibling, &target)?;
    }

    Command::new(&target).spawn()?;
    Ok(())
}

#[cfg(windows)]
fn install_and_relaunch(
    download_url: &str,
    data_dir: &Path,
    app_id: &str,
    version: &str,
) -> io::Result<()> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;

    let current_exe = std::env::current_exe()?;
    let staged = data_dir.join("updates").join(format!("{app_id}.new.exe"));
    download_to_file(download_url, &staged, version)?;

    let script_path = data_dir.join("updates").join(format!("apply-{app_id}.cmd"));
    let script = format!(
        "@echo off\r\n\
         timeout /t 1 /nobreak >nul\r\n\
         :retry\r\n\
         move /y \"{}\" \"{}\" >nul 2>&1\r\n\
         if errorlevel 1 (\r\n\
           timeout /t 1 /nobreak >nul\r\n\
           goto retry\r\n\
         )\r\n\
         start \"\" \"{}\"\r\n\
         del \"%~f0\"\r\n",
        staged.display(),
        current_exe.display(),
        current_exe.display()
    );
    fs::write(&script_path, script)?;

    Command::new("cmd")
        .args(["/C", &script_path.to_string_lossy()])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()?;
    Ok(())
}

pub fn run(config: AppConfig) -> wry::Result<()> {
    let data_dir = secure_data_dir();

    // Support optional --coop=CODE CLI flag for Fireboy & Watergirl deep links
    let mut start_url = config.game_url.to_string();
    for arg in std::env::args().skip(1) {
        if let Some(code) = arg.strip_prefix("--coop=") {
            let clean: String = code
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
                .collect();
            if clean.len() >= 3 && !start_url.contains('?') {
                start_url = format!("{start_url}?coop={clean}");
            }
        }
    }

    let mod_js = load_mod_script(&config, &data_dir);
    let init_script = format!(
        "window.__CRYSTAL_COOP_NATIVE__ = true;\nwindow.__CC_APP_VERSION__ = {:?};\n{}",
        config.version, mod_js
    );

    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let ipc_proxy = event_loop.create_proxy();
    let check_proxy = event_loop.create_proxy();
    let manual_check_proxy = event_loop.create_proxy();
    let update_proxy = event_loop.create_proxy();
    let load_proxy = event_loop.create_proxy();
    let auto_save_proxy = event_loop.create_proxy();
    let manual_save_proxy = event_loop.create_proxy();

    let window = WindowBuilder::new()
        .with_title(config.title)
        .with_inner_size(LogicalSize::new(1200.0, 860.0))
        .with_min_inner_size(LogicalSize::new(800.0, 600.0))
        .with_resizable(true)
        .build(&event_loop)
        .expect("failed to create window");

    let webview_dir = data_dir.join("webview").join(config.app_id);
    let _ = ensure_secure_dir(&webview_dir);
    let mut web_context = WebContext::new(Some(webview_dir));

    let builder = WebViewBuilder::new_with_web_context(&mut web_context)
        .with_initialization_script(&init_script)
        .with_autoplay(true)
        .with_navigation_handler(|url| !adblock::is_blocked_url(&url))
        .with_ipc_handler(move |req| match req.body().as_str() {
            "toggle-fullscreen" => {
                let _ = ipc_proxy.send_event(UserEvent::ToggleFullscreen);
            }
            "check-update" => {
                let _ = ipc_proxy.send_event(UserEvent::CheckUpdateNow);
            }
            "apply-update" => {
                let _ = ipc_proxy.send_event(UserEvent::ApplyUpdate);
            }
            "sync-browser-save" => {
                let _ = ipc_proxy.send_event(UserEvent::SyncBrowserSave);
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

    // Install native engine-level Brave-style ad & tracker shield BEFORE loading the URL
    adblock::install_native_blocker(&webview, &data_dir, move || {
        let _ = load_proxy.send_event(UserEvent::LoadStartUrl);
    });

    // Background GitHub Releases check (non-blocking)
    let version = config.version;
    let app_id = config.app_id;
    let save_hosts = config.save_hosts;
    let asset_win = config.asset_name_win;
    let asset_linux = config.asset_name_linux;
    let ota_url = config.ota_url;
    let game_url = config.game_url;
    let title = config.title;
    let fallback_mod_js = config.fallback_mod_js;

    std::thread::spawn(move || {
        // Check right after startup, then keep checking every 60 seconds while running!
        std::thread::sleep(Duration::from_millis(1200));
        let cfg = AppConfig {
            app_id,
            title,
            game_url,
            ota_url,
            save_hosts,
            asset_name_win: asset_win,
            asset_name_linux: asset_linux,
            fallback_mod_js,
            version,
        };
        let mut announced: Option<String> = None;
        loop {
            if let Some((tag, url)) = check_latest_release(&cfg) {
                if announced.as_deref() != Some(tag.as_str()) {
                    announced = Some(tag.clone());
                    let _ = check_proxy.send_event(UserEvent::UpdateAvailable { tag, url });
                }
            }
            std::thread::sleep(Duration::from_secs(60));
        }
    });

    // Automatic one-time browser progress import (runs once per app in background)
    let imported_flag = data_dir.join(format!("browser-save-imported-{app_id}.flag"));
    if !imported_flag.exists() && !save_hosts.is_empty() {
        let flag_path = imported_flag.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(1600));
            let saves = save_import::scan_browser_saves(save_hosts);
            let _ = fs::write(&flag_path, "1");
            if !saves.is_empty() {
                if let Ok(json) = serde_json::to_string(&saves) {
                    let _ = auto_save_proxy.send_event(UserEvent::BrowserSavesReady {
                        json,
                        overwrite: false,
                    });
                }
            }
        });
    }

    let mut pending_update: Option<(String, String)> = None;
    let mut update_in_progress = false;
    let mut save_sync_in_progress = false;

    event_loop.run(move |event, _, control_flow| {
        let _keep_ctx_alive = &web_context;
        *control_flow = ControlFlow::Wait;

        match event {
            Event::UserEvent(UserEvent::LoadStartUrl) => {
                let _ = webview.load_url(&start_url);
            }
            Event::UserEvent(UserEvent::ToggleFullscreen) => {
                if window.fullscreen().is_some() {
                    window.set_fullscreen(None);
                } else {
                    window.set_fullscreen(Some(Fullscreen::Borderless(None)));
                }
            }
            Event::UserEvent(UserEvent::CheckUpdateNow) => {
                let proxy = manual_check_proxy.clone();
                std::thread::spawn(move || {
                    let cfg = AppConfig {
                        app_id,
                        title,
                        game_url,
                        ota_url,
                        save_hosts,
                        asset_name_win: asset_win,
                        asset_name_linux: asset_linux,
                        fallback_mod_js,
                        version,
                    };
                    if let Some((tag, url)) = check_latest_release(&cfg) {
                        let _ = proxy.send_event(UserEvent::UpdateAvailable { tag, url });
                    }
                });
            }
            Event::UserEvent(UserEvent::UpdateAvailable { tag, url }) => {
                if let Ok(tag_json) = serde_json::to_string(&tag) {
                    let js = format!(
                        "window.__CC_PENDING_UPDATE__ = {tag_json}; if (window.__ccSetUpdate) window.__ccSetUpdate({tag_json});"
                    );
                    let _ = webview.evaluate_script(&js);
                }
                pending_update = Some((tag, url));
            }
            Event::UserEvent(UserEvent::ApplyUpdate) => {
                if update_in_progress {
                    return;
                }
                if let Some((_tag, url)) = pending_update.clone() {
                    update_in_progress = true;
                    let proxy = update_proxy.clone();
                    let dir = data_dir.clone();
                    std::thread::spawn(move || {
                        match install_and_relaunch(&url, &dir, app_id, version) {
                            Ok(()) => {
                                let _ = proxy.send_event(UserEvent::Quit);
                            }
                            Err(_) => {
                                let _ = proxy.send_event(UserEvent::UpdateFailed);
                            }
                        }
                    });
                } else {
                    // OTA-only update detected while running: relaunch current binary so it fetches the fresh OTA script!
                    #[cfg(unix)]
                    let target = std::env::var_os("APPIMAGE")
                        .filter(|v| !v.is_empty())
                        .map(PathBuf::from)
                        .or_else(|| std::env::current_exe().ok());
                    #[cfg(windows)]
                    let target = std::env::current_exe().ok();
                    if let Some(exe) = target {
                        if Command::new(exe).spawn().is_ok() {
                            *control_flow = ControlFlow::Exit;
                        }
                    }
                }
            }
            Event::UserEvent(UserEvent::UpdateFailed) => {
                update_in_progress = false;
                let _ = webview.evaluate_script(
                    "if (window.__ccSetUpdate) window.__ccSetUpdate(null, 'error');",
                );
            }
            Event::UserEvent(UserEvent::SyncBrowserSave) => {
                if save_sync_in_progress {
                    return;
                }
                save_sync_in_progress = true;
                let proxy = manual_save_proxy.clone();
                std::thread::spawn(move || {
                    let saves = save_import::scan_browser_saves(save_hosts);
                    let json = serde_json::to_string(&saves).unwrap_or_else(|_| "{}".to_string());
                    let _ = proxy.send_event(UserEvent::BrowserSavesReady {
                        json,
                        overwrite: true,
                    });
                });
            }
            Event::UserEvent(UserEvent::BrowserSavesReady { json, overwrite }) => {
                save_sync_in_progress = false;
                let flag = if overwrite { "true" } else { "false" };
                let js = format!(
                    "if (window.__ccImportSaves) window.__ccImportSaves({json}, {flag});"
                );
                let _ = webview.evaluate_script(&js);
            }
            Event::UserEvent(UserEvent::Quit) => {
                *control_flow = ControlFlow::Exit;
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
