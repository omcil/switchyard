//! The vault: the user's own folder of plain files.
use crate::store::*;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    path::{Component, Path, PathBuf},
    sync::Mutex,
    time::UNIX_EPOCH,
};

pub const META: &str = ".switchyard";
pub const LINK: &str = ".switchyard-folder.json";
pub const SKIP: [&str; 14] = ["node_modules", "target", "dist", "__pycache__", "venv", ".venv", ".git", ".next", ".cache", ".obsidian", ".idea", ".turbo", ".gradle", "build"];

pub fn root() -> PathBuf {
    PathBuf::from(core().get("/vault").as_str().unwrap_or("."))
}
pub fn meta_dir() -> PathBuf {
    root().join(META)
}

/// Turns a vault-relative path into a real one and refuses anything outside the vault.
pub fn safe(rel: &str) -> Res<PathBuf> {
    safe_in(&root(), rel)
}
pub fn safe_in(base: &Path, rel: &str) -> Res<PathBuf> {
    let rel = rel.replace('\\', "/");
    let mut p = base.to_path_buf();
    if rel.starts_with('/') {
        return Err(format!("“{rel}” is outside the folder"));
    }
    for c in Path::new(&rel).components() {
        match c {
            Component::Normal(x) if !x.to_string_lossy().contains(':') => p.push(x),
            Component::CurDir => {}
            _ => return Err(format!("“{rel}” is outside the folder")),
        }
    }
    // A link inside the folder must not lead out of it.
    let mut probe = p.as_path();
    while !probe.exists() {
        match probe.parent() {
            Some(x) => probe = x,
            None => break,
        }
    }
    if let (Ok(a), Ok(b)) = (probe.canonicalize(), base.canonicalize()) {
        if !a.starts_with(&b) {
            return Err(format!("“{rel}” leads outside the folder"));
        }
    }
    Ok(p)
}
pub fn rel(p: &Path) -> String {
    p.strip_prefix(root()).unwrap_or(p).to_string_lossy().replace('\\', "/")
}
pub fn stem(p: &str) -> String {
    Path::new(p).file_stem().map(|s| s.to_string_lossy().into()).unwrap_or_default()
}
pub fn mtime(m: &fs::Metadata) -> i64 {
    m.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as i64).unwrap_or(0)
}

pub fn kind(name: &str) -> &'static str {
    match name.rsplit('.').next().unwrap_or("").to_lowercase().as_str() {
        "chat" => "chat",
        "md" => "note",
        "canvas" => "canvas",
        "html" | "htm" => "card",
        "focus" => "focus",
        "flow" => "flow",
        "sketch" => "sketch",
        "terms" => "terms",
        "url" => "web",
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "avif" => "image",
        _ => "file",
    }
}
pub fn clean_name(n: &str) -> String {
    let s: String = n.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).collect();
    let s: String = s.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(90).collect();
    let s = s.trim_matches(['.', ' ']);
    let reserved = ["con", "prn", "aux", "nul", "com1", "lpt1"].contains(&s.to_lowercase().as_str());
    if s.is_empty() || reserved {
        "Untitled".into()
    } else {
        s.into()
    }
}

pub fn ensure() -> Res<()> {
    let r = root();
    // An empty folder is a new vault too.
    let fresh = fs::read_dir(&r).map_or(true, |mut d| d.next().is_none());
    fs::create_dir_all(r.join(META)).map_err(|e| format!("Could not open the vault at {}: {e}", r.display()))?;
    if fresh {
        atomic_write(&r.join("Welcome.md"), include_bytes!("../assets/welcome.md"))?;
        atomic_write(&r.join("Skills/Careful reviewer.md"), include_bytes!("../assets/skill.md"))?;
        write_json(&r.join("Home.canvas"), &json!({ "nodes": [{ "id": "n1", "type": "file", "file": "Welcome.md", "x": 80, "y": 80, "width": 440, "height": 500 }], "edges": [] }))?;
    }
    purge_trash(core().get("/storage/trashDays").as_i64().unwrap_or(30));
    Ok(())
}

