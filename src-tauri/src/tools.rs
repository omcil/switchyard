//! Tools agents can use: workspace tools for every provider, and file tools for HTTP models.
//! CLI agents reach the workspace tools through a small MCP server (this program run with `--mcp`).
use crate::{
    agents::{self, Chat},
    drivers, flow, hooks, linked,
    store::*,
    together, vault,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

struct Tool {
    name: &'static str,
    /// read, make (adds something new), edit, exec
    class: &'static str,
    about: &'static str,
    /// `name:type` pairs; a trailing `?` marks an optional one.
    args: &'static str,
}
const CARD_HELP: &str = "Creates an interactive card from one self-contained HTML file with inline CSS and JavaScript. It runs in a sandbox: no network, no files. Keep state with `await card.get()` (returns an object) and `card.set(object)`; react to outside changes with `card.onData(fn)`. Colours: use CSS variables --bg --fg --muted --line --accent --good --bad.";
const WORKSPACE: &[Tool] = &[
    Tool { name: "list_items", class: "read", about: "Lists notes, chats, canvases, cards, workflows and folders in the user's workspace.", args: "folder:string? kind:string?" },
    Tool { name: "search_items", class: "read", about: "Searches names and contents in the workspace.", args: "query:string" },
    Tool { name: "read_item", class: "read", about: "Reads one workspace item by path. Chats come back as a transcript.", args: "path:string" },
    Tool { name: "create_note", class: "make", about: "Creates a Markdown note.", args: "title:string text:string folder:string?" },
    Tool { name: "update_note", class: "edit", about: "Replaces a note's text, or adds to its end. The earlier version goes to the trash.", args: "path:string text:string append:boolean?" },
    Tool { name: "create_card", class: "make", about: CARD_HELP, args: "title:string html:string folder:string?" },
    Tool { name: "card_data", class: "edit", about: "Reads the data a card keeps, or replaces it when `data` is given. Cards update live.", args: "path:string data:object?" },
    Tool { name: "create_canvas", class: "make", about: "Creates a canvas and lays out existing items on it.", args: "title:string items:array? folder:string?" },
    Tool { name: "place_on_canvas", class: "make", about: "Puts an existing item, or a text card, on a canvas.", args: "canvas:string path:string? text:string? x:number? y:number?" },
    Tool { name: "create_folder", class: "make", about: "Creates a folder.", args: "name:string folder:string?" },
    Tool { name: "move_item", class: "edit", about: "Renames or moves an item. Links to it are updated.", args: "from:string to:string" },
    Tool { name: "open_item", class: "make", about: "Opens an item in the user's window.", args: "path:string" },
    Tool { name: "set_appearance", class: "make", about: "Changes the look of the app. theme: light, dark or system. accent: amber, green, blue, rose or violet. scale: 80 to 150.", args: "theme:string? accent:string? scale:number?" },
    Tool { name: "list_agents", class: "read", about: "Lists the agents (chats) with their provider, state and last answer.", args: "" },
    Tool { name: "agent_result", class: "read", about: "Returns another agent's state and its latest answer.", args: "path:string" },
    Tool { name: "list_terminals", class: "read", about: "Lists the user's linked terminals with their ids, folder and shared notes file.", args: "" },
    Tool { name: "read_terminal", class: "read", about: "Returns the last lines that a linked terminal shows. The user may be asked first. Nothing can be typed into it.", args: "id:string lines:number?" },
    Tool { name: "create_workflow", class: "make", about: "Creates a workflow. nodes: [{id, type, title, ...}] where type is input {text}, agent {prompt, provider?, permission?, retries?}, decision {test: contains|equals|empty, value}, approval {text}, delay {seconds}, note {path, text}, output {text}. edges: [{from, to, when: always|pass|fail|error}]. Text may use {{input}}, {{prev}} and {{node title}}.", args: "title:string nodes:array edges:array folder:string?" },
    Tool { name: "start_agent", class: "exec", about: "Starts another agent on a task. Read its answer later with agent_result.", args: "title:string prompt:string provider:string? model:string? folder:string?" },
    Tool { name: "send_to_agent", class: "exec", about: "Sends a message to an existing agent.", args: "path:string prompt:string" },
    Tool { name: "run_workflow", class: "exec", about: "Runs a workflow.", args: "path:string input:string?" },
];
/// For agents that work in the same project. Those in terminals get only this one.
const WORK: Tool = Tool { name: "project_work", class: "read", about: "Shows who else works on this project right now, what for, and which files they changed. With `file` it shows the exact changes to that file.", args: "file:string?" };
const FILES: &[Tool] = &[
    Tool { name: "read_file", class: "read", about: "Reads a text file in the working folder.", args: "path:string from_line:number? lines:number?" },
    Tool { name: "list_dir", class: "read", about: "Lists a folder.", args: "path:string?" },
    Tool { name: "search_text", class: "read", about: "Finds lines that contain some text, in all files below a folder.", args: "query:string path:string?" },
    Tool { name: "write_file", class: "edit", about: "Creates a file or replaces all of it.", args: "path:string content:string" },
    Tool { name: "edit_file", class: "edit", about: "Replaces one exact piece of text in a file.", args: "path:string old:string new:string" },
    Tool { name: "run_command", class: "exec", about: "Runs a command in the working folder and returns its output. PowerShell on Windows.", args: "command:string" },
];
fn schema(t: &Tool) -> Value {
    let (mut props, mut req) = (json!({}), vec![]);
    for a in t.args.split_whitespace() {
        let (n, ty) = a.split_once(':').unwrap();
        let opt = ty.ends_with('?');
        let ty = ty.trim_end_matches('?');
        props[n] = if ty == "array" { json!({ "type": "array", "items": {} }) } else { json!({ "type": ty }) };
        if !opt {
            req.push(n);
        }
    }
    json!({ "type": "object", "properties": props, "required": req })
}
/// An agent that was started by an agent or a workflow can't start more of them.
fn spawned(c: &Chat) -> bool {
    c.meta()["spawned"] == true
}
fn workspace_on(c: &Chat) -> bool {
    let m = c.meta();
    m["tools"].as_bool().unwrap_or_else(|| m["assistant"] == true || drivers::provider(st(&m, "provider")).is_ok_and(|p| p.kind != "http"))
}
fn offered(c: &Chat) -> impl Iterator<Item = &'static Tool> {
    let (s, r) = (spawned(c), c.mode() == "read");
    WORKSPACE.iter().filter(move |t| !(s && t.class == "exec") && (!r || t.class == "read")).chain(together::on().then_some(&WORK))
}
pub fn for_model(c: &Chat) -> Value {
    let read = c.mode() == "read";
    let files = FILES.iter().filter(|t| !read || t.class == "read");
    // While there are no others, nothing is said about them, so it costs no tokens.
    let others = together::others(&c.id);
    let ws: Vec<&Tool> = if workspace_on(c) { offered(c).filter(|t| t.name != WORK.name || others).collect() } else if others { vec![&WORK] } else { vec![] };
    files.chain(ws).map(|t| json!({ "type": "function", "function": { "name": t.name, "description": t.about, "parameters": schema(t) } })).collect()
}
fn find(name: &str) -> Option<&'static Tool> {
    FILES.iter().chain(WORKSPACE).chain([&WORK]).find(|t| t.name == name)
}
/// A readable line and the permission class for a call.
pub fn describe(name: &str, a: &Value) -> (String, &'static str) {
    let Some(t) = find(name) else { return (format!("Unknown tool {name}"), "other") };
    let what = ["command", "path", "title", "query", "canvas", "from", "name"].iter().map(|k| st(a, k)).find(|s| !s.is_empty()).unwrap_or("");
    if name == "read_terminal" {
        let (what, allowed) = linked::question(st(a, "id"));
        return (what, if allowed { "read" } else { "terminal" });
    }
    let class = if name == "card_data" && a["data"].is_null() { "read" } else { t.class };
    let verb = name.replace('_', " ");
    let verb = verb[..1].to_uppercase() + &verb[1..];
    (if what.is_empty() { verb } else { format!("{verb}: {}", clip(what, 140)) }, class)
}
fn in_cwd(cwd: &Path, p: &str) -> Res<PathBuf> {
    let p = p.trim();
    let r = Path::new(p);
    let rel = if r.is_absolute() { r.strip_prefix(cwd).map_err(|_| format!("{p} is outside the working folder"))?.to_string_lossy().to_string() } else { p.trim_start_matches("./").to_string() };
    vault::safe_in(cwd, &rel)
}
pub fn stays_inside(cwd: &Path, name: &str, a: &Value) -> bool {
    !FILES.iter().any(|t| t.name == name) || name == "run_command" || in_cwd(cwd, st(a, "path")).is_ok()
}
/// Files that usually hold credentials are never read or attached automatically.
pub fn secret_file(p: &Path) -> bool {
    let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let ext = n.rsplit('.').next().unwrap_or("");
    (n.starts_with(".env") && !n.ends_with(".example") && !n.ends_with(".sample")) || ["pem", "pfx", "p12", "key", "kdbx", "ppk"].contains(&ext) || ["id_rsa", "id_ed25519", "credentials", "credentials.json", ".npmrc", ".netrc", ".pypirc", "auth.json", "secrets.json"].contains(&n.as_str())
}
fn text_of(f: &Path, max: u64) -> Res<String> {
    if secret_file(f) {
        return Err("This file may hold secrets, so it is not read automatically.".into());
    }
    let mut b = vec![];
    fs::File::open(f).map_err(|e| format!("{}: {e}", f.display()))?.take(max).read_to_end(&mut b).map_err(|e| e.to_string())?;
    if b.iter().take(4000).any(|x| *x == 0) {
        return Err("This is not a text file.".into());
    }
    Ok(String::from_utf8_lossy(&b).into())
}

