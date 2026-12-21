//! Provider adapters. Each one speaks an interface the provider publishes:
//! ACP over stdio, Claude Code's stream-json, `codex exec --json`, a plain command, or OpenAI-style HTTP.
use crate::{
    agents::{compose, instructions, Chat, Cx, Msg, Prompt, TurnEnd},
    hooks,
    store::*,
    together::{self, How, Touch},
    tools,
};
use base64::Engine;
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, Stdio},
    sync::{atomic::{AtomicU64, Ordering}, mpsc::Sender, Arc, Mutex},
    time::Duration,
};

pub trait Driver: Send {
    fn prompt(&mut self, cx: &mut Cx, p: &Prompt) -> Res<()>;
    fn msg(&mut self, cx: &mut Cx, m: Msg) -> Option<TurnEnd>;
    fn perm(&mut self, cx: &mut Cx, id: &str, ans: &Value) -> Option<TurnEnd>;
    fn cancel(&mut self, cx: &mut Cx);
    /// True when the process behind this driver is gone and a new one is needed.
    fn ended(&self) -> bool;
}

/// id, name, kind, command, arguments, command to open it in a terminal, how to install
type Preset = (&'static str, &'static str, &'static str, &'static str, &'static [&'static str], &'static [&'static str], &'static str);
const PRESETS: &[Preset] = &[
    ("opencode", "OpenCode", "acp", "opencode", &["acp"], &["--session", "{session}"], "npm install -g @opencode/cli"),
    ("claude", "Claude Code", "claude", "claude", &[], &["--resume", "{session}"], "npm install -g @anthropic-ai/claude-code"),
    ("codex", "OpenAI Codex", "codex", "codex", &[], &["resume", "{session}"], "npm install -g @openai/codex"),
    ("copilot", "GitHub Copilot", "acp", "copilot", &["--acp"], &["--resume", "{session}"], "npm install -g @github/copilot"),
    ("gemini", "Gemini CLI", "acp", "gemini", &["--experimental-acp"], &[], "npm install -g @google/gemini-cli"),
    ("antigravity", "Google Antigravity", "plain", "agy", &["-p", "{prompt}"], &[], "winget install Google.AntigravityCLI"),
    ("grok", "Grok", "acp", "grok", &["agent", "stdio"], &[], "See docs.x.ai for the Grok CLI"),
    ("hermes", "Hermes Agent", "acp", "hermes", &["acp"], &[], "See hermes-agent.nousresearch.com"),
    ("junie", "Junie", "acp", "junie", &["--acp=true"], &[], "See junie.jetbrains.com"),
    ("openrouter", "OpenRouter", "http", "https://openrouter.ai/api/v1", &[], &[], "Add an API key"),
    ("ollama", "Ollama", "http", "http://127.0.0.1:11434/v1", &[], &[], "Start Ollama"),
    ("lmstudio", "LM Studio", "http", "http://127.0.0.1:1234/v1", &[], &[], "Start LM Studio's local server"),
];

#[derive(Clone, Debug)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub kind: String,
    /// The command, or the base URL for HTTP providers.
    pub target: String,
    pub args: Vec<String>,
    pub term: Vec<String>,
    pub env: Vec<(String, String)>,
    pub install: String,
}
/// Splits a command line the user typed. Double quotes keep a path with spaces together.
pub fn words(s: &str) -> Vec<String> {
    let (mut out, mut cur, mut quoted, mut any) = (vec![], String::new(), false, false);
    for c in s.chars() {
        match c {
            '"' => (quoted, any) = (!quoted, true),
            c if c.is_whitespace() && !quoted => {
                if any {
                    out.push(std::mem::take(&mut cur));
                }
                any = false;
            }
            c => {
                cur.push(c);
                any = true;
            }
        }
    }
    if any {
        out.push(cur);
    }
    out
}
pub fn providers() -> Vec<Provider> {
    let over = core().get("/providers");
    let mut v: Vec<Provider> = PRESETS
        .iter()
        .map(|&(id, name, kind, target, args, term, install)| {
            let o = &over[id];
            let or = |k: &str, d: &str| if st(o, k).is_empty() { d.to_string() } else { st(o, k).to_string() };
            Provider {
                id: id.into(),
                name: name.into(),
                kind: kind.into(),
                target: or("target", target),
                args: if st(o, "args").is_empty() { args.iter().map(|s| s.to_string()).collect() } else { words(st(o, "args")) },
                term: term.iter().map(|s| s.to_string()).collect(),
                env: env_of(o),
                install: install.into(),
            }
        })
        .collect();
    for c in core().get("/custom").as_array().into_iter().flatten() {
        if st(c, "id").is_empty() {
            continue;
        }
        v.push(Provider { id: st(c, "id").into(), name: st(c, "name").into(), kind: st(c, "kind").into(), target: st(c, "target").into(), args: words(st(c, "args")), term: vec![], env: env_of(c), install: String::new() });
    }
    v
}
fn env_of(o: &Value) -> Vec<(String, String)> {
    obj(&o["env"]).into_iter().filter_map(|(k, v)| Some((k, v.as_str()?.to_string()))).collect()
}
pub fn provider(id: &str) -> Res<Provider> {
    providers().into_iter().find(|p| p.id == id).ok_or_else(|| if id.is_empty() { "No AI is connected yet. Open Settings → AI providers.".into() } else { format!("“{id}” is not a known provider") })
}
fn locate(p: &Provider) -> Option<PathBuf> {
    // VS Code puts a stand-in on PATH that only offers to install Copilot.
    let found = which(&p.target).filter(|f| !f.to_string_lossy().contains("copilot-shim"));
    // The Codex desktop app has its own `codex` but puts none on PATH.
    found.or_else(|| if p.id == "codex" && p.target == "codex" { in_app(CODEX_APP, r"app\resources\codex.exe") } else { None })
}
/// Windows' name for the Codex desktop app. It stays the same across updates.
const CODEX_APP: &str = "OpenAI.Codex_2p2nqsd0c76g0";
/// A file inside an installed Windows app, at the version Windows uses now. The folder's name
/// changes with every update, so Windows is asked each time.
#[cfg(windows)]
fn in_app(family: &str, file: &str) -> Option<PathBuf> {
    use std::ptr::null_mut;
    #[link(name = "kernel32")]
    extern "system" {
        fn FindPackagesByPackageFamily(family: *const u16, filters: u32, count: *mut u32, names: *mut *mut u16, len: *mut u32, buf: *mut u16, props: *mut u32) -> i32;
        fn GetPackagePathByFullName(name: *const u16, len: *mut u32, path: *mut u16) -> i32;
    }
    const HEAD: u32 = 0x10; // PACKAGE_FILTER_HEAD: the app itself, not its add-ons
    const SMALL: i32 = 122; // ERROR_INSUFFICIENT_BUFFER: the answer to "how much room?"
    let fam: Vec<u16> = family.encode_utf16().chain([0]).collect();
    let (mut n, mut len) = (0u32, 0u32);
    unsafe {
        if FindPackagesByPackageFamily(fam.as_ptr(), HEAD, &mut n, null_mut(), &mut len, null_mut(), null_mut()) != SMALL || n == 0 {
            return None;
        }
        let (mut names, mut buf) = (vec![null_mut::<u16>(); n as usize], vec![0u16; len as usize]);
        if FindPackagesByPackageFamily(fam.as_ptr(), HEAD, &mut n, names.as_mut_ptr(), &mut len, buf.as_mut_ptr(), null_mut()) != 0 {
            return None;
        }
        names.into_iter().take(n as usize).find_map(|name| {
            let mut l = 0u32;
            if GetPackagePathByFullName(name, &mut l, null_mut()) != SMALL {
                return None;
            }
            let mut p = vec![0u16; l as usize];
            if GetPackagePathByFullName(name, &mut l, p.as_mut_ptr()) != 0 {
                return None;
            }
            let end = p.iter().position(|&c| c == 0).unwrap_or(p.len());
            Some(PathBuf::from(String::from_utf16_lossy(&p[..end])).join(file)).filter(|f| f.is_file())
        })
    }
}
#[cfg(not(windows))]
fn in_app(_: &str, _: &str) -> Option<PathBuf> {
    None
}
/// Where an HTTP provider's API lives. Many servers answer only under /v1. When the address
/// has no path and the server does not know `/models` there but does under /v1, /v1 is used.
/// The answer is kept for as long as the app runs; an address that can't be reached is asked again.
fn api(p: &Provider) -> String {
    static SEEN: std::sync::LazyLock<Mutex<HashMap<String, String>>> = std::sync::LazyLock::new(Default::default);
    let t = p.target.trim().trim_end_matches('/').to_string();
    if !bare(&t) { return t }
    if let Some(v) = SEEN.lock().unwrap().get(&t) { return v.clone() }
    let ask = |u: &str| {
        let mut q = agent(Duration::from_secs(5)).get(format!("{u}/models"));
        if let Some(k) = secret_get(&p.id) { q = q.header("authorization", format!("Bearer {k}")); }
        for (k, v) in &p.env { q = q.header(k, v); }
        q.call().ok().map(|r| r.status().as_u16())
    };
    let v = match ask(&t) {
        None => return t,
        Some(404 | 405) if ask(&format!("{t}/v1")).is_some_and(|s| s != 404 && s != 405 && s < 500) => format!("{t}/v1"),
        Some(_) => t.clone(),
    };
    SEEN.lock().unwrap().insert(t, v.clone());
    v
}
/// True for an address with nothing after the host, such as `http://localhost:8129`.
fn bare(t: &str) -> bool {
    t.split_once("://").is_some_and(|(_, r)| !r.trim_end_matches('/').contains('/'))
}
/// What to say when a server does not know the address it was sent to.
fn not_found(p: &Provider, url: &str) -> String {
    format!("{} answered 404 (not found) at {url}. Check its address in Settings → AI providers: for most servers it ends in /v1.", p.name)
}
fn agent(read: Duration) -> ureq::Agent {
    ureq::Agent::config_builder().timeout_connect(Some(Duration::from_secs(8))).timeout_recv_response(Some(read)).http_status_as_error(false).build().into()
}
pub fn detect() -> Vec<Value> {
    let found: Vec<_> = providers().into_iter().map(|p| std::thread::spawn(move || {
        let (ok, at, note) = if p.kind == "http" {
            let key = secret_get(&p.id).is_some();
            if p.id == "openrouter" { (key, p.target.clone(), if key { "Key saved" } else { "Needs an API key" }) }
            else {
                let up = agent(Duration::from_secs(2)).get(format!("{}/models", api(&p))).call().is_ok_and(|r| r.status().as_u16() < 500);
                (up, p.target.clone(), if up { "Running" } else { "Not running" })
            }
        } else {
            match locate(&p) {
                Some(f) => { let app = which(&p.target).is_none(); (true, f.to_string_lossy().to_string(), if app { "In the Codex app" } else { "Installed" }) }
                None => (false, String::new(), "Not installed"),
            }
        };
        json!({ "id": p.id, "name": p.name, "kind": p.kind, "ready": ok, "at": at, "note": note, "args": p.args.join(" "), "target": p.target, "install": p.install, "terminal": p.kind != "http" })
    })).collect();
    found.into_iter().filter_map(|t| t.join().ok()).collect()
}
pub fn first_ready() -> String {
    providers().iter().find(|p| p.kind != "http" && locate(p).is_some()).map(|p| p.id.clone()).unwrap_or_else(|| "ollama".into())
}
/// The command that opens this chat in the provider's own terminal app.
pub fn terminal_cmd(chat: &Chat) -> Res<(Vec<String>, Vec<(String, String)>)> {
    let p = provider(&chat.m("provider"))?;
    if p.kind == "http" {
        return Err(format!("{} has no terminal app", p.name));
    }
    let (exe, mut a) = unshim(&locate(&p).ok_or_else(|| format!("{} is not installed", p.name))?);
    a.insert(0, exe.to_string_lossy().into());
    let s = chat.m("session");
    if p.id == "opencode" && hooks::alone(&exe) {
        a.push("--standalone".into());
    }
    if !s.is_empty() {
        a.extend(p.term.iter().map(|t| t.replace("{session}", &s)));
    }
    Ok((a, p.env))
}