/// Follows changes that other programs make in the vault, so open items and the sidebar stay right.
/// Windows wakes this thread only when something changes, so it costs nothing while idle.
#[cfg(windows)]
pub fn follow() {
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    use windows::{core::HSTRING, Win32::{Foundation::CloseHandle, Storage::FileSystem::*}};
    static TURN: AtomicUsize = AtomicUsize::new(0);
    let turn = TURN.fetch_add(1, SeqCst) + 1;
    let base = root();
    std::thread::spawn(move || {
        let Ok(h) = (unsafe { CreateFileW(&HSTRING::from(base.as_os_str()), FILE_LIST_DIRECTORY.0, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, None, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, None) }) else { return };
        let mut buf = vec![0u32; 16 * 1024];
        loop {
            let mut n = 0u32;
            let r = unsafe { ReadDirectoryChangesW(h, buf.as_mut_ptr() as _, (buf.len() * 4) as u32, true, FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE, Some(&mut n), None, None) };
            if r.is_err() || TURN.load(SeqCst) != turn {
                break;
            }
            let bytes: Vec<u8> = buf[..(n as usize).div_ceil(4)].iter().flat_map(|w| w.to_le_bytes()).collect();
            // Windows keeps collecting meanwhile. One save is often several changes.
            std::thread::sleep(std::time::Duration::from_millis(120));
            // No bytes means there were too many changes to list.
            let (mut files, mut shape) = (std::collections::BTreeMap::new(), n == 0);
            let word = |i: usize| bytes.get(i..i + 4).map_or(0, |b| u32::from_le_bytes(b.try_into().unwrap()) as usize);
            let mut at = 0;
            while at + 12 <= bytes.len() {
                let (next, action, len) = (word(at), word(at + 4), word(at + 8));
                let name: Vec<u16> = bytes.get(at + 12..at + 12 + len).unwrap_or_default().chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                let p = String::from_utf16_lossy(&name).replace('\\', "/");
                if !p.is_empty() && !p.split('/').any(|c| c.starts_with('.') || SKIP.contains(&c)) {
                    let modified = action == FILE_ACTION_MODIFIED.0 as usize;
                    match fs::metadata(base.join(&p)) {
                        Ok(m) if m.is_dir() => shape |= !modified,
                        Ok(m) if !is_ours(&base.join(&p), mtime(&m)) => {
                            shape |= !modified;
                            files.insert(p, mtime(&m));
                        }
                        Ok(_) => {}
                        Err(_) => shape = true,
                    }
                }
                if next == 0 {
                    break;
                }
                at += next;
            }
            if n == 0 || files.len() > 200 {
                changed("restore");
            } else {
                for (p, m) in files {
                    core().emit("vault", json!({ "why": "write", "p": p, "m": m }));
                }
                if shape {
                    changed("outside");
                }
            }
        }
        let _ = unsafe { CloseHandle(h) };
    });
}
#[cfg(not(windows))]
pub fn follow() {}

pub fn tree() -> Vec<Value> {
    fn walk(dir: &Path, out: &mut Vec<Value>, depth: usize) {
        let Ok(rd) = fs::read_dir(dir) else { return };
        for e in rd.flatten() {
            if out.len() > 20_000 {
                return;
            }
            let name = e.file_name().to_string_lossy().to_string();
            let Ok(m) = e.metadata() else { continue };
            if name.starts_with('.') || (m.is_dir() && SKIP.contains(&name.as_str())) {
                continue;
            }
            let p = rel(&e.path());
            if m.is_dir() {
                let link = read_json(&e.path().join(LINK)).ok();
                out.push(json!({ "p": p, "k": "dir", "m": mtime(&m), "cwd": link.as_ref().map(|l| st(l, "cwd")) }));
                if depth < 12 {
                    walk(&e.path(), out, depth + 1);
                }
            } else {
                out.push(json!({ "p": p, "k": kind(&name), "m": mtime(&m), "s": m.len() }));
            }
        }
    }
    let mut out = vec![];
    walk(&root(), &mut out, 0);
    out
}

/// The working folder for an item: the nearest linked folder above it, or the vault itself.
pub fn cwd_for(p: &str) -> PathBuf {
    let mut d = PathBuf::from(p.replace('\\', "/"));
    while d.pop() {
        if let Ok(l) = read_json(&root().join(&d).join(LINK)) {
            let c = PathBuf::from(st(&l, "cwd"));
            if c.is_dir() {
                return c;
            }
        }
    }
    root()
}

