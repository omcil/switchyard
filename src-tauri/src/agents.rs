//! Chats: one actor thread per active chat, a shared queue with a concurrency limit,
//! append-only transcripts, and one permission gate for every provider.
use crate::{drivers, git, group, store::*, together, vault};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{channel, Receiver, RecvTimeoutError, Sender},
        Arc, Mutex, Weak,
    },
    time::{Duration, Instant},
};

pub enum Msg {
    Line(u64, String),
    Eof(u64, String),
    Tool(u64, String, Res<String>),
    Prompt(Prompt),
    Perm(String, Value),
    Cancel,
    Quit,
}
#[derive(Clone, Default)]
pub struct Prompt {
    pub id: String,
    pub text: String,
    pub files: Vec<String>,
    pub refs: Vec<Value>,
    pub skills: Vec<String>,
    pub from: String,
    /// Start without the earlier conversation, for workflow steps.
    pub fresh: bool,
    /// Runs next to other members of a group, so the group records the changed files.
    pub alongside: bool,
    /// What it is about, when the text does not start with that.
    pub about: String,
}
#[derive(Clone, Default, Debug)]
pub struct TurnEnd {
    pub ok: bool,
    pub stopped: bool,
    pub text: String,
    pub error: String,
    pub tokens: u64,
}

pub struct Live {
    pub status: &'static str,
    pub seq: u64,
    pub turn: Option<Value>,
    pub pending: Vec<Value>,
    pub queue: VecDeque<Prompt>,
    pub started: i64,
    pub info: Value,
    pub always: HashSet<String>,
    /// The message being answered.
    pub now: String,
}
pub struct Chat {
    pub id: String,
    path: Mutex<String>,
    pub meta: Mutex<Value>,
    pub live: Mutex<Live>,
    tx: Mutex<Option<Sender<Msg>>>,
    /// Who waits for which message's answer.
    waiters: Mutex<Vec<(String, Sender<TurnEnd>)>>,
    outside: Mutex<HashMap<String, Sender<Value>>>,
    /// The group this chat is a member of, if any.
    pub owner: Weak<Chat>,
    /// For a group: its members, in the order they take turns.
    pub crew: Mutex<Vec<Arc<Chat>>>,
    pub floor: Mutex<group::Floor>,
    pub team: AtomicBool,
}

static CHATS: Mutex<Option<HashMap<String, Arc<Chat>>>> = Mutex::new(None);
static WAITING: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

pub fn hold(c: &Arc<Chat>) {
    CHATS.lock().unwrap().get_or_insert_with(HashMap::new).insert(c.id.clone(), c.clone());
}
pub fn let_go(id: &str) {
    if let Some(m) = CHATS.lock().unwrap().as_mut() {
        m.remove(id);
    }
}
fn all() -> Vec<Arc<Chat>> {
    CHATS.lock().unwrap().as_ref().map(|m| m.values().cloned().collect()).unwrap_or_default()
}
/// The chat that goes on in this session of its provider.
pub fn with_session(s: &str) -> Option<Arc<Chat>> {
    all().into_iter().find(|c| !s.is_empty() && c.m("session") == s)
}
pub fn by_id(id: &str) -> Res<Arc<Chat>> {
    CHATS.lock().unwrap().as_ref().and_then(|m| m.get(id).cloned()).ok_or_else(|| "That chat is not open".into())
}
fn chats_dir() -> PathBuf {
    vault::meta_dir().join("chats")
}
pub fn transcript(id: &str) -> PathBuf {
    chats_dir().join(format!("{id}.jsonl"))
}
pub fn transcript_for(p: &str) -> Option<PathBuf> {
    let v = read_json(&vault::safe(p).ok()?).ok()?;
    Some(transcript(st(&v, "id")))
}

/// Provider, model and permission for a new agent: what was asked for, or else the usual choice.
pub fn choices(opts: &Value) -> (String, String, String) {
    let c = core();
    let pick = |k: &str| {
        let v = st(opts, k);
        if v.is_empty() {
            c.get(&format!("/general/{k}")).as_str().unwrap_or("").to_string()
        } else {
            v.to_string()
        }
    };
    let provider = match pick("provider") {
        p if p.is_empty() => drivers::first_ready(),
        p => p,
    };
    // A default model only makes sense for the default provider.
    let same = provider == c.get("/general/provider").as_str().unwrap_or("");
    let model = if st(opts, "model").is_empty() && !same { String::new() } else { pick("model") };
    (provider, model, pick("permission"))
}
/// Makes a chat, or a group chat when `members` is given.
pub fn new_chat(dir: &str, name: &str, opts: &Value) -> Res<String> {
    let mut meta = json!({ "v": 1, "id": rand_hex(12), "created": now(), "instructions": st(opts, "instructions"), "skills": [], "session": "" });
    if let Some(a) = opts["members"].as_array() {
        let members = a.iter().fold(vec![], |mut v, o| { let m = group::member(o, &v); v.push(m); v });
        merge(&mut meta, json!({ "provider": "group", "model": "", "permission": "", "effort": "", "members": members }));
    } else {
        let (provider, model, permission) = choices(opts);
        merge(&mut meta, json!({ "provider": provider, "model": model, "permission": permission, "effort": st(opts, "effort") }));
    }
    for k in ["cwd", "icon", "assistant", "spawned", "skills"] {
        if let Some(v) = opts.get(k) {
            meta[k] = v.clone();
        }
    }
    vault::create(dir, if !name.is_empty() { name } else if meta["members"].is_array() { "New group chat" } else { "New chat" }, ".chat", &serde_json::to_string_pretty(&meta).unwrap())
}