/// More folders the agent may use. Members of a group share the group's.
fn dirs(c: &Chat) -> Value {
    c.owner.upgrade().map(|g| g.meta()).unwrap_or_else(|| c.meta())["dirs"].clone()
}
/// When any of this changes, the process is started again.
pub fn key(c: &Chat) -> String {
    let m = c.meta();
    format!("{}|{}|{}|{}|{}|{}|{}|{}|{:?}", st(&m, "provider"), st(&m, "model"), st(&m, "effort"), c.mode(), c.cwd().display(), instructions(c), dirs(c), m["tools"], provider(st(&m, "provider")))
}
pub fn make(cx: &mut Cx) -> Res<Box<dyn Driver>> {
    let p = provider(&cx.chat.m("provider"))?;
    if !cx.chat.cwd().is_dir() {
        return Err(format!("The working folder {} is missing", cx.chat.cwd().display()));
    }
    match p.kind.as_str() {
        "http" => Ok(Box::new(Http::new(p))),
        "codex" | "plain" => Ok(Box::new(Once { p, proc: None, err: String::new(), done: None })),
        "claude" => Claude::start(cx, p).map(|d| Box::new(d) as _),
        "acp" => Acp::start(cx, p).map(|d| Box::new(d) as _),
        k => Err(format!("Unknown provider type “{k}”")),
    }
}

// ---------------------------------------------------------------- processes

static GEN: AtomicU64 = AtomicU64::new(1);
pub struct Proc {
    child: Child,
    stdin: Option<ChildStdin>,
    pub gen: u64,
    server: Option<OwnServer>,
}