/// Runs a tool for an HTTP model, with the others who work on the same files in mind.
pub fn run(chat: &Arc<Chat>, name: &str, a: &Value, pid: &Mutex<Option<u32>>) -> Res<String> {
    let (t, call) = (together::touch(name, a, &chat.cwd()), rand_hex(4));
    together::start(&chat.id, "", &call, &t, together::WAIT)?;
    let r = act(chat, name, a, pid);
    let said = together::end(&chat.id, "", &call, &t, r.is_ok()) + &together::more(&chat.id);
    let add = |t: String| if said.is_empty() { t } else { format!("{t}\n\n{said}") };
    r.map(add).map_err(add)
}
fn act(chat: &Arc<Chat>, name: &str, a: &Value, pid: &Mutex<Option<u32>>) -> Res<String> {
    let cwd = chat.cwd();
    match name {
        "read_file" => {
            let t = text_of(&in_cwd(&cwd, need(a, "path")?)?, 2_000_000)?;
            let from = a["from_line"].as_u64().unwrap_or(1).max(1) as usize;
            let n = a["lines"].as_u64().unwrap_or(800).clamp(1, 2000) as usize;
            let total = t.lines().count();
            let part: String = t.lines().enumerate().skip(from - 1).take(n).map(|(i, l)| format!("{}\t{}\n", i + 1, clip(l, 1000))).collect();
            Ok(if from + n <= total { format!("{part}({total} lines in all)") } else { part })
        }
        "list_dir" => {
            let d = in_cwd(&cwd, st(a, "path"))?;
            let mut v: Vec<String> = fs::read_dir(&d).map_err(|e| e.to_string())?.flatten().map(|e| format!("{}{}", e.file_name().to_string_lossy(), if e.path().is_dir() { "/" } else { "" })).collect();
            v.sort();
            v.truncate(500);
            Ok(v.join("\n"))
        }
        "search_text" => {
            let q = need(a, "query")?.to_lowercase();
            let mut out = vec![];
            let end = Instant::now() + Duration::from_secs(10);
            walk(&in_cwd(&cwd, st(a, "path"))?, &mut |f| {
                if let Ok(t) = text_of(f, 1_000_000) {
                    for (i, l) in t.lines().enumerate().filter(|(_, l)| l.to_lowercase().contains(&q)).take(20) {
                        out.push(format!("{}:{}: {}", f.strip_prefix(&cwd).unwrap_or(f).display(), i + 1, clip(l.trim(), 200)));
                    }
                }
                out.len() < 200 && Instant::now() < end
            });
            Ok(if out.is_empty() { "Nothing found".into() } else { out.join("\n") })
        }
        "write_file" => {
            let f = in_cwd(&cwd, need(a, "path")?)?;
            atomic_write(&f, st(a, "content").as_bytes())?;
            Ok(format!("Wrote {}", st(a, "path")))
        }
        "edit_file" => {
            let f = in_cwd(&cwd, need(a, "path")?)?;
            let t = fs::read_to_string(&f).map_err(|e| e.to_string())?;
            let old = need(a, "old")?;
            match t.matches(old).count() {
                0 => Err("That text is not in the file. Read it again and copy the text exactly.".into()),
                1 => atomic_write(&f, t.replacen(old, st(a, "new"), 1).as_bytes()).map(|_| "Changed".into()),
                n => Err(format!("That text appears {n} times. Include more of the lines around it.")),
            }
        }
        "run_command" => command(&cwd, need(a, "command")?, pid),
        _ => workspace(chat, name, a),
    }
}
fn walk(d: &Path, f: &mut dyn FnMut(&Path) -> bool) -> bool {
    for e in fs::read_dir(d).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().to_string();
        let Ok(t) = e.file_type() else { continue };
        if t.is_dir() {
            if !vault::SKIP.contains(&n.as_str()) && !walk(&e.path(), f) {
                return false;
            }
        } else if t.is_file() && !f(&e.path()) {
            return false;
        }
    }
    true
}
/// Files below a folder whose path contains every word, best matches first.
pub fn find_files(d: &Path, q: &str, limit: usize) -> Vec<String> {
    let words: Vec<String> = q.to_lowercase().split_whitespace().map(String::from).collect();
    let mut v = vec![];
    let end = Instant::now() + Duration::from_millis(1500);
    walk(d, &mut |f| {
        let r = f.strip_prefix(d).unwrap_or(f).to_string_lossy().replace('\\', "/");
        let l = r.to_lowercase();
        if words.iter().all(|w| l.contains(w)) {
            v.push(r);
        }
        v.len() < 2000 && Instant::now() < end
    });
    v.sort_by_key(|r| (!words.first().is_some_and(|w| r.rsplit('/').next().unwrap_or("").to_lowercase().starts_with(w)), r.len()));
    v.truncate(limit);
    v
}
pub fn command(cwd: &Path, line: &str, pid: &Mutex<Option<u32>>) -> Res<String> {
    let mut c = if cfg!(windows) {
        let mut c = cmd(which("pwsh").or_else(|| which("powershell")).ok_or("PowerShell was not found")?);
        c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; {line}")]);
        c
    } else {
        let mut c = cmd("sh");
        c.args(["-c", line]);
        c
    };
    let mut ch = c.current_dir(cwd).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|e| e.to_string())?;
    adopt(&ch);
    *pid.lock().unwrap() = Some(ch.id());
    let rd = |r: Box<dyn Read + Send>| std::thread::spawn(move || { let mut b = vec![]; let mut r = r; let _ = r.by_ref().take(400_000).read_to_end(&mut b); let _ = std::io::copy(&mut r, &mut std::io::sink()); String::from_utf8_lossy(&b).to_string() });
    let (o, e) = (rd(Box::new(ch.stdout.take().unwrap())), rd(Box::new(ch.stderr.take().unwrap())));
    let end = Instant::now() + Duration::from_secs(300);
    let code = loop {
        match ch.try_wait() {
            Ok(Some(s)) => break s.code(),
            _ if Instant::now() > end => {
                kill_tree(ch.id());
                let _ = ch.wait();
                *pid.lock().unwrap() = None;
                return Err("Stopped after 5 minutes.".into());
            }
            _ => std::thread::sleep(Duration::from_millis(40)),
        }
    };
    *pid.lock().unwrap() = None;
    let (o, e) = (o.join().unwrap_or_default(), e.join().unwrap_or_default());
    let t = clip(format!("{}\n{}", o.trim_end(), e.trim_end()).trim(), 30_000);
    Ok(match code { Some(0) if t.is_empty() => "Done, with no output".into(), Some(0) => t, c => format!("{t}\n(exit code {})", c.map(|c| c.to_string()).unwrap_or("none".into())) })
}