/// Held from choosing a free name until the file is there, so two items made at once never share one.
pub static NAMING: Mutex<()> = Mutex::new(());
pub fn unique(dir: &str, name: &str, ext: &str) -> Res<String> {
    let name = clean_name(name);
    for i in 1..1000 {
        let n = if i == 1 { format!("{name}{ext}") } else { format!("{name} {i}{ext}") };
        let r = if dir.is_empty() { n } else { format!("{}/{n}", dir.trim_matches('/')) };
        if !safe(&r)?.exists() {
            return Ok(r);
        }
    }
    Err("Too many items with that name".into())
}
pub fn changed(why: &str) {
    core().emit("vault", json!({ "why": why }));
}
pub fn dir_of(p: &str) -> String {
    p.rsplit_once('/').map(|x| x.0.to_string()).unwrap_or_default()
}
/// Saves an existing item. With `base`, refuses when the file changed since it was read.
pub fn save(p: &str, text: &str, base: Option<i64>) -> Res<i64> {
    let f = safe(p)?;
    let m = fs::metadata(&f).map_err(|_| format!("“{p}” no longer exists"))?;
    if base.is_some_and(|b| b != mtime(&m)) {
        return Err("CONFLICT".into());
    }
    atomic_write(&f, text.as_bytes())?;
    let m = fs::metadata(&f).map(|m| mtime(&m)).unwrap_or(0);
    core().emit("vault", json!({ "why": "write", "p": p, "m": m }));
    Ok(m)
}
/// Puts a copy of an item in the trash before an agent replaces it.
pub fn keep(p: &str) -> Res<()> {
    let d = meta_dir().join("trash").join(format!("{}-{}", now(), rand_hex(3)));
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    fs::copy(safe(p)?, d.join("item")).map_err(|e| e.to_string())?;
    write_json(&d.join("info.json"), &json!({ "p": p, "ts": now(), "k": kind(p), "note": "Earlier version" }))
}
pub fn duplicate(p: &str) -> Res<String> {
    let f = safe(p)?;
    let (dir, name) = (dir_of(p), stem(p));
    if f.is_dir() {
        return Err("Folders can't be duplicated".into());
    }
    if kind(p) == "chat" {
        let m = crate::agents::get(p)?.meta();
        return crate::agents::new_chat(&dir, &format!("{name} copy"), &m);
    }
    let ext = p.rsplit_once('.').map(|x| format!(".{}", x.1)).unwrap_or_default();
    let _g = NAMING.lock().unwrap();
    let to = unique(&dir, &format!("{name} copy"), &ext)?;
    fs::copy(&f, safe(&to)?).map_err(|e| e.to_string())?;
    if kind(p) == "card" {
        let _ = fs::copy(card_data(p), card_data(&to));
    }
    if kind(p) == "terms" {
        crate::linked::renew(&to)?;
    }
    changed("create");
    Ok(to)
}

/// Makes a new item, or a folder when `ext` is empty. Never replaces an existing one.
pub fn create(dir: &str, name: &str, ext: &str, text: &str) -> Res<String> {
    let _g = NAMING.lock().unwrap();
    let r = unique(dir, name, ext)?;
    if ext.is_empty() {
        fs::create_dir_all(safe(&r)?).map_err(|e| e.to_string())?;
    } else {
        atomic_write(&safe(&r)?, text.as_bytes())?;
    }
    changed("create");
    Ok(r)
}

