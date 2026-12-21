//! Shared state, settings, atomic files, bounded logs and small helpers.
use serde_json::{json, Map, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicU64, Ordering},
        Condvar, Mutex, OnceLock, RwLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager};

pub type Res<T = Value> = Result<T, String>;
pub const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

pub struct Core {
    pub app: AppHandle,
    pub data: PathBuf,
    settings: RwLock<Value>,
    rev: AtomicU64,
    rev_lock: Mutex<()>,
    rev_cv: Condvar,
    file_lock: Mutex<()>,
}
static CORE: OnceLock<Core> = OnceLock::new();
pub fn core() -> &'static Core {
    CORE.get().expect("core not started")
}

pub fn init(app: AppHandle) {
    let data = std::env::var_os("SWITCHYARD_DATA").map(PathBuf::from).unwrap_or_else(|| app.path().app_data_dir().expect("no data folder"));
    let _ = fs::create_dir_all(&data);
    let mut s = defaults(&app);
    // A separate data folder keeps everything inside it.
    if std::env::var_os("SWITCHYARD_DATA").is_some() {
        s["vault"] = json!(data.join("vault").to_string_lossy());
    }
    let f = data.join("settings.json");
    if let Some(v) = read_or_keep(&f) {
        merge(&mut s, v);
    }
    let _ = CORE.set(Core { app, data, settings: RwLock::new(s), rev: AtomicU64::new(1), rev_lock: Mutex::new(()), rev_cv: Condvar::new(), file_lock: Mutex::new(()) });
}

fn defaults(app: &AppHandle) -> Value {
    let docs = app.path().document_dir().unwrap_or_else(|_| PathBuf::from("."));
    json!({
        "vault": docs.join("Switchyard").to_string_lossy(),
        "general": { "provider": "", "model": "", "permission": "ask", "instructions": "", "editor": "", "editorCmd": "", "closeToTray": false, "onboarded": false },
        "appearance": { "theme": "system", "accent": "amber", "scale": 100, "font": 14, "opacity": 100, "wallpaper": "", "animated": false, "motion": "system", "contrast": false, "skin": "", "mascot": true, "grid": true },
        "canvas": { "snap": true, "guides": true, "minimap": true },
        "agents": { "max": 4, "idleMinutes": 5, "undo": true, "together": true },
        "providers": {}, "custom": [],
        "notifications": { "native": true, "done": true, "error": true, "ask": true, "schedule": true },
        "storage": { "trashDays": 30, "logKb": 512, "cacheMb": 50 },
        "terminal": { "shell": "", "custom": "", "scrollback": 3000, "font": 13 },
        "remote": { "enabled": false, "port": 4747 },
        "schedule": { "runMissedHours": 12 },
        "workflows": { "maxSteps": 40, "maxMinutes": 60, "maxTokens": 200000, "parallel": 3 },
        "voice": { "mode": "windows", "command": "" },
        "features": {}, "shortcuts": {}, "skillFolders": [], "plugins": {}
    })
}

pub fn merge(a: &mut Value, b: Value) {
    match (a, b) {
        (Value::Object(a), Value::Object(b)) => {
            for (k, v) in b {
                match a.get_mut(&k) {
                    Some(x) if x.is_object() && v.is_object() => merge(x, v),
                    _ => {
                        a.insert(k, v);
                    }
                }
            }
        }
        (a, b) => *a = b,
    }
}

