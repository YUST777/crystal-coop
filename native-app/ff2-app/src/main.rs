#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use coop_core::AppConfig;

const FALLBACK_MOD_JS: &str = include_str!("../../../mods/ff2-coop.js");

fn main() -> wry::Result<()> {
    coop_core::run(AppConfig {
        app_id: "ff2",
        title: "Farm Frenzy 2 Co-op",
        game_url: "https://puzzle-games.com/game/Farm%20Frenzy%202",
        ota_url: "https://crystal-coop.yousefmsmsallah.workers.dev/mod/ff2.js",
        save_hosts: &["htmlgames.com", "puzzle-games.com"],
        asset_name_win: "Farm-Frenzy-2-Coop-win-x64.exe",
        asset_name_linux: "Farm-Frenzy-2-Coop-x86_64.AppImage",
        fallback_mod_js: FALLBACK_MOD_JS,
        version: env!("CARGO_PKG_VERSION"),
    })
}