/// Opens a chat file. A file copied outside the app gets its own id, so two chats never share one history.
pub fn get(p: &str) -> Res<Arc<Chat>> {
    let f = vault::safe(p)?;
    let mut meta = read_json(&f)?;
    let mut g = CHATS.lock().unwrap();
    let m = g.get_or_insert_with(HashMap::new);
    let id = st(&meta, "id").to_string();
    let valid = id.len() >= 8 && id.chars().all(|c| c.is_ascii_alphanumeric());
    if let Some(c) = m.get(&id) {
        let held = c.path.lock().unwrap().clone();
        if held == p {
            return Ok(c.clone());
        }
        if !vault::safe(&held).map(|h| h.exists()).unwrap_or(false) {
            for x in c.crew().iter().chain([c]) {
                *x.path.lock().unwrap() = p.into();
            }
            return Ok(c.clone());
        }
    }
    if !valid || m.contains_key(&id) {
        let nid = rand_hex(12);
        if valid {
            let _ = fs::copy(transcript(&id), transcript(&nid));
        }
        meta["id"] = json!(nid);
        meta["session"] = json!("");
        write_json(&f, &meta)?;
    }
    if group::tidy(&mut meta, &|id| m.contains_key(id)) {
        write_json(&f, &meta)?;
    }
    let c = Arc::new(Chat::make(p, meta.clone(), Weak::new()));
    m.insert(c.id.clone(), c.clone());
    for e in meta["members"].as_array().into_iter().flatten() {
        let x = Arc::new(Chat::make(p, e.clone(), Arc::downgrade(&c)));
        m.insert(x.id.clone(), x.clone());
        c.crew.lock().unwrap().push(x);
    }
    Ok(c)
}