/// OpenCode works through a background server that all its windows share. Switchyard uses one of its own:
/// the shared one would ignore the “ask first” setting, and closing Switchyard must not end it for others.
/// It is found through the state folder, so a separate folder is enough. Sign-ins and sessions stay shared.
struct OwnServer(PathBuf);
static SERVERS: Mutex<usize> = Mutex::new(0);
impl OwnServer {
    fn new(c: &mut std::process::Command, exe: &Path, set: &Value) -> OwnServer {
        // Anything the user configured stays; only the permissions are added.
        let mut v = serde_json::from_str::<Value>(set.as_str().unwrap_or("")).ok().filter(Value::is_object).unwrap_or(json!({}));
        v["permission"] = json!({ "edit": "ask", "bash": "ask", "external_directory": "ask" });
        c.envs(hooks::opencode_server(&mut v));
        c.env("OPENCODE_CONFIG_CONTENT", v.to_string()).env("XDG_STATE_HOME", Self::state());
        *SERVERS.lock().unwrap() += 1;
        OwnServer(exe.into())
    }
    fn state() -> PathBuf {
        core().data.join("opencode")
    }
}
impl Drop for OwnServer {
    fn drop(&mut self) {
        *SERVERS.lock().unwrap() -= 1;
        let exe = self.0.clone();
        std::thread::spawn(move || {
            // Held until the server is gone: a chat that starts now waits, instead of reaching a server that is closing.
            let n = SERVERS.lock().unwrap();
            if *n > 0 || !Self::state().join("opencode").join("service.json").exists() {
                return;
            }
            let (exe, pre) = unshim(&exe);
            let mut c = cmd(&exe);
            c.args(pre).args(["service", "stop"]).env("XDG_STATE_HOME", Self::state()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            if let Ok(mut k) = c.spawn() {
                adopt(&k);
                for _ in 0..100 {
                    if !matches!(k.try_wait(), Ok(None)) {
                        return;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                kill_tree(k.id());
                let _ = k.wait();
            }
        });
    }
}
impl Proc {
    fn start(p: &Provider, args: &[String], cwd: &Path, extra: &[(String, String)], tx: Sender<Msg>) -> Res<Proc> {
        let f = locate(p).ok_or_else(|| format!("{} is not installed. {}", p.name, p.install))?;
        let (exe, pre) = unshim(&f);
        let mut c = cmd(&exe);
        c.args(pre).args(args).current_dir(cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // A parent agent's session must not leak into a new one.
        if std::env::var_os("CLAUDECODE").is_some() {
            for (k, _) in std::env::vars_os().filter(|(k, _)| k.to_string_lossy().starts_with("CLAUDE")) {
                c.env_remove(k);
            }
        }
        for (k, v) in p.env.iter().chain(extra) {
            c.env(k, v);
        }
        if let Some(k) = secret_get(&p.id) {
            if let Some(n) = key_env(&p.id) {
                c.env(n, k);
            }
        }
        let server = (p.id == "opencode").then(|| {
            let set = p.env.iter().find(|(k, _)| k == "OPENCODE_CONFIG_CONTENT").map(|(_, v)| v.clone()).or_else(|| std::env::var("OPENCODE_CONFIG_CONTENT").ok());
            OwnServer::new(&mut c, &f, &json!(set))
        });
        let mut child = c.spawn().map_err(|e| format!("{} could not start: {e}", p.name))?;
        adopt(&child);
        let gen = GEN.fetch_add(1, Ordering::SeqCst);
        let (out, err) = (child.stdout.take().unwrap(), child.stderr.take().unwrap());
        let tail = Arc::new(Mutex::new(String::new()));
        let t2 = tail.clone();
        let e = std::thread::spawn(move || {
            for l in BufReader::new(err).split(b'\n').map_while(Result::ok) {
                let mut t = t2.lock().unwrap();
                *t += &format!("{}\n", String::from_utf8_lossy(&l).trim_end());
                if t.len() > 8000 {
                    *t = t.chars().skip(t.chars().count() / 2).collect();
                }
            }
        });
        std::thread::spawn(move || {
            for l in BufReader::new(out).split(b'\n').map_while(Result::ok) {
                if tx.send(Msg::Line(gen, String::from_utf8_lossy(&l).trim_end().to_string())).is_err() {
                    return;
                }
            }
            let _ = e.join();
            let t = tail.lock().unwrap().clone();
            let _ = tx.send(Msg::Eof(gen, t));
        });
        let stdin = child.stdin.take();
        Ok(Proc { child, stdin, gen, server })
    }
    fn send(&mut self, v: &Value) -> Res<()> {
        let i = self.stdin.as_mut().ok_or("The agent is closed")?;
        writeln!(i, "{v}").and_then(|_| i.flush()).map_err(|e| format!("The agent stopped answering: {e}"))
    }
}
impl Drop for Proc {
    fn drop(&mut self) {
        self.stdin = None;
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            kill_tree(self.child.id());
        }
        let _ = self.child.wait();
        drop(self.server.take());
    }
}
fn key_env(id: &str) -> Option<&'static str> {
    Some(match id {
        "claude" => "ANTHROPIC_API_KEY",
        "codex" => "OPENAI_API_KEY",
        "gemini" | "antigravity" => "GEMINI_API_KEY",
        "grok" => "XAI_API_KEY",
        "copilot" => "GH_TOKEN",
        "opencode" => "OPENCODE_API_KEY",
        _ => return None,
    })
}
fn image(path: &str) -> Option<(String, String)> {
    let ext = path.rsplit('.').next()?.to_lowercase();
    let mime = match ext.as_str() { "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", _ => return None };
    let b = std::fs::read(path).ok().filter(|b| b.len() < 5_000_000)?;
    Some((mime.into(), B64.encode(b)))
}
fn inside(cwd: &Path, p: &str) -> bool {
    let f = if Path::new(p).is_absolute() { PathBuf::from(p) } else { cwd.join(p) };
    if f.components().any(|c| c == std::path::Component::ParentDir) {
        return false;
    }
    let mut probe = f.as_path();
    while !probe.exists() {
        match probe.parent() { Some(x) => probe = x, None => return false }
    }
    matches!((probe.canonicalize(), cwd.canonicalize()), (Ok(a), Ok(b)) if a.starts_with(&b))
}
fn fail(e: impl Into<String>) -> Option<TurnEnd> {
    Some(TurnEnd { error: e.into(), ..Default::default() })
}
fn gone(name: &str, err: &str) -> Option<TurnEnd> {
    let t = err.trim();
    fail(if t.is_empty() { format!("{name} closed unexpectedly") } else { format!("{name} closed unexpectedly: {}", clip(t, 1500)) })
}

// ---------------------------------------------------------------- Claude Code

struct Claude {
    proc: Proc,
    new: bool,
    streamed: bool,
    asks: HashMap<String, Value>,
    /// Calls that wait for the user, and calls whose result is still to come.
    parked: HashMap<String, together::Parked>,
    open: HashMap<String, Touch>,
    dead: bool,
    dir: Option<PathBuf>,
}
impl Claude {
    fn start(cx: &mut Cx, p: Provider) -> Res<Claude> {
        let chat = cx.chat.clone();
        let mode = match chat.mode() { "read" => "plan", "ask" => "default", _ => "acceptEdits" };
        let mut a: Vec<String> = words("-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages --permission-prompt-tool stdio --permission-mode");
        a.push(mode.into());
        for (k, f) in [("model", "--model"), ("effort", "--effort")] {
            if !chat.m(k).is_empty() {
                a.extend([f.into(), chat.m(k)]);
            }
        }
        for d in dirs(&chat).as_array().into_iter().flatten().filter_map(Value::as_str) {
            a.extend(["--add-dir".into(), d.into()]);
        }
        let s = chat.m("session");
        if !s.is_empty() {
            a.extend(["--resume".into(), s.clone()]);
        }
        let tmp = core().data.join("tmp").join(format!("claude-{}", rand_hex(6)));
        std::fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
        let ins = instructions(&chat);
        if !ins.is_empty() {
            let f = tmp.join("instructions.md");
            atomic_write(&f, ins.as_bytes())?;
            a.extend(["--append-system-prompt-file".into(), f.to_string_lossy().into()]);
        }
        if let Some((name, c, args, env)) = tools::mcp_server(&chat) {
            let env: serde_json::Map<String, Value> = env.into_iter().map(|(k, v)| (k, json!(v))).collect();
            let f = tmp.join("mcp.json");
            write_json(&f, &json!({ "mcpServers": { name: { "command": c, "args": args, "env": env } } }))?;
            a.extend(["--mcp-config".into(), f.to_string_lossy().into()]);
        }
        let proc = Proc::start(&p, &a, &chat.cwd(), &hooks::claude_chat(&chat.id), cx.tx.clone())?;
        Ok(Claude { proc, new: s.is_empty(), streamed: false, asks: HashMap::new(), parked: HashMap::new(), open: HashMap::new(), dead: false, dir: Some(tmp) })
    }
    fn reply(&mut self, id: &str, r: Value) {
        let _ = self.proc.send(&json!({ "type": "control_response", "response": { "subtype": "success", "request_id": id, "response": r } }));
    }
}
impl Drop for Claude {
    fn drop(&mut self) {
        if let Some(d) = self.dir.take() {
            let _ = std::fs::remove_dir_all(d);
        }
    }
}
fn claude_class(t: &str) -> &'static str {
    match t {
        "Read" | "Glob" | "Grep" | "LS" | "TodoWrite" | "NotebookRead" | "Task" | "Agent" => "read",
        "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => "edit",
        "Bash" | "PowerShell" | "KillShell" => "exec",
        "WebFetch" | "WebSearch" => "net",
        _ => "other",
    }
}
/// One readable line for a tool call.
fn brief(name: &str, i: &Value) -> String {
    for k in ["command", "file_path", "filePath", "path", "pattern", "query", "url", "description", "prompt"] {
        if !st(i, k).is_empty() {
            return clip(st(i, k).lines().next().unwrap_or(""), 140);
        }
    }
    name.into()
}
fn content_text(c: &Value) -> String {
    match c {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(|x| if st(x, "type") == "image" { "[image]" } else { st(x, "text") }).collect::<Vec<_>>().join("\n"),
        _ => String::new(),
    }
}
impl Driver for Claude {
    fn prompt(&mut self, cx: &mut Cx, p: &Prompt) -> Res<()> {
        self.streamed = false;
        let text = compose(&cx.chat, p, self.new, false);
        let mut c = vec![json!({ "type": "text", "text": text })];
        c.extend(p.files.iter().filter_map(|f| image(f)).map(|(m, d)| json!({ "type": "image", "source": { "type": "base64", "media_type": m, "data": d } })));
        self.new = false;
        self.proc.send(&json!({ "type": "user", "message": { "role": "user", "content": c } }))
    }
    fn msg(&mut self, cx: &mut Cx, m: Msg) -> Option<TurnEnd> {
        let line = match m {
            Msg::Line(g, l) if g == self.proc.gen => l,
            Msg::Eof(g, e) if g == self.proc.gen => {
                self.dead = true;
                return gone("Claude Code", &e);
            }
            _ => return None,
        };
        let v: Value = serde_json::from_str(&line).ok()?;
        let sub = !v["parent_tool_use_id"].is_null();
        match st(&v, "type") {
            "system" if st(&v, "subtype") == "init" => {
                let s = st(&v, "session_id").to_string();
                if cx.chat.m("session") != s {
                    let _ = cx.chat.set(json!({ "session": s }));
                }
                cx.chat.info(json!({ "model": v["model"] }));
            }
            "stream_event" if !sub => {
                let d = &v["event"]["delta"];
                match st(d, "type") {
                    "text_delta" => { self.streamed = true; cx.text("text", st(d, "text")) }
                    "thinking_delta" => { self.streamed = true; cx.text("think", st(d, "thinking")) }
                    _ => {}
                }
            }
            "assistant" if !sub => {
                for b in v["message"]["content"].as_array().into_iter().flatten() {
                    // Claude Code says itself what it does, through `hooks.rs`. Versions before 2.1.280 can't.
                    if st(b, "type") == "tool_use" && !together::sure(&cx.chat.id) {
                        let t = together::touch(st(b, "name"), &b["input"], &cx.chat.cwd());
                        together::follow(&cx.chat.id, "", st(b, "id"), &t);
                        self.open.insert(st(b, "id").into(), t);
                    }
                    match st(b, "type") {
                        "tool_use" => cx.tool(st(b, "id"), json!({ "name": b["name"], "title": brief(st(b, "name"), &b["input"]), "class": claude_class(st(b, "name")), "in": serde_json::to_string_pretty(&b["input"]).unwrap_or_default() })),
                        // Slash commands and errors arrive whole, without stream events.
                        "text" if !self.streamed => cx.text("text", st(b, "text")),
                        _ => {}
                    }
                }
                self.streamed = false;
                let u = &v["message"]["usage"];
                let used = ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].iter().map(|k| u[k].as_u64().unwrap_or(0)).sum::<u64>();
                if used > 0 {
                    cx.usage["ctx"] = json!(used);
                }
            }
            "user" if !sub => {
                for b in v["message"]["content"].as_array().into_iter().flatten().filter(|b| st(b, "type") == "tool_result") {
                    cx.tool(st(b, "tool_use_id"), json!({ "status": if b["is_error"] == true { "err" } else { "ok" }, "out": content_text(&b["content"]) }));
                    if let Some(t) = self.open.remove(st(b, "tool_use_id")) {
                        together::end(&cx.chat.id, "", st(b, "tool_use_id"), &t, b["is_error"] != true);
                    }
                }
            }
            "rate_limit_event" => {
                let r = &v["rate_limit_info"];
                cx.chat.info(json!({ "limit": { "status": r["status"], "resets": r["resetsAt"].as_i64().map(|s| s * 1000), "kind": r["rateLimitType"] } }));
            }
            "control_request" => {
                let (id, r) = (st(&v, "request_id").to_string(), &v["request"]);
                if st(r, "subtype") != "can_use_tool" {
                    let _ = self.proc.send(&json!({ "type": "control_response", "response": { "subtype": "error", "request_id": id, "error": "Not supported" } }));
                    return None;
                }
                let (tool, input) = (st(r, "tool_name").to_string(), r["input"].clone());
                let allow = json!({ "behavior": "allow", "updatedInput": input });
                if tool == "AskUserQuestion" || tool == "ExitPlanMode" {
                    let q = tool == "AskUserQuestion";
                    cx.flush();
                    self.asks.insert(id.clone(), r.clone());
                    cx.chat.push_pending(if q { json!({ "id": id, "kind": "question", "title": "A question for you", "questions": input["questions"] }) } else { json!({ "id": id, "kind": "plan", "title": "The plan is ready", "detail": input["plan"] }) });
                    return None;
                }
                if tool.starts_with("mcp__switchyard__") {
                    self.reply(&id, allow);
                    return None;
                }
                let deny = |m: &str| json!({ "behavior": "deny", "message": m });
                let (me, call, t) = (cx.chat.id.clone(), st(r, "tool_use_id").to_string(), together::touch(&tool, &input, &cx.chat.cwd()));
                if !together::sure(&me) {
                    if let Err(e) = together::start(&me, "", &call, &t, together::SHORT) {
                        self.reply(&id, deny(&e));
                        return None;
                    }
                }
                let class = claude_class(&tool);
                let path = ["file_path", "notebook_path"].iter().map(|k| st(&input, k)).find(|s| !s.is_empty()).unwrap_or("");
                let ins = path.is_empty() || inside(&cx.chat.cwd(), path);
                match cx.gate(&id, &format!("{tool}: {}", brief(&tool, &input)), &serde_json::to_string_pretty(&input).unwrap_or_default(), class, ins, json!({})) {
                    Some(true) => self.reply(&id, allow),
                    Some(false) => {
                        together::park(&me, &call, &t);
                        self.reply(&id, deny("This chat is read only."))
                    }
                    None => {
                        self.parked.insert(id.clone(), together::park(&me, &call, &t));
                        self.asks.insert(id, r.clone());
                    }
                }
            }
            "control_cancel_request" => {
                self.asks.remove(st(&v, "request_id"));
                self.parked.remove(st(&v, "request_id"));
                cx.chat.pop_pending(st(&v, "request_id"));
            }
            "result" => {
                let u = &v["usage"];
                let n = |k: &str| u[k].as_u64().unwrap_or(0);
                let max = obj(&v["modelUsage"]).values().filter_map(|m| m["contextWindow"].as_u64()).max();
                merge(&mut cx.usage, json!({ "in": n("input_tokens") + n("cache_creation_input_tokens"), "cached": n("cache_read_input_tokens"), "out": n("output_tokens"), "cost": v["total_cost_usd"], "max": max }));
                let ok = v["is_error"] != true && st(&v, "subtype") == "success";
                let stopped = st(&v, "subtype") == "error_during_execution";
                let err = if ok || stopped { String::new() } else if !st(&v, "result").is_empty() { st(&v, "result").into() } else { v["errors"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("\n")).filter(|s| !s.is_empty()).unwrap_or_else(|| st(&v, "subtype").replace('_', " ")) };
                return Some(TurnEnd { ok, stopped, text: if ok { st(&v, "result").into() } else { String::new() }, error: err, ..Default::default() });
            }
            _ => {}
        }
        None
    }
    fn perm(&mut self, cx: &mut Cx, id: &str, ans: &Value) -> Option<TurnEnd> {
        let r = self.asks.remove(id)?;
        let parked = self.parked.remove(id);
        let mut input = r["input"].clone();
        let tool = st(&r, "tool_name");
        if ans["ok"] != true {
            let why = if st(ans, "text").is_empty() { "The user said no.".to_string() } else { format!("The user said no: {}", st(ans, "text")) };
            self.reply(id, json!({ "behavior": "deny", "message": why }));
            return None;
        }
        if let Some(Err(e)) = parked.map(|p| together::resume(p, together::SHORT)) {
            self.reply(id, json!({ "behavior": "deny", "message": e }));
            return None;
        }
        if tool == "AskUserQuestion" {
            input["answers"] = ans["answers"].clone();
        }
        if tool == "ExitPlanMode" {
            // Approving a plan moves the chat out of read only, to asking before each change.
            let _ = cx.chat.set(json!({ "permission": "ask" }));
            let _ = self.proc.send(&json!({ "type": "control_request", "request_id": rand_hex(6), "request": { "subtype": "set_permission_mode", "mode": "default" } }));
        }
        self.reply(id, json!({ "behavior": "allow", "updatedInput": input }));
        None
    }
    fn cancel(&mut self, _: &mut Cx) {
        self.parked.clear();
        for (id, _) in std::mem::take(&mut self.asks) {
            self.reply(&id, json!({ "behavior": "deny", "message": "Stopped by the user.", "interrupt": true }));
        }
        let _ = self.proc.send(&json!({ "type": "control_request", "request_id": rand_hex(6), "request": { "subtype": "interrupt" } }));
    }
    fn ended(&self) -> bool {
        self.dead
    }
}

