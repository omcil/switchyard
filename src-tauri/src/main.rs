//! Switchyard: a local-first workspace for AI coding agents.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod agents;
mod drivers;
mod flow;
mod git;
mod group;
mod hooks;
mod linked;
mod remote;
mod sched;
mod store;
mod term;
mod together;
mod tools;
mod vault;
mod web;

use base64::Engine;
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::channel,
        Mutex,
    },
};
use store::*;
use tauri::{Manager, RunEvent, WebviewWindow, WindowEvent};
use tauri_plugin_dialog::DialogExt;

static QUITTING: AtomicBool = AtomicBool::new(false);

/// The single door between the interface and the system.
#[tauri::command]
async fn rpc(window: WebviewWindow, request: tauri::ipc::Request<'_>, method: String, params: Value) -> Res {
    // Cards and web pages live in frames of the same window. The browser itself says who is calling.
    let own = !cfg!(windows) || tauri::is_dev() || request.headers().get("origin").is_some_and(|o| o == "http://tauri.localhost");
    if !own || window.label().starts_with("web-") {
        return Err("Not allowed".into());
    }
    tauri::async_runtime::spawn_blocking(move || call(&window, &method, &params)).await.map_err(|e| e.to_string())?
}

fn strings(v: &Value) -> Vec<String> {
    v.as_array().into_iter().flatten().filter_map(Value::as_str).map(String::from).collect()
}
fn chat(a: &Value) -> Res<std::sync::Arc<agents::Chat>> {
    agents::get(need(a, "p")?)
}
/// A chat, or one member of a group when `m` names it.
fn agent(a: &Value) -> Res<std::sync::Arc<agents::Chat>> {
    let c = chat(a)?;
    if st(a, "m").is_empty() { Ok(c) } else { group::find(&c, st(a, "m")) }
}
fn done<T>(r: Res<T>) -> Res {
    r.map(|_| Value::Null)
}
/// A path in a project: the folder must be one the user linked or a chat works in.
fn project(a: &Value) -> Res<PathBuf> {
    let cwd = PathBuf::from(need(a, "cwd")?);
    let known = cwd == vault::root() || cwd.starts_with(core().data.join("worktrees")) || vault::tree().iter().any(|t| Path::new(st(t, "cwd")) == cwd && !st(t, "cwd").is_empty()) || agents::list().iter().any(|c| !st(c, "cwd").is_empty() && Path::new(st(c, "cwd")) == cwd);
    if known { Ok(cwd) } else { Err("That folder is not linked in this workspace".into()) }
}
fn in_project(a: &Value, k: &str) -> Res<PathBuf> {
    let p = need(a, k)?;
    if p.split(['/', '\\']).any(|c| c == ".git") {
        return Err("Git's own files can't be changed here".into());
    }
    vault::safe_in(&project(a)?, p)
}
/// One turn's saved before and after states.
fn undo_of(a: &Value) -> Res<(std::sync::Arc<agents::Chat>, Value)> {
    let c = chat(a)?;
    let m = c.messages().into_iter().find(|m| st(m, "id") == st(a, "id")).ok_or("That message is gone")?;
    let u = m["undo"].clone();
    if u.is_null() { Err("This answer changed no files".into()) } else { Ok((c, u)) }
}