impl Core {
    pub fn settings(&self) -> Value {
        self.settings.read().unwrap().clone()
    }
    /// Reads one setting by JSON pointer, e.g. `/agents/max`.
    pub fn get(&self, ptr: &str) -> Value {
        self.settings.read().unwrap().pointer(ptr).cloned().unwrap_or(Value::Null)
    }
    pub fn patch(&self, p: Value) -> Res<()> {
        let s = {
            let mut s = self.settings.write().unwrap();
            merge(&mut s, p);
            s.clone()
        };
        write_json(&self.data.join("settings.json"), &s)?;
        self.emit("settings", s);
        Ok(())
    }
    /// Replaces one top-level key, so entries can also be removed.
    pub fn replace(&self, key: &str, v: Value) -> Res<()> {
        let s = {
            let mut s = self.settings.write().unwrap();
            s[key] = v;
            s.clone()
        };
        write_json(&self.data.join("settings.json"), &s)?;
        self.emit("settings", s);
        Ok(())
    }
    /// Sends an event to the app's own windows, never to a web page window.
    pub fn emit(&self, ev: &str, v: Value) {
        for label in self.app.webview_windows().keys() {
            if !label.starts_with("web-") {
                let _ = self.app.emit_to(label.as_str(), ev, &v);
            }
        }
        self.bump();
    }
    pub fn bump(&self) {
        let _g = self.rev_lock.lock().unwrap();
        self.rev.fetch_add(1, Ordering::SeqCst);
        self.rev_cv.notify_all();
    }
    pub fn rev(&self) -> u64 {
        self.rev.load(Ordering::SeqCst)
    }
    pub fn wait_rev(&self, since: u64, ms: u64) -> u64 {
        let g = self.rev_lock.lock().unwrap();
        let _g = self.rev_cv.wait_timeout_while(g, Duration::from_millis(ms), |_| self.rev() <= since);
        self.rev()
    }
}

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
pub fn rand_hex(bytes: usize) -> String {
    use ring::rand::SecureRandom;
    let mut b = vec![0u8; bytes];
    ring::rand::SystemRandom::new().fill(&mut b).expect("no randomness");
    hex(&b)
}
pub fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}
pub fn sha(s: &str) -> String {
    hex(ring::digest::digest(&ring::digest::SHA256, s.as_bytes()).as_ref())
}

/// Compares two secrets without stopping at the first difference.
pub fn same(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |x, (a, b)| x | (a ^ b)) == 0
}

/// What this app wrote lately, so its own changes are not mistaken for someone else's.
static WROTE: Mutex<Vec<(PathBuf, i64)>> = Mutex::new(vec![]);
pub fn is_ours(p: &Path, m: i64) -> bool {
    WROTE.lock().unwrap().iter().any(|w| w.1 == m && w.0 == p)
}
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Res<()> {
    let dir = path.parent().ok_or("no parent folder")?;
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let tmp = dir.join(format!(".sy-{}.tmp", rand_hex(6)));
    let r = (|| {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, path)
    })();
    if r.is_err() {
        let _ = fs::remove_file(&tmp);
    } else if let Ok(m) = fs::metadata(path) {
        let mut w = WROTE.lock().unwrap();
        if w.len() > 400 {
            w.clear();
        }
        w.push((path.to_path_buf(), crate::vault::mtime(&m)));
    }
    r.map_err(|e: std::io::Error| format!("Could not save {}: {e}", path.display()))
}
pub fn read_json(path: &Path) -> Res {
    serde_json::from_slice(&fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?).map_err(|e| format!("{} is not valid JSON: {e}", path.display()))
}
pub fn write_json(path: &Path, v: &Value) -> Res<()> {
    atomic_write(path, serde_json::to_string_pretty(v).unwrap().as_bytes())
}
/// Keeps a copy of a damaged file, so the next save doesn't wipe what is still in it.
fn read_or_keep(p: &Path) -> Option<Value> {
    let r = read_json(p).ok();
    if r.is_none() && p.exists() {
        let _ = fs::copy(p, p.with_extension("damaged.json"));
    }
    r
}
/// Loads a small JSON list or map, changes it and saves it, one caller at a time.
pub fn with_json<T>(name: &str, empty: Value, f: impl FnOnce(&mut Value) -> T) -> Res<T> {
    let _g = core().file_lock.lock().unwrap();
    let p = core().data.join(name);
    let mut v = read_or_keep(&p).unwrap_or(empty);
    let before = v.clone();
    let r = f(&mut v);
    if v != before {
        write_json(&p, &v)?;
    }
    Ok(r)
}

/// Hides things that look like keys before text reaches a log.
pub fn redact(s: &str) -> String {
    const MARKS: [&str; 11] = ["sk-", "ghp_", "gho_", "github_pat_", "AIza", "xai-", "xox", "AKIA", "eyJ", "hf_", "glpat-"];
    let sep = |c: char| c.is_whitespace() || "\"',;=&".contains(c);
    let mut out = String::with_capacity(s.len());
    let mut next_secret = false;
    for part in s.split_inclusive(sep) {
        let body = part.trim_end_matches(sep);
        if body.len() > 11 && (next_secret || MARKS.iter().any(|m| body.starts_with(m))) {
            out.push_str("[redacted]");
            out.push_str(&part[body.len()..]);
        } else {
            out.push_str(part);
        }
        if !body.is_empty() {
            next_secret = body.eq_ignore_ascii_case("bearer") || body.eq_ignore_ascii_case("x-api-key:");
        }
    }
    out
}
pub fn log(msg: &str) {
    let Some(c) = CORE.get() else { return };
    let p = c.data.join("logs").join("switchyard.log");
    let _ = fs::create_dir_all(p.parent().unwrap());
    let cap = c.get("/storage/logKb").as_u64().unwrap_or(512).clamp(64, 8192) * 1024;
    if fs::metadata(&p).map(|m| m.len() > cap).unwrap_or(false) {
        let _ = fs::rename(&p, p.with_extension("old.log"));
    }
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&p) {
        let _ = writeln!(f, "{} {}", chrono::Local::now().format("%Y-%m-%d %H:%M:%S"), redact(msg).replace('\n', " ⏎ "));
    }
}

