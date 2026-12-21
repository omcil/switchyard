//! Sandboxed cards and plugins, web pages, screenshots, editors and other things at the edge of the system.
use crate::{drivers::words, store::*, vault};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, AtomicUsize, Ordering}, mpsc::channel, Mutex, OnceLock},
    time::Duration,
};
use tauri::{http, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// Addresses for cards and media carry a secret, so no web page can load them.
pub fn token(which: &str) -> String {
    static T: OnceLock<String> = OnceLock::new();
    sha(&format!("{}{which}", T.get_or_init(|| rand_hex(32))))[..32].to_string()
}
pub fn unescape(s: &str) -> String {
    let (b, mut o, mut i) = (s.as_bytes(), vec![], 0);
    while i < b.len() {
        match (b[i], s.get(i + 1..i + 3).and_then(|h| u8::from_str_radix(h, 16).ok())) {
            (b'%', Some(x)) => {
                o.push(x);
                i += 3;
            }
            (x, _) => {
                o.push(x);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&o).into()
}
fn mime(p: &str) -> &'static str {
    match p.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "html" | "htm" => "text/html; charset=utf-8",
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "woff2" => "font/woff2",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}
fn answer(code: u16, kind: &str, csp: &str, body: Vec<u8>) -> http::Response<Vec<u8>> {
    http::Response::builder().status(code).header("content-type", kind).header("content-security-policy", csp).header("x-content-type-options", "nosniff").header("cache-control", "no-store").body(body).unwrap()
}
const BRIDGE: &str = include_str!("../assets/card.js");

/// `card://` serves cards and plugin pages with their own strict policy. They run in a sandboxed
/// frame with an opaque origin, so they can't reach the app, its files or each other.
pub fn card_protocol(label: &str, url: &http::Uri) -> http::Response<Vec<u8>> {
    let none = |c| answer(c, "text/plain", "default-src 'none'", vec![]);
    let path = unescape(url.path().trim_start_matches('/'));
    let Some((t, rest)) = path.split_once('/') else { return none(404) };
    if label.starts_with("web-") || t != token("card") {
        return none(403);
    }
    let (body, net) = if let Some(p) = rest.strip_prefix("c/") {
        if vault::kind(p) != "card" {
            return none(404);
        }
        let Some(b) = vault::safe(p).ok().and_then(|f| fs::read(f).ok()) else { return none(404) };
        let net = granted(p, &b);
        (b, net)
    } else if let Some((id, f)) = rest.strip_prefix("p/").and_then(|r| r.split_once('/')) {
        let Some(b) = plugin_dir(id).ok().filter(|_| plugin_on(id)).and_then(|d| vault::safe_in(&d, f).ok()).and_then(|f| fs::read(f).ok()) else { return none(404) };
        if !mime(f).starts_with("text/html") {
            return answer(200, mime(f), "default-src 'none'", b);
        }
        (b, can(id, "network"))
    } else {
        return none(404);
    };
    let more = if net { " https:" } else { "" };
    // Plugin pages may load their own packaged files; `self` never matches an opaque origin.
    let own = if rest.starts_with("p/") { " http://card.localhost card:" } else { "" };
    let csp = format!("default-src 'none'; script-src 'unsafe-inline'{own}{more}; style-src 'unsafe-inline'{own}{more}; img-src data: blob:{own}{more}; font-src data:{own}{more}; media-src data: blob:{own}{more}; connect-src{}; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts allow-forms allow-modals allow-popups", if net { " https:" } else { " 'none'" });
    let html = format!("<script>{BRIDGE}</script>{}", String::from_utf8_lossy(&body));
    // The bridge goes first, but after a doctype so the page stays in standards mode.
    let html = match html.to_lowercase().find("<!doctype html>") { Some(i) => format!("<!doctype html>{}{}", &html[..i], &html[i + 15..]), None => format!("<!doctype html>{html}") };
    answer(200, "text/html; charset=utf-8", &csp, html.into_bytes())
}
/// `media://` shows pictures, sound and video to the app's own windows.
pub fn media_protocol(label: &str, url: &http::Uri) -> http::Response<Vec<u8>> {
    let none = |c| answer(c, "text/plain", "default-src 'none'", vec![]);
    let path = unescape(url.path().trim_start_matches('/'));
    let mut it = path.splitn(3, '/');
    let (t, k, p) = (it.next().unwrap_or(""), it.next().unwrap_or(""), it.next().unwrap_or(""));
    if label.starts_with("web-") || t != token("media") {
        return none(403);
    }
    let f = if k == "v" { vault::safe(p).ok() } else { Some(PathBuf::from(p)) };
    let m = mime(p);
    if !["image/", "video/", "audio/"].iter().any(|x| m.starts_with(x)) {
        return none(403);
    }
    match f.and_then(|f| fs::metadata(&f).ok().filter(|m| m.len() < 200_000_000).and_then(|_| fs::read(f).ok())) {
        Some(b) => answer(200, m, "default-src 'none'; style-src 'unsafe-inline'; sandbox", b),
        None => none(404),
    }
}

// ---------------------------------------------------------------- cards

pub fn card_get(p: &str) -> Value {
    read_json(&vault::card_data(p)).unwrap_or(json!({}))
}
pub fn card_set(p: &str, data: Value) -> Res<()> {
    if vault::kind(p) != "card" || !vault::safe(p)?.is_file() {
        return Err("That card is gone".into());
    }
    store_data(&vault::card_data(p), &data)?;
    core().emit("card", json!({ "p": p, "data": data }));
    Ok(())
}
fn store_data(f: &Path, v: &Value) -> Res<()> {
    let s = v.to_string();
    if !v.is_object() || s.len() > 2_000_000 {
        return Err("Card data must be an object of at most 2 MB".into());
    }
    atomic_write(f, s.as_bytes())
}
fn grants_file() -> PathBuf {
    vault::meta_dir().join("cards.json")
}
/// Network access belongs to one exact version of a card. A changed card has to ask again.
fn granted(p: &str, html: &[u8]) -> bool {
    let h = hex(ring::digest::digest(&ring::digest::SHA256, html).as_ref());
    read_json(&grants_file()).is_ok_and(|v| st(&v[vault::key(p)], "net") == h)
}
pub fn card_info(p: &str) -> Res {
    let b = fs::read(vault::safe(p)?).map_err(|e| e.to_string())?;
    let t = String::from_utf8_lossy(&b);
    Ok(json!({ "net": granted(p, &b), "wants": t.contains("https://"), "data": card_get(p) }))
}
pub fn card_grant(p: &str, on: bool) -> Res<()> {
    let b = fs::read(vault::safe(p)?).map_err(|e| e.to_string())?;
    let mut v = read_json(&grants_file()).unwrap_or(json!({}));
    v[vault::key(p)] = if on { json!({ "p": p, "net": hex(ring::digest::digest(&ring::digest::SHA256, &b).as_ref()) }) } else { Value::Null };
    write_json(&grants_file(), &v)
}
/// Calls from a sandboxed page. `plugin` is empty for an ordinary card.
pub fn card_call(p: &str, plugin: &str, method: &str, a: &Value) -> Res {
    if plugin.is_empty() {
        return match method {
            "get" => Ok(card_get(p)),
            "set" => card_set(p, a.clone()).map(|_| Value::Null),
            _ => Err("Cards can't do that".into()),
        };
    }
    let need_perm = match method {
        "get" | "set" | "config" => "",
        "notes.list" | "notes.read" => "notes:read",
        "notes.create" => "notes:write",
        "notify" => "notify",
        _ => return Err("Plugins can't do that".into()),
    };
    if !plugin_on(plugin) || (!need_perm.is_empty() && !can(plugin, need_perm)) {
        return Err(format!("This plugin isn't allowed to do that ({need_perm})"));
    }
    let f = core().data.join("plugin-data").join(format!("{plugin}.json"));
    match method {
        "get" => Ok(read_json(&f).unwrap_or(json!({}))),
        "set" => store_data(&f, a).map(|_| Value::Null),
        "config" => Ok(core().get("/plugins")[plugin]["config"].clone()),
        "notes.list" => Ok(json!(vault::tree().iter().filter(|t| st(t, "k") == "note").map(|t| t["p"].clone()).collect::<Vec<_>>())),
        "notes.read" => {
            let p = need(a, "path")?;
            if vault::kind(p) != "note" {
                return Err("Only notes can be read".into());
            }
            fs::read_to_string(vault::safe(p)?).map(|t| json!(t)).map_err(|e| e.to_string())
        }
        "notes.create" => vault::create("", need(a, "title")?, ".md", st(a, "text")).map(|p| json!(p)),
        _ => {
            notify("done", &clip(need(a, "title")?, 80), st(a, "text"), "", false);
            Ok(Value::Null)
        }
    }
}

// ---------------------------------------------------------------- plugins

const PERMS: [&str; 4] = ["network", "notes:read", "notes:write", "notify"];
const KINDS: [&str; 13] = ["html", "js", "css", "json", "md", "svg", "png", "jpg", "webp", "woff2", "flow", "txt", "mjs"];
fn plugin_dir(id: &str) -> Res<PathBuf> {
    if id.is_empty() || id.len() > 60 || !id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') {
        return Err("A plugin id can only use a-z, 0-9 and -".into());
    }
    Ok(core().data.join("plugins").join(id))
}
pub fn plugin_on(id: &str) -> bool {
    core().get("/plugins")[id]["on"] == true
}
fn can(id: &str, perm: &str) -> bool {
    core().get("/plugins")[id]["grants"].as_array().is_some_and(|a| a.iter().any(|x| x == perm))
}
fn manifest(d: &Path) -> Res {
    let m = read_json(&d.join("plugin.json"))?;
    plugin_dir(st(&m, "id"))?;
    need(&m, "name")?;
    if let Some(p) = m["permissions"].as_array().into_iter().flatten().find(|p| !PERMS.contains(&p.as_str().unwrap_or(""))) {
        return Err(format!("This plugin asks for an unknown permission: {p}"));
    }
    Ok(m)
}
pub fn plugins() -> Vec<Value> {
    let mut v: Vec<Value> = fs::read_dir(core().data.join("plugins"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let mut m = manifest(&e.path()).ok()?;
            let id = st(&m, "id").to_string();
            m["on"] = json!(plugin_on(&id));
            m["grants"] = core().get("/plugins")[&id]["grants"].clone();
            m["config"] = core().get("/plugins")[&id]["config"].clone();
            Some(m)
        })
        .collect();
    v.sort_by_key(|m| st(m, "name").to_lowercase());
    v
}
/// Installs from a folder or a .zip. It starts switched off until its permissions are accepted.
pub fn plugin_install(from: &str) -> Res {
    let src = PathBuf::from(from);
    let tmp = core().data.join("tmp").join(format!("plugin-{}", rand_hex(6)));
    let r = (|| -> Res {
        let dir = if src.is_dir() {
            src.clone()
        } else {
            vault::unpack(&src, &tmp)?;
            // Zips often hold one folder around everything.
            let only: Vec<_> = fs::read_dir(&tmp).map_err(|e| e.to_string())?.flatten().map(|e| e.path()).collect();
            if !tmp.join("plugin.json").exists() && only.len() == 1 { only[0].clone() } else { tmp.clone() }
        };
        let m = manifest(&dir)?;
        let to = plugin_dir(st(&m, "id"))?;
        let mut files = vec![];
        collect(&dir, &dir, &mut files, 0)?;
        if to.exists() {
            fs::remove_dir_all(&to).map_err(|e| e.to_string())?;
        }
        for (r, f) in files {
            let t = vault::safe_in(&to, &r)?;
            fs::create_dir_all(t.parent().unwrap()).and_then(|_| fs::copy(&f, &t)).map_err(|e| e.to_string())?;
        }
        Ok(m)
    })();
    let _ = fs::remove_dir_all(&tmp);
    let m = r?;
    set_plugin(st(&m, "id"), json!({ "on": false, "grants": [] }))?;
    Ok(m)
}
fn collect(base: &Path, d: &Path, out: &mut Vec<(String, PathBuf)>, depth: usize) -> Res<()> {
    for e in fs::read_dir(d).map_err(|e| e.to_string())?.flatten() {
        let (p, t) = (e.path(), e.file_type().map_err(|e| e.to_string())?);
        if t.is_dir() && depth < 6 {
            collect(base, &p, out, depth + 1)?;
        } else if t.is_file() {
            let r = p.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/");
            if !KINDS.contains(&r.rsplit('.').next().unwrap_or("").to_lowercase().as_str()) {
                return Err(format!("Plugins can't contain this kind of file: {r}"));
            }
            if out.len() >= 300 || e.metadata().map(|m| m.len()).unwrap_or(0) > 5_000_000 {
                return Err("This plugin is too large".into());
            }
            out.push((r, p));
        }
    }
    Ok(())
}
pub fn set_plugin(id: &str, patch: Value) -> Res<()> {
    let mut v = core().get("/plugins");
    if !v[id].is_object() {
        v[id] = json!({});
    }
    merge(&mut v[id], patch);
    core().replace("plugins", v)
}
pub fn plugin_remove(id: &str) -> Res<()> {
    let d = plugin_dir(id)?;
    if d.exists() {
        fs::remove_dir_all(d).map_err(|e| e.to_string())?;
    }
    let _ = fs::remove_file(core().data.join("plugin-data").join(format!("{id}.json")));
    let mut v = core().get("/plugins");
    v.as_object_mut().map(|o| o.remove(id));
    core().replace("plugins", v)
}
pub fn plugin_file(id: &str, f: &str) -> Res<String> {
    if !plugin_on(id) {
        return Err("This plugin is off".into());
    }
    fs::read_to_string(vault::safe_in(&plugin_dir(id)?, f)?).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- windows

const FRAMES: &str = include_str!("../assets/frames.js");
/// Opens an app window. Every window shows the same live sessions.
pub fn zoom() -> f64 {
    core().get("/appearance/scale").as_f64().unwrap_or(100.0).clamp(50.0, 250.0) / 100.0
}
pub fn app_window(open: &str) -> Res<String> {
    let app = &core().app;
    let label = if app.get_webview_window("main").is_none() { "main".to_string() } else { format!("win-{}", rand_hex(3)) };
    let saved = with_json("window.json", json!({}), |v| v.clone()).unwrap_or_default();
    let n = |k: &str, d: f64| saved[k].as_f64().unwrap_or(d);
    let url = if open.is_empty() { "index.html".to_string() } else { format!("index.html#{open}") };
    let back = |dark: bool| if dark { tauri::window::Color(23, 32, 29, 255) } else { tauri::window::Color(233, 239, 233, 255) };
    let theme = core().get("/appearance/theme");
    let quiet = std::env::var_os("SWITCHYARD_QUIET").is_some(); // for automated tests: never takes the keyboard
    let make = || WebviewWindowBuilder::new(app, &label, WebviewUrl::App(std::path::PathBuf::from(&url)))
        .title("Switchyard")
        .inner_size(n("w", 1320.0).max(480.0), n("h", 840.0).max(360.0))
        .min_inner_size(420.0, 320.0)
        .initialization_script_for_all_frames(FRAMES)
        .data_directory(core().data.join("webview"))
        .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,OptimizationHints,MediaRouter,Translate --disable-background-networking --disable-component-update --renderer-process-limit=3")
        .background_color(back(theme != "light"))
        .focused(!quiet)
        .on_navigation(|u| u.host_str() == Some("tauri.localhost") || u.scheme() == "tauri" || (cfg!(debug_assertions) && u.host_str() == Some("localhost")))
        .on_new_window(|u, _| {
            let _ = open_url(u.as_str());
            tauri::webview::NewWindowResponse::Deny
        })
        .disable_drag_drop_handler()
        .maximized(label == "main" && saved["max"] == true);
    // Right after a crash, the old browser processes need a few seconds to end. A window that joins them ends with them.
    if app.webview_windows().is_empty() { settle(80) }
    let mut tries = 0;
    let w = loop {
        match make().build() {
            Ok(w) => break w,
            Err(e) if tries < 40 && e.to_string().contains("0x800700AA") => {
                tries += 1;
                std::thread::sleep(std::time::Duration::from_millis(250));
            }
            Err(e) => return Err(e.to_string()),
        }
    };
    if zoom() != 1.0 {
        let _ = w.set_zoom(zoom());
    }
    watch(&w);
    if theme != "light" && theme != "dark" && w.theme().is_ok_and(|t| t == tauri::Theme::Light) {
        let _ = w.set_background_color(Some(back(false)));
    }
    if !quiet {
        let _ = w.set_focus();
    }
    Ok(label)
}
/// A web page in its own window, with no access to the app.
pub fn page_window(url: &str, private: bool, w: f64, h: f64) -> Res<String> {
    let u: tauri::Url = url.parse().map_err(|_| "That is not a web address")?;
    if !["http", "https"].contains(&u.scheme()) {
        return Err("Only http and https pages can be opened".into());
    }
    let label = format!("web-{}", rand_hex(4));
    WebviewWindowBuilder::new(&core().app, &label, WebviewUrl::External(u.clone()))
        .title(u.host_str().unwrap_or("Page"))
        .inner_size(w.clamp(280.0, 2400.0), h.clamp(240.0, 1600.0))
        .incognito(private)
        .data_directory(core().data.join(if private { "webview-private" } else { "webview-pages" }))
        .devtools(true)
        // Named here because the default would turn SmartScreen off.
        .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI --disable-component-update")
        .focused(std::env::var_os("SWITCHYARD_QUIET").is_none())
        .on_navigation(|u| ["http", "https", "about", "data", "blob"].contains(&u.scheme()))
        .on_document_title_changed(|w, t| { let _ = w.set_title(&t); })
        .build()
        .map_err(|e| e.to_string())?;
    Ok(label)
}
pub fn devtools(label: &str) -> Res<()> {
    core().app.get_webview_window(label).ok_or("That window is closed")?.open_devtools();
    Ok(())
}
/// Shows a Windows notification; a click on it opens the item. Windows only takes them from an installed program.
#[cfg(windows)]
pub fn toast(title: &str, body: &str, target: &str) -> Res<()> {
    use windows::{core::HSTRING, Data::Xml::Dom::XmlDocument, Foundation::TypedEventHandler, UI::Notifications::*};
    // One notifier for all. The newest few messages are held, because a click is only reported while its message lives.
    static NOTIFIER: OnceLock<ToastNotifier> = OnceLock::new();
    static SHOWN: Mutex<std::collections::VecDeque<(ToastNotification, i64)>> = Mutex::new(std::collections::VecDeque::new());
    let e = |e: windows::core::Error| e.message();
    let text = |s: &str| s.chars().filter(|c| !c.is_control() || *c == '\n').collect::<String>().replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;");
    let x = XmlDocument::new().map_err(e)?;
    x.LoadXml(&HSTRING::from(format!("<toast><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual></toast>", text(title), text(body)))).map_err(e)?;
    let t = ToastNotification::CreateToastNotification(&x).map_err(e)?;
    let p = target.to_string();
    let click = t.Activated(&TypedEventHandler::new(move |_, _| {
        let p = p.clone();
        std::thread::spawn(move || crate::show_item(&p));
        Ok(())
    }))
    .map_err(e)?;
    if NOTIFIER.get().is_none() {
        let _ = NOTIFIER.set(ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(core().app.config().identifier.as_str())).map_err(e)?);
    }
    NOTIFIER.get().unwrap().Show(&t).map_err(e)?;
    let mut g = SHOWN.lock().unwrap();
    g.push_back((t, click));
    if g.len() > 8 {
        // Windows keeps three handles for a click handler until it is taken off.
        if let Some((old, click)) = g.pop_front() {
            let _ = old.RemoveActivated(click);
        }
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn toast(_: &str, _: &str, _: &str) -> Res<()> {
    Ok(())
}
/// Whether Windows starts the app when the user signs in, and a way to change it. The uninstaller removes the entry too.
#[cfg(windows)]
pub fn autostart(set: Option<bool>) -> Res<bool> {
    use windows::{core::{w, HSTRING}, Win32::{Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS}, System::Registry::*}};
    let (key, name) = (w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run"), w!("Switchyard"));
    let r = match set {
        Some(true) => {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let v = HSTRING::from(format!("\"{}\" --hidden", exe.display()));
            unsafe { RegSetKeyValueW(HKEY_CURRENT_USER, key, name, REG_SZ.0, Some(v.as_ptr() as _), (v.len() as u32 + 1) * 2) }
        }
        Some(false) => unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, key, name) },
        None => ERROR_SUCCESS,
    };
    if r != ERROR_SUCCESS && r != ERROR_FILE_NOT_FOUND {
        return Err(format!("Windows refused the change: {}", r.to_hresult().message()));
    }
    Ok(unsafe { RegGetValueW(HKEY_CURRENT_USER, key, name, RRF_RT_REG_SZ, None, None, None) } == ERROR_SUCCESS)
}
#[cfg(not(windows))]
pub fn autostart(_: Option<bool>) -> Res<bool> {
    Ok(false)
}
/// A PNG of what a window shows.
#[cfg(windows)]
pub fn shot(w: &WebviewWindow) -> Res<String> {
    use base64::Engine;
    use webview2_com::{CapturePreviewCompletedHandler, Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG};
    use windows::Win32::{System::Com::{STREAM_SEEK_END, STREAM_SEEK_SET}, UI::Shell::SHCreateMemStream};
    let (tx, rx) = channel::<Res<Vec<u8>>>();
    w.with_webview(move |v| unsafe {
        let tx2 = tx.clone();
        let r = (|| -> windows::core::Result<()> {
            let core = v.controller().CoreWebView2()?;
            let s = SHCreateMemStream(None).ok_or_else(windows::core::Error::empty)?;
            let s2 = s.clone();
            core.CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, &s, &CapturePreviewCompletedHandler::create(Box::new(move |r| {
                let read = || -> windows::core::Result<Vec<u8>> {
                    r?;
                    let mut n = 0u64;
                    s2.Seek(0, STREAM_SEEK_END, Some(&mut n))?;
                    s2.Seek(0, STREAM_SEEK_SET, None)?;
                    let mut b = vec![0u8; n as usize];
                    let mut got = 0u32;
                    s2.Read(b.as_mut_ptr() as _, n as u32, Some(&mut got)).ok()?;
                    b.truncate(got as usize);
                    Ok(b)
                };
                let _ = tx2.send(read().map_err(|e| e.to_string()));
                Ok(())
            })))
        })();
        if let Err(e) = r {
            let _ = tx.send(Err(e.to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    rx.recv_timeout(Duration::from_secs(10)).map_err(|_| "The screenshot took too long")?.map(|b| B64.encode(b))
}
#[cfg(not(windows))]
pub fn shot(_: &WebviewWindow) -> Res<String> {
    Err("Screenshots need Windows".into())
}
/// A crash of the browser engine leaves a copy of its memory: about 34 MB, with text from the window in it.
/// Nothing else removes those, so each start does.
pub fn drop_dumps() {
    for d in ["webview", "webview-pages", "webview-private"] {
        let Ok(l) = fs::read_dir(core().data.join(d).join("EBWebView/Crashpad/reports")) else { continue };
        for f in l.flatten().filter(|f| f.path().extension().is_some_and(|e| e == "dmp")) {
            let _ = fs::remove_file(f.path());
        }
    }
}
/// Waits until no browser process holds the interface's folder any more.
pub fn settle(tenths: u32) {
    let lock = core().data.join("webview/EBWebView/lockfile");
    for _ in 0..tenths {
        if !cfg!(windows) || !fs::OpenOptions::new().write(true).open(&lock).is_err_and(|e| e.raw_os_error() == Some(32)) { break }
        std::thread::sleep(Duration::from_millis(100));
    }
}
pub static REBUILDING: AtomicBool = AtomicBool::new(false);
/// The interface runs in WebView2's own processes. If those end, the window would stay blank, so it is made again.
/// Agents, terminals and workflows live in this process and go on.
#[cfg(windows)]
fn watch(w: &WebviewWindow) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
    static TRIES: AtomicUsize = AtomicUsize::new(0);
    let win = w.clone();
    let _ = w.with_webview(move |v| unsafe {
        let Ok(c) = v.controller().CoreWebView2() else { return };
        // A browser process left over from a crash would block the next start for a minute.
        let mut pid = 0;
        if c.BrowserProcessId(&mut pid).is_ok() { adopt_pid(pid) }
        let mut token = 0;
        let _ = c.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |view, e| {
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                if let Some(e) = e { e.ProcessFailedKind(&mut kind)? }
                if kind.0 < 4 { log(&format!("{}: browser process problem {}", win.label(), kind.0)) }
                if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
                    if let Some(v) = view { v.Reload()? }
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED && win.label() != "main" {
                    let _ = win.destroy();
                } else if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED && TRIES.fetch_add(1, Ordering::SeqCst) < 5 {
                    let win = win.clone();
                    std::thread::spawn(move || {
                        REBUILDING.store(true, Ordering::SeqCst);
                        let _ = win.destroy();
                        for _ in 0..40 {
                            std::thread::sleep(Duration::from_millis(100));
                            if core().app.get_webview_window("main").is_none() { break }
                        }
                        if let Err(e) = app_window("") { log(&format!("window: {e}")) }
                        REBUILDING.store(false, Ordering::SeqCst);
                    });
                }
                Ok(())
            })),
            &mut token,
        );
    });
}
#[cfg(not(windows))]
fn watch(_: &WebviewWindow) {}
/// Lets WebView2 give memory back while a window is hidden or minimized.
#[cfg(windows)]
pub fn low_memory(w: &WebviewWindow, on: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use windows::core::Interface;
    let _ = w.with_webview(move |v| unsafe {
        if let Ok(c) = v.controller().CoreWebView2().and_then(|c| c.cast::<ICoreWebView2_19>()) {
            let _ = c.SetMemoryUsageTargetLevel(if on { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW } else { COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL });
        }
    });
}
#[cfg(not(windows))]
pub fn low_memory(_: &WebviewWindow, _: bool) {}

// ---------------------------------------------------------------- system

/// Opens a web or mail address in the user's own browser.
pub fn open_url(u: &str) -> Res<()> {
    let ok = ["http://", "https://", "mailto:"].iter().any(|s| u.to_lowercase().starts_with(s));
    if !ok || u.contains(['"', '\n', '\r', ' ']) {
        return Err("That address can't be opened".into());
    }
    let r = if cfg!(windows) { cmd("rundll32").args(["url.dll,FileProtocolHandler", u]).spawn() } else { cmd("xdg-open").arg(u).spawn() };
    r.map(|_| ()).map_err(|e| e.to_string())
}
pub fn editors() -> Vec<Value> {
    let mut v: Vec<Value> = [("code", "VS Code"), ("cursor", "Cursor"), ("zed", "Zed"), ("windsurf", "Windsurf"), ("subl", "Sublime Text")].iter().filter(|e| which(e.0).is_some()).map(|e| json!({ "id": e.0, "name": e.1 })).collect();
    if !core().get("/general/editorCmd").as_str().unwrap_or("").is_empty() {
        v.push(json!({ "id": "custom", "name": "My editor" }));
    }
    v.push(json!({ "id": "explorer", "name": if cfg!(windows) { "File Explorer" } else { "File manager" } }));
    v
}
pub fn open_in(editor: &str, path: &Path) -> Res<()> {
    if !path.exists() {
        return Err("That is no longer there".into());
    }
    let p = path.to_string_lossy().replace('/', if cfg!(windows) { "\\" } else { "/" });
    let mut c = match editor {
        "explorer" if cfg!(windows) => {
            use std::os::windows::process::CommandExt;
            let mut c = cmd("explorer");
            if path.is_dir() { c.arg(&p); } else { c.raw_arg(format!("/select,\"{p}\"")); }
            c
        }
        "explorer" => { let mut c = cmd("xdg-open"); c.arg(if path.is_dir() { path } else { path.parent().unwrap_or(path) }); c }
        "custom" => {
            let s = core().get("/general/editorCmd");
            let w = words(s.as_str().unwrap_or(""));
            let (exe, rest) = w.split_first().ok_or("Set your editor's command in Settings first")?;
            let mut c = cmd(which(exe).ok_or_else(|| format!("{exe} was not found"))?);
            if rest.iter().any(|a| a.contains("{file}")) { c.args(rest.iter().map(|a| a.replace("{file}", &p))); } else { c.args(rest).arg(&p); }
            c
        }
        e => { let mut c = cmd(which(e).ok_or_else(|| format!("{e} was not found"))?); c.arg(&p); c }
    };
    c.spawn().map(|_| ()).map_err(|e| e.to_string())
}
/// Project files go to the Recycle Bin, never straight to nothing.
#[cfg(windows)]
pub fn recycle(p: &Path) -> Res<()> {
    use windows::{core::PCWSTR, Win32::UI::Shell::*};
    let mut w: Vec<u16> = p.to_string_lossy().replace('/', "\\").encode_utf16().collect();
    w.extend([0, 0]);
    let mut op = SHFILEOPSTRUCTW { wFunc: FO_DELETE, pFrom: PCWSTR(w.as_ptr()), fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI | FOF_WANTNUKEWARNING).0 as u16, ..Default::default() };
    let r = unsafe { SHFileOperationW(&mut op) };
    if r != 0 || op.fAnyOperationsAborted.as_bool() || p.exists() {
        return Err("Windows could not move that to the Recycle Bin".into());
    }
    Ok(())
}
#[cfg(not(windows))]
pub fn recycle(p: &Path) -> Res<()> {
    cmd("gio").args(["trash"]).arg(p).status().map_err(|e| e.to_string()).and_then(|s| if s.success() { Ok(()) } else { Err("Could not move that to the trash".into()) })
}
/// Opens Windows voice typing, which types into the focused field.
#[cfg(windows)]
pub fn voice_typing() -> Res<()> {
    use windows::Win32::UI::Input::KeyboardAndMouse::*;
    let k = |vk, up: bool| INPUT { r#type: INPUT_KEYBOARD, Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, dwFlags: if up { KEYEVENTF_KEYUP } else { KEYBD_EVENT_FLAGS(0) }, ..Default::default() } } };
    let keys = [k(VK_LWIN, false), k(VK_H, false), k(VK_H, true), k(VK_LWIN, true)];
    let n = unsafe { SendInput(&keys, std::mem::size_of::<INPUT>() as i32) };
    if n == 4 { Ok(()) } else { Err("Windows did not accept the shortcut. Press Win+H yourself.".into()) }
}
#[cfg(not(windows))]
pub fn voice_typing() -> Res<()> {
    Err("Voice typing needs Windows".into())
}
/// Hands a recording to the user's own speech program and returns what it prints.
pub fn transcribe(wav: &[u8]) -> Res<String> {
    let line = core().get("/voice/command").as_str().unwrap_or("").to_string();
    let w = words(&line);
    let (exe, rest) = w.split_first().ok_or("Set a speech command in Settings first")?;
    let f = core().data.join("tmp").join(format!("voice-{}.wav", rand_hex(4)));
    atomic_write(&f, wav)?;
    let p = f.to_string_lossy().to_string();
    let mut c = cmd(which(exe).ok_or_else(|| format!("{exe} was not found"))?);
    c.args(rest.iter().map(|a| a.replace("{file}", &p)));
    if !line.contains("{file}") {
        c.arg(&p);
    }
    let o = c.output();
    let _ = fs::remove_file(&f);
    let o = o.map_err(|e| e.to_string())?;
    if o.status.success() { Ok(String::from_utf8_lossy(&o.stdout).trim().into()) } else { Err(clip(String::from_utf8_lossy(&o.stderr).trim(), 300)) }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decodes_addresses() {
        assert_eq!(unescape("a%20b/%D7%A9%25"), "a b/ש%");
        assert_eq!(unescape("100%"), "100%");
    }
    #[test]
    fn refuses_odd_addresses() {
        for u in ["file:///C:/x", "javascript:alert(1)", "https://a b", "ms-settings:x", "https://a\"b"] {
            assert!(open_url(u).is_err(), "{u}");
        }
    }
}