// ---------------------------------------------------------------- Agent Client Protocol

struct Acp {
    proc: Proc,
    name: String,
    id: u64,
    calls: HashMap<u64, &'static str>,
    session: String,
    ready: bool,
    waiting: Option<Prompt>,
    setup: VecDeque<(String, String)>,
    caps: Value,
    new: bool,
    asks: HashMap<String, (Value, Value)>,
    dead: bool,
    /// The workspace tools were offered, and what the agent said when it refused them.
    gave: bool,
    refused: Option<String>,
    /// Tool calls that are under way, with all that was said about each.
    open: HashMap<String, Value>,
    parked: HashMap<String, together::Parked>,
    /// Why changes were stopped in this turn. The protocol has no place for a reason, so it is sent afterwards.
    why: Vec<String>,
    told: u32,
    stop: bool,
}
/// What a tool call does to files, from what an agent says about it.
fn acp_touch(c: &Value, cwd: &Path) -> Touch {
    let at = |p: &str| if Path::new(p).is_absolute() { PathBuf::from(p) } else { cwd.join(p) };
    let places = || c["locations"].as_array().into_iter().flatten().map(|l| st(l, "path")).filter(|p| !p.is_empty()).map(at);
    let mut t = Touch { cwd: cwd.into(), ..Default::default() };
    for d in c["content"].as_array().into_iter().flatten().filter(|d| st(d, "type") == "diff" && !st(d, "path").is_empty()) {
        // The old text can be the whole file or just a piece of it.
        let how = if st(d, "oldText").is_empty() { How::Whole(st(d, "newText").into()) } else { How::Over(st(d, "oldText").into(), st(d, "newText").into()) };
        t.writes.push((at(st(d, "path")), how));
    }
    match st(c, "kind") {
        "read" => t.reads = places().collect(),
        "edit" | "delete" | "move" if t.writes.is_empty() => t.writes = places().map(|p| (p, How::Unknown)).collect(),
        "execute" => {
            t.runs = true;
            t.line = match &c["rawInput"]["command"] { Value::String(s) => s.clone(), Value::Array(a) => a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "), _ => String::new() };
        }
        _ => {}
    }
    t
}
/// Whether an agent failed to open a session because of the workspace tools, which are an MCP server.
/// Any other failure must stay visible, so this looks at the reason and not just at the code.
fn about_tools(e: &Value) -> bool {
    !e.is_null() && e.to_string().to_lowercase().contains("mcp")
}
/// The reason inside an error. Some agents put "Internal error" in front and the real reason in the data.
fn reason(e: &Value) -> String {
    let d = &e["data"];
    let s = [st(d, "details"), st(d, "message"), d.as_str().unwrap_or(""), st(e, "message")].into_iter().find(|s| !s.is_empty()).unwrap_or("");
    clip(s, 300)
}
impl Acp {
    fn start(cx: &mut Cx, p: Provider) -> Res<Acp> {
        let chat = cx.chat.clone();
        let proc = Proc::start(&p, &p.args, &chat.cwd(), &[], cx.tx.clone())?;
        let mut a = Acp { proc, name: p.name, id: 0, calls: HashMap::new(), session: chat.m("session"), ready: false, waiting: None, setup: VecDeque::new(), caps: Value::Null, new: false, asks: HashMap::new(), dead: false, gave: false, refused: None, open: HashMap::new(), parked: HashMap::new(), why: vec![], told: 0, stop: false };
        a.call("init", "initialize", json!({ "protocolVersion": 1, "clientCapabilities": { "fs": { "readTextFile": false, "writeTextFile": false }, "terminal": false }, "clientInfo": { "name": "switchyard", "title": "Switchyard", "version": env!("CARGO_PKG_VERSION") } }))?;
        Ok(a)
    }
    fn call(&mut self, tag: &'static str, method: &str, params: Value) -> Res<()> {
        self.id += 1;
        self.calls.insert(self.id, tag);
        self.proc.send(&json!({ "jsonrpc": "2.0", "id": self.id, "method": method, "params": params }))
    }
    fn open(&mut self, cx: &Cx) -> Res<()> {
        let c = &cx.chat;
        let mcp: Vec<Value> = tools::mcp_server(c).into_iter().filter(|_| self.refused.is_none()).map(|(n, cmd, args, env)| json!({ "name": n, "command": cmd, "args": args, "env": env.iter().map(|(k, v)| json!({ "name": k, "value": v })).collect::<Vec<_>>() })).collect();
        self.gave = !mcp.is_empty();
        let mut p = json!({ "cwd": c.cwd().to_string_lossy(), "mcpServers": mcp });
        let (resume, load) = (self.caps["sessionCapabilities"]["resume"].is_object(), self.caps["loadSession"] == true);
        if !self.session.is_empty() && (resume || load) {
            p["sessionId"] = json!(self.session);
            return self.call("resume", if resume { "session/resume" } else { "session/load" }, p);
        }
        self.new = true;
        self.call("new", "session/new", p)
    }
    /// Remembers whether this agent takes the workspace tools, and tells the user once when it does not.
    /// They are offered again each time the agent starts, so a newer version that takes them gets them.
    fn tools_settled(&mut self, cx: &mut Cx) {
        let (was, who) = (cx.chat.m("noTools"), cx.chat.m("provider"));
        if let Some(why) = &self.refused {
            if was != who {
                let said = if why.is_empty() { String::new() } else { format!(" It said: “{why}”") };
                cx.note(&format!("{} does not take Switchyard's workspace tools, so this chat works without them. It can answer, but it can't make notes, cards or canvases here, or start other agents.{said}", self.name));
                let _ = cx.chat.set(json!({ "noTools": who }));
            }
        } else if self.gave && !was.is_empty() {
            let _ = cx.chat.set(json!({ "noTools": "" }));
        }
    }
    /// Reads the options an agent offers and queues the ones this chat wants changed.
    fn options(&mut self, cx: &Cx, r: &Value) {
        let (mut info, c) = (json!({}), &cx.chat);
        let mut want = vec![("model", c.m("model")), ("thought_level", c.m("effort"))];
        if c.mode() == "read" {
            want.push(("mode", "plan".into()));
        }
        for o in r["configOptions"].as_array().into_iter().flatten() {
            let cat = if st(o, "category").is_empty() { st(o, "id") } else { st(o, "category") };
            let flat: Vec<Value> = o["options"].as_array().into_iter().flatten().flat_map(|x| x["options"].as_array().cloned().unwrap_or_else(|| vec![x.clone()])).map(|x| json!({ "id": x["value"], "name": x["name"] })).collect();
            let cur = st(o, "currentValue");
            for (k, v) in &want {
                let target = if *k == "mode" && cat == "mode" { flat.iter().map(|x| st(x, "id")).find(|i| i.to_lowercase().contains("plan") || i.to_lowercase().contains("read")).unwrap_or("").to_string() } else { v.clone() };
                if *k == cat && !target.is_empty() && target != cur {
                    self.setup.push_back((st(o, "id").into(), target));
                }
            }
            match cat { "model" => { info["models"] = json!(flat); info["model"] = json!(cur) } "thought_level" => info["efforts"] = json!(flat), _ => {} }
        }
        if let Some(m) = r["models"]["availableModels"].as_array() {
            info["models"] = m.iter().map(|x| json!({ "id": x["modelId"], "name": x["name"] })).collect();
            let want = c.m("model");
            if !want.is_empty() && want != st(&r["models"], "currentModelId") {
                self.setup.push_back(("\0model".into(), want));
            }
        }
        if c.mode() == "read" && r["configOptions"].is_null() {
            if let Some(m) = r["modes"]["availableModes"].as_array().into_iter().flatten().map(|m| st(m, "id")).find(|i| i.contains("plan") || i.contains("read")) {
                self.setup.push_back(("\0mode".into(), m.into()));
            }
        }
        c.info(info);
    }
    fn next(&mut self, cx: &mut Cx) -> Res<()> {
        let s = self.session.clone();
        if let Some((k, v)) = self.setup.pop_front() {
            return match k.as_str() {
                "\0model" => self.call("set", "session/set_model", json!({ "sessionId": s, "modelId": v })),
                "\0mode" => self.call("set", "session/set_mode", json!({ "sessionId": s, "modeId": v })),
                _ => self.call("set", "session/set_config_option", json!({ "sessionId": s, "configId": k, "value": v })),
            };
        }
        self.ready = true;
        match self.waiting.take() { Some(p) => self.go(cx, &p), None => Ok(()) }
    }
    /// Follows what an agent does to files when it does not say so through `hooks.rs`.
    fn follow(&mut self, cx: &Cx, u: &Value) {
        let (me, call) = (&cx.chat.id, st(u, "toolCallId"));
        if together::sure(me) {
            return;
        }
        let first = !self.open.contains_key(call);
        let c = self.open.entry(call.into()).or_insert(json!({}));
        for k in ["kind", "locations", "content", "rawInput"] {
            let empty = u[k].is_null() || u[k].as_array().is_some_and(|a| a.is_empty()) || (k == "content" && !u[k].to_string().contains("\"diff\"") && !c[k].is_null());
            if !empty {
                c[k] = u[k].clone();
            }
        }
        let t = acp_touch(c, &cx.chat.cwd());
        if first {
            together::follow(me, "", call, &t);
        }
        if matches!(st(u, "status"), "completed" | "failed") {
            self.open.remove(call);
            together::end(me, "", call, &t, st(u, "status") == "completed");
        }
    }
    fn go(&mut self, cx: &mut Cx, p: &Prompt) -> Res<()> {
        (self.told, self.stop) = (0, false);
        self.why.clear();
        self.open.clear();
        let mut t = compose(&cx.chat, p, self.new, false);
        if self.new {
            let i = instructions(&cx.chat);
            if !i.is_empty() {
                t = format!("<instructions>\n{i}\n</instructions>\n\n{t}");
            }
        }
        self.new = false;
        let mut b = vec![json!({ "type": "text", "text": t })];
        if self.caps["promptCapabilities"]["image"] == true {
            b.extend(p.files.iter().filter_map(|f| image(f)).map(|(m, d)| json!({ "type": "image", "mimeType": m, "data": d })));
        }
        self.call("prompt", "session/prompt", json!({ "sessionId": self.session, "prompt": b }))
    }
    fn update(&mut self, cx: &mut Cx, u: &Value) {
        match st(u, "sessionUpdate") {
            "agent_message_chunk" => cx.text("text", st(&u["content"], "text")),
            "agent_thought_chunk" => cx.text("think", st(&u["content"], "text")),
            "tool_call" | "tool_call_update" => {
                let mut p = json!({});
                if !st(u, "title").is_empty() { p["title"] = json!(clip(st(u, "title"), 160)); }
                if !st(u, "kind").is_empty() { p["class"] = json!(acp_class(st(u, "kind"))); p["name"] = u["kind"].clone(); }
                if obj(&u["rawInput"]).values().any(|v| !v.is_null()) { p["in"] = json!(serde_json::to_string_pretty(&u["rawInput"]).unwrap_or_default()); }
                match st(u, "status") { "completed" => p["status"] = json!("ok"), "failed" => p["status"] = json!("err"), _ => {} }
                let mut out = vec![];
                for c in u["content"].as_array().into_iter().flatten() {
                    match st(c, "type") {
                        "content" => out.push(st(&c["content"], "text").to_string()),
                        "diff" => p["diff"] = json!({ "path": c["path"], "old": clip(st(c, "oldText"), 20_000), "new": clip(st(c, "newText"), 20_000) }),
                        _ => {}
                    }
                }
                if !out.is_empty() { p["out"] = json!(out.join("\n")); }
                cx.tool(st(u, "toolCallId"), p);
                self.follow(cx, u);
            }
            "plan" => {
                let t: Vec<String> = u["entries"].as_array().into_iter().flatten().map(|e| format!("- [{}] {}", if st(e, "status") == "completed" { "x" } else { " " }, st(e, "content"))).collect();
                cx.tool("plan", json!({ "name": "plan", "title": "Plan", "status": "ok", "class": "read", "out": t.join("\n") }));
            }
            "usage_update" => {
                merge(&mut cx.usage, json!({ "ctx": u["used"], "max": u["size"] }));
                if let Some(c) = u["cost"]["amount"].as_f64() { cx.usage["total"] = json!(c); }
            }
            "config_option_update" => self.options_seen(cx, u),
            _ => {}
        }
    }
    /// Says no for the app, because the change would undo someone's work.
    fn stopped(&mut self, cx: &mut Cx, key: &str, call: &str, why: String) -> Option<TurnEnd> {
        cx.tool(call, json!({ "status": "err", "out": why }));
        self.why.push(why);
        self.perm(cx, key, &json!({ "ok": false }))
    }
    fn options_seen(&mut self, cx: &Cx, u: &Value) {
        let keep = std::mem::take(&mut self.setup);
        self.options(cx, u);
        self.setup = keep;
    }
}
fn acp_class(k: &str) -> &'static str {
    match k { "read" | "search" | "think" => "read", "edit" => "edit", "execute" => "exec", "fetch" => "net", _ => "other" }
}
impl Driver for Acp {
    fn prompt(&mut self, cx: &mut Cx, p: &Prompt) -> Res<()> {
        if self.ready { self.go(cx, p) } else { self.waiting = Some(p.clone()); Ok(()) }
    }
    fn msg(&mut self, cx: &mut Cx, m: Msg) -> Option<TurnEnd> {
        let line = match m {
            Msg::Line(g, l) if g == self.proc.gen => l,
            Msg::Eof(g, e) if g == self.proc.gen => { self.dead = true; return gone(&self.name, &e) }
            _ => return None,
        };
        let v: Value = serde_json::from_str(&line).ok()?;
        let method = st(&v, "method");
        if !method.is_empty() {
            let p = &v["params"];
            match method {
                // Updates before the session is ready are a replay of old turns.
                "session/update" if self.ready && (st(p, "sessionId") == self.session) => self.update(cx, &p["update"]),
                "session/request_permission" => {
                    let t = &p["toolCall"];
                    let (class, key) = (acp_class(st(t, "kind")), format!("acp-{}", v["id"]));
                    let cwd = cx.chat.cwd();
                    let locs: Vec<&str> = t["locations"].as_array().into_iter().flatten().map(|l| st(l, "path")).filter(|s| !s.is_empty()).collect();
                    let ins = locs.iter().all(|l| inside(&cwd, l));
                    let detail = t["content"].as_array().into_iter().flatten().map(|c| if st(c, "type") == "diff" { format!("{}\n{}", st(c, "path"), st(c, "newText")) } else { st(&c["content"], "text").into() }).chain((!t["rawInput"].is_null()).then(|| serde_json::to_string_pretty(&t["rawInput"]).unwrap_or_default())).collect::<Vec<_>>().join("\n");
                    self.asks.insert(key.clone(), (v["id"].clone(), p["options"].clone()));
                    let title = if st(t, "title").is_empty() { "Use a tool" } else { st(t, "title") };
                    let (me, call) = (cx.chat.id.clone(), st(t, "toolCallId").to_string());
                    // What was said about this call before counts too.
                    let mut all = self.open.get(&call).cloned().unwrap_or(json!({}));
                    merge(&mut all, Value::Object(obj(t).into_iter().filter(|(_, v)| !v.is_null()).collect()));
                    let does = acp_touch(&all, &cwd);
                    if !together::sure(&me) {
                        if let Err(e) = together::start(&me, "", &call, &does, together::SHORT) {
                            together::park(&me, &call, &does);
                            return self.stopped(cx, &key, &call, e);
                        }
                    }
                    let free = cx.gate(&key, &clip(title, 200), &detail, class, ins, json!({}));
                    if free != Some(true) {
                        self.parked.insert(key.clone(), together::park(&me, &call, &does));
                    }
                    if let Some(ok) = free {
                        return self.perm(cx, &key, &json!({ "ok": ok }));
                    }
                }
                _ if !v["id"].is_null() => { let _ = self.proc.send(&json!({ "jsonrpc": "2.0", "id": v["id"], "error": { "code": -32601, "message": "Not supported" } })); }
                _ => {}
            }
            return None;
        }
        let tag = self.calls.remove(&v["id"].as_u64()?)?;
        let (r, e) = (&v["result"], &v["error"]);
        let why = || { let d = if e["data"].is_null() { String::new() } else { format!(" ({})", clip(&e["data"].to_string(), 600)) }; format!("{}{d}", st(e, "message")) };
        let step = match tag {
            "init" if e.is_null() => { self.caps = r["agentCapabilities"].clone(); self.open(cx) }
            "new" | "resume" if e.is_null() => {
                if tag == "new" {
                    self.session = st(r, "sessionId").into();
                    let _ = cx.chat.set(json!({ "session": self.session }));
                }
                self.tools_settled(cx);
                self.options(cx, r);
                self.next(cx)
            }
            // Some agents take no tools from outside. They can still answer, so ask again without them.
            "new" | "resume" if self.gave && about_tools(e) => {
                self.refused = Some(reason(e));
                self.open(cx)
            }
            "resume" => {
                // The old session is gone from the provider: carry the conversation over instead.
                cx.note("The earlier session could not be resumed, so this continues from the saved conversation.");
                self.session.clear();
                self.open(cx)
            }
            "set" => {
                if !e.is_null() { cx.note(&format!("{} did not accept a setting: {}", self.name, why())); }
                self.next(cx)
            }
            "prompt" if e.is_null() => {
                let u = &r["usage"];
                let n = |a: &str, b: &str| u[a].as_u64().or(u[b].as_u64()).unwrap_or(0);
                merge(&mut cx.usage, json!({ "in": n("inputTokens", "input_tokens"), "out": n("outputTokens", "output_tokens"), "cached": n("cachedReadTokens", "cached_read_tokens") }));
                if let Some(t) = cx.usage["total"].as_f64() {
                    let m = cx.chat.meta();
                    let before = if st(&m, "costSession") == self.session { m["costTotal"].as_f64().unwrap_or(0.0) } else { 0.0 };
                    cx.usage["cost"] = json!((t - before).max(0.0));
                    let _ = cx.chat.set(json!({ "costTotal": t, "costSession": self.session }));
                }
                let s = st(r, "stopReason");
                if !self.why.is_empty() && !self.stop && self.told < 3 {
                    self.told += 1;
                    together::told(&cx.chat.id);
                    let t = format!("This is from Switchyard, not from the user. Something you tried was not done:\n\n{}\n\nGo on with your task.", std::mem::take(&mut self.why).join("\n\n"));
                    return self.call("prompt", "session/prompt", json!({ "sessionId": self.session, "prompt": [{ "type": "text", "text": t }] })).err().and_then(fail);
                }
                return Some(TurnEnd { ok: s == "end_turn", stopped: s == "cancelled", error: match s { "end_turn" | "cancelled" => String::new(), "refusal" => "The model declined this request.".into(), o => format!("Stopped early: {}", o.replace('_', " ")) }, ..Default::default() });
            }
            _ => return fail(format!("{}: {}", self.name, why())),
        };
        step.err().and_then(fail)
    }
    fn perm(&mut self, cx: &mut Cx, id: &str, ans: &Value) -> Option<TurnEnd> {
        if let (Some(p), true) = (self.parked.remove(id), ans["ok"] == true) {
            let call = p.call.clone();
            if let Err(e) = together::resume(p, together::SHORT) {
                return self.stopped(cx, id, &call, e);
            }
        }
        let (rid, opts) = self.asks.remove(id)?;
        let want: &[&str] = match (ans["ok"] == true, ans["always"] == true) { (true, true) => &["allow_always", "allow_once"], (true, _) => &["allow_once", "allow_always"], _ => &["reject_once", "reject_always"] };
        let o = want.iter().find_map(|w| opts.as_array()?.iter().find(|o| st(o, "kind") == *w));
        let out = match o { Some(o) => json!({ "outcome": "selected", "optionId": o["optionId"] }), None => json!({ "outcome": "cancelled" }) };
        let _ = self.proc.send(&json!({ "jsonrpc": "2.0", "id": rid, "result": { "outcome": out } }));
        None
    }
    fn cancel(&mut self, _: &mut Cx) {
        self.stop = true;
        self.parked.clear();
        for (_, (rid, _)) in std::mem::take(&mut self.asks) {
            let _ = self.proc.send(&json!({ "jsonrpc": "2.0", "id": rid, "result": { "outcome": { "outcome": "cancelled" } } }));
        }
        let _ = self.proc.send(&json!({ "jsonrpc": "2.0", "method": "session/cancel", "params": { "sessionId": self.session } }));
    }
    fn ended(&self) -> bool {
        self.dead
    }
}