impl Chat {
    pub fn make(p: &str, meta: Value, owner: Weak<Chat>) -> Chat {
        Chat {
            id: st(&meta, "id").into(),
            path: Mutex::new(p.into()),
            team: AtomicBool::new(meta["members"].is_array()),
            meta: Mutex::new(meta),
            live: Mutex::new(Live { status: "idle", seq: 0, turn: None, pending: vec![], queue: VecDeque::new(), started: 0, info: json!({}), always: HashSet::new(), now: String::new() }),
            tx: Mutex::new(None),
            waiters: Mutex::new(vec![]),
            outside: Mutex::new(HashMap::new()),
            owner,
            crew: Mutex::new(vec![]),
            floor: Mutex::default(),
        }
    }
    pub fn is_group(&self) -> bool {
        self.team.load(Ordering::SeqCst)
    }
    pub fn crew(&self) -> Vec<Arc<Chat>> {
        self.crew.lock().unwrap().clone()
    }
    pub fn path(&self) -> String {
        self.path.lock().unwrap().clone()
    }
    pub fn title(&self) -> String {
        let t = vault::stem(&self.path());
        if self.owner.upgrade().is_some() { format!("{} in {t}", self.m("name")) } else { t }
    }
    pub fn meta(&self) -> Value {
        self.meta.lock().unwrap().clone()
    }
    pub fn m(&self, k: &str) -> String {
        st(&self.meta.lock().unwrap(), k).to_string()
    }
    pub fn cwd(&self) -> PathBuf {
        if let Some(g) = self.owner.upgrade() {
            return g.cwd();
        }
        let own = PathBuf::from(self.m("cwd"));
        if own.is_dir() {
            own
        } else {
            vault::cwd_for(&self.path())
        }
    }
    /// Read, ask, edits or full. Anything unknown counts as the careful choice.
    /// A group counts as much as the member with the most access.
    pub fn mode(&self) -> &'static str {
        if self.is_group() {
            let crew = self.crew();
            return ["full", "edits", "ask"].into_iter().find(|k| crew.iter().any(|m| m.mode() == *k)).unwrap_or("read");
        }
        match self.m("permission").as_str() {
            "read" => "read",
            "edits" => "edits",
            "full" => "full",
            _ => "ask",
        }
    }
    pub fn status(&self) -> &'static str {
        self.live.lock().unwrap().status
    }
    /// Changes the chat's own settings. A new provider or folder starts a new provider session.
    pub fn set(&self, patch: Value) -> Res<()> {
        let (other, moved) = {
            let mut m = self.meta.lock().unwrap();
            let before = (st(&m, "provider").to_string(), st(&m, "cwd").to_string());
            merge(&mut m, patch);
            let d = (st(&m, "provider") != before.0, st(&m, "cwd") != before.1);
            if d.0 {
                m["model"] = json!("");
                m["effort"] = json!("");
            }
            if d.0 || d.1 {
                m["session"] = json!("");
                self.live.lock().unwrap().always.clear();
            }
            d
        };
        if let Some(g) = self.owner.upgrade() {
            if other {
                self.forget();
            }
            return g.save();
        }
        if moved {
            self.crew().iter().for_each(|m| m.forget());
        }
        self.save()
    }
    /// Writes the settings to the chat's file. A group's file also holds the settings of its members.
    pub fn save(&self) -> Res<()> {
        let f = vault::safe(&self.path())?;
        let meta = {
            let mut m = self.meta.lock().unwrap();
            if self.is_group() {
                m["members"] = json!(self.crew.lock().unwrap().iter().map(|x| x.meta()).collect::<Vec<_>>());
            }
            if f.exists() {
                write_json(&f, &m)?;
            }
            m.clone()
        };
        self.emit(json!({ "t": "meta", "meta": meta }));
        Ok(())
    }
    /// A member of a group starts again from the group's own record on its next turn.
    pub fn forget(&self) {
        let _ = fs::remove_file(transcript(&self.id));
        let mut m = self.meta.lock().unwrap();
        m["session"] = json!("");
        m["seen"] = json!(0);
    }
    pub fn emit(&self, mut ev: Value) {
        ev["id"] = json!(self.id);
        // A member's events are for whoever shows that member, not for the lists of chats.
        ev["path"] = json!(if self.owner.upgrade().is_some() { String::new() } else { self.path() });
        core().emit("chat", ev);
    }
    fn live_json(&self, l: &Live) -> Value {
        json!({ "status": l.status, "seq": l.seq, "turn": l.turn, "pending": l.pending, "started": l.started, "info": l.info,
            "queue": l.queue.iter().map(|p| json!({ "id": p.id, "text": p.text })).collect::<Vec<_>>() })
    }
    pub fn live_value(&self) -> Value {
        self.live_json(&self.live.lock().unwrap())
    }
    pub fn emit_live(&self) {
        let v = {
            let mut l = self.live.lock().unwrap();
            l.seq += 1;
            self.live_json(&l)
        };
        self.emit(json!({ "t": "live", "live": v }));
        if let Some(g) = self.owner.upgrade() {
            g.sync();
        }
    }
    pub fn info(&self, patch: Value) {
        merge(&mut self.live.lock().unwrap().info, patch);
        self.emit_live();
    }
    pub fn messages(&self) -> Vec<Value> {
        fs::read_to_string(transcript(&self.id)).map(|t| t.lines().filter_map(|l| serde_json::from_str(l).ok()).collect()).unwrap_or_default()
    }
    pub fn append(&self, m: &Value) {
        static ONE: Mutex<()> = Mutex::new(());
        let f = transcript(&self.id);
        let _ = fs::create_dir_all(f.parent().unwrap());
        // In one piece and one at a time, because members of a group can finish together.
        let line = format!("{m}\n");
        let r = {
            let _g = ONE.lock().unwrap();
            fs::OpenOptions::new().create(true).append(true).open(&f).and_then(|mut h| h.write_all(line.as_bytes()))
        };
        if let Err(e) = r {
            log(&format!("could not save a message in {}: {e}", self.path()));
            notify("error", "A message could not be saved", &e.to_string(), &self.path(), false);
        }
        self.emit(json!({ "t": "msg", "m": m }));
    }
    /// Drops messages from `id` on, so it can be edited or answered again.
    pub fn truncate(&self, id: &str) -> Res<Option<Value>> {
        if self.status() != "idle" {
            return Err("Stop the chat first".into());
        }
        let m = self.messages();
        let i = m.iter().position(|x| st(x, "id") == id).ok_or("That message is gone")?;
        let text: String = m[..i].iter().map(|x| format!("{x}\n")).collect();
        atomic_write(&transcript(&self.id), text.as_bytes())?;
        self.quit();
        self.crew().iter().for_each(|m| m.forget());
        self.set(json!({ "session": "" }))?;
        self.emit(json!({ "t": "reload" }));
        Ok(Some(m[i].clone()))
    }
    pub fn clear(&self) -> Res<()> {
        if self.status() != "idle" {
            return Err("Stop the chat first".into());
        }
        let f = transcript(&self.id);
        if f.exists() {
            let keep = chats_dir().join("earlier").join(format!("{}-{}.jsonl", self.id, now()));
            fs::create_dir_all(keep.parent().unwrap()).map_err(|e| e.to_string())?;
            fs::rename(&f, &keep).map_err(|e| e.to_string())?;
        }
        self.quit();
        self.crew().iter().for_each(|m| m.forget());
        self.set(json!({ "session": "" }))?;
        self.emit(json!({ "t": "reload" }));
        Ok(())
    }
    /// Ends the provider process. The conversation stays resumable.
    pub fn quit(&self) {
        self.crew().iter().for_each(|m| m.quit());
        if let Some(t) = self.tx.lock().unwrap().take() {
            let _ = t.send(Msg::Quit);
        }
    }

    pub fn send(self: &Arc<Self>, p: Prompt) -> Res<()> {
        self.put(p, None)
    }
    /// Sends a message and gives back a channel with the result of that turn.
    pub fn ask(self: &Arc<Self>, p: Prompt) -> Res<Receiver<TurnEnd>> {
        let (tx, rx) = channel();
        self.put(p, Some(tx)).map(|_| rx)
    }
    fn put(self: &Arc<Self>, mut p: Prompt, w: Option<Sender<TurnEnd>>) -> Res<()> {
        if p.text.trim().is_empty() && p.files.is_empty() {
            return Err("Write a message first".into());
        }
        if p.id.is_empty() {
            p.id = rand_hex(6);
        }
        if self.is_group() {
            return group::send(self, p, w);
        }
        if let Some(w) = w {
            self.waiters.lock().unwrap().push((p.id.clone(), w));
        }
        {
            let mut l = self.live.lock().unwrap();
            l.queue.push_back(p);
            if l.status == "idle" {
                l.status = "queued";
                WAITING.lock().unwrap().push_back(self.id.clone());
            }
        }
        self.emit_live();
        pump();
        Ok(())
    }
    pub fn stop(&self) {
        if self.is_group() {
            return group::stop(self);
        }
        let (was, dropped) = {
            let mut l = self.live.lock().unwrap();
            let d: Vec<String> = l.queue.drain(..).map(|p| p.id).collect();
            let s = l.status;
            if s == "queued" {
                l.status = "idle";
            }
            (s, d)
        };
        let end = TurnEnd { stopped: true, error: "Stopped before it started".into(), ..Default::default() };
        dropped.iter().for_each(|i| self.wake(i, &end));
        if was == "queued" {
            WAITING.lock().unwrap().retain(|i| i != &self.id);
            self.emit_live();
        } else if was != "idle" {
            self.drop_outside();
            if let Some(t) = self.tx.lock().unwrap().as_ref() {
                let _ = t.send(Msg::Cancel);
            }
        }
    }
    /// Tells whoever waits for the answer to message `id`.
    fn wake(&self, id: &str, e: &TurnEnd) {
        self.waiters.lock().unwrap().retain(|(i, w)| {
            if i == id {
                let _ = w.send(e.clone());
            }
            i != id
        });
    }
    pub fn unqueue(&self, id: &str) {
        self.live.lock().unwrap().queue.retain(|p| p.id != id);
        self.wake(id, &TurnEnd { stopped: true, error: "Stopped before it started".into(), ..Default::default() });
        self.emit_live();
    }
    pub fn answer(&self, req: &str, ans: Value) -> Res<()> {
        if self.is_group() {
            let (who, req) = req.split_once(':').ok_or("The agent is no longer waiting")?;
            return self.crew().iter().find(|m| m.id == who).ok_or("That agent left the group")?.answer(req, ans);
        }
        if let Some(tx) = self.outside.lock().unwrap().remove(req) {
            let _ = tx.send(ans);
            return Ok(());
        }
        match self.tx.lock().unwrap().as_ref() {
            Some(t) => t.send(Msg::Perm(req.into(), ans)).map_err(|_| "The agent is no longer waiting".into()),
            None => Err("The agent is no longer waiting".into()),
        }
    }
    fn drop_outside(&self) {
        for (_, t) in self.outside.lock().unwrap().drain() {
            let _ = t.send(json!({ "ok": false }));
        }
    }
    /// Asks the user about an action requested through the app's own tools, and waits.
    pub fn confirm(&self, title: &str, detail: &str, class: &str) -> bool {
        match decide(self.mode(), class, true) {
            Gate::Allow => return true,
            Gate::Deny => return false,
            Gate::Ask if self.live.lock().unwrap().always.contains(title) => return true,
            Gate::Ask => {}
        }
        let id = format!("app-{}", rand_hex(6));
        let (tx, rx) = channel();
        self.outside.lock().unwrap().insert(id.clone(), tx);
        self.push_pending(json!({ "id": id, "kind": "tool", "title": title, "detail": detail, "class": class }));
        let a = rx.recv_timeout(Duration::from_secs(1800)).unwrap_or(json!({}));
        self.outside.lock().unwrap().remove(&id);
        self.pop_pending(&id);
        if a["always"] == true {
            self.live.lock().unwrap().always.insert(title.into());
        }
        a["ok"] == true
    }
    pub fn push_pending(&self, mut r: Value) {
        let what = near(st(&r, "title"), &self.cwd());
        r["title"] = json!(what);
        {
            let mut l = self.live.lock().unwrap();
            l.pending.push(r);
            l.status = "waiting";
        }
        self.emit_live();
        notify("ask", &format!("{} needs you", self.title()), &what, &self.path(), self.muted());
    }
    pub fn pop_pending(&self, id: &str) {
        {
            let mut l = self.live.lock().unwrap();
            l.pending.retain(|p| st(p, "id") != id);
            if l.pending.is_empty() && l.status == "waiting" {
                l.status = "running";
            }
        }
        self.emit_live();
    }
    pub fn muted(&self) -> bool {
        self.owner.upgrade().is_some_and(|g| g.muted()) || self.meta.lock().unwrap()["mute"] == true
    }
    fn start_next(self: &Arc<Self>) {
        let p = {
            let mut l = self.live.lock().unwrap();
            let Some(p) = l.queue.pop_front() else {
                l.status = "idle";
                return;
            };
            l.status = "running";
            l.started = now();
            l.now = p.id.clone();
            l.turn = Some(json!({ "id": rand_hex(6), "role": "assistant", "ts": now(), "blocks": [] }));
            p
        };
        self.append(&json!({ "id": p.id, "role": "user", "ts": now(), "text": p.text, "files": p.files, "refs": p.refs, "skills": p.skills, "from": p.from, "fresh": p.fresh }));
        self.emit_live();
        let mut g = self.tx.lock().unwrap();
        let p = match g.as_ref() {
            Some(t) => match t.send(Msg::Prompt(p)) {
                Ok(_) => return,
                Err(e) => match e.0 {
                    Msg::Prompt(p) => p,
                    _ => return,
                },
            },
            None => p,
        };
        let (tx, rx) = channel();
        let _ = tx.send(Msg::Prompt(p));
        *g = Some(tx.clone());
        let me = self.clone();
        std::thread::spawn(move || run(me, tx, rx));
    }
}