// ---------------------------------------------------------------- workspace

fn workspace(chat: &Arc<Chat>, name: &str, a: &Value) -> Res<String> {
    if name == WORK.name {
        return together::report(&chat.id, &chat.cwd(), st(a, "file"));
    }
    let tool = WORKSPACE.iter().find(|t| t.name == name).ok_or_else(|| format!("There is no tool called {name}"))?;
    if tool.class == "exec" && spawned(chat) {
        return Err("An agent started by another agent or a workflow can't start more.".into());
    }
    let parent = vault::dir_of(&chat.path());
    let dir = a["folder"].as_str().map(|s| s.trim_matches('/').to_string()).unwrap_or(parent);
    match name {
        "list_items" => {
            let k = st(a, "kind");
            let pre = if st(a, "folder").is_empty() { String::new() } else { format!("{dir}/") };
            let v: Vec<String> = vault::tree().iter().filter(|t| (k.is_empty() || st(t, "k") == k) && st(t, "p").starts_with(&pre)).take(600).map(|t| format!("{}\t{}", st(t, "k"), st(t, "p"))).collect();
            Ok(if v.is_empty() { "Nothing here".into() } else { v.join("\n") })
        }
        "search_items" => Ok(vault::search(need(a, "query")?, 40).iter().filter(|h| h["trash"].is_null()).map(|h| format!("{}\t{}\t{}", st(h, "k"), st(h, "p"), st(h, "x"))).collect::<Vec<_>>().join("\n")),
        "read_item" => read_item(need(a, "path")?, 40_000),
        "create_note" => vault::create(&dir, need(a, "title")?, ".md", st(a, "text")).map(made),
        "update_note" => {
            let p = need(a, "path")?;
            if vault::kind(p) != "note" {
                return Err("Only notes can be changed this way".into());
            }
            let old = fs::read_to_string(vault::safe(p)?).map_err(|e| e.to_string())?;
            vault::keep(p)?;
            let t = if a["append"] == true { format!("{}\n\n{}", old.trim_end(), st(a, "text")) } else { st(a, "text").into() };
            vault::save(p, &t, None).map(|_| "Updated".into())
        }
        "create_card" => vault::create(&dir, need(a, "title")?, ".html", need(a, "html")?).map(made),
        "card_data" => {
            let p = need(a, "path")?;
            if vault::kind(p) != "card" || !vault::safe(p)?.exists() {
                return Err("That is not a card".into());
            }
            if a["data"].is_null() {
                return Ok(crate::web::card_get(p).to_string());
            }
            crate::web::card_set(p, a["data"].clone()).map(|_| "Saved".into())
        }
        "create_folder" => vault::create(&dir, need(a, "name")?, "", "").map(made),
        "create_canvas" => {
            let mut nodes = vec![];
            for (i, p) in a["items"].as_array().into_iter().flatten().filter_map(Value::as_str).enumerate() {
                nodes.push(node_for(p, 80.0 + (i % 3) as f64 * 500.0, 80.0 + (i / 3) as f64 * 480.0)?);
            }
            vault::create(&dir, need(a, "title")?, ".canvas", &serde_json::to_string_pretty(&json!({ "nodes": nodes, "edges": [] })).unwrap()).map(made)
        }
        "place_on_canvas" => {
            let c = need(a, "canvas")?;
            if vault::kind(c) != "canvas" {
                return Err("That is not a canvas".into());
            }
            let mut v = read_json(&vault::safe(c)?)?;
            let right = v["nodes"].as_array().into_iter().flatten().map(|n| n["x"].as_f64().unwrap_or(0.0) + n["width"].as_f64().unwrap_or(0.0)).fold(40.0, f64::max);
            let top = v["nodes"].as_array().into_iter().flatten().filter_map(|n| n["y"].as_f64()).fold(f64::INFINITY, f64::min);
            let (x, y) = (a["x"].as_f64().unwrap_or(right + 40.0), a["y"].as_f64().unwrap_or(if top.is_finite() { top } else { 80.0 }));
            let n = if st(a, "path").is_empty() { json!({ "id": rand_hex(8), "type": "text", "text": need(a, "text")?, "x": x, "y": y, "width": 320, "height": 200 }) } else { node_for(st(a, "path"), x, y)? };
            v["nodes"].as_array_mut().ok_or("That canvas is damaged")?.push(n);
            vault::save(c, &serde_json::to_string_pretty(&v).unwrap(), None).map(|_| "Placed".into())
        }
        "move_item" => vault::rename(need(a, "from")?, need(a, "to")?),
        "open_item" => {
            let p = need(a, "path")?;
            if !vault::safe(p)?.exists() {
                return Err("No such item".into());
            }
            core().emit("open", json!({ "p": p }));
            Ok("Opened".into())
        }
        "set_appearance" => {
            let mut p = json!({});
            if ["light", "dark", "system"].contains(&st(a, "theme")) { p["theme"] = a["theme"].clone(); }
            if ["amber", "green", "blue", "rose", "violet"].contains(&st(a, "accent")) { p["accent"] = a["accent"].clone(); }
            if let Some(s) = a["scale"].as_f64() { p["scale"] = json!(s.clamp(80.0, 150.0) as i64); }
            if p == json!({}) { return Err("Nothing to change. Use one of the listed values.".into()) }
            core().patch(json!({ "appearance": p })).map(|_| "Changed".into())
        }
        "list_agents" => Ok(agents::list().iter().filter(|c| st(c, "id") != chat.id).take(100).map(|c| format!("{}\t{}\t{}\t{}", st(c, "p"), st(c, "provider"), if st(c, "status") == "idle" { st(c, "state") } else { st(c, "status") }, st(c, "peek"))).collect::<Vec<_>>().join("\n")),
        "agent_result" => {
            let c = agents::get(need(a, "path")?)?;
            let last = c.messages().iter().rev().find(|m| st(m, "role") == "assistant").and_then(agents::say).unwrap_or("(no answer yet)".into());
            Ok(format!("State: {}\n\n{}", c.status(), clip(&last, 30_000)))
        }
        "list_terminals" => Ok(linked::listing()),
        "read_terminal" => linked::read(need(a, "id")?, a["lines"].as_u64().unwrap_or(100).clamp(1, 2000) as usize),
        "start_agent" => {
            let busy = agents::list().iter().filter(|c| c["spawned"] == true && st(c, "status") != "idle").count();
            if busy >= 6 {
                return Err("Six agents started by agents are already working. Wait for one to finish.".into());
            }
            let m = chat.meta();
            let same = st(a, "provider").is_empty();
            let opts = json!({ "provider": if same { st(&m, "provider") } else { st(a, "provider") }, "model": if st(a, "model").is_empty() && same { st(&m, "model") } else { st(a, "model") }, "permission": lower(chat.mode()), "cwd": m["cwd"], "spawned": true });
            let p = agents::new_chat(&dir, need(a, "title")?, &opts)?;
            agents::get(&p)?.send(agents::Prompt { text: need(a, "prompt")?.into(), from: chat.title(), ..Default::default() })?;
            Ok(format!("Started. Its path is {p}"))
        }
        "send_to_agent" => {
            let p = need(a, "path")?;
            let c = agents::get(p)?;
            if c.id == chat.id {
                return Err("That is this chat".into());
            }
            if c.is_group() {
                return Err("That is a group chat. Only the user can write there.".into());
            }
            if c.mode() == "full" && chat.mode() != "full" {
                return Err("That agent has more access than this one, so it can't be directed from here.".into());
            }
            c.send(agents::Prompt { text: need(a, "prompt")?.into(), from: chat.title(), ..Default::default() })?;
            Ok("Sent".into())
        }
        "create_workflow" => {
            let mut v = json!({ "v": 1, "nodes": a["nodes"], "edges": a["edges"] });
            flow::tidy(&mut v)?;
            vault::create(&dir, need(a, "title")?, ".flow", &serde_json::to_string_pretty(&v).unwrap()).map(made)
        }
        "run_workflow" => flow::start(need(a, "path")?, st(a, "input"), "agent").map(|_| "Started".into()),
        _ => Err("Not available".into()),
    }
}
/// An agent can pass on at most its own access, and never full access.
fn lower(m: &str) -> &str {
    if m == "full" { "edits" } else { m }
}
fn made(p: String) -> String {
    format!("Created {p}")
}
fn node_for(p: &str, x: f64, y: f64) -> Res {
    if !vault::safe(p)?.exists() {
        return Err(format!("There is no item at {p}"));
    }
    let (w, h) = match vault::kind(p) { "chat" => (460, 560), "note" => (420, 440), "image" => (360, 280), _ => (460, 400) };
    Ok(json!({ "id": rand_hex(8), "type": "file", "file": p, "x": x, "y": y, "width": w, "height": h }))
}
pub fn read_item(p: &str, max: usize) -> Res<String> {
    let f = vault::safe(p)?;
    match vault::kind(p) {
        "chat" => {
            let c = agents::get(p)?;
            let t = c.messages().iter().filter_map(|m| agents::say(m).map(|t| format!("{}: {t}", agents::who(m)))).collect::<Vec<_>>().join("\n\n");
            let n = t.chars().count();
            Ok(if n > max { t.chars().skip(n - max).collect() } else { t })
        }
        "canvas" => {
            let v = read_json(&f)?;
            Ok(v["nodes"].as_array().into_iter().flatten().map(|n| { let what = ["file", "text", "url", "label"].iter().map(|k| st(n, k)).find(|s| !s.is_empty()).unwrap_or(""); format!("- {}: {}", st(n, "type"), clip(what, 1500)) }).collect::<Vec<_>>().join("\n"))
        }
        "image" => Err("This is an image. Attach it to see it.".into()),
        "terms" => Ok("These are linked terminals. list_terminals and read_terminal show what is in them.".into()),
        _ if f.is_dir() => Ok(vault::tree().iter().filter(|t| st(t, "p").starts_with(&format!("{p}/"))).take(300).map(|t| st(t, "p").to_string()).collect::<Vec<_>>().join("\n")),
        _ => text_of(&f, max as u64 * 4).map(|t| clip(&t, max)),
    }
}

