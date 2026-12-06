use std::path::Path;

/// Comprehensive Brave-Shields-style ad, pre-roll, popup, and tracker blocklist.
/// Never blocks legitimate game hosts (friv.com, puzzle-games.com, htmlgames.com, workers.dev).
pub const AD_BLOCK_DOMAINS: &[&str] = &[
    "yollamedia.com",
    "googlesyndication.com",
    "doubleclick.net",
    "googleadservices.com",
    "adservice.google.com",
    "imasdk.googleapis.com",
    "googletagmanager.com",
    "google-analytics.com",
    "adfreegames.com",
    "taboola.com",
    "outbrain.com",
    "criteo.com",
    "criteo.net",
    "pubmatic.com",
    "rubiconproject.com",
    "openx.net",
    "adnxs.com",
    "casalemedia.com",
    "amazon-adsystem.com",
    "moatads.com",
    "2mdn.net",
    "adsafeprotected.com",
    "quantserve.com",
    "scorecardresearch.com",
    "hotjar.com",
    "clarity.ms",
    "adinplay.com",
    "adsterra.com",
    "propellerads.com",
    "popads.net",
    "mgid.com",
    "gamemonetize.com",
    "gamedistribution.com",
    "fundingchoicesmessages.google.com",
    "consent.cookiebot.com",
    "cmp.quantcast.com",
    "privacy-mgmt.com",
    "smartadserver.com",
    "lijit.com",
    "sharethrough.com",
    "indexww.com",
    "33across.com",
    "yieldmo.com",
    "bidswitch.net",
    "id5-sync.com",
    "gumgum.com",
    "teads.tv",
    "spotxchange.com",
    "springserve.com",
    "prebid.org",
    "adform.net",
    "adroll.com",
    "revcontent.com",
    "zemanta.com",
    "mediavine.com",
    "adthrive.com",
    "ezoic.net",
    "playwire.com",
    "snigelweb.com",
    "freestar.com",
    "nitropay.com",
    "venatusmedia.com",
    "connect.facebook.net",
    "ads-twitter.com",
];

fn extract_host(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .or_else(|| url.strip_prefix("//"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let host_port = authority.rsplit('@').next()?;
    let host = host_port.split(':').next()?;
    if host.is_empty() {
        None
    } else {
        Some(host.to_ascii_lowercase())
    }
}

pub fn is_blocked_url(url: &str) -> bool {
    let Some(host) = extract_host(url) else {
        return false;
    };
    AD_BLOCK_DOMAINS.iter().any(|domain| {
        host == *domain
            || (host.len() > domain.len()
                && host.ends_with(domain)
                && host.as_bytes()[host.len() - domain.len() - 1] == b'.')
    })
}

/// Native WebKitGTK Content Blocker (identical mechanism to Safari/Brave network filtering).
/// Compiles the JSON rule list in WebKit's C++ engine, attaches it to the WebView's
/// UserContentManager, and then invokes `on_ready()` so the page loads with shields already up.
#[cfg(target_os = "linux")]
pub fn install_native_blocker<F>(webview: &wry::WebView, data_dir: &Path, on_ready: F)
where
    F: FnOnce() + 'static,
{
    use glib::translate::ToGlibPtr;
    use std::ffi::CString;
    use webkit2gtk::WebViewExt;
    use wry::WebViewExtUnix;

    let wk = webview.webview();
    let Some(ucm) = wk.user_content_manager() else {
        on_ready();
        return;
    };

    let filter_dir = data_dir.join("filters");
    let _ = std::fs::create_dir_all(&filter_dir);

    let mut rules = Vec::with_capacity(AD_BLOCK_DOMAINS.len());
    for domain in AD_BLOCK_DOMAINS {
        let escaped = domain.replace('.', "\\\\.");
        rules.push(format!(
            "{{\"trigger\":{{\"url-filter\":\"^https?://([a-z0-9-]+\\\\.)*{escaped}\"}},\"action\":{{\"type\":\"block\"}}}}"
        ));
    }
    let json = format!("[{}]", rules.join(","));

    let Ok(path_c) = CString::new(filter_dir.to_string_lossy().as_bytes()) else {
        on_ready();
        return;
    };
    let id_c = CString::new("brave-shield-v1").unwrap();

    struct FilterCtx {
        ucm: webkit2gtk::UserContentManager,
        on_ready: Option<Box<dyn FnOnce()>>,
    }

    unsafe extern "C" fn on_saved(
        source: *mut glib::gobject_ffi::GObject,
        res: *mut gio_sys::GAsyncResult,
        user_data: glib::ffi::gpointer,
    ) {
        let mut ctx = Box::from_raw(user_data as *mut FilterCtx);
        let mut err: *mut glib::ffi::GError = std::ptr::null_mut();
        let filter = webkit2gtk_sys::webkit_user_content_filter_store_save_finish(
            source as *mut webkit2gtk_sys::WebKitUserContentFilterStore,
            res,
            &mut err,
        );
        if !err.is_null() {
            glib::ffi::g_error_free(err);
        }
        if !filter.is_null() {
            webkit2gtk_sys::webkit_user_content_manager_add_filter(
                ctx.ucm.to_glib_none().0,
                filter,
            );
            webkit2gtk_sys::webkit_user_content_filter_unref(filter);
        }
        if let Some(cb) = ctx.on_ready.take() {
            cb();
        }
    }

    let ctx = Box::new(FilterCtx {
        ucm,
        on_ready: Some(Box::new(on_ready)),
    });

    unsafe {
        let store = webkit2gtk_sys::webkit_user_content_filter_store_new(path_c.as_ptr());
        let gbytes = glib::ffi::g_bytes_new(json.as_ptr() as *const _, json.len());
        webkit2gtk_sys::webkit_user_content_filter_store_save(
            store,
            id_c.as_ptr(),
            gbytes,
            std::ptr::null_mut(),
            Some(on_saved),
            Box::into_raw(ctx) as glib::ffi::gpointer,
        );
        glib::ffi::g_bytes_unref(gbytes);
        glib::gobject_ffi::g_object_unref(store as *mut glib::gobject_ffi::GObject);
    }
}

/// Native Windows WebView2 network interceptor (blocks all ad/tracker subresources before fetch).
#[cfg(target_os = "windows")]
pub fn install_native_blocker<F>(webview: &wry::WebView, _data_dir: &Path, on_ready: F)
where
    F: FnOnce() + 'static,
{
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
    use webview2_com::{take_pwstr, WebResourceRequestedEventHandler};
    use windows_core::{w, PWSTR};
    use wry::WebViewExtWindows;

    let wv2 = webview.webview();
    let env = webview.environment();

    unsafe {
        let _ = wv2.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
        let mut token: i64 = 0;
        let _ = wv2.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let req = args.Request()?;
                let mut uri_ptr = PWSTR::null();
                req.Uri(&mut uri_ptr)?;
                let uri = take_pwstr(uri_ptr);
                if is_blocked_url(&uri) {
                    if let Ok(resp) = env.CreateWebResourceResponse(
                        None,
                        403,
                        w!("Blocked"),
                        w!("Content-Type: text/plain"),
                    ) {
                        let _ = args.SetResponse(&resp);
                    }
                }
                Ok(())
            })),
            &mut token,
        );
    }

    on_ready();
}

#[cfg(not(any(target_os = "linux", target_os = "windows")))]
pub fn install_native_blocker<F>(_webview: &wry::WebView, _data_dir: &Path, on_ready: F)
where
    F: FnOnce() + 'static,
{
    on_ready();
}