fn call(w: &WebviewWindow, method: &str, a: &Value) -> Res {
    let s = |k: &str| st(a, k).to_string();
    match method {
        "boot" => {
            let open = with_json("layout.json", json!({}), |v| v[w.label()].clone())?;
            Ok(json!({ "label": w.label(), "version": env!("CARGO_PKG_VERSION"), "settings": core().settings(), "data": core().data, "layout": open, "go": std::mem::take(&mut *GO.lock().unwrap()), "cards": web::token("card"), "media": web::token("media"), "windows": cfg!(windows), "terms": term::list(), "home": std::env::var("USERPROFILE").unwrap_or_default() }))
        }
        "layout" => done(with_json("layout.json", json!({}), |v| v[w.label()] = a["v"].clone())),
        "settings" => {
            core().patch(a["patch"].clone())?;
            if a["patch"]["appearance"]["scale"].is_number() {
                for (_, w) in core().app.webview_windows().iter().filter(|(l, _)| !l.starts_with("web-")) { let _ = w.set_zoom(web::zoom()); }
            }
            Ok(Value::Null)
        }
        "settings_set" => {
            let k = need(a, "key")?;
            if !["providers", "custom", "features", "shortcuts", "skillFolders"].contains(&k) {
                return Err("Unknown setting".into());
            }
            done(core().replace(k, a["value"].clone()))
        }

        // vault
        "tree" => Ok(json!(vault::tree())),
        "read" => {
            let f = vault::safe(need(a, "p")?)?;
            let m = fs::metadata(&f).map_err(|_| format!("“{}” no longer exists", s("p")))?;
            if m.len() > 20_000_000 { return Err("This file is too large to open here".into()) }
            Ok(json!({ "text": String::from_utf8_lossy(&fs::read(&f).map_err(|e| e.to_string())?), "m": vault::mtime(&m) }))
        }
        "save" => {
            let p = need(a, "p")?;
            let m = vault::save(p, st(a, "text"), a["base"].as_i64())?;
            if vault::kind(p) == "flow" {
                if let Ok(v) = serde_json::from_str(st(a, "text")) { sched::sync_flow(p, &v); }
            }
            Ok(json!(m))
        }
        "create" => vault::create(&s("dir"), &s("name"), &s("ext"), &s("text")).map(|p| json!(p)),
        "rename" => vault::rename(need(a, "from")?, need(a, "to")?).map(|p| json!(p)),
        "duplicate" => vault::duplicate(need(a, "p")?).map(|p| json!(p)),
        "trash" => vault::trash(need(a, "p")?).map(|p| json!(p)),
        "trash_list" => Ok(json!(vault::trash_list())),
        "restore" => vault::restore(need(a, "id")?).map(|p| json!(p)),
        "trash_remove" => done(vault::trash_remove(need(a, "id")?)),
        "trash_empty" => { for i in vault::trash_list() { vault::trash_remove(st(&i, "id"))?; } Ok(Value::Null) }
        "search" => Ok(json!(vault::search(&s("q"), 60))),
        "link" => {
            let f = vault::safe(need(a, "p")?)?.join(vault::LINK);
            if s("cwd").is_empty() { let _ = fs::remove_file(f); } else {
                if !Path::new(st(a, "cwd")).is_dir() { return Err("That folder does not exist".into()) }
                write_json(&f, &json!({ "cwd": s("cwd") }))?;
            }
            vault::changed("link");
            Ok(Value::Null)
        }
        "cwd" => Ok(json!(vault::cwd_for(&s("p")))),
        "put" => {
            // A pasted or dropped file, kept next to the user's own things.
            let b = B64.decode(need(a, "b64")?).map_err(|e| e.to_string())?;
            let name = need(a, "name")?;
            let (n, e) = name.rsplit_once('.').unwrap_or((name, "bin"));
            let _g = vault::NAMING.lock().unwrap();
            let p = vault::unique(&s("dir"), n, &format!(".{}", vault::clean_name(e)))?;
            let f = vault::safe(&p)?;
            atomic_write(&f, &b)?;
            vault::changed("create");
            Ok(json!({ "p": p, "abs": f }))
        }
        "vault_open" => {
            let p = PathBuf::from(need(a, "path")?);
            if agents::active() + flow::active() > 0 { return Err("Stop the running agents and workflows first".into()) }
            if p.starts_with(&core().data) { return Err("Pick a folder outside the app's own data".into()) }
            fs::create_dir_all(&p).map_err(|e| e.to_string())?;
            agents::stop_all();
            core().patch(json!({ "vault": p }))?;
            vault::ensure()?;
            vault::follow();
            vault::changed("vault");
            Ok(Value::Null)
        }
        "vault_export" => vault::export(need(a, "to")?, a["chats"] != false).map(|n| json!(n)),
        "vault_import" => done(vault::unpack(Path::new(need(a, "zip")?), Path::new(need(a, "into")?))),
        "abs" => Ok(json!(vault::safe(&s("p"))?)),

        // chats
        "chats" => Ok(json!(agents::list())),
        "chat_new" => agents::new_chat(&s("dir"), &s("name"), &a["opts"]).map(|p| json!(p)),
        // A member's own record only serves its provider, so it is not shown.
        "chat_open" => { let c = agent(a)?; Ok(json!({ "id": c.id, "p": c.path(), "meta": c.meta(), "messages": if s("m").is_empty() { c.messages() } else { vec![] }, "live": c.live_value(), "cwd": c.cwd() })) }
        "chat_send" => done(chat(a)?.send(agents::Prompt { text: s("text"), files: strings(&a["files"]), refs: a["refs"].as_array().cloned().unwrap_or_default(), skills: strings(&a["skills"]), ..Default::default() })),
        "chat_stop" => { agent(a)?.stop(); Ok(Value::Null) }
        "chat_answer" => done(chat(a)?.answer(need(a, "id")?, a["ans"].clone())),
        "chat_set" => {
            let (c, p) = (agent(a)?, obj(&a["patch"]));
            let may = |k: &str| match k {
                "instructions" | "skills" => true,
                "provider" | "model" | "effort" | "permission" | "tools" => !c.is_group(),
                "cwd" | "dirs" | "icon" | "mute" | "pins" => s("m").is_empty(),
                _ => false,
            };
            if let Some(k) = p.keys().find(|k| !may(k)) { return Err(format!("“{k}” can't be changed")) }
            done(c.set(a["patch"].clone()))
        }
        "group_add" => group::add(&chat(a)?, &a["opts"]).map(|i| json!(i)),
        "group_drop" => done(group::remove(&chat(a)?, need(a, "m")?)),
        "group_name" => done(group::rename(&chat(a)?, need(a, "m")?, need(a, "name")?)),
        "chat_cut" => chat(a)?.truncate(need(a, "id")?).map(|m| m.unwrap_or(Value::Null)),
        "chat_clear" => done(chat(a)?.clear()),
        "chat_unqueue" => { chat(a)?.unqueue(need(a, "id")?); Ok(Value::Null) }
        "chat_term" => { let c = chat(a)?; let (argv, env) = drivers::terminal_cmd(&c)?; term::open(&c.cwd().to_string_lossy(), "", &argv, &env, &c.title(), 100, 30) }
        "chat_undo" => {
            let (c, u) = undo_of(a)?;
            if c.status() != "idle" { return Err("Stop the chat first".into()) }
            let (x, y) = if a["redo"] == true { ("a", "b") } else { ("b", "a") };
            let (cwd, only) = (Path::new(st(&u, "cwd")), u["only"].is_array().then(|| strings(&u["only"])));
            let top = git::top(cwd).unwrap_or(cwd.into());
            let files: Vec<PathBuf> = git::changes(cwd, st(&u, "a"), st(&u, "b"))?.iter().map(|f| top.join(st(f, "p"))).collect();
            together::by_user(&files, || git::revert(st(&u, "cwd"), st(&u, x), st(&u, y), only.as_deref()))
        }
        // Without a file it shows the whole turn, except for what others did meanwhile.
        "chat_diff" => { let (_, u) = undo_of(a)?; git::tree_diff(st(&u, "cwd"), st(&u, "a"), st(&u, "b"), &if s("path").is_empty() { strings(&u["only"]) } else { vec![s("path")] }).map(|d| json!(d)) }
        "chat_isolate" => {
            let c = chat(a)?;
            if c.status() != "idle" { return Err("Stop the chat first".into()) }
            if c.meta()["iso"].is_object() { return Err("This chat already has its own copy".into()) }
            let iso = git::isolate(&c.cwd().to_string_lossy(), &c.title(), &c.id)?;
            let back = c.m("cwd");
            c.set(json!({ "cwd": iso["dir"], "iso": iso, "isoBack": back }))?;
            Ok(iso)
        }
        "iso_review" => git::iso_review(&chat(a)?.meta()["iso"]),
        "iso_diff" => { let i = chat(a)?.meta()["iso"].clone(); git::iso_diff(&i, &s("path")).map(|d| json!(d)) }
        "iso_apply" => {
            let _one = ISO.lock().unwrap();
            let c = chat(a)?;
            let mut iso = c.meta()["iso"].clone();
            if !iso.is_object() { return Err("The copy is gone".into()) }
            let files = strings(&a["files"]);
            let all: Vec<PathBuf> = files.iter().map(|f| Path::new(st(&iso, "repo")).join(f)).collect();
            iso["applied"] = together::by(&c.id, &c.title(), &all, || git::iso_apply(&iso, &files).map(|t| json!(t)))?;
            done(c.set(json!({ "iso": iso })))
        }
        "iso_commit" => { let _one = ISO.lock().unwrap(); git::iso_commit(&chat(a)?.meta()["iso"], need(a, "message")?).map(|t| json!(t)) }
        "iso_end" => {
            let _one = ISO.lock().unwrap();
            let c = chat(a)?;
            if c.status() != "idle" { return Err("Stop the chat first".into()) }
            c.quit();
            std::thread::sleep(std::time::Duration::from_millis(400));
            git::iso_end(&c.meta()["iso"], a["discard"] == true)?;
            done(c.set(json!({ "iso": null, "cwd": c.m("isoBack"), "isoBack": null })))
        }

        // providers and skills
        "providers" => Ok(json!(drivers::detect())),
        "models" => drivers::models(need(a, "id")?, a["refresh"] == true),
        "key_set" => { drivers::provider(need(a, "id")?)?; done(secret_set(&s("id"), &s("key"))) }
        "key_has" => Ok(json!(secret_get(need(a, "id")?).is_some())),
        "skills" => Ok(json!(vault::skills(&s("cwd")))),

        // project files
        "fs_list" => {
            let d = vault::safe_in(&project(a)?, &s("path"))?;
            let mut v: Vec<Value> = fs::read_dir(&d).map_err(|e| e.to_string())?.flatten().take(3000).filter_map(|e| { let m = e.metadata().ok()?; Some(json!({ "n": e.file_name().to_string_lossy(), "d": m.is_dir(), "s": m.len(), "m": vault::mtime(&m) })) }).collect();
            v.sort_by_key(|x| (x["d"] != true, st(x, "n").to_lowercase()));
            Ok(json!(v))
        }
        "fs_read" => {
            let f = in_project(a, "path")?;
            let m = fs::metadata(&f).map_err(|e| e.to_string())?;
            if m.len() > 2_000_000 { return Err("This file is too large to show here".into()) }
            let b = fs::read(&f).map_err(|e| e.to_string())?;
            if b.iter().take(4000).any(|x| *x == 0) { return Err("This is not a text file".into()) }
            Ok(json!({ "text": String::from_utf8_lossy(&b), "m": vault::mtime(&m), "abs": f }))
        }
        "fs_save" => {
            let f = in_project(a, "path")?;
            let m = fs::metadata(&f).map(|m| vault::mtime(&m)).unwrap_or(0);
            if a["base"].as_i64().is_some_and(|b| b != m) { return Err("CONFLICT".into()) }
            together::by_user(std::slice::from_ref(&f), || done(atomic_write(&f, st(a, "text").as_bytes())))?;
            Ok(json!(fs::metadata(&f).map(|m| vault::mtime(&m)).unwrap_or(0)))
        }
        "fs_new" => {
            let f = in_project(a, "path")?;
            if f.exists() { return Err("Something with that name is already there".into()) }
            together::by_user(std::slice::from_ref(&f), || done(if a["dir"] == true { fs::create_dir_all(&f).map_err(|e| e.to_string()) } else { atomic_write(&f, b"") }))
        }
        "fs_rename" => {
            let (x, y) = (in_project(a, "path")?, in_project(a, "to")?);
            if y.exists() { return Err("Something with that name is already there".into()) }
            together::by_user(&[x.clone(), y.clone()], || done(fs::rename(&x, &y).map_err(|e| e.to_string())))
        }
        "fs_delete" => {
            let f = in_project(a, "path")?;
            if f == project(a)? { return Err("The project folder itself can't be deleted here".into()) }
            together::by_user(std::slice::from_ref(&f), || done(web::recycle(&f)))
        }
        // who works here, and what they changed
        "together" => together::view(&project(a)?),
        "together_here" => { let c = agents::get(&s("p"))?; let m = c.meta(); Ok(together::here(&c.id, &c.cwd(), st(&m["iso"], "repo"))) }
        "together_diff" => together::change(&project(a)?, a["seq"].as_u64().unwrap_or(0)).map(|d| json!(d)),
        "together_restore" => together::restore(&project(a)?, a["seq"].as_u64().unwrap_or(0), a["before"] == true),
        "together_free" => {
            let id = need(a, "id")?;
            if !id.starts_with("term:") { return Err("Stop the chat itself".into()) }
            together::finish(id);
            Ok(Value::Null)
        }
        "fs_find" => Ok(json!(tools::find_files(&project(a)?, &s("q"), 40))),
        "fs_abs" => Ok(json!(vault::safe_in(&project(a)?, &s("path"))?)),
        "editors" => Ok(json!(web::editors())),
        "open_in" => done(web::open_in(need(a, "editor")?, Path::new(need(a, "path")?))),

        // git
        "git_status" => git::status(&project(a)?.to_string_lossy()),
        "git_diff" => git::diff(&project(a)?.to_string_lossy(), &s("path")).map(|d| json!(d)),
        "git_switch" => git::switch(&project(a)?.to_string_lossy(), need(a, "branch")?, a["create"] == true),
        "git_commit" => git::commit(&project(a)?.to_string_lossy(), &strings(&a["files"]), need(a, "message")?).map(|t| json!(t)),

        // terminals
        "shells" => Ok(json!(term::shells())),
        "terms" => Ok(json!(term::list())),
        "term_open" => term::open(&if s("cwd").is_empty() { vault::root().to_string_lossy().to_string() } else { s("cwd") }, &s("shell"), &[], &[], &s("title"), a["cols"].as_u64().unwrap_or(100) as u16, a["rows"].as_u64().unwrap_or(30) as u16),
        "term_write" => done(term::write(need(a, "id")?, st(a, "data"))),
        "term_resize" => { term::resize(need(a, "id")?, a["cols"].as_u64().unwrap_or(80) as u16, a["rows"].as_u64().unwrap_or(24) as u16); Ok(Value::Null) }
        "term_close" => { term::close(need(a, "id")?); Ok(Value::Null) }
        "term_tail" => Ok(term::tail(need(a, "id")?)),
        "term_past" => Ok(term::past(need(a, "id")?)),
        "linked_new" => linked::new(&s("dir"), &s("name"), &strings(&a["ids"]), a["n"].as_u64().unwrap_or(2).clamp(1, 16) as usize).map(|p| json!(p)),
        "linked_open" => linked::open(need(a, "p")?, a["start"] == true),
        "linked_all" => Ok(json!(linked::all())),
        "linked_start" => done(linked::begin(need(a, "p")?, need(a, "pane")?)),
        "linked_add" => done(linked::add(need(a, "p")?, &s("shell"), &s("id"))),
        "linked_drop" => done(linked::remove(need(a, "p")?, need(a, "pane")?, a["end"] == true)),
        "linked_set" => done(linked::set(need(a, "p")?, a)),
        "linked_end" => done(linked::end(need(a, "p")?)),
        "linked_allow" => done(linked::allow(need(a, "p")?, a["on"] == true)),
        "linked_notes" => linked::notes(need(a, "p")?, a["m"].as_i64()),
        "linked_notes_save" => linked::notes_save(need(a, "p")?, st(a, "text"), a["base"].as_i64().unwrap_or(0)).map(|m| json!(m)),

        // workflows and schedules
        "flow_run" => flow::start(need(a, "p")?, &s("input"), "you").map(|i| json!(i)),
        "flow_stop" => { flow::stop(need(a, "p")?); Ok(Value::Null) }
        "flow_runs" => Ok(json!(flow::runs(need(a, "p")?))),
        "flow_approve" => done(flow::approve(need(a, "p")?, need(a, "node")?, a["ok"] == true)),
        "flow_waiting" => Ok(json!(flow::waiting())),
        "schedules" => Ok(json!(sched::list())),
        "schedule_set" => sched::set(a["s"].clone()),
        "schedule_delete" => done(sched::delete(need(a, "id")?)),
        "schedule_run" => done(sched::run(need(a, "id")?)),

        // cards, plugins, pages
        "card_info" => web::card_info(need(a, "p")?),
        "card_grant" => done(web::card_grant(need(a, "p")?, a["on"] == true)),
        "card_call" => web::card_call(&s("p"), &s("plugin"), need(a, "method")?, &a["args"]),
        "plugins" => Ok(json!(web::plugins())),
        "plugin_install" => web::plugin_install(need(a, "path")?),
        "plugin_set" => done(web::set_plugin(need(a, "id")?, a["patch"].clone())),
        "plugin_remove" => done(web::plugin_remove(need(a, "id")?)),
        "plugin_file" => web::plugin_file(need(a, "id")?, need(a, "file")?).map(|t| json!(t)),
        "window" => web::app_window(&s("open")).map(|l| json!(l)),
        "page" => web::page_window(need(a, "url")?, a["private"] == true, a["w"].as_f64().unwrap_or(1100.0), a["h"].as_f64().unwrap_or(760.0)).map(|l| json!(l)),
        "autostart" => web::autostart(a["on"].as_bool()).map(|on| json!(on)),
        "devtools" => done(web::devtools(if s("label").is_empty() { w.label() } else { st(a, "label") })),
        "url" => done(web::open_url(need(a, "url")?)),
        "shot" => web::shot(w).map(|b| json!(b)),
        "voice" => done(web::voice_typing()),
        "transcribe" => web::transcribe(&B64.decode(need(a, "b64")?).map_err(|e| e.to_string())?).map(|t| json!(t)),

        // inbox, statistics, storage
        "inbox" => with_json("inbox.json", json!([]), |v| v.clone()),
        "inbox_read" => with_json("inbox.json", json!([]), |v| for i in v.as_array_mut().into_iter().flatten() { if s("id").is_empty() || st(i, "id") == st(a, "id") || (!s("target").is_empty() && st(i, "target") == st(a, "target")) { i["read"] = json!(true); } }).map(|_| { core().emit("inbox", json!({})); Value::Null }),
        "inbox_clear" => with_json("inbox.json", json!([]), |v| *v = json!([])).map(|_| { core().emit("inbox", json!({})); Value::Null }),
        "stats" => with_json("stats.json", json!({ "days": {}, "recent": [] }), |v| v.clone()),
        "sizes" => {
            let (d, m) = (&core().data, vault::meta_dir());
            let size = |p: PathBuf| dir_size(&p);
            Ok(json!({ "program": std::env::current_exe().ok().and_then(|e| fs::metadata(e).ok()).map(|m| m.len()), "vault": dir_size(&vault::root()) - dir_size(&m).min(dir_size(&vault::root())), "chats": size(m.join("chats")), "trash": size(m.join("trash")), "runs": size(m.join("runs")), "undo": size(d.join("shadow")), "together": size(d.join("together")), "worktrees": size(d.join("worktrees")), "webview": size(d.join("webview")) + size(d.join("webview-pages")) + size(d.join("webview-private")), "logs": size(d.join("logs")), "plugins": size(d.join("plugins")) }))
        }
        "clean" => {
            // Only things that can be made again or that the user picked.
            let d = match need(a, "what")? { "together" => core().data.join("together"), "undo" => core().data.join("shadow"), "logs" => core().data.join("logs"), "runs" => vault::meta_dir().join("runs"), "pages" => core().data.join("webview-pages"), _ => return Err("Unknown".into()) };
            if agents::active() + flow::active() > 0 { return Err("Stop the running agents and workflows first".into()) }
            if s("what") == "together" { return done(together::clear()) }
            done(if d.exists() { fs::remove_dir_all(d).map_err(|e| e.to_string()) } else { Ok(()) })
        }
        "logs" => Ok(json!(fs::read_to_string(core().data.join("logs/switchyard.log")).map(|t| { let l: Vec<&str> = t.lines().collect(); l[l.len().saturating_sub(300)..].join("\n") }).unwrap_or_default())),

        // remote
        "remote" => Ok(remote::status()),
        "remote_on" => {
            let on = a["on"] == true;
            let r = if on { remote::start()? } else { remote::stop(); remote::status() };
            core().patch(json!({ "remote": { "enabled": on } }))?;
            Ok(r)
        }
        "remote_code" => remote::pair_code(),
        "remote_allow" => done(remote::allow(need(a, "id")?, a["ok"] == true)),
        "remote_revoke" => done(remote::revoke(need(a, "id")?)),

        // dialogs and windows
        "pick" => {
            let (tx, rx) = channel();
            let mut d = core().app.dialog().file().set_parent(w).set_title(if s("title").is_empty() { "Choose".into() } else { s("title") });
            if !s("name").is_empty() { d = d.set_file_name(s("name")); }
            let ext = strings(&a["ext"]);
            if !ext.is_empty() { d = d.add_filter("Files", &ext.iter().map(|e| e.as_str()).collect::<Vec<_>>()); }
            match st(a, "what") {
                "folder" => d.pick_folder(move |p| { let _ = tx.send(p.into_iter().collect::<Vec<_>>()); }),
                "save" => d.save_file(move |p| { let _ = tx.send(p.into_iter().collect()); }),
                _ => d.pick_files(move |p| { let _ = tx.send(p.unwrap_or_default()); }),
            }
            let v: Vec<String> = rx.recv().map_err(|e| e.to_string())?.into_iter().filter_map(|p| p.into_path().ok()).map(|p| p.to_string_lossy().replace('\\', "/")).collect();
            Ok(json!(v))
        }
        "save_as" => {
            // Saves text to a place the user picks in the system's own dialog.
            let (tx, rx) = channel();
            core().app.dialog().file().set_parent(w).set_file_name(s("name")).save_file(move |p| { let _ = tx.send(p); });
            let Some(p) = rx.recv().map_err(|e| e.to_string())?.and_then(|p| p.into_path().ok()) else { return Ok(Value::Null) };
            atomic_write(&p, st(a, "text").as_bytes())?;
            Ok(json!(p))
        }
        "title" => { let _ = w.set_title(&if s("t").is_empty() { "Switchyard".into() } else { format!("{} - Switchyard", s("t")) }); Ok(Value::Null) }
        "fullscreen" => { let on = !w.is_fullscreen().unwrap_or(false); let _ = w.set_fullscreen(on); Ok(json!(on)) }
        "quit" => { quit(); Ok(Value::Null) }
        m => Err(format!("Unknown request “{m}”")),
    }
}