// Credentials live in the operating system's store only.
fn entry(name: &str) -> Res<keyring::Entry> {
    // A copy with its own data folder keeps its own keys too.
    let who = match std::env::var("SWITCHYARD_DATA") {
        Ok(d) => format!("Switchyard in {d}"),
        Err(_) => "Switchyard".into(),
    };
    keyring::Entry::new(&who, name).map_err(|e| e.to_string())
}
pub fn secret_get(name: &str) -> Option<String> {
    entry(name).ok()?.get_password().ok()
}
pub fn secret_set(name: &str, v: &str) -> Res<()> {
    let e = entry(name)?;
    if !v.is_empty() {
        return e.set_password(v).map_err(|e| e.to_string());
    }
    match e.delete_credential() {
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

/// A child process with no console window of its own.
pub fn cmd(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    c
}
pub fn kill_tree(pid: u32) {
    #[cfg(windows)]
    let _ = cmd("taskkill").args(["/T", "/F", "/PID", &pid.to_string()]).output();
    #[cfg(not(windows))]
    let _ = cmd("kill").args(["-9", &pid.to_string()]).output();
}

/// Ties a child to this process, so agents end with the app even if it crashes.
#[cfg(windows)]
pub fn adopt(child: &std::process::Child) {
    use std::os::windows::io::AsRawHandle;
    join(windows::Win32::Foundation::HANDLE(child.as_raw_handle()));
}
/// The same for a process known by its id, such as WebView2's browser process.
#[cfg(windows)]
pub fn adopt_pid(pid: u32) {
    use windows::Win32::{Foundation::CloseHandle, System::Threading::*};
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid) {
            join(h);
            let _ = CloseHandle(h);
        }
    }
}
#[cfg(windows)]
fn join(h: windows::Win32::Foundation::HANDLE) {
    use windows::Win32::{Foundation::HANDLE, System::JobObjects::*};
    static JOB: OnceLock<isize> = OnceLock::new();
    let job = *JOB.get_or_init(|| unsafe {
        let Ok(j) = CreateJobObjectW(None, None) else { return 0 };
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        let _ = SetInformationJobObject(j, JobObjectExtendedLimitInformation, &info as *const _ as _, std::mem::size_of_val(&info) as u32);
        j.0 as isize
    });
    if job != 0 {
        unsafe {
            let _ = AssignProcessToJobObject(HANDLE(job as _), h);
        }
    }
}
#[cfg(not(windows))]
pub fn adopt(_: &std::process::Child) {}

pub fn which(name: &str) -> Option<PathBuf> {
    let p = Path::new(name);
    if p.is_absolute() {
        return p.is_file().then(|| p.to_path_buf());
    }
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).map(PathBuf::from).unwrap_or_default();
    let mut dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    dirs.extend([".local/bin", ".opencode/bin", ".bun/bin", ".cargo/bin"].iter().map(|d| home.join(d)));
    if let Some(a) = std::env::var_os("APPDATA") {
        dirs.push(PathBuf::from(a).join("npm"));
    }
    let exts: &[&str] = if cfg!(windows) { &[".exe", ".cmd", ".bat"] } else { &[""] };
    dirs.iter().flat_map(|d| exts.iter().map(move |e| d.join(format!("{name}{e}")))).find(|f| f.is_file())
}
/// npm's `.cmd` shims cannot take multi-line arguments, so use the program they point at.
pub fn unshim(p: &Path) -> (PathBuf, Vec<String>) {
    if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd")) {
        if let (Ok(t), Some(dir)) = (fs::read_to_string(p), p.parent()) {
            for q in t.split('"') {
                let Some(rest) = q.strip_prefix("%dp0%\\").or_else(|| q.strip_prefix("%~dp0\\")) else { continue };
                let f = dir.join(rest);
                if !f.is_file() || rest.eq_ignore_ascii_case("node.exe") {
                    continue;
                }
                let ext = f.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                if ext == "exe" {
                    return (f, vec![]);
                }
                if let (true, Some(node)) = (matches!(ext.as_str(), "js" | "mjs" | "cjs" | ""), which("node")) {
                    return (node, vec![f.to_string_lossy().into()]);
                }
            }
        }
    }
    (p.to_path_buf(), vec![])
}