// ---------------------------------------------------------------- one process per turn

struct Once {
    p: Provider,
    proc: Option<Proc>,
    err: String,
    done: Option<TurnEnd>,
}
impl Driver for Once {
    fn prompt(&mut self, cx: &mut Cx, p: &Prompt) -> Res<()> {
        let c = cx.chat.clone();
        (self.err, self.done) = (String::new(), None);
        let s = if self.p.kind == "codex" { c.m("session") } else { String::new() };
        let mut text = compose(&c, p, s.is_empty(), false);
        let i = instructions(&c);
        if s.is_empty() && !i.is_empty() {
            text = format!("<instructions>\n{i}\n</instructions>\n\n{text}");
        }
        if self.p.kind == "plain" {
            // Windows can't hand several lines to a batch file.
            let batch = locate(&self.p).and_then(|f| unshim(&f).0.extension().map(|e| e.to_string_lossy().to_lowercase())).is_some_and(|e| e == "cmd" || e == "bat");
            if batch && self.p.args.iter().any(|a| a.contains("{prompt}")) {
                text = text.lines().map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join(" ");
            }
            let a: Vec<String> = self.p.args.iter().map(|a| a.replace("{prompt}", &text).replace("{model}", &c.m("model"))).collect();
            let mut pr = Proc::start(&self.p, &a, &c.cwd(), &[], cx.tx.clone())?;
            if !self.p.args.iter().any(|a| a.contains("{prompt}")) {
                if let Some(i) = pr.stdin.as_mut() { let _ = i.write_all(text.as_bytes()); }
            }
            pr.stdin = None;
            self.proc = Some(pr);
            return Ok(());
        }
        // Codex has no way to ask from here, so each mode maps to its sandbox.
        let sandbox = match c.mode() { "read" | "ask" => "read-only", _ => "workspace-write" };
        let mut a = words("exec --json --skip-git-repo-check -s");
        a.push(sandbox.into());
        if !c.m("model").is_empty() { a.extend(["-m".into(), c.m("model")]); }
        if !c.m("effort").is_empty() { a.extend(["-c".into(), format!("model_reasoning_effort=\"{}\"", c.m("effort"))]); }
        for f in p.files.iter().filter(|f| image(f).is_some()) { a.extend(["-i".into(), f.clone()]); }
        if !s.is_empty() { a.extend(["resume".into(), s]); }
        a.push("-".into());
        if c.mode() == "ask" { cx.note("Codex can't ask for permission here, so “Ask first” runs it read only. Pick “Edits” to let it change files."); }
        let mut pr = Proc::start(&self.p, &a, &c.cwd(), &[], cx.tx.clone())?;
        if let Some(i) = pr.stdin.as_mut() { i.write_all(text.as_bytes()).map_err(|e| e.to_string())?; }
        pr.stdin = None;
        self.proc = Some(pr);
        Ok(())
    }
    fn msg(&mut self, cx: &mut Cx, m: Msg) -> Option<TurnEnd> {
        let gen = self.proc.as_ref()?.gen;
        let line = match m {
            Msg::Line(g, l) if g == gen => l,
            Msg::Eof(g, e) if g == gen => {
                let code = self.proc.take().and_then(|mut p| p.child.wait().ok()).and_then(|s| s.code());
                if let Some(d) = self.done.take() { return Some(d) }
                if code == Some(0) && self.p.kind == "plain" { return Some(TurnEnd { ok: true, ..Default::default() }) }
                return gone(&self.p.name, if self.err.is_empty() { &e } else { &self.err });
            }
            _ => return None,
        };
        if self.p.kind == "plain" { cx.text("text", &(line + "\n")); return None }
        let v: Value = serde_json::from_str(&line).ok()?;
        match st(&v, "type") {
            "thread.started" => { let _ = cx.chat.set(json!({ "session": v["thread_id"] })); }
            t if t.starts_with("item.") => {
                let i = &v["item"];
                let done = t == "item.completed";
                let does = match st(i, "type") {
                    "command_execution" => Touch { runs: true, cwd: cx.chat.cwd(), ..Default::default() },
                    "file_change" if done => Touch { writes: i["changes"].as_array().into_iter().flatten().map(|c| (cx.chat.cwd().join(st(c, "path")), How::Unknown)).collect(), ..Default::default() },
                    _ => Touch::default(),
                };
                if t == "item.started" {
                    together::follow(&cx.chat.id, "", st(i, "id"), &does);
                } else if done {
                    together::end(&cx.chat.id, "", st(i, "id"), &does, true);
                }
                let status = if !done { "run" } else if st(i, "status") == "failed" { "err" } else { "ok" };
                match st(i, "type") {
                    "agent_message" if done => cx.text("text", &format!("{}\n\n", st(i, "text"))),
                    "reasoning" if done => cx.text("think", &format!("{}\n\n", st(i, "text"))),
                    "command_execution" => cx.tool(st(i, "id"), json!({ "name": "command", "class": "exec", "title": clip(st(i, "command"), 160), "in": i["command"], "out": i["aggregated_output"], "status": status })),
                    "file_change" => cx.tool(st(i, "id"), json!({ "name": "edit", "class": "edit", "title": i["changes"].as_array().into_iter().flatten().map(|c| st(c, "path")).collect::<Vec<_>>().join(", "), "status": status })),
                    "mcp_tool_call" | "web_search" | "todo_list" => cx.tool(st(i, "id"), json!({ "name": i["type"], "class": "other", "title": format!("{} {}", st(i, "tool"), st(i, "query")).trim(), "status": status })),
                    _ => {}
                }
            }
            "turn.completed" => {
                let u = &v["usage"];
                cx.usage = json!({ "in": u["input_tokens"], "cached": u["cached_input_tokens"], "out": u["output_tokens"] });
                self.done = Some(TurnEnd { ok: true, ..Default::default() });
            }
            "turn.failed" => self.done = fail(st(&v["error"], "message")),
            "error" => self.err = st(&v, "message").into(),
            _ => {}
        }
        None
    }
    fn perm(&mut self, _: &mut Cx, _: &str, _: &Value) -> Option<TurnEnd> { None }
    fn cancel(&mut self, _: &mut Cx) {
        self.done = Some(TurnEnd { stopped: true, ..Default::default() });
        if let Some(p) = &self.proc { kill_tree(p.child.id()); }
    }
    fn ended(&self) -> bool { false }
}