/// Starts waiting chats while there is room under the limit.
pub fn pump() {
    static ONE: Mutex<()> = Mutex::new(());
    let _g = ONE.lock().unwrap();
    let max = core().get("/agents/max").as_u64().unwrap_or(4).clamp(1, 32) as usize;
    loop {
        if all().iter().filter(|c| !c.is_group() && matches!(c.status(), "running" | "waiting")).count() >= max {
            return;
        }
        let Some(id) = WAITING.lock().unwrap().pop_front() else { return };
        if let Ok(c) = by_id(&id) {
            c.start_next();
        }
    }
}

#[derive(Debug, PartialEq)]
pub enum Gate {
    Allow,
    Ask,
    Deny,
}
/// The one place that decides what an agent may do without asking.
pub fn decide(mode: &str, class: &str, inside: bool) -> Gate {
    match (mode, class) {
        (_, "read") => Gate::Allow,
        // Reading changes nothing, but a terminal can show secrets. Read-only chats may ask too.
        ("read", "terminal") => Gate::Ask,
        ("read", _) => Gate::Deny,
        // Adding a new note or card to the vault replaces nothing.
        (_, "make") | ("full", _) => Gate::Allow,
        ("edits", "edit") if inside => Gate::Allow,
        _ => Gate::Ask,
    }
}