/// Renames or moves an item and updates every canvas, focus view and workflow that shows it.
pub fn rename(from: &str, to: &str) -> Res<String> {
    let (a, b) = (safe(from)?, safe(to)?);
    if !a.exists() {
        return Err(format!("“{from}” no longer exists"));
    }
    let case_only = from.to_lowercase() == to.to_lowercase();
    if b.exists() && !case_only {
        return Err(format!("“{to}” already exists"));
    }
    if b.starts_with(&a) && !case_only {
        return Err("A folder can't go inside itself".into());
    }
    if let Some(d) = b.parent() {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    let items: Vec<String> = tree().iter().map(|t| st(t, "p").to_string()).collect();
    fs::rename(&a, &b).map_err(|e| format!("Could not rename: {e}"))?;
    let prefix = format!("{from}/");
    let map = |p: &str| -> Option<String> {
        if p == from {
            Some(to.into())
        } else {
            p.strip_prefix(&prefix).map(|r| format!("{to}/{r}"))
        }
    };
    for p in &items {
        if let Some(n) = map(p) {
            if kind(p) == "card" {
                let _ = fs::rename(card_data(p), card_data(&n));
            }
            crate::agents::moved(p, &n);
        }
    }
    for p in &items {
        let cur = map(p).unwrap_or_else(|| p.clone());
        let Ok(f) = safe(&cur) else { continue };
        let new = match kind(&cur) {
            "canvas" | "focus" | "flow" => read_json(&f).ok().and_then(|mut v| rewrite(&mut v, &map).then(|| serde_json::to_string_pretty(&v).unwrap_or_default())),
            "note" => fs::read_to_string(&f).ok().and_then(|t| relink(&t, p, &cur, &items, &map)),
            _ => None,
        };
        if let Some(t) = new {
            if atomic_write(&f, t.as_bytes()).is_ok() {
                let m = fs::metadata(&f).map(|m| mtime(&m)).unwrap_or(0);
                core().emit("vault", json!({ "why": "write", "p": cur, "m": m }));
            }
        }
    }
    let _ = with_json("schedule.json", json!([]), |v| rewrite(v, &map));
    core().emit("moved", json!({ "from": from, "to": to }));
    changed("rename");
    Ok(to.into())
}
/// The same rule as the interface: a path, a path without .md, or just the name.
fn find_link<'a>(items: &'a [String], name: &str) -> Option<&'a String> {
    let t = name.trim().to_lowercase();
    items.iter().filter(|p| kind(p) != "dir").find(|p| {
        let l = p.to_lowercase();
        l == t || l.strip_suffix(".md") == Some(&t) || stem(&l) == t
    })
}
/// Keeps `[[links]]` and relative Markdown links in a note right after items moved. None if nothing changed.
fn relink(text: &str, was: &str, cur: &str, items: &[String], map: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    let (mut out, mut at) = (String::with_capacity(text.len()), 0);
    while let Some(i) = text[at..].find(['[', ']']).map(|i| i + at) {
        let rest = &text[i..];
        let (open, close) = if rest.starts_with("[[") { (2, "]]") } else if rest.starts_with("](") { (2, ")") } else { (1, "") };
        out.push_str(&text[at..i + open]);
        at = i + open;
        let Some(len) = (!close.is_empty()).then(|| rest[open..].find(close)).flatten() else { continue };
        let inner = &rest[open..open + len];
        if inner.contains('\n') {
            continue;
        }
        let new = if close == "]]" {
            let end = inner.find(['|', '#']).unwrap_or(inner.len());
            let name = inner[..end].trim();
            find_link(items, name).and_then(|p| Some((p, map(p)?))).and_then(|(p, n)| {
                let short = !name.contains('/') && !items.iter().any(|x| map(x).as_ref() != Some(&n) && stem(x).eq_ignore_ascii_case(&stem(&n)));
                let to = if name.eq_ignore_ascii_case(p) { n } else if short { stem(&n) } else { n.strip_suffix(".md").unwrap_or(&n).to_string() };
                (to != name).then(|| format!("{to}{}", &inner[end..]))
            })
        } else if inner.contains(':') || inner.starts_with(['/', '#', '<']) || inner.contains(' ') {
            None
        } else {
            let end = inner.find('#').unwrap_or(inner.len());
            let full = |dir: &str, rel: &str| {
                let mut v: Vec<&str> = dir.split('/').filter(|x| !x.is_empty()).collect();
                for x in rel.split('/') {
                    match x { ".." => { v.pop(); } "." | "" => {} x => v.push(x) }
                }
                v.join("/")
            };
            let old = full(&dir_of(was), &crate::web::unescape(&inner[..end]));
            items.contains(&old).then(|| map(&old).unwrap_or_else(|| old.clone())).filter(|n| *n != old || dir_of(was) != dir_of(cur)).map(|n| {
                let here = dir_of(cur);
                let (a, b): (Vec<&str>, Vec<&str>) = (here.split('/').filter(|x| !x.is_empty()).collect(), n.split('/').collect());
                let same = a.iter().zip(&b[..b.len() - 1]).take_while(|(x, y)| x == y).count();
                let rel = "../".repeat(a.len() - same) + &b[same..].join("/");
                format!("{}{}", rel.replace('%', "%25").replace(' ', "%20").replace('(', "%28").replace(')', "%29"), &inner[end..])
            }).filter(|r| r != inner)
        };
        out.push_str(new.as_deref().unwrap_or(inner));
        at += len;
    }
    out.push_str(&text[at..]);
    (out != text).then_some(out)
}
fn rewrite(v: &mut Value, map: &dyn Fn(&str) -> Option<String>) -> bool {
    match v {
        Value::String(s) => match map(s) {
            Some(n) => {
                *s = n;
                true
            }
            None => false,
        },
        Value::Array(a) => a.iter_mut().fold(false, |c, x| rewrite(x, map) | c),
        Value::Object(o) => o.iter_mut().filter(|(k, _)| !matches!(k.as_str(), "text" | "prompt" | "title" | "label")).fold(false, |c, (_, x)| rewrite(x, map) | c),
        _ => false,
    }
}
/// A stable file name for data kept about an item.
pub fn key(p: &str) -> String {
    sha(&p.to_lowercase())[..24].to_string()
}