pub fn st<'a>(v: &'a Value, k: &str) -> &'a str {
    v.get(k).and_then(Value::as_str).unwrap_or("")
}
pub fn need<'a>(v: &'a Value, k: &str) -> Res<&'a str> {
    v.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).ok_or_else(|| format!("Missing “{k}”"))
}
pub fn clip(s: &str, n: usize) -> String {
    match s.char_indices().nth(n) {
        None => s.into(),
        Some((i, _)) => format!("{}…", &s[..i]),
    }
}
pub fn obj(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}

/// Adds to the inbox and shows a native notification when no window is in front.
pub fn notify(kind: &str, title: &str, body: &str, target: &str, muted: bool) {
    let c = core();
    let item = json!({ "id": rand_hex(6), "ts": now(), "kind": kind, "title": title, "body": clip(body, 240), "target": target, "read": false });
    let _ = with_json("inbox.json", json!([]), |v| {
        if let Some(a) = v.as_array_mut() {
            a.insert(0, item.clone());
            a.truncate(200);
        }
    });
    c.emit("inbox", item);
    let on = c.get("/notifications/native").as_bool().unwrap_or(true) && c.get(&format!("/notifications/{kind}")).as_bool().unwrap_or(true);
    let focused = c.app.webview_windows().values().any(|w| w.is_focused().unwrap_or(false));
    if on && !muted && !focused {
        if let Err(e) = crate::web::toast(title, &clip(body, 160), target) {
            log(&format!("notification: {e}"));
        }
    }
}

pub struct TurnStat<'a> {
    pub provider: &'a str,
    pub model: &'a str,
    pub title: &'a str,
    pub ok: bool,
    pub ms: i64,
    pub tin: u64,
    pub tout: u64,
    pub cost: f64,
}
/// Local totals only. Nothing is sent anywhere.
pub fn record_turn(t: TurnStat) {
    let day = chrono::Local::now().format("%Y-%m-%d").to_string();
    let _ = with_json("stats.json", json!({ "days": {}, "recent": [] }), |v| {
        let d = &mut v["days"][&day][t.provider];
        if !d.is_object() {
            *d = json!({ "ok": 0, "fail": 0, "in": 0, "out": 0, "cost": 0.0, "ms": 0 });
        }
        let k = if t.ok { "ok" } else { "fail" };
        d[k] = json!(d[k].as_u64().unwrap_or(0) + 1);
        d["in"] = json!(d["in"].as_u64().unwrap_or(0) + t.tin);
        d["out"] = json!(d["out"].as_u64().unwrap_or(0) + t.tout);
        d["cost"] = json!(d["cost"].as_f64().unwrap_or(0.0) + t.cost);
        d["ms"] = json!(d["ms"].as_i64().unwrap_or(0) + t.ms);
        if let Some(days) = v["days"].as_object_mut() {
            while days.len() > 400 {
                let k = days.keys().min().unwrap().clone();
                days.remove(&k);
            }
        }
        if let Some(r) = v["recent"].as_array_mut() {
            r.insert(0, json!({ "ts": now(), "provider": t.provider, "model": t.model, "title": t.title, "ok": t.ok, "ms": t.ms, "in": t.tin, "out": t.tout, "cost": t.cost }));
            r.truncate(200);
        }
    });
}

pub fn dir_size(p: &Path) -> u64 {
    let Ok(rd) = fs::read_dir(p) else { return 0 };
    rd.flatten()
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_size(&e.path()),
            Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn redacts_keys_but_not_words() {
        let r = redact("key=sk-abcdefghijklmnop Authorization: Bearer abcdef0123456789 skating plain");
        assert!(!r.contains("abcdefghijklmnop") && !r.contains("abcdef0123456789"), "{r}");
        assert!(r.contains("skating plain"));
    }
    #[test]
    fn merge_keeps_unmentioned_keys() {
        let mut a = json!({ "a": { "b": 1, "c": 2 } });
        merge(&mut a, json!({ "a": { "b": 3 } }));
        assert_eq!(a, json!({ "a": { "b": 3, "c": 2 } }));
    }
    #[test]
    fn clip_respects_characters() {
        assert_eq!(clip("שלום עולם", 4), "שלום…");
        assert_eq!(clip("abc", 4), "abc");
    }
}