/// What a driver uses to report progress.
pub struct Cx {
    pub chat: Arc<Chat>,
    pub tx: Sender<Msg>,
    buf: Option<(&'static str, String)>,
    last: Instant,
    kept: Option<Instant>,
    pub usage: Value,
}
impl Cx {
    pub fn text(&mut self, kind: &'static str, s: &str) {
        if s.is_empty() {
            return;
        }
        match &mut self.buf {
            Some((k, b)) if *k == kind => b.push_str(s),
            _ => {
                self.flush();
                self.buf = Some((kind, s.into()));
            }
        }
        if self.last.elapsed() > Duration::from_millis(40) {
            self.flush();
        }
    }
    pub fn flush(&mut self) {
        let Some((kind, s)) = self.buf.take() else { return };
        self.last = Instant::now();
        let ev = {
            let mut l = self.chat.live.lock().unwrap();
            l.seq += 1;
            let seq = l.seq;
            let Some(b) = l.turn.as_mut().and_then(|t| t["blocks"].as_array_mut()) else { return };
            match b.last_mut() {
                Some(x) if x["t"] == kind => {
                    if let Value::String(t) = &mut x["s"] {
                        t.push_str(&s);
                    }
                }
                _ => b.push(json!({ "t": kind, "s": s })),
            }
            json!({ "t": "delta", "seq": seq, "i": b.len() - 1, "k": kind, "s": s })
        };
        self.chat.emit(ev);
        self.keep();
    }
    /// Adds or updates a tool step by its id.
    pub fn tool(&mut self, id: &str, patch: Value) {
        self.flush();
        let cwd = self.chat.cwd();
        let ev = {
            let mut l = self.chat.live.lock().unwrap();
            l.seq += 1;
            let seq = l.seq;
            let Some(b) = l.turn.as_mut().and_then(|t| t["blocks"].as_array_mut()) else { return };
            let i = match b.iter().position(|x| x["t"] == "tool" && x["id"] == id) {
                Some(i) => i,
                None => {
                    b.push(json!({ "t": "tool", "id": id, "name": "", "status": "run", "ts": now() }));
                    b.len() - 1
                }
            };
            merge(&mut b[i], patch);
            if let Value::String(s) = &b[i]["title"] {
                b[i]["title"] = json!(near(s, &cwd));
            }
            for k in ["out", "in"] {
                if let Value::String(s) = &b[i][k] {
                    if s.len() > 24_000 {
                        b[i][k] = json!(clip(s, 20_000));
                    }
                }
            }
            json!({ "t": "block", "seq": seq, "i": i, "b": b[i] })
        };
        self.chat.emit(ev);
        self.keep();
    }
    /// Keeps a copy of the unfinished answer, so a crash or power cut loses two seconds at most.
    fn keep(&mut self) {
        if self.kept.is_some_and(|t| t.elapsed() < Duration::from_secs(2)) {
            return;
        }
        self.kept = Some(Instant::now());
        let turn = self.chat.live.lock().unwrap().turn.clone();
        let _ = write_json(&live_dir().join(format!("{}.json", self.chat.id)), &json!({ "p": self.chat.path(), "turn": turn }));
    }
    pub fn note(&mut self, s: &str) {
        self.flush();
        self.text("note", s);
        self.flush();
    }
    /// Text of the answer so far, after the last tool step.
    pub fn answer_text(&self) -> String {
        let l = self.chat.live.lock().unwrap();
        let Some(b) = l.turn.as_ref().and_then(|t| t["blocks"].as_array()) else { return String::new() };
        let after = b.iter().rposition(|x| x["t"] == "tool").map(|i| i + 1).unwrap_or(0);
        let pick = |b: &[Value]| b.iter().filter(|x| x["t"] == "text").map(|x| st(x, "s")).collect::<Vec<_>>().join("\n\n");
        let t = pick(&b[after..]);
        if t.trim().is_empty() {
            pick(b)
        } else {
            t
        }
    }
    /// Returns Some(true/false) when the mode settles it, or None after asking the user.
    pub fn gate(&mut self, id: &str, title: &str, detail: &str, class: &str, inside: bool, extra: Value) -> Option<bool> {
        self.flush();
        // "From now on" covers one terminal, not all of them.
        let what = if class == "terminal" { title } else { class };
        let known = self.chat.live.lock().unwrap().always.contains(what);
        match decide(self.chat.mode(), class, inside) {
            Gate::Allow => Some(true),
            Gate::Deny => Some(false),
            Gate::Ask if known && inside => Some(true),
            Gate::Ask => {
                let mut r = json!({ "id": id, "kind": "tool", "title": title, "detail": clip(detail, 6000), "class": class, "always": what });
                merge(&mut r, extra);
                self.chat.push_pending(r);
                None
            }
        }
    }
}

fn run(chat: Arc<Chat>, tx: Sender<Msg>, rx: Receiver<Msg>) {
    let mut cx = Cx { chat: chat.clone(), tx, buf: None, last: Instant::now(), kept: None, usage: json!({}) };
    let mut drv: Option<(String, Box<dyn drivers::Driver>)> = None;
    let mut busy = false;
    let mut before: Option<String> = None;
    let mut kill_at: Option<Instant> = None;
    loop {
        let idle = core().get("/agents/idleMinutes").as_u64().unwrap_or(5).clamp(1, 240) * 60;
        let wait = if cx.buf.is_some() || kill_at.is_some() { Duration::from_millis(45) } else if busy { Duration::from_secs(30) } else { Duration::from_secs(idle) };
        let msg = match rx.recv_timeout(wait) {
            Ok(m) => Some(m),
            Err(RecvTimeoutError::Timeout) if busy => None,
            Err(_) => {
                // Idle long enough: free the process. The next message resumes the session.
                let mut g = chat.tx.lock().unwrap();
                if let Ok(m) = rx.try_recv() {
                    Some(m)
                } else {
                    *g = None;
                    break;
                }
            }
        };
        let mut end: Option<TurnEnd> = None;
        match msg {
            None => {
                cx.flush();
                if kill_at.is_some_and(|t| Instant::now() > t) {
                    drv = None;
                    end = Some(TurnEnd { stopped: true, ..Default::default() });
                }
            }
            Some(Msg::Quit) => break,
            Some(Msg::Prompt(p)) => {
                busy = true;
                cx.usage = json!({});
                cx.kept = None;
                cx.keep();
                if p.fresh {
                    drv = None;
                    let _ = chat.set(json!({ "session": "" }));
                }
                let undo = core().get("/agents/undo").as_bool().unwrap_or(true) && chat.mode() != "read" && !p.alongside;
                before = if undo { git::snapshot(&chat.cwd()).unwrap_or_else(|e| { log(&format!("snapshot: {e}")); None }) } else { None };
                if let Some(t) = &before {
                    together::meanwhile(&chat.cwd(), t);
                }
                join(&chat, &p);
                let key = drivers::key(&chat);
                if drv.as_ref().is_none_or(|d| d.0 != key) {
                    drv = None;
                    match drivers::make(&mut cx) {
                        Ok(d) => drv = Some((key, d)),
                        Err(e) => end = Some(TurnEnd { error: e, ..Default::default() }),
                    }
                }
                if let Some((_, d)) = &mut drv {
                    if let Err(e) = d.prompt(&mut cx, &p) {
                        end = Some(TurnEnd { error: e, ..Default::default() });
                    }
                }
            }
            Some(Msg::Cancel) if busy => {
                if let Some((_, d)) = &mut drv {
                    d.cancel(&mut cx);
                }
                kill_at = Some(Instant::now() + Duration::from_secs(4));
            }
            Some(Msg::Cancel) => {}
            Some(Msg::Perm(id, ans)) => {
                let what = chat.live.lock().unwrap().pending.iter().find(|p| st(p, "id") == id).map(|p| st(p, "always").to_string()).unwrap_or_default();
                chat.pop_pending(&id);
                if ans["always"] == true && ans["ok"] == true {
                    chat.live.lock().unwrap().always.insert(what);
                }
                if let Some((_, d)) = &mut drv {
                    end = d.perm(&mut cx, &id, &ans);
                }
            }
            Some(m) => {
                let gone = matches!(&m, Msg::Eof(..));
                if let Some((_, d)) = &mut drv {
                    end = d.msg(&mut cx, m);
                    if gone && d.ended() {
                        drv = None;
                    }
                }
            }
        }
        if let Some(mut e) = end {
            if !busy {
                continue;
            }
            busy = false;
            e.stopped |= kill_at.take().is_some() && !e.ok;
            finish(&mut cx, e, before.take());
        }
    }
    drop(drv);
    if busy {
        finish(&mut cx, TurnEnd { stopped: true, ..Default::default() }, before);
    }
}

fn finish(cx: &mut Cx, mut end: TurnEnd, before: Option<String>) {
    cx.flush();
    let chat = cx.chat.clone();
    chat.drop_outside();
    if end.text.is_empty() {
        end.text = cx.answer_text();
    }
    let (files, undo) = before.map(|a| changed(std::slice::from_ref(&chat.id), &chat.cwd(), &a)).unwrap_or_default();
    together::finish(&chat.id);
    let (tin, tout) = (cx.usage["in"].as_u64().unwrap_or(0), cx.usage["out"].as_u64().unwrap_or(0));
    end.tokens = tin + tout;
    let (turn, ms) = {
        let mut l = chat.live.lock().unwrap();
        l.pending.clear();
        let t = l.turn.take().unwrap_or(json!({ "id": rand_hex(6), "role": "assistant", "ts": now(), "blocks": [] }));
        (t, now() - l.started)
    };
    let mut turn = turn;
    if let Some(b) = turn["blocks"].as_array_mut() {
        for x in b.iter_mut().filter(|x| x["status"] == "run") {
            x["status"] = json!(if end.ok { "ok" } else { "stop" });
        }
        for x in b.iter_mut().filter(|x| x["t"] == "text") {
            x["s"] = json!(st(x, "s").trim_end());
        }
    }
    if end.error.contains("ECONNREFUSED") {
        // Usually a local model whose program is closed. The raw text alone does not say so.
        end.error = format!("The model's server is not answering. Start the program that runs it, or pick another model below the message box.\n\n{}", end.error);
    }
    let (provider, model) = (chat.m("provider"), chat.m("model"));
    merge(&mut turn, json!({ "ms": ms, "usage": cx.usage, "error": end.error, "stopped": end.stopped, "files": files, "undo": undo, "provider": provider, "model": model }));
    let boss = chat.owner.upgrade();
    match &boss {
        Some(g) => group::said(g, &chat, turn, &end),
        None => chat.append(&turn),
    }
    let _ = fs::remove_file(live_dir().join(format!("{}.json", chat.id)));
    let title = chat.title();
    record_turn(TurnStat { provider: &provider, model: &model, title: &title, ok: end.ok, ms, tin, tout, cost: cx.usage["cost"].as_f64().unwrap_or(0.0) });
    if !end.stopped {
        if end.ok && boss.is_some() {
            // The group says so once, when everyone is done.
        } else if end.ok {
            notify("done", &format!("{title} finished"), &end.text, &chat.path(), chat.muted());
        } else {
            log(&format!("turn failed ({provider}): {}", end.error));
            notify("error", &format!("{title} ran into a problem"), &end.error, &chat.path(), chat.muted());
        }
    }
    if boss.is_none() {
        let _ = chat.set(json!({ "last": now(), "peek": clip(&end.text.replace('\n', " "), 160), "state": state(&end) }));
    }
    let (more, id) = {
        let mut l = chat.live.lock().unwrap();
        l.status = if l.queue.is_empty() { "idle" } else { "queued" };
        (!l.queue.is_empty(), std::mem::take(&mut l.now))
    };
    if more {
        WAITING.lock().unwrap().push_back(chat.id.clone());
    }
    chat.emit_live();
    chat.wake(&id, &end);
    pump();
}
/// Others who work on the same project learn that this agent starts.
fn join(chat: &Arc<Chat>, p: &Prompt) {
    let boss = chat.owner.upgrade();
    let iso = boss.as_ref().unwrap_or(chat).meta()["iso"].clone();
    let via = drivers::provider(&chat.m("provider"));
    // Models over HTTP only act through the app's own tools, and a chat that is read only changes nothing.
    let blind = via.as_ref().is_ok_and(|p| p.kind != "http") && chat.mode() != "read";
    let via = via.map(|p| p.name).unwrap_or_default();
    let task = if p.about.is_empty() { &p.text } else { &p.about };
    together::begin(together::Start { id: &chat.id, name: &chat.title(), via: &via, cwd: &chat.cwd(), copy: st(&iso, "repo"), task, blind, open: &chat.path(), run: "" });
    if chat.m("session").is_empty() {
        together::anew(&chat.id);
    }
}
/// The files that changed since snapshot `a` by the work of `ids`, and what it takes to undo that. Files that
/// someone else changed at the same time are named, but undoing leaves them alone.
pub fn changed(ids: &[String], cwd: &Path, a: &str) -> (Vec<Value>, Value) {
    let Ok(Some(b)) = git::snapshot(cwd) else { return Default::default() };
    let mut files = if a == b { vec![] } else { git::changes(cwd, a, &b).unwrap_or_default() };
    if let Some(t) = together::turn(ids) {
        files = together::settle(&t, cwd, files, a);
    }
    if files.is_empty() {
        return Default::default();
    }
    let only: Vec<&str> = files.iter().filter(|f| f["with"].is_null()).map(|f| st(f, "p")).collect();
    let undo = json!({ "a": a, "b": b, "cwd": cwd.to_string_lossy(), "only": only });
    (files, undo)
}
pub fn state(e: &TurnEnd) -> &'static str {
    if e.ok { "done" } else if e.stopped { "stopped" } else { "error" }
}