pub fn trash(p: &str) -> Res<String> {
    let f = safe(p)?;
    if f == root() || !f.exists() {
        return Err(format!("“{p}” no longer exists"));
    }
    crate::agents::closing(p);
    let id = format!("{}-{}", now(), rand_hex(3));
    let d = meta_dir().join("trash").join(&id);
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    write_json(&d.join("info.json"), &json!({ "p": p, "ts": now(), "k": if f.is_dir() { "dir" } else { kind(p) } }))?;
    if let Err(e) = fs::rename(&f, d.join("item")) {
        let _ = fs::remove_dir_all(&d);
        return Err(format!("Could not delete: {e}"));
    }
    changed("delete");
    Ok(id)
}
pub fn trash_list() -> Vec<Value> {
    let rd = fs::read_dir(meta_dir().join("trash")).into_iter().flatten().flatten();
    let mut v: Vec<Value> = rd
        .filter_map(|e| {
            let mut i = read_json(&e.path().join("info.json")).ok()?;
            i["id"] = json!(e.file_name().to_string_lossy());
            Some(i)
        })
        .collect();
    v.sort_by_key(|i| -i["ts"].as_i64().unwrap_or(0));
    v
}
fn trash_dir(id: &str) -> Res<PathBuf> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_hexdigit() || c == '-') {
        return Err("Unknown item".into());
    }
    Ok(meta_dir().join("trash").join(id))
}
pub fn restore(id: &str) -> Res<String> {
    let d = trash_dir(id)?;
    let i = read_json(&d.join("info.json"))?;
    let p = st(&i, "p").to_string();
    let _g = NAMING.lock().unwrap();
    let to = if safe(&p)?.exists() {
        let (dir, name) = p.rsplit_once('/').unwrap_or(("", &p));
        let (s, e) = name.rsplit_once('.').map(|(a, b)| (a, format!(".{b}"))).unwrap_or((name, String::new()));
        unique(dir, s, &e)?
    } else {
        p.clone()
    };
    let f = safe(&to)?;
    fs::create_dir_all(f.parent().ok_or("no parent")?).map_err(|e| e.to_string())?;
    fs::rename(d.join("item"), &f).map_err(|e| format!("Could not restore: {e}"))?;
    let _ = fs::remove_dir_all(&d);
    changed("restore");
    Ok(to)
}
pub fn trash_remove(id: &str) -> Res<()> {
    fs::remove_dir_all(trash_dir(id)?).map_err(|e| e.to_string())
}
fn purge_trash(days: i64) {
    if days <= 0 {
        return; // 0 keeps everything
    }
    for i in trash_list() {
        if now() - i["ts"].as_i64().unwrap_or(i64::MAX) > days * 86_400_000 {
            let _ = trash_remove(st(&i, "id"));
        }
    }
}

