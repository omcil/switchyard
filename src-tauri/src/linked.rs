//! Linked terminals: a saved set of terminals that work in the same folder.
//! The set is a `.terms` file in the vault. It names terminals and never holds a command to run.
use crate::{store::*, term, vault};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};

/// The file in the project that everyone working there can read and change.
pub const NOTES: &str = "terminal-notes.md";
const MOST: usize = 16;
/// One change at a time. It also keeps two windows from starting the same terminal twice.
static ONE: Mutex<()> = Mutex::new(());
/// Terminals started since the app opened. One that ended stays ended until the user starts it again.
static BEGUN: Mutex<Option<HashSet<String>>> = Mutex::new(None);

fn begun<T>(f: impl FnOnce(&mut HashSet<String>) -> T) -> T {
    f(BEGUN.lock().unwrap().get_or_insert_with(HashSet::new))
}
fn load(p: &str) -> Res {
    if vault::kind(p) != "terms" {
        return Err("Those are not linked terminals".into());
    }
    let f = vault::safe(p)?;
    if !f.exists() {
        return Err(format!("“{p}” no longer exists"));
    }
    let mut v = read_json(&f).map_err(|_| "This file is damaged, so its terminals can't be shown")?;
    if !v.is_object() {
        return Err("This file is damaged, so its terminals can't be shown".into());
    }
    // Made by hand, perhaps.
    let before = v.clone();
    if st(&v, "id").is_empty() {
        v["id"] = json!(rand_hex(8));
    }
    let mut seen = HashSet::new();
    let panes: Vec<Value> = v["panes"].as_array().into_iter().flatten().filter(|x| !st(x, "id").is_empty() && seen.insert(st(x, "id").to_string())).take(MOST).cloned().collect();
    v["panes"] = json!(panes);
    if v != before {
        save(p, &v)?;
    }
    Ok(v)
}
fn save(p: &str, v: &Value) -> Res<()> {
    vault::save(p, &serde_json::to_string_pretty(v).unwrap(), None).map(|_| ())
}
fn panes(v: &Value) -> Vec<Value> {
    v["panes"].as_array().cloned().unwrap_or_default()
}
fn folder(v: &Value) -> PathBuf {
    let d = PathBuf::from(st(v, "cwd"));
    if d.is_dir() { d } else { vault::root() }
}
/// The running terminal of one place in a set.
fn live(set: &str, pane: &str, all: &[Value]) -> Option<Value> {
    all.iter().find(|t| st(t, "set") == set && st(t, "pane") == pane).cloned()
}
fn start(v: &Value, pane: &Value) -> Res<()> {
    let t = term::open(&folder(v).to_string_lossy(), st(pane, "shell"), &[], &[], st(pane, "name"), 100, 30)?;
    term::tag(st(&t, "id"), st(v, "id"), st(pane, "id"));
    begun(|b| b.insert(format!("{}/{}", st(v, "id"), st(pane, "id"))));
    Ok(())
}
/// A name that no other terminal in the set has.
fn free(have: &[Value], want: &str) -> String {
    let want = clip(want.trim(), 60);
    (1..).map(|i| if i == 1 { want.clone() } else { format!("{want} {i}") }).find(|n| !have.iter().any(|x| st(x, "name") == n)).unwrap()
}
fn next(have: &[Value]) -> String {
    (1..).map(|i| format!("Terminal {i}")).find(|n| !have.iter().any(|x| st(x, "name") == n)).unwrap()
}
/// Puts a running terminal in a set, with all it has shown so far.
fn adopt(v: &mut Value, id: &str) -> Res<(String, String)> {
    let t = term::list().into_iter().find(|t| st(t, "id") == id).ok_or("This terminal has ended")?;
    if !st(&t, "set").is_empty() && all().iter().any(|s| s["id"] == t["set"]) {
        return Err(format!("“{}” is already linked", st(&t, "title")));
    }
    let mut l = panes(v);
    let pane = rand_hex(4);
    l.push(json!({ "id": pane, "name": free(&l, st(&t, "title")), "shell": st(&t, "shell") }));
    v["panes"] = json!(l);
    Ok((id.into(), pane))
}
fn joined(v: &Value, who: &[(String, String)]) {
    for (id, pane) in who {
        let name = panes(v).iter().find(|x| st(x, "id") == pane).map(|x| st(x, "name").to_string()).unwrap_or_default();
        term::tag(id, st(v, "id"), pane);
        term::title(id, &name);
        begun(|b| b.insert(format!("{}/{pane}", st(v, "id"))));
    }
}