/// Builds what the agent actually receives: skills, references, files and, for a new session, earlier turns.
pub fn compose(chat: &Chat, p: &Prompt, new_session: bool, inline: bool) -> String {
    let mut o = String::new();
    if new_session && !p.fresh && !inline {
        let all = chat.messages();
        let upto = all.iter().rposition(|m| st(m, "id") == p.id).unwrap_or(all.len());
        let past: Vec<String> = all[..upto].iter().rev().take(24).filter_map(|m| say(m).map(|t| format!("{}: {}", if st(m, "role") == "user" { "User" } else { "Assistant" }, clip(&t, 4000)))).collect();
        if !past.is_empty() {
            let mut t = past.into_iter().rev().collect::<Vec<_>>().join("\n\n");
            let extra = t.chars().count().saturating_sub(24_000);
            if extra > 0 {
                t = t.chars().skip(extra).collect();
            }
            o += &format!("<earlier_conversation>\n{t}\n</earlier_conversation>\n\n");
        }
    }
    for s in &p.skills {
        if let Ok(t) = read_skill(s) {
            o += &format!("<skill name=\"{}\">\n{}\n</skill>\n\n", vault::stem(s), clip(&t, 30_000));
        }
    }
    for r in &p.refs {
        o += &crate::tools::reference(st(r, "kind"), st(r, "path"), inline);
    }
    if !p.files.is_empty() {
        o += "Attached files:\n";
        for f in &p.files {
            o += &format!("- {f}\n");
            if inline && vault::kind(f) != "image" {
                o += &crate::tools::file_excerpt(Path::new(f), 12_000);
            }
        }
        o += "\n";
    }
    o + &together::news(&chat.id) + &p.text
}
/// Only files that skill discovery lists can be read as skills.
pub fn read_skill(path: &str) -> Res<String> {
    let p = Path::new(path);
    if p.extension().is_none_or(|e| e != "md") {
        return Err("Not a skill".into());
    }
    fs::read_to_string(p).map_err(|e| e.to_string())
}
/// Paths inside the working folder read better without that folder in front.
fn near(s: &str, cwd: &Path) -> String {
    let c = cwd.to_string_lossy().replace('\\', "/");
    if c.len() < 4 { s.into() } else { s.replace(&format!("{}\\", c.replace('/', "\\")), "").replace(&format!("{c}/"), "") }
}
/// The words of one message, without tool steps.
pub fn say(m: &Value) -> Option<String> {
    let t = if st(m, "role") == "user" { st(m, "text").to_string() } else { m["blocks"].as_array()?.iter().filter(|b| b["t"] == "text").map(|b| st(b, "s")).collect::<Vec<_>>().join("\n\n") };
    (!t.trim().is_empty()).then_some(t)
}
/// Whose words a message holds, for anything that shows a conversation as plain text.
pub fn who(m: &Value) -> &str {
    if st(m, "role") == "user" { "User" } else if st(m, "name").is_empty() { "Assistant" } else { st(m, "name") }
}
/// Standing instructions: global, then the group's and this chat's, then the always-on skills.
pub fn instructions(chat: &Chat) -> String {
    let mut v = vec![core().get("/general/instructions").as_str().unwrap_or("").to_string()];
    let boss = chat.owner.upgrade();
    if let Some(g) = &boss {
        v.push(group::rules(&chat.m("name")));
        v.push(g.m("instructions"));
    }
    v.push(chat.m("instructions"));
    for c in boss.as_deref().into_iter().chain([chat]) {
        for s in c.meta()["skills"].as_array().into_iter().flatten().filter_map(Value::as_str) {
            if let Ok(t) = read_skill(s) {
                v.push(format!("Skill: {}\n{}", vault::stem(s), clip(&t, 30_000)));
            }
        }
    }
    if chat.meta()["assistant"] == true {
        v.insert(0, include_str!("../assets/assistant.md").into());
    }
    v.retain(|s| !s.trim().is_empty());
    v.join("\n\n")
}