static TEXT: Mutex<Option<HashMap<String, (i64, String)>>> = Mutex::new(None);
/// Searches names first, then the text of notes, cards and conversations. Only changed files are read again.
pub fn search(q: &str, limit: usize) -> Vec<Value> {
    let q = q.trim().to_lowercase();
    if q.is_empty() {
        return vec![];
    }
    let words: Vec<&str> = q.split_whitespace().collect();
    let items = tree();
    let mut hits: Vec<(i32, Value)> = vec![];
    let mut g = TEXT.lock().unwrap();
    let cache = g.get_or_insert_with(HashMap::new);
    let cap = core().get("/storage/cacheMb").as_u64().unwrap_or(50).clamp(5, 500) as usize * 1_000_000;
    let live: std::collections::HashSet<&str> = items.iter().map(|t| st(t, "p")).collect();
    cache.retain(|k, _| live.contains(k.as_str()));
    let mut held: usize = cache.values().map(|v| v.1.len()).sum();
    for t in &items {
        let (p, k) = (st(t, "p"), st(t, "k"));
        let name = p.rsplit('/').next().unwrap_or(p).to_lowercase();
        if words.iter().all(|w| name.contains(w)) {
            hits.push((if name.starts_with(&q) { 0 } else { 1 }, json!({ "p": p, "k": k })));
            continue;
        }
        if !matches!(k, "note" | "chat" | "card" | "flow") {
            continue;
        }
        let file = if k == "chat" { crate::agents::transcript_for(p) } else { Some(root().join(p)) };
        let Some((file, m)) = file.and_then(|f| fs::metadata(&f).ok().map(|m| (f, m))) else { continue };
        let mt = mtime(&m);
        if cache.get(p).is_none_or(|c| c.0 != mt) {
            let Ok(b) = fs::read(&file) else { continue };
            let b = &b[b.len().saturating_sub(400_000)..];
            if held + b.len() > cap {
                cache.clear();
                held = 0;
            }
            held += b.len();
            cache.insert(p.into(), (mt, String::from_utf8_lossy(b).to_lowercase()));
        }
        let text = &cache[p].1;
        if words.iter().all(|w| text.contains(w)) {
            let at = text.find(words[0]).unwrap_or(0);
            let before: Vec<char> = text[..at].chars().rev().take(40).collect();
            let s: String = before.into_iter().rev().chain(text[at..].chars().take(90)).map(|c| if "\n\"{}".contains(c) { ' ' } else { c }).collect();
            hits.push((2, json!({ "p": p, "k": k, "x": s })));
        }
    }
    for i in trash_list() {
        if words.iter().all(|w| st(&i, "p").to_lowercase().contains(w)) {
            hits.push((3, json!({ "p": i["p"], "k": i["k"], "trash": i["id"] })));
        }
    }
    hits.sort_by_key(|h| h.0);
    hits.into_iter().take(limit).map(|h| h.1).collect()
}

pub fn tar() -> PathBuf {
    std::env::var_os("SystemRoot").map(|r| PathBuf::from(r).join("System32/tar.exe")).filter(|p| p.is_file()).unwrap_or_else(|| "tar".into())
}
/// Uses the zip support already in Windows' own tar.
pub fn export(to: &str, with_chats: bool) -> Res<u64> {
    let mut c = cmd(tar());
    c.args(["-a", "-c", "-f", to, "--exclude", "./.switchyard/trash", "--exclude", "./.switchyard/runs"]);
    if !with_chats {
        c.args(["--exclude", "./.switchyard/chats", "--exclude", "*.chat"]);
    }
    let o = c.arg("-C").arg(root()).arg(".").output().map_err(|e| e.to_string())?;
    if !o.status.success() {
        return Err(format!("Export failed: {}", String::from_utf8_lossy(&o.stderr)));
    }
    fs::metadata(to).map(|m| m.len()).map_err(|e| e.to_string())
}
/// Unpacks into a new or empty folder, so nothing existing is overwritten.
pub fn unpack(zip: &Path, into: &Path) -> Res<()> {
    if into.exists() && fs::read_dir(into).map(|mut d| d.next().is_some()).unwrap_or(true) {
        return Err(format!("{} is not empty. Pick an empty folder.", into.display()));
    }
    fs::create_dir_all(into).map_err(|e| e.to_string())?;
    let o = cmd(tar()).arg("-x").arg("-f").arg(zip).arg("-C").arg(into).output().map_err(|e| e.to_string())?;
    if o.status.success() {
        Ok(())
    } else {
        Err(format!("Could not unpack: {}", String::from_utf8_lossy(&o.stderr)))
    }
}

pub fn card_data(p: &str) -> PathBuf {
    meta_dir().join("card-data").join(key(p) + ".json")
}