/// Makes a set from running terminals, or from two new ones when none are named.
/// A new set in `dir`. It links the running terminals `ids`, or else starts with `n` new ones.
pub fn new(dir: &str, name: &str, ids: &[String], n: usize) -> Res<String> {
    let _one = ONE.lock().unwrap();
    let first = ids.first().and_then(|id| term::list().into_iter().find(|t| st(t, "id") == id));
    let cwd = first.map(|t| st(&t, "cwd").to_string()).unwrap_or_else(|| vault::cwd_for(&format!("{dir}/x")).to_string_lossy().to_string());
    let mut v = json!({ "v": 1, "id": rand_hex(8), "cwd": cwd.replace('\\', "/"), "panes": [] });
    let mut who = vec![];
    for id in ids {
        who.push(adopt(&mut v, id)?);
    }
    if ids.is_empty() {
        let name = |i| if n == 1 { "Terminal".to_string() } else { format!("Terminal {i}") };
        v["panes"] = json!((1..=n.max(1)).map(|i| json!({ "id": rand_hex(4), "name": name(i), "shell": "" })).collect::<Vec<_>>());
    }
    let home = Path::new(st(&v, "cwd")).file_name().filter(|_| Path::new(st(&v, "cwd")) != vault::root()).map(|n| format!("{} terminals", n.to_string_lossy()));
    let p = vault::create(dir, if name.is_empty() { home.as_deref().unwrap_or("Linked terminals") } else { name }, ".terms", &serde_json::to_string_pretty(&v).unwrap())?;
    joined(&v, &who);
    Ok(p)
}
/// What the screen shows. With `fresh`, terminals that were never started since the app opened start now.
pub fn open(p: &str, fresh: bool) -> Res {
    let _one = ONE.lock().unwrap();
    let v = load(p)?;
    let mut err = String::new();
    for x in panes(&v) {
        let key = format!("{}/{}", st(&v, "id"), st(&x, "id"));
        if fresh && live(st(&v, "id"), st(&x, "id"), &term::list()).is_none() && !begun(|b| b.contains(&key)) {
            if let Err(e) = start(&v, &x) {
                err = e;
            }
        }
    }
    let (all, home) = (term::list(), folder(&v));
    let l: Vec<Value> = panes(&v)
        .iter()
        .map(|x| {
            let t = live(st(&v, "id"), st(x, "id"), &all);
            let away = t.as_ref().map(|t| st(t, "cwd")).filter(|c| Path::new(c) != home);
            json!({ "id": x["id"], "name": x["name"], "term": t.as_ref().map(|t| t["id"].clone()), "away": away })
        })
        .collect();
    let lost = !st(&v, "cwd").is_empty() && !Path::new(st(&v, "cwd")).is_dir();
    Ok(json!({ "id": v["id"], "cwd": home.to_string_lossy().replace('\\', "/"), "lost": if lost { v["cwd"].clone() } else { Value::Null }, "panes": l, "cols": v["cols"], "read": readable(st(&v, "id")), "notes": NOTES, "err": err }))
}
pub fn begin(p: &str, pane: &str) -> Res<()> {
    let _one = ONE.lock().unwrap();
    let v = load(p)?;
    let x = panes(&v).into_iter().find(|x| st(x, "id") == pane).ok_or("That terminal is no longer linked")?;
    if live(st(&v, "id"), pane, &term::list()).is_some() { Ok(()) } else { start(&v, &x) }
}
/// Adds a new terminal, or the running one that `id` names.
pub fn add(p: &str, shell: &str, id: &str) -> Res<()> {
    let _one = ONE.lock().unwrap();
    let mut v = load(p)?;
    let mut l = panes(&v);
    if l.len() >= MOST {
        return Err(format!("Up to {MOST} terminals can be linked"));
    }
    if !id.is_empty() {
        let who = adopt(&mut v, id)?;
        save(p, &v)?;
        joined(&v, &[who]);
        return Ok(());
    }
    let x = json!({ "id": rand_hex(4), "name": next(&l), "shell": shell });
    start(&v, &x)?;
    l.push(x);
    v["panes"] = json!(l);
    save(p, &v)
}
/// Takes a terminal out of the set. It keeps running on its own, unless `end` is set.
pub fn remove(p: &str, pane: &str, end: bool) -> Res<()> {
    let _one = ONE.lock().unwrap();
    let mut v = load(p)?;
    let t = live(st(&v, "id"), pane, &term::list());
    v["panes"] = json!(panes(&v).into_iter().filter(|x| st(x, "id") != pane).collect::<Vec<_>>());
    v["cols"] = Value::Null;
    save(p, &v)?;
    if let Some(t) = t {
        if end { term::close(st(&t, "id")) } else { term::tag(st(&t, "id"), "", "") }
    }
    Ok(())
}
/// Changes the name of one terminal, the folder for new ones, or the column widths.
pub fn set(p: &str, a: &Value) -> Res<()> {
    let _one = ONE.lock().unwrap();
    let mut v = load(p)?;
    let mut l = panes(&v);
    if let Some(i) = l.iter().position(|x| st(x, "id") == st(a, "pane")) {
        let name = l.remove(i);
        let new = free(&l, need(a, "name")?);
        let mut x = name;
        x["name"] = json!(new);
        if let Some(t) = live(st(&v, "id"), st(&x, "id"), &term::list()) {
            term::title(st(&t, "id"), &new);
        }
        l.insert(i, x);
        v["panes"] = json!(l);
    }
    if !st(a, "cwd").is_empty() {
        if !Path::new(st(a, "cwd")).is_dir() {
            return Err("That folder does not exist".into());
        }
        v["cwd"] = json!(st(a, "cwd").replace('\\', "/"));
    }
    if a["cols"].is_array() {
        v["cols"] = a["cols"].clone();
    }
    save(p, &v)
}
/// Ends every terminal in the set. Opening it again starts new ones.
pub fn end(p: &str) -> Res<()> {
    let _one = ONE.lock().unwrap();
    let v = load(p)?;
    for t in term::list().iter().filter(|t| t["set"] == v["id"]) {
        term::close(st(t, "id"));
    }
    let pre = format!("{}/", st(&v, "id"));
    begun(|b| b.retain(|k| !k.starts_with(&pre)));
    core().emit("terms", json!({}));
    Ok(())
}
/// A copy is a set of its own, with its own terminals and without the original's permission.
pub fn renew(p: &str) -> Res<()> {
    let f = vault::safe(p)?;
    let mut v = read_json(&f)?;
    v["id"] = json!(rand_hex(8));
    write_json(&f, &v)
}
/// Every set in the workspace, and how many of its terminals run.
pub fn all() -> Vec<Value> {
    let run = term::list();
    vault::tree()
        .iter()
        .filter(|t| st(t, "k") == "terms")
        .filter_map(|t| {
            let v = read_json(&vault::safe(st(t, "p")).ok()?).ok()?;
            let id = st(&v, "id");
            (!id.is_empty()).then(|| json!({ "p": t["p"], "id": id, "name": vault::stem(st(t, "p")), "cwd": v["cwd"], "live": run.iter().filter(|r| st(r, "set") == id).count() }))
        })
        .collect()
}