// ---------------------------------------------------------------- references in messages

/// `@` references. Contents are marked as material, not as instructions.
pub fn reference(kind: &str, path: &str, inline: bool) -> String {
    let wrap = |t: &str| format!("<reference kind=\"{kind}\" from=\"{}\">\n{t}\n</reference>\n\n", path.replace('"', "'"));
    let abs = Path::new(path);
    match kind {
        "web" => wrap(&drivers::fetch_text(path).map(|t| clip(&t, 20_000)).unwrap_or_else(|e| format!("(could not be read: {e})"))),
        // Files outside the vault: agents open them themselves, HTTP models get the text.
        _ if abs.is_absolute() && abs.is_dir() => wrap(&if inline { find_files(abs, "", 300).join("\n") } else { "(a folder you can read)".into() }),
        _ if abs.is_absolute() => if inline { wrap(&file_excerpt(abs, 20_000)) } else { wrap("(a file you can read)") },
        _ if vault::kind(path) == "terms" => wrap(&linked::excerpt(path).unwrap_or_else(|e| format!("({e})"))),
        _ => wrap(&read_item(path, 20_000).unwrap_or_else(|e| format!("({e})"))),
    }
}
pub fn file_excerpt(p: &Path, n: usize) -> String {
    match text_of(p, n as u64 * 4) {
        Ok(t) => format!("```\n{}\n```\n", clip(&t, n)),
        Err(e) => format!("({e})\n"),
    }
}
/// Readable text of a web page, without scripts, styles or tags.
pub fn html_text(h: &str) -> String {
    let low = h.to_ascii_lowercase();
    let (mut o, mut i) = (String::new(), 0);
    while let Some(lt) = low[i..].find('<').map(|x| x + i) {
        o += &h[i..lt];
        let skip = ["script", "style", "svg", "noscript", "head", "!--"].iter().find(|t| low[lt + 1..].starts_with(**t));
        let end = match skip { Some(&"!--") => "-->".to_string(), Some(t) => format!("</{t}"), None => ">".into() };
        let Some(e) = low[lt..].find(&end).map(|x| x + lt) else { i = h.len(); break };
        let tag = &low[lt + 1..e.min(lt + 12).max(lt + 1)];
        if skip.is_none() && ["p", "/p", "br", "div", "/div", "li", "tr", "h1", "h2", "h3", "h4", "/h", "pre", "section", "article"].iter().any(|b| tag.starts_with(b)) {
            o.push('\n');
        }
        i = low[e..].find('>').map(|x| e + x + 1).unwrap_or(h.len());
    }
    o += &h[i.min(h.len())..];
    for (a, b) in [("&nbsp;", " "), ("&lt;", "<"), ("&gt;", ">"), ("&quot;", "\""), ("&#39;", "'"), ("&#x27;", "'"), ("&amp;", "&")] {
        o = o.replace(a, b);
    }
    let mut out: Vec<String> = vec![];
    for l in o.lines().map(|l| l.split_whitespace().collect::<Vec<_>>().join(" ")) {
        if !l.is_empty() || out.last().is_some_and(|p| !p.is_empty()) {
            out.push(l);
        }
    }
    out.join("\n").trim().to_string()
}