pub fn moved(from: &str, to: &str) {
    for c in all() {
        let mut p = c.path.lock().unwrap();
        if *p == from {
            *p = to.into();
        }
    }
}
/// Stops and forgets chats at or under `p` before they go to the trash.
pub fn closing(p: &str) {
    let pre = format!("{p}/");
    for c in all() {
        let cp = c.path();
        if cp == p || cp.starts_with(&pre) {
            c.stop();
            c.quit();
            if let Some(m) = CHATS.lock().unwrap().as_mut() {
                m.remove(&c.id);
            }
        }
    }
}
pub fn active() -> usize {
    all().iter().filter(|c| c.owner.upgrade().is_none() && c.status() != "idle").count()
}
/// Every chat in the vault with its current state, newest first.
pub fn list() -> Vec<Value> {
    let live: HashMap<String, Arc<Chat>> = all().into_iter().map(|c| (c.id.clone(), c)).collect();
    let mut v: Vec<Value> = vault::tree()
        .iter()
        .filter(|t| st(t, "k") == "chat")
        .filter_map(|t| {
            let p = st(t, "p");
            let m = read_json(&vault::root().join(p)).ok()?;
            let c = live.get(st(&m, "id"));
            let (status, pending, started) = c.map(|c| { let l = c.live.lock().unwrap(); (l.status, l.pending.len(), l.started) }).unwrap_or(("idle", 0, 0));
            Some(json!({ "p": p, "id": m["id"], "provider": m["provider"], "model": m["model"], "icon": m["icon"], "last": m["last"], "peek": m["peek"], "state": m["state"], "status": status, "pending": pending, "started": started, "assistant": m["assistant"], "spawned": m["spawned"], "cwd": m["cwd"], "members": m["members"].as_array().map(|a| a.len()) }))
        })
        .collect();
    v.sort_by_key(|c| (std::cmp::Reverse(st(c, "status") != "idle"), std::cmp::Reverse(c["last"].as_i64().unwrap_or(0))));
    v
}
pub fn live_dir() -> PathBuf {
    core().data.join("live")
}
/// Puts back answers that were cut off because the app or the computer stopped.
pub fn recover() {
    let why = "Switchyard closed before this answer was finished";
    let mut left: Vec<(String, Value)> = fs::read_dir(live_dir()).into_iter().flatten().flatten().map(|e| {
        let v = read_json(&e.path()).unwrap_or_default();
        let _ = fs::remove_file(e.path());
        (vault::stem(&e.file_name().to_string_lossy()), v)
    }).collect();
    // A group's own mark comes after the answers of its members.
    left.sort_by_key(|(_, v)| v["group"] == true);
    for (id, v) in left {
        let Ok(c) = get(st(&v, "p")) else { continue };
        if v["group"] == true {
            if id == c.id {
                group::cut_off(&c);
            }
            continue;
        }
        let Some(x) = c.crew().into_iter().chain([c.clone()]).find(|x| x.id == id) else { continue };
        let mut t = if v["turn"].is_object() { v["turn"].clone() } else { json!({ "id": rand_hex(6), "role": "assistant", "ts": now(), "blocks": [] }) };
        for b in t["blocks"].as_array_mut().into_iter().flatten().filter(|b| b["status"] == "run") {
            b["status"] = json!("stop");
        }
        merge(&mut t, json!({ "error": why, "provider": x.m("provider"), "model": x.m("model") }));
        if x.id != c.id {
            merge(&mut t, json!({ "by": x.id, "name": x.m("name") }));
            x.forget();
        }
        c.append(&t);
        let _ = c.set(json!({ "last": now(), "peek": why, "state": "error" }));
    }
}
pub fn stop_all() {
    for c in all() {
        c.stop();
        c.quit();
    }
}
pub fn shutdown() {
    stop_all();
    // Give provider processes a moment to end; the job object handles any that do not.
    std::thread::sleep(Duration::from_millis(150));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn gate_table() {
        assert_eq!(decide("read", "read", true), Gate::Allow);
        for c in ["edit", "exec", "net", "other"] {
            assert_eq!(decide("read", c, true), Gate::Deny, "{c}");
            assert_eq!(decide("ask", c, true), Gate::Ask, "{c}");
        }
        for m in ["read", "ask", "edits"] {
            assert_eq!(decide(m, "terminal", true), Gate::Ask, "{m}");
        }
        assert_eq!(decide("edits", "edit", true), Gate::Allow);
        assert_eq!(decide("edits", "edit", false), Gate::Ask);
        assert_eq!(decide("edits", "exec", true), Gate::Ask);
        assert_eq!(decide("full", "exec", true), Gate::Allow);
    }
}