// ---------------------------------------------------------------- what agents may see

/// The permission is kept with the app's own data. In the file, an agent could give it to itself.
fn readable(set: &str) -> bool {
    !set.is_empty() && with_json("linked.json", json!({}), |v| v[set] == true).unwrap_or(false)
}
pub fn allow(p: &str, on: bool) -> Res<()> {
    let id = st(&load(p)?, "id").to_string();
    with_json("linked.json", json!({}), |v| if on { v[&id] = json!(true) } else if let Some(o) = v.as_object_mut() { o.remove(&id); })?;
    core().emit("terms", json!({}));
    Ok(())
}
/// One running linked terminal and its set. Terminals on their own are never found here.
fn linked(id: &str) -> Option<(Value, Value)> {
    let t = term::list().into_iter().find(|t| st(t, "id") == id)?;
    let s = all().into_iter().find(|s| s["id"] == t["set"])?;
    Some((t, s))
}
/// The line the user sees when an agent asks, and whether the user already allowed it for this set.
pub fn question(id: &str) -> (String, bool) {
    match linked(id) {
        Some((t, s)) => (format!("Read what the terminal “{}” in “{}” shows", st(&t, "title"), st(&s, "name")), readable(st(&s, "id"))),
        // There is nothing to read, so there is nothing to ask.
        None => ("Read a terminal".into(), true),
    }
}
pub fn listing() -> String {
    let (run, mut o) = (term::list(), String::new());
    for s in all().iter().filter(|s| s["live"] != 0) {
        o += &format!("{} (folder: {}; shared notes: {NOTES} in that folder)\n", st(s, "name"), st(s, "cwd"));
        for t in run.iter().filter(|t| t["set"] == s["id"]) {
            o += &format!("- id {}: {}\n", st(t, "id"), st(t, "title"));
        }
    }
    if o.is_empty() { "No linked terminals are running".into() } else { o }
}
pub fn read(id: &str, lines: usize) -> Res<String> {
    let (t, _) = linked(id).ok_or("No linked terminal with that id is running. list_terminals shows the ids.")?;
    Ok(format!("{} in {}:\n\n{}", st(&t, "title"), st(&t, "cwd"), last(&term::text(id).unwrap_or_default(), lines)))
}
fn last(t: &str, lines: usize) -> String {
    let l: Vec<&str> = t.lines().collect();
    let s = l[l.len().saturating_sub(lines)..].join("\n");
    let n = s.chars().count();
    if s.is_empty() { "(nothing yet)".into() } else { s.chars().skip(n.saturating_sub(30_000)).collect() }
}
/// For a message in which the user points at the set: that is permission to send what it shows.
pub fn excerpt(p: &str) -> Res<String> {
    let v = load(p)?;
    let run = term::list();
    let l: Vec<String> = panes(&v)
        .iter()
        .map(|x| match live(st(&v, "id"), st(x, "id"), &run) {
            Some(t) => format!("## {}\n{}", st(x, "name"), last(&term::text(st(&t, "id")).unwrap_or_default(), 80)),
            None => format!("## {}\n(not running)", st(x, "name")),
        })
        .collect();
    Ok(format!("Terminals in {}. Shared notes: {NOTES} in that folder.\n\n{}", folder(&v).display(), l.join("\n\n")))
}