// ---------------------------------------------------------------- OpenAI-compatible HTTP with a small tool loop

struct Http {
    p: Provider,
    gen: u64,
    msgs: Vec<Value>,
    calls: Vec<(String, String, String)>,
    todo: VecDeque<(String, String, Value)>,
    text: String,
    rounds: u32,
    no_tools: bool,
    running: Option<u32>,
    stop: Arc<AtomicU64>,
    pids: Arc<Mutex<Option<u32>>>,
}
impl Http {
    fn new(p: Provider) -> Http {
        Http { p, gen: 0, msgs: vec![], calls: vec![], todo: VecDeque::new(), text: String::new(), rounds: 0, no_tools: false, running: None, stop: Arc::new(AtomicU64::new(0)), pids: Arc::new(Mutex::new(None)) }
    }
    fn request(&mut self, cx: &Cx) -> Res<()> {
        let model = match cx.chat.m("model") { m if m.is_empty() => default_model(&self.p)?, m => m };
        self.gen = GEN.fetch_add(1, Ordering::SeqCst);
        (self.text, self.calls) = (String::new(), vec![]);
        let mut b = json!({ "model": model, "messages": self.msgs, "stream": true, "stream_options": { "include_usage": true } });
        if !self.no_tools { b["tools"] = tools::for_model(&cx.chat); }
        if !cx.chat.m("effort").is_empty() { b["reasoning_effort"] = json!(cx.chat.m("effort")); }
        let (p, key, env) = (self.p.clone(), secret_get(&self.p.id), self.p.env.clone());
        let (tx, gen, stop) = (cx.tx.clone(), self.gen, self.stop.clone());
        stop.store(gen, Ordering::SeqCst);
        std::thread::spawn(move || {
            let r = (|| -> Res<()> {
                let url = format!("{}/chat/completions", api(&p));
                let mut q = agent(Duration::from_secs(600)).post(&url).header("content-type", "application/json");
                if let Some(k) = key { q = q.header("authorization", format!("Bearer {k}")); }
                for (k, v) in &env { q = q.header(k, v); }
                let mut r = q.send(b.to_string()).map_err(|e| format!("Could not reach {url}: {e}"))?;
                let code = r.status().as_u16();
                if code >= 400 {
                    let after = r.headers().get("retry-after").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                    let t = r.body_mut().read_to_string().unwrap_or_default();
                    let m = serde_json::from_str::<Value>(&t).ok().and_then(|v| v["error"]["message"].as_str().or(v["error"].as_str()).map(String::from)).unwrap_or_else(|| clip(&t, 400));
                    return Err(match code { 404 => not_found(&p, &url), 401 | 403 => format!("The key was refused ({code}). {m}"), 429 => format!("Rate limited (429).{} {m}", if after.is_empty() { String::new() } else { format!(" Try again in {after} s.") }), _ => format!("{m} ({code})") });
                }
                for l in BufReader::new(r.body_mut().as_reader()).lines() {
                    let l = l.map_err(|e| format!("The connection dropped: {e}"))?;
                    if stop.load(Ordering::SeqCst) != gen { return Ok(()) }
                    if let Some(d) = l.strip_prefix("data:") { if tx.send(Msg::Line(gen, d.trim().into())).is_err() { return Ok(()) } }
                }
                Ok(())
            })();
            let _ = tx.send(Msg::Eof(gen, r.err().unwrap_or_default()));
        });
        Ok(())
    }
    /// Runs the next requested tool, or goes back to the model when all are done.
    fn step(&mut self, cx: &mut Cx) -> Option<TurnEnd> {
        while let Some((id, name, args)) = self.todo.front().cloned() {
            let t = tools::describe(&name, &args);
            cx.tool(&id, json!({ "name": name, "title": t.0, "class": t.1, "in": serde_json::to_string_pretty(&args).unwrap_or_default() }));
            let ins = tools::stays_inside(&cx.chat.cwd(), &name, &args);
            match cx.gate(&id, &t.0, &serde_json::to_string_pretty(&args).unwrap_or_default(), t.1, ins, json!({})) {
                Some(true) => { self.exec(cx); return None }
                Some(false) => self.result(cx, Err("This chat is read only.".into())),
                None => return None,
            }
        }
        self.rounds += 1;
        if self.rounds > 40 { return fail("Stopped after 40 rounds of tool use.") }
        self.request(cx).err().and_then(fail)
    }
    fn exec(&mut self, cx: &Cx) {
        let Some((id, name, args)) = self.todo.front().cloned() else { return };
        let (chat, tx, gen, pids) = (cx.chat.clone(), cx.tx.clone(), self.gen, self.pids.clone());
        self.running = Some(0);
        std::thread::spawn(move || { let r = tools::run(&chat, &name, &args, &pids); let _ = tx.send(Msg::Tool(gen, id, r)); });
    }
    fn result(&mut self, cx: &mut Cx, r: Res<String>) {
        let Some((id, ..)) = self.todo.pop_front() else { return };
        let (ok, t) = match r { Ok(t) => (true, t), Err(e) => (false, format!("Error: {e}")) };
        cx.tool(&id, json!({ "status": if ok { "ok" } else { "err" }, "out": t }));
        self.msgs.push(json!({ "role": "tool", "tool_call_id": id, "content": clip(&t, 30_000) }));
    }
}
impl Driver for Http {
    fn prompt(&mut self, cx: &mut Cx, p: &Prompt) -> Res<()> {
        let c = cx.chat.clone();
        self.rounds = 0;
        self.todo.clear();
        let mut sys = format!("You are an agent working in the folder {}. Use the tools when you need files or commands. Answer in Markdown.", c.cwd().display());
        let i = instructions(&c);
        if !i.is_empty() { sys += &format!("\n\n{i}"); }
        self.msgs = vec![json!({ "role": "system", "content": sys })];
        let past = c.messages();
        let end = past.iter().rposition(|m| st(m, "id") == p.id).unwrap_or(past.len());
        let start = if p.fresh { end } else { past[..end].iter().rposition(|m| m["fresh"] == true).unwrap_or(0).max(end.saturating_sub(40)) };
        self.msgs.extend(past[start..end].iter().filter_map(|m| crate::agents::say(m).map(|t| json!({ "role": m["role"], "content": t }))));
        let text = compose(&c, p, false, true);
        let im: Vec<Value> = p.files.iter().filter_map(|f| image(f)).map(|(m, d)| json!({ "type": "image_url", "image_url": { "url": format!("data:{m};base64,{d}") } })).collect();
        self.msgs.push(json!({ "role": "user", "content": if im.is_empty() { json!(text) } else { let mut a = vec![json!({ "type": "text", "text": text })]; a.extend(im); json!(a) } }));
        self.request(cx)
    }
    fn msg(&mut self, cx: &mut Cx, m: Msg) -> Option<TurnEnd> {
        match m {
            Msg::Line(g, l) if g == self.gen => {
                let v: Value = serde_json::from_str(&l).ok()?;
                if !v["error"].is_null() { self.gen = 0; return fail(v["error"]["message"].as_str().unwrap_or("The provider returned an error")) }
                let d = &v["choices"][0]["delta"];
                cx.text("think", if st(d, "reasoning_content").is_empty() { st(d, "reasoning") } else { st(d, "reasoning_content") });
                self.text += st(d, "content");
                cx.text("text", st(d, "content"));
                for t in d["tool_calls"].as_array().into_iter().flatten() {
                    let i = t["index"].as_u64().unwrap_or(self.calls.len() as u64) as usize;
                    if i > 64 { continue }
                    while self.calls.len() <= i { self.calls.push(Default::default()); }
                    let c = &mut self.calls[i];
                    if !st(t, "id").is_empty() { c.0 = st(t, "id").into(); }
                    c.1 += st(&t["function"], "name");
                    c.2 += st(&t["function"], "arguments");
                }
                let u = &v["usage"];
                if u.is_object() {
                    let add = |a: &Value, b: &Value| json!(a.as_u64().unwrap_or(0) + b.as_u64().unwrap_or(0));
                    cx.usage["in"] = add(&cx.usage["in"], &u["prompt_tokens"]);
                    cx.usage["out"] = add(&cx.usage["out"], &u["completion_tokens"]);
                    cx.usage["ctx"] = json!(u["prompt_tokens"].as_u64().unwrap_or(0) + u["completion_tokens"].as_u64().unwrap_or(0));
                    if let Some(c) = u["cost"].as_f64() { cx.usage["cost"] = json!(cx.usage["cost"].as_f64().unwrap_or(0.0) + c); }
                }
                None
            }
            Msg::Eof(g, e) if g == self.gen => {
                if !e.is_empty() {
                    if !self.no_tools && e.to_lowercase().contains("tool") && self.text.is_empty() {
                        self.no_tools = true;
                        cx.note("This model can't use tools, so it can only talk.");
                        return self.request(cx).err().and_then(fail);
                    }
                    return fail(e);
                }
                if self.calls.is_empty() {
                    return if self.text.trim().is_empty() && cx.answer_text().is_empty() { fail("The model returned an empty answer.") } else { Some(TurnEnd { ok: true, ..Default::default() }) };
                }
                let calls: Vec<_> = std::mem::take(&mut self.calls).into_iter().filter(|c| !c.1.is_empty()).map(|(id, n, a)| (if id.is_empty() { format!("call_{}", rand_hex(4)) } else { id }, n, a)).collect();
                self.msgs.push(json!({ "role": "assistant", "content": self.text, "tool_calls": calls.iter().map(|(i, n, a)| json!({ "id": i, "type": "function", "function": { "name": n, "arguments": if a.is_empty() { "{}" } else { a } } })).collect::<Vec<_>>() }));
                self.todo = calls.into_iter().map(|(i, n, a)| (i, n, serde_json::from_str(&a).unwrap_or(json!({})))).collect();
                self.step(cx)
            }
            Msg::Tool(g, id, r) if g == self.gen && self.todo.front().is_some_and(|t| t.0 == id) => { self.running = None; self.result(cx, r); self.step(cx) }
            _ => None,
        }
    }
    fn perm(&mut self, cx: &mut Cx, id: &str, ans: &Value) -> Option<TurnEnd> {
        if self.todo.front().is_none_or(|t| t.0 != id) { return None }
        if ans["ok"] == true { self.exec(cx); return None }
        self.result(cx, Err(format!("The user said no. {}", st(ans, "text"))));
        self.step(cx)
    }
    fn cancel(&mut self, cx: &mut Cx) {
        self.stop.store(0, Ordering::SeqCst);
        self.todo.clear();
        if let Some(p) = self.pids.lock().unwrap().take() { kill_tree(p); }
        // Ends the turn through the normal path.
        self.gen = GEN.fetch_add(1, Ordering::SeqCst);
        let _ = cx.tx.send(Msg::Eof(self.gen, "Stopped".into()));
        self.no_tools = true;
    }
    fn ended(&self) -> bool { false }
}