// ---------------------------------------------------------------- MCP bridge

static TOKENS: Mutex<Option<(u16, HashMap<String, String>)>> = Mutex::new(None);
type Server = (String, String, Vec<String>, Vec<(String, String)>);
/// A key for programs that the app starts: the id of a chat, `term:` and a terminal, or `opencode` for the
/// app's own OpenCode server. The listener only accepts this computer, and each key opens only its own part.
pub fn token(who: &str) -> Option<(u16, String)> {
    let mut g = TOKENS.lock().unwrap();
    if g.is_none() {
        let l = TcpListener::bind(("127.0.0.1", 0)).ok()?;
        let port = l.local_addr().ok()?.port();
        *g = Some((port, HashMap::new()));
        std::thread::spawn(move || {
            for s in l.incoming().flatten() {
                std::thread::spawn(move || { let _ = serve(s); });
            }
        });
    }
    let (port, m) = g.as_mut()?;
    if let Some((t, _)) = m.iter().find(|(_, id)| *id == who) {
        return Some((*port, t.clone()));
    }
    let t = rand_hex(24);
    m.insert(t.clone(), who.into());
    Some((*port, t))
}
pub fn revoke(who: &str) {
    if let Some((_, m)) = TOKENS.lock().unwrap().as_mut() {
        m.retain(|_, id| id != who);
    }
}
/// Gives a CLI agent the workspace tools.
pub fn mcp_server(c: &Arc<Chat>) -> Option<Server> {
    if !workspace_on(c) {
        return None;
    }
    let (port, t) = token(&c.id)?;
    let exe = std::env::current_exe().ok()?.to_string_lossy().to_string();
    Some(("switchyard".into(), exe, vec!["--mcp".into()], vec![("SY_PORT".into(), port.to_string()), ("SY_TOKEN".into(), t)]))
}
fn serve(s: TcpStream) -> Res<()> {
    s.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let mut w = s.try_clone().map_err(|e| e.to_string())?;
    let mut line = String::new();
    // A whole file can be in it.
    BufReader::new(s.take(40_000_000)).read_line(&mut line).map_err(|e| e.to_string())?;
    let v: Value = serde_json::from_str(&line).map_err(|e| e.to_string())?;
    let id = TOKENS.lock().unwrap().as_ref().and_then(|t| t.1.get(st(&v, "token")).cloned()).ok_or("no access")?;
    let show = |t: &Tool| json!({ "name": t.name, "description": t.about, "inputSchema": schema(t), "annotations": { "readOnlyHint": t.class == "read" } });
    if !v["hook"].is_null() {
        return writeln!(w, "{}", hooks::heard(&id, &v["hook"])).map_err(|e| e.to_string());
    }
    if id.starts_with("term:") {
        let cwd = PathBuf::from(st(&v, "cwd"));
        let r = match st(&v, "tool") {
            "" => json!({ "tools": [show(&WORK)] }),
            t if t == WORK.name => match together::report(&together::in_terminal(&id, &cwd), &cwd, st(&v["args"], "file")) { Ok(t) => json!({ "text": t }), Err(e) => json!({ "error": e }) },
            _ => json!({ "error": "Not available here" }),
        };
        return writeln!(w, "{r}").map_err(|e| e.to_string());
    }
    let chat = agents::by_id(&id)?;
    let r = if v["tool"].is_null() {
        json!({ "tools": offered(&chat).map(show).collect::<Vec<_>>() })
    } else {
        let (name, args) = (st(&v, "tool"), &v["args"]);
        let (title, class) = describe(name, args);
        let ok = offered(&chat).any(|t| t.name == name);
        let r = if !ok { Err("Not available in this chat".into()) } else if !chat.confirm(&title, &serde_json::to_string_pretty(args).unwrap_or_default(), class) { Err("The user said no.".into()) } else { workspace(&chat, name, args) };
        match r { Ok(t) => json!({ "text": t }), Err(e) => json!({ "error": e }) }
    };
    writeln!(w, "{r}").map_err(|e| e.to_string())
}
/// Asks the running app, from a program that it or an agent started.
pub fn ask_app(mut v: Value) -> Res {
    let port = std::env::var("SY_PORT").ok().and_then(|p| p.parse::<u16>().ok()).unwrap_or(0);
    v["token"] = json!(std::env::var("SY_TOKEN").unwrap_or_default());
    v["cwd"] = json!(std::env::current_dir().unwrap_or_default().to_string_lossy());
    let mut s = TcpStream::connect_timeout(&([127, 0, 0, 1], port).into(), Duration::from_millis(1500)).map_err(|_| "Switchyard is closed")?;
    writeln!(s, "{v}").map_err(|e| e.to_string())?;
    let mut l = String::new();
    BufReader::new(s).read_line(&mut l).map_err(|e| e.to_string())?;
    serde_json::from_str(&l).map_err(|_| "Switchyard did not answer".into())
}
/// Runs instead of the app when an agent starts this program as its tool server.
pub fn mcp_main() {
    for l in std::io::stdin().lock().lines().map_while(Result::ok) {
        let Ok(v) = serde_json::from_str::<Value>(&l) else { continue };
        if v["id"].is_null() {
            continue;
        }
        let r = match st(&v, "method") {
            "initialize" => Ok(json!({ "protocolVersion": v["params"]["protocolVersion"].as_str().unwrap_or("2025-06-18"), "capabilities": { "tools": {} }, "serverInfo": { "name": "switchyard", "version": env!("CARGO_PKG_VERSION") } })),
            "ping" => Ok(json!({})),
            "tools/list" => ask_app(json!({})),
            "tools/call" => Ok(match ask_app(json!({ "tool": v["params"]["name"], "args": v["params"]["arguments"] })) {
                Ok(r) if !r["error"].is_null() => json!({ "content": [{ "type": "text", "text": r["error"] }], "isError": true }),
                Ok(r) => json!({ "content": [{ "type": "text", "text": r["text"] }] }),
                Err(e) => json!({ "content": [{ "type": "text", "text": e }], "isError": true }),
            }),
            _ => Err("Method not found".to_string()),
        };
        let o = match r { Ok(r) => json!({ "jsonrpc": "2.0", "id": v["id"], "result": r }), Err(e) => json!({ "jsonrpc": "2.0", "id": v["id"], "error": { "code": -32601, "message": e } }) };
        let mut out = std::io::stdout().lock();
        if writeln!(out, "{o}").and_then(|_| out.flush()).is_err() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn schemas_are_valid() {
        for t in FILES.iter().chain(WORKSPACE).chain([&WORK]) {
            let s = schema(t);
            assert_eq!(s["type"], "object");
            assert!(s["required"].is_array(), "{}", t.name);
        }
    }
    #[test]
    fn secrets_are_spotted() {
        for n in [".env", ".env.local", "server.pem", "id_rsa", "credentials.json"] {
            assert!(secret_file(Path::new(n)), "{n}");
        }
        for n in [".env.example", "environment.ts", "keys.md"] {
            assert!(!secret_file(Path::new(n)), "{n}");
        }
    }
    #[test]
    fn page_text() {
        let t = html_text("<html><head><title>x</title></head><body><script>bad()</script><h1>Hi</h1><p>A &amp; B</p><!-- no --> end שלום</body></html>");
        assert!(t.contains("Hi") && t.contains("A & B") && t.contains("שלום") && !t.contains("bad"), "{t}");
    }
    #[test]
    fn file_tools_stay_in_the_folder() {
        let d = std::env::temp_dir();
        assert!(stays_inside(&d, "read_file", &json!({ "path": "a.txt" })));
        assert!(!stays_inside(&d, "write_file", &json!({ "path": "../a.txt" })));
        assert!(!stays_inside(&d, "write_file", &json!({ "path": "C:/Windows/a.txt" })));
    }
    #[test]
    fn commands_run_and_report_failure() {
        let p = Mutex::new(None);
        assert_eq!(command(&std::env::temp_dir(), "echo hi", &p).unwrap().trim(), "hi");
        assert!(command(&std::env::temp_dir(), "exit 3", &p).unwrap().contains("exit code 3"));
    }
}