fn quit() {
    QUITTING.store(true, Ordering::SeqCst);
    for w in core().app.webview_windows().values() {
        remember(w);
    }
    flow::stop_all();
    agents::shutdown();
    together::save();
    term::close_all();
    remote::stop();
    let _ = fs::remove_dir_all(core().data.join("tmp"));
    // The windows go first, so the browser can save its cookies before everything ends.
    for w in core().app.webview_windows().values() {
        let _ = w.destroy();
    }
    web::settle(20);
    core().app.exit(0);
}
/// Brings a window to the front, or opens one, and goes to an item when one is named.
/// Bringing changes in and removing the copy take turns. In between, the copy looks as if it held unsaved work.
static ISO: Mutex<()> = Mutex::new(());
static GO: Mutex<String> = Mutex::new(String::new());
pub fn show_item(p: &str) {
    *GO.lock().unwrap() = p.into();
    show();
}
fn show() {
    match core().app.webview_windows().into_iter().find(|(l, _)| !l.starts_with("web-")) {
        Some((l, w)) => {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
            let go = std::mem::take(&mut *GO.lock().unwrap());
            if !go.is_empty() {
                core().emit("open", json!({ "p": go, "at": l }));
            }
        }
        None => {
            if let Err(e) = web::app_window("") {
                log(&format!("window: {e}"));
            }
        }
    }
}
fn remember(w: &WebviewWindow) {
    if w.label() != "main" || w.is_minimized().unwrap_or(false) {
        return;
    }
    let max = w.is_maximized().unwrap_or(false);
    if let (Ok(s), Ok(f)) = (w.inner_size(), w.scale_factor()) {
        let _ = with_json("window.json", json!({}), |v| {
            v["max"] = json!(max);
            if !max && s.width > 300 {
                v["w"] = json!((s.width as f64 / f).round());
                v["h"] = json!((s.height as f64 / f).round());
            }
        });
    }
}
fn tray(app: &tauri::AppHandle) -> tauri::Result<()> {
    use tauri::{menu::{Menu, MenuItem}, tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent}};
    let m = Menu::with_items(app, &[&MenuItem::with_id(app, "open", "Open Switchyard", true, None::<&str>)?, &MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?])?;
    let mut b = TrayIconBuilder::with_id("tray").tooltip("Switchyard").menu(&m).show_menu_on_left_click(false).on_menu_event(|_, e| if e.id() == "quit" { std::thread::spawn(quit); } else { show() }).on_tray_icon_event(|_, e| if matches!(e, TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }) { show() });
    if let Some(i) = app.default_window_icon() {
        b = b.icon(i.clone());
    }
    b.build(app).map(|_| ())
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--mcp") {
        return tools::mcp_main();
    }
    if std::env::args().nth(1).as_deref() == Some("--hook") {
        return hooks::hook_main();
    }
    // Some programs believe this more than the folder they are started in. It is the folder of the shell that
    // started this app, if one did, and never that of a project.
    for k in ["PWD", "OLDPWD"] {
        std::env::remove_var(k);
    }
    let mut b = tauri::Builder::default();
    // A separate data folder is a separate app, for tests and portable use.
    if std::env::var_os("SWITCHYARD_DATA").is_none() {
        b = b.plugin(tauri_plugin_single_instance::init(|_, _, _| show()));
    }
    let app = b
        .plugin(tauri_plugin_dialog::init())
        .register_uri_scheme_protocol("card", |c, r| web::card_protocol(c.webview_label(), r.uri()))
        .register_uri_scheme_protocol("media", |c, r| web::media_protocol(c.webview_label(), r.uri()))
        .invoke_handler(tauri::generate_handler![rpc])
        .setup(|app| {
            init(app.handle().clone());
            let problem = vault::ensure().err();
            vault::follow();
            if let Err(e) = tray(app.handle()) {
                log(&format!("tray: {e}"));
            }
            // Started by Windows at sign-in: stay in the tray until the user opens it.
            if !std::env::args().any(|a| a == "--hidden") {
                web::app_window("")?;
            }
            std::thread::spawn(move || {
                let _ = fs::remove_dir_all(core().data.join("tmp"));
                web::drop_dumps();
                if let Some(p) = problem {
                    log(&p);
                    notify("error", "The vault could not be opened", &p, "settings", false);
                }
                agents::recover();
                sched::start();
                if core().get("/remote/enabled") == true {
                    if let Err(e) = remote::start() {
                        notify("error", "Remote access did not start", &e, "remote", false);
                    }
                }
            });
            Ok(())
        })
        .on_window_event(|w, e| {
            let Some(w) = w.app_handle().get_webview_window(w.label()) else { return };
            let own = !w.label().starts_with("web-");
            match e {
                WindowEvent::CloseRequested { api, .. } if own => {
                    remember(&w);
                    let last = w.app_handle().webview_windows().keys().filter(|l| !l.starts_with("web-")).count() == 1;
                    let tray = core().get("/general/closeToTray") == true;
                    if last && !tray && !QUITTING.load(Ordering::SeqCst) && agents::active() + flow::active() > 0 {
                        // Work is running: let the interface ask first.
                        api.prevent_close();
                        core().emit("closing", json!({}));
                    }
                }
                WindowEvent::Resized(s) if own => web::low_memory(&w, s.width == 0),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("Switchyard could not start");
    app.run(|_, e| {
        if let RunEvent::ExitRequested { api, code, .. } = e {
            if code.is_some() {
                return;
            }
            // The last window closed. In tray mode only the small background process stays.
            api.prevent_exit();
            if web::REBUILDING.load(Ordering::SeqCst) {
                return;
            }
            if core().get("/general/closeToTray") != true {
                std::thread::spawn(quit);
            }
        }
    });
}