// ---------------------------------------------------------------- models

fn http_json(p: &Provider, path: &str) -> Res {
    let url = format!("{}/{path}", api(p));
    let mut q = agent(Duration::from_secs(20)).get(&url);
    if let Some(k) = secret_get(&p.id) { q = q.header("authorization", format!("Bearer {k}")); }
    for (k, v) in &p.env { q = q.header(k, v); }
    let mut r = q.call().map_err(|e| format!("{} can't be reached: {e}", p.name))?;
    let s = r.status().as_u16();
    let mut t = String::new();
    r.body_mut().as_reader().take(20_000_000).read_to_string(&mut t).map_err(|e| e.to_string())?;
    if s == 404 { return Err(not_found(p, &url)) }
    if s >= 400 { return Err(format!("{} answered {s} at {url}", p.name)) }
    serde_json::from_str(&t).map_err(|e| e.to_string())
}
fn default_model(p: &Provider) -> Res<String> {
    models(&p.id, false)?["models"].as_array().into_iter().flatten().map(|m| st(m, "id")).find(|m| !m.contains("embed")).map(String::from).ok_or_else(|| format!("{} has no models. Pick or add one first.", p.name))
}
/// Asks the provider itself what it offers. Cached for a day. Sends no prompt.
pub fn models(id: &str, refresh: bool) -> Res {
    let old = with_json("models.json", json!({}), |v| v[id].clone())?;
    if !refresh && old["models"].as_array().is_some_and(|a| !a.is_empty()) && now() - old["ts"].as_i64().unwrap_or(0) < 86_400_000 { return Ok(old) }
    let p = provider(id)?;
    let mut v = match p.kind.as_str() {
        "http" => json!({ "models": http_json(&p, "models")?["data"].as_array().into_iter().flatten().map(|m| json!({ "id": m["id"], "name": m.get("name").unwrap_or(&m["id"]), "max": m["context_length"] })).collect::<Vec<_>>() }),
        "claude" | "acp" => probe(&p)?,
        _ => json!({ "models": [] }),
    };
    v["ts"] = json!(now());
    with_json("models.json", json!({}), |m| m[id] = v.clone())?;
    Ok(v)
}
fn probe(p: &Provider) -> Res {
    let (tx, rx) = std::sync::mpsc::channel();
    let dir = core().data.join("tmp").join("probe");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let claude = p.kind == "claude";
    let args = if claude { words("-p --input-format stream-json --output-format stream-json --verbose") } else { p.args.clone() };
    let mut pr = Proc::start(p, &args, &dir, &[], tx)?;
    let rpc = |id: u64, m: &str, q: Value| json!({ "jsonrpc": "2.0", "id": id, "method": m, "params": q });
    pr.send(&if claude { json!({ "type": "control_request", "request_id": "probe", "request": { "subtype": "initialize" } }) } else { rpc(1, "initialize", json!({ "protocolVersion": 1, "clientCapabilities": {}, "clientInfo": { "name": "switchyard", "version": env!("CARGO_PKG_VERSION") } })) })?;
    let mut caps = Value::Null;
    loop {
        match rx.recv_timeout(Duration::from_secs(45)).map_err(|_| format!("{} did not answer in time", p.name))? {
            Msg::Eof(_, e) => return Err(format!("{} closed: {}", p.name, clip(&e, 400))),
            Msg::Line(_, l) => {
                let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
                if claude && st(&v, "type") == "control_response" {
                    let efforts = |m: &Value| m["supportedEffortLevels"].as_array().cloned().unwrap_or_default();
                    let ms = v["response"]["response"]["models"].as_array().cloned().unwrap_or_default();
                    let ef: Vec<Value> = ms.iter().map(efforts).max_by_key(|e| e.len()).unwrap_or_default().into_iter().map(|e| json!({ "id": e, "name": e })).collect();
                    return Ok(json!({ "models": ms.iter().map(|m| json!({ "id": m["value"], "name": m["displayName"], "about": m["description"] })).collect::<Vec<_>>(), "efforts": ef }));
                }
                if !v["error"].is_null() { return Err(format!("{}: {}", p.name, st(&v["error"], "message"))) }
                match v["id"].as_u64() {
                    Some(1) => { caps = v["result"]["agentCapabilities"].clone(); pr.send(&rpc(2, "session/new", json!({ "cwd": dir.to_string_lossy(), "mcpServers": [] })))?; }
                    Some(2) => {
                        let r = &v["result"];
                        let pick = |cat: &str| r["configOptions"].as_array().into_iter().flatten().filter(|o| st(o, "category") == cat || st(o, "id") == cat).flat_map(|o| o["options"].as_array().cloned().unwrap_or_default()).flat_map(|x| x["options"].as_array().cloned().unwrap_or_else(|| vec![x.clone()])).map(|x| json!({ "id": x["value"], "name": x["name"] })).collect::<Vec<_>>();
                        let mut ms = pick("model");
                        if ms.is_empty() { ms = r["models"]["availableModels"].as_array().into_iter().flatten().map(|x| json!({ "id": x["modelId"], "name": x["name"] })).collect(); }
                        let out = json!({ "models": ms, "efforts": pick("thought_level") });
                        if caps["sessionCapabilities"]["delete"].is_object() {
                            pr.send(&rpc(3, "session/delete", json!({ "sessionId": r["sessionId"] })))?;
                            let _ = rx.recv_timeout(Duration::from_secs(3));
                        }
                        return Ok(out);
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }
}
/// Reads a page the user attached, as text.
pub fn fetch_text(url: &str) -> Res<String> {
    if !url.starts_with("http://") && !url.starts_with("https://") { return Err("Only web addresses can be read".into()) }
    let mut r = agent(Duration::from_secs(15)).get(url).header("user-agent", "Mozilla/5.0 (compatible; desktop-reader)").call().map_err(|e| e.to_string())?;
    let mut b = vec![];
    r.body_mut().as_reader().take(2_000_000).read_to_end(&mut b).map_err(|e| e.to_string())?;
    Ok(tools::html_text(&String::from_utf8_lossy(&b)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_app_that_is_not_installed_is_not_found() {
        assert_eq!(in_app("Not.An.App_0000000000000", "x.exe"), None);
        // Where the Codex app is installed, its own `codex` is found and is a file.
        if let Some(f) = in_app(CODEX_APP, r"app\resources\codex.exe") { assert!(f.is_file() && f.ends_with("codex.exe")) }
    }
    #[test]
    fn an_address_without_a_path_is_bare() {
        assert!(bare("http://localhost:8129") && bare("http://localhost:8129/") && bare("https://example.com"));
        assert!(!bare("http://localhost:8129/v1") && !bare("https://openrouter.ai/api/v1") && !bare("localhost"));
    }
    #[test]
    fn quotes_keep_paths_together() {
        assert_eq!(words(r#""C:\My tools\x.exe" -m  "a b" {file} "" c"#), [r"C:\My tools\x.exe", "-m", "a b", "{file}", "", "c"]);
        assert!(words("  ").is_empty());
    }
    #[test]
    fn only_a_refusal_of_tools_counts() {
        let claw = json!({ "code": -32603, "message": "Internal error", "data": { "details": "ACP bridge mode does not support per-session MCP servers." } });
        assert!(about_tools(&claw));
        assert_eq!(reason(&claw), "ACP bridge mode does not support per-session MCP servers.");
        assert!(about_tools(&json!({ "code": -32602, "message": "Invalid params: mcpServers must be empty" })));
        assert!(!about_tools(&json!({ "code": -32000, "message": "Authentication required" })));
        assert!(!about_tools(&Value::Null));
        assert_eq!(reason(&json!({ "message": "No", "data": "because" })), "because");
        assert_eq!(reason(&json!({ "message": "No" })), "No");
    }
    #[test]
    fn inside_checks_real_paths() {
        let d = std::env::temp_dir().join(format!("sy-{}", rand_hex(4)));
        std::fs::create_dir_all(d.join("a")).unwrap();
        assert!(inside(&d, "a/new.txt"));
        assert!(!inside(&d.join("a"), "../x.txt"));
        assert!(!inside(&d.join("a"), &d.join("x.txt").to_string_lossy()));
        std::fs::remove_dir_all(d).unwrap();
    }
}