// ---------------------------------------------------------------- shared notes

fn notes_file(p: &str) -> Res<PathBuf> {
    vault::safe_in(&folder(&load(p)?), NOTES)
}
/// The notes, or null when they have not changed since `m`.
pub fn notes(p: &str, m: Option<i64>) -> Res {
    let f = notes_file(p)?;
    let Ok(d) = fs::metadata(&f) else { return Ok(if m == Some(0) { Value::Null } else { json!({ "text": "", "m": 0 }) }) };
    let now = vault::mtime(&d);
    if m == Some(now) {
        return Ok(Value::Null);
    }
    if d.len() > 2_000_000 {
        return Err(format!("{NOTES} is too large to show here"));
    }
    Ok(json!({ "text": String::from_utf8_lossy(&fs::read(&f).map_err(|e| e.to_string())?), "m": now }))
}
/// Refuses when someone else changed the notes since they were read.
pub fn notes_save(p: &str, text: &str, base: i64) -> Res<i64> {
    let _one = ONE.lock().unwrap();
    let f = notes_file(p)?;
    let now = |f: &Path| fs::metadata(f).map(|m| vault::mtime(&m)).unwrap_or(0);
    if now(&f) != base {
        return Err("CONFLICT".into());
    }
    atomic_write(&f, text.as_bytes())?;
    Ok(now(&f))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn names_stay_different() {
        let l = [json!({ "name": "Server" }), json!({ "name": "Server 2" }), json!({ "name": "Terminal 1" })];
        assert_eq!(free(&l, " Server "), "Server 3");
        assert_eq!(free(&l, "Tests"), "Tests");
        assert_eq!(next(&l), "Terminal 2");
    }
    #[test]
    fn only_the_last_lines_are_given() {
        assert_eq!(last("a\nb\nc", 2), "b\nc");
        assert_eq!(last("", 5), "(nothing yet)");
        assert_eq!(last(&"x".repeat(40_000), 5).len(), 30_000);
    }
}
