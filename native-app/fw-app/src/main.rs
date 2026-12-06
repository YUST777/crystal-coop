#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use coop_core::AppConfig;

const FALLBACK_MOD_JS: &str = include_str!("../../../mods/fw-coop.js");

fn main() -> wry::Result<()> {
    coop_core::run(AppConfig {
        app_id: "fw",
        title: "Fireboy & Watergirl Co-op",
        game_url: "https://www.friv.com/z/games/fireboyandwatergirlcrystal/index-x.html",
        ota_url: "https://crystal-coop.yousefmsmsallah.workers.dev/mod/fw.js",
        save_hosts: &["friv.com"],
        asset_name_win: "Fireboy-Watergirl-Coop-win-x64.exe",
        asset_name_linux: "Fireboy-Watergirl-Coop-x86_64.AppImage",
        fallback_mod_js: FALLBACK_MOD_JS,
        version: env!("CARGO_PKG_VERSION"),
    })
}