/// Skills are Markdown files, read where they already are.
pub fn skills(cwd: &str) -> Vec<Value> {
    let home = PathBuf::from(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME")).unwrap_or_default());
    let mut roots = vec![(root().join("Skills"), "Vault")];
    if !cwd.is_empty() {
        roots.extend([".switchyard/skills", ".claude/skills", ".agents/skills"].iter().map(|d| (Path::new(cwd).join(d), "Project")));
    }
    roots.push((home.join(".claude/skills"), "Claude Code"));
    roots.push((home.join(".config/opencode/skills"), "OpenCode"));
    for f in core().get("/skillFolders").as_array().cloned().unwrap_or_default() {
        roots.push((PathBuf::from(f.as_str().unwrap_or("")), "Added folder"));
    }
    let plugins = fs::read_dir(core().data.join("plugins")).into_iter().flatten().flatten();
    roots.extend(plugins.filter(|e| crate::web::plugin_on(&e.file_name().to_string_lossy())).map(|e| (e.path().join("skills"), "Plugin")));
    let mut out: Vec<Value> = vec![];
    for (r, src) in roots {
        for e in fs::read_dir(&r).into_iter().flatten().flatten() {
            let f = if e.path().is_dir() { e.path().join("SKILL.md") } else { e.path() };
            if f.extension().is_none_or(|x| x != "md") || !f.is_file() {
                continue;
            }
            let Ok(t) = fs::read_to_string(&f) else { continue };
            let head = t.strip_prefix("---").and_then(|r| r.split_once("\n---")).map(|x| x.0).unwrap_or("");
            let field = |k: &str| head.lines().find_map(|l| l.strip_prefix(k)).map(|v| v.trim().trim_matches(['"', '\'']).to_string());
            let fallback = if f.ends_with("SKILL.md") { e.file_name().to_string_lossy().to_string() } else { stem(&f.to_string_lossy()) };
            out.push(json!({ "name": field("name:").unwrap_or(fallback), "about": clip(&field("description:").unwrap_or_default(), 160), "path": f.to_string_lossy(), "source": src }));
        }
    }
    out.truncate(400);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuses_paths_outside() {
        let b = std::env::temp_dir();
        for bad in ["../x", "a/../../x", "C:/Windows", "/etc", "a/c:stream"] {
            assert!(safe_in(&b, bad).is_err(), "{bad}");
        }
        assert!(safe_in(&b, "a/b.md").is_ok());
    }
    #[test]
    fn rewrites_paths_not_prose() {
        let mut v = json!({ "nodes": [{ "file": "A/x.md", "text": "A/x.md" }] });
        assert!(rewrite(&mut v, &|p| p.strip_prefix("A/").map(|r| format!("B/{r}"))));
        assert_eq!(v["nodes"][0]["file"], "B/x.md");
        assert_eq!(v["nodes"][0]["text"], "A/x.md");
    }
    #[test]
    fn links_in_notes_follow() {
        let items: Vec<String> = ["A/Old.md", "B/Other.md", "Pics/a b.png", "Note.md"].map(String::from).into();
        let map = |p: &str| (p == "A/Old.md").then(|| "B/New name.md".to_string());
        let go = |t: &str| relink(t, "Note.md", "Note.md", &items, &map);
        assert_eq!(go("a [[Old]] b [[old|x]] c [[A/Old#Top]] [[Other]]").unwrap(), "a [[New name]] b [[New name|x]] c [[B/New name#Top]] [[Other]]");
        assert_eq!(go("[t](A/Old.md#x) [web](https://a.b/A/Old.md) [[ open").unwrap(), "[t](B/New%20name.md#x) [web](https://a.b/A/Old.md) [[ open");
        assert_eq!(go("שלום [[Other]] [x] (y) [["), None);
        // A note that moves keeps its own relative links working.
        let map = |p: &str| (p == "Note.md").then(|| "B/Deep/Note.md".to_string());
        assert_eq!(relink("![p](Pics/a%20b.png) [o](B/Other.md)", "Note.md", "B/Deep/Note.md", &items, &map).unwrap(), "![p](../../Pics/a%20b.png) [o](../Other.md)");
    }
    #[test]
    fn names_are_safe_on_windows() {
        assert_eq!(clean_name("a/b: c?"), "a b c");
        assert_eq!(clean_name("nul"), "Untitled");
        assert_eq!(clean_name("..."), "Untitled");
    }
}
