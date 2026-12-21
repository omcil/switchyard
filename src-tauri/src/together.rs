//! Agents that work in the same project: what each one changed, and no overwriting.
//!
//! Every agent says what it reads and writes. Chats do so through their drivers, Claude Code and OpenCode in
//! terminals through a small plugin (`hooks.rs`). A write first passes `before`, which refuses it when it
//! would undo someone's work, and then `after`, which records it. What nobody announced is found by comparing
//! files. Every changed file is kept as it was, so work that was overwritten anyway can be put back.
use crate::{git, store::*, tools, vault};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    path::{Path, PathBuf},
    sync::{atomic::{AtomicBool, Ordering}, Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};

/// Larger files are followed, but their contents are neither compared nor kept.
const BIG: u64 = 2_000_000;
const MOST: usize = 800;
const HOUR: i64 = 3_600_000;
/// Room for earlier versions of files. The oldest changes are forgotten when it is full.
const ROOM: u64 = 100_000_000;
/// How long an agent waits for another one to finish with a file before it is refused.
pub const WAIT: Duration = Duration::from_secs(8);
/// The same where a chat can't react to anything else meanwhile.
pub const SHORT: Duration = Duration::from_secs(2);
/// An agent in a terminal that was interrupted does not say so. Without a sign of life it no longer counts as working.
const QUIET: i64 = HOUR / 3;
pub const YOU: &str = "you";
const OUTSIDE: &str = "The user or another program";

/// One thing that happened to one file. `a` and `b` name its contents before and after.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Event {
    seq: u64,
    ts: i64,
    /// change, stopped (refused, nothing was written) or lost (someone's lines are gone)
    t: String,
    id: String,
    eye: String,
    name: String,
    via: String,
    task: String,
    f: String,
    x: String,
    add: usize,
    del: usize,
    a: String,
    b: String,
    /// Whose work it was about.
    other: String,
    whose: String,
    why: String,
    #[serde(skip)]
    k: String,
}
/// An agent that works or worked here since the app started.
#[derive(Clone, Default)]
struct Who {
    name: String,
    via: String,
    root: String,
    /// The project this agent has its own copy of.
    copy: String,
    task: String,
    on: bool,
    /// When it started, when it finished, and its last sign of life.
    start: i64,
    end: i64,
    beat: i64,
    /// The first change of this turn, and the last one it knows about.
    from: u64,
    told: u64,
    told_at: i64,
    /// What it last read or wrote, by reader and file; empty when it knows that there is no such file.
    /// An agent and its helpers read for themselves.
    seen: HashMap<String, String>,
    /// Versions it was told to read when a change was refused.
    due: HashMap<String, String>,
    /// Its program says what it reads.
    reads: bool,
    /// Commands it is running, and when the last one ran.
    calls: HashSet<String>,
    ran: i64,
    /// Files it says it has written, where no difference was seen at that moment.
    claims: HashSet<String>,
    /// It does not say what it changes, so whatever nobody announced may be its work.
    blind: bool,
    /// It has said so at least once, so its program can.
    sure: bool,
    /// The running program, for agents in terminals.
    run: String,
    open: String,
    tree: Option<String>,
}
struct Hold {
    who: String,
    eye: String,
    old: File,
    /// The change is made in a version this agent has not read as a whole.
    part: bool,
    at: i64,
}
struct Known {
    h: String,
    f: PathBuf,
    stat: (u64, i64),
}
#[derive(Default)]
struct State {
    seq: u64,
    log: VecDeque<Event>,
    who: HashMap<String, Who>,
    held: HashMap<String, Hold>,
    known: HashMap<String, Known>,
    /// Reads that have started, by call.
    reads: HashMap<String, (String, String)>,
    based: HashSet<String>,
    /// The last snapshot of each project.
    trees: HashMap<String, String>,
    alarms: HashMap<String, i64>,
}
static STATE: Mutex<Option<State>> = Mutex::new(None);

pub fn on() -> bool {
    core().get("/agents/together") != false
}
fn home() -> PathBuf {
    core().data.join("together")
}
struct Locked(MutexGuard<'static, Option<State>>);
impl std::ops::Deref for Locked {
    type Target = State;
    fn deref(&self) -> &State {
        self.0.as_ref().unwrap()
    }
}
impl std::ops::DerefMut for Locked {
    fn deref_mut(&mut self) -> &mut State {
        self.0.as_mut().unwrap()
    }
}
fn lock() -> Locked {
    let mut g = STATE.lock().unwrap_or_else(|e| e.into_inner());
    if g.is_none() {
        *g = Some(load());
    }
    Locked(g)
}
fn load() -> State {
    let old = now() - 14 * 24 * HOUR;
    let mut log: VecDeque<Event> = read_json(&home().join("log.json")).ok().and_then(|v| serde_json::from_value(v).ok()).unwrap_or_default();
    log.retain(|e| e.ts > old);
    let mut s = State { seq: log.iter().map(|e| e.seq).max().unwrap_or(0), ..Default::default() };
    for e in log.iter_mut() {
        e.k = low(&e.f);
        if e.t == "change" {
            s.known.insert(e.k.clone(), Known { h: e.b.clone(), f: PathBuf::from(&e.f), stat: (0, -1) });
        }
    }
    let used: HashSet<&str> = log.iter().flat_map(|e| [e.a.as_str(), e.b.as_str()]).collect();
    for e in fs::read_dir(home()).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().to_string();
        if n.len() == 64 && !used.contains(n.as_str()) {
            let _ = fs::remove_file(e.path());
        }
    }
    s.log = log;
    s
}
static DIRTY: AtomicBool = AtomicBool::new(false);
/// Written a moment later and at most once a second, because agents can change many files in a row.
fn save_soon() {
    if !DIRTY.swap(true, Ordering::SeqCst) {
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_millis(900));
            save();
        });
    }
}
pub fn save() {
    if DIRTY.swap(false, Ordering::SeqCst) {
        let v = {
            let mut s = lock();
            s.trim();
            json!(s.log)
        };
        if let Err(e) = write_json(&home().join("log.json"), &v) {
            log(&format!("together: {e}"));
        }
    }
}
/// Forgets everything that was recorded and kept.
pub fn clear() -> Res<()> {
    let mut s = lock();
    s.log.clear();
    s.known.clear();
    DIRTY.store(false, Ordering::SeqCst);
    if home().exists() { fs::remove_dir_all(home()).map_err(|e| e.to_string()) } else { Ok(()) }
}
fn tell() {
    core().emit("together", json!({}));
}

// ---------------------------------------------------------------- files

/// What a file holds. Contents stay out when it is large or may hold secrets.
#[derive(Clone, Default)]
struct File {
    h: String,
    b: Option<Arc<Vec<u8>>>,
    stat: (u64, i64),
}
impl File {
    fn text(&self) -> Option<String> {
        let b = self.b.as_ref()?;
        // Windows PowerShell writes UTF-16 when a command sends its output to a file.
        let wide = |of: fn([u8; 2]) -> u16| String::from_utf16_lossy(&b[2..].chunks_exact(2).map(|c| of([c[0], c[1]])).collect::<Vec<_>>());
        let t = match b.get(..2) {
            Some([0xff, 0xfe]) => wide(u16::from_le_bytes),
            Some([0xfe, 0xff]) => wide(u16::from_be_bytes),
            _ if b.iter().take(4000).any(|x| *x == 0) => return None,
            _ => String::from_utf8_lossy(b).into(),
        };
        Some(t.replace("\r\n", "\n"))
    }
    /// The same as `text`, with a missing file as an empty one.
    fn words(&self) -> Option<String> {
        if self.h.is_empty() { Some(String::new()) } else { self.text() }
    }
}
fn stat(f: &Path) -> Option<(u64, i64)> {
    fs::metadata(f).ok().filter(|m| m.is_file()).map(|m| (m.len(), vault::mtime(&m)))
}
fn look(f: &Path) -> File {
    let Some(stat) = stat(f) else { return File::default() };
    if stat.0 <= BIG && !tools::secret_file(f) {
        for i in 0..4 {
            if let Ok(b) = fs::read(f) {
                return of(b, stat);
            }
            std::thread::sleep(Duration::from_millis(15 * (i + 1)));
        }
    }
    File { h: format!("~{}-{}", stat.0, stat.1), b: None, stat }
}
fn of(b: Vec<u8>, stat: (u64, i64)) -> File {
    File { h: hex(ring::digest::digest(&ring::digest::SHA256, &b).as_ref()), b: Some(Arc::new(b)), stat }
}
fn keep(f: &File) {
    if let Some(b) = &f.b {
        let p = home().join(&f.h);
        if !p.exists() {
            let _ = atomic_write(&p, b);
        }
    }
}
/// Contents that were kept. Nothing for a file that did not exist, None when they are not known.
fn kept(h: &str) -> Option<File> {
    match h {
        "" => Some(File::default()),
        h if h.len() == 64 && h.bytes().all(|c| c.is_ascii_hexdigit()) => fs::read(home().join(h)).ok().map(|b| File { h: h.into(), b: Some(Arc::new(b)), stat: (0, -1) }),
        _ => None,
    }
}
fn low(f: &str) -> String {
    if cfg!(windows) { f.to_lowercase() } else { f.into() }
}
/// One spelling for each file, also for files and folders that do not exist yet.
fn real(f: &Path) -> PathBuf {
    let mut clean = PathBuf::new();
    for c in f.components() {
        match c {
            std::path::Component::ParentDir => { clean.pop(); }
            std::path::Component::CurDir => {}
            c => clean.push(c),
        }
    }
    let (mut at, mut rest) = (clean.clone(), vec![]);
    loop {
        if let Ok(p) = at.canonicalize() {
            let s = p.to_string_lossy().to_string();
            let s = s.strip_prefix(r"\\?\UNC\").map(|r| format!(r"\\{r}")).or_else(|| s.strip_prefix(r"\\?\").map(String::from)).unwrap_or(s);
            return rest.iter().rev().fold(PathBuf::from(s), |p, r: &std::ffi::OsString| p.join(r));
        }
        match (at.file_name().map(|n| n.to_os_string()), at.parent().map(Path::to_path_buf)) {
            (Some(n), Some(p)) => {
                rest.push(n);
                at = p;
            }
            _ => return clean,
        }
    }
}
fn name_of(f: &Path) -> String {
    f.to_string_lossy().replace('\\', "/")
}
fn key(f: &Path) -> String {
    low(&name_of(f))
}
/// The part of a path that names the project, as it is written on disk.
fn top_of(f: &str, root: &str) -> String {
    f.get(..root.len()).unwrap_or("").into()
}
fn under(k: &str, root: &str) -> bool {
    k.strip_prefix(root).is_some_and(|r| r.starts_with('/') || root.ends_with('/'))
}
/// Where a project starts: the top of its Git repository, or the folder itself.
pub fn root(cwd: &Path) -> String {
    static TOPS: Mutex<Option<HashMap<PathBuf, (Instant, String)>>> = Mutex::new(None);
    if let Some((t, r)) = TOPS.lock().unwrap().get_or_insert_with(HashMap::new).get(cwd) {
        if t.elapsed() < Duration::from_secs(120) {
            return r.clone();
        }
    }
    let r = key(&real(&git::top(cwd).unwrap_or_else(|| cwd.into())));
    TOPS.lock().unwrap().get_or_insert_with(HashMap::new).insert(cwd.into(), (Instant::now(), r.clone()));
    r
}

// ---------------------------------------------------------------- lines

/// Lines that say something, with how often they occur. Order and indentation don't count.
fn bag(t: &str) -> HashMap<&str, i64> {
    let mut m = HashMap::new();
    for l in t.lines().map(str::trim).filter(|l| l.chars().count() > 2 && l.chars().any(char::is_alphanumeric)) {
        *m.entry(l).or_insert(0) += 1;
    }
    m
}
/// What someone's changes come down to: lines they want there (above zero) and lines they took out (below).
fn net(steps: &[(String, String)]) -> HashMap<String, i64> {
    let mut m: HashMap<String, i64> = HashMap::new();
    for (a, b) in steps {
        for (l, n) in bag(b) {
            *m.entry(l.into()).or_insert(0) += n;
        }
        for (l, n) in bag(a) {
            *m.entry(l.into()).or_insert(0) -= n;
        }
    }
    m.retain(|_, n| *n != 0);
    m
}
/// The lines of `work` that going from `cur` to `new` undoes, and how many were there.
fn undone(work: &HashMap<String, i64>, cur: &str, new: &str) -> (Vec<String>, usize) {
    let (c, n) = (bag(cur), bag(new));
    let of = |m: &HashMap<&str, i64>, l: &str| m.get(l).copied().unwrap_or(0);
    let (mut out, mut had) = (vec![], 0);
    let mut done = HashSet::new();
    for l in cur.lines().map(str::trim).filter(|l| done.insert(*l)) {
        let want = work.get(l).copied().unwrap_or(0).min(of(&c, l));
        had += want.max(0) as usize;
        for _ in 0..(want - of(&n, l)).max(0) {
            out.push(l.to_string());
        }
    }
    if out.is_empty() {
        // They only took lines out, and now most of those are back.
        let gone: i64 = work.values().filter(|v| **v < 0).map(|v| -v).sum();
        let back: Vec<String> = work.iter().filter(|(_, v)| **v < 0).flat_map(|(l, v)| (0..(of(&n, l) - of(&c, l)).clamp(0, -v)).map(move |_| l.clone())).collect();
        if !back.is_empty() && back.len() as i64 * 10 >= gone * 6 {
            return (back, gone as usize);
        }
    }
    (out, had)
}
/// The differences line by line: ' ', '-' or '+' and the line.
fn steps<'a>(a: &'a str, b: &'a str) -> Vec<(char, &'a str)> {
    let (a, b): (Vec<&str>, Vec<&str>) = (a.lines().collect(), b.lines().collect());
    let pre = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let post = a[pre..].iter().rev().zip(b[pre..].iter().rev()).take_while(|(x, y)| x == y).count();
    let (x, y) = (&a[pre..a.len() - post], &b[pre..b.len() - post]);
    let mut o: Vec<(char, &str)> = a[..pre].iter().map(|l| (' ', *l)).collect();
    if x.len() * y.len() > 4_000_000 {
        o.extend(x.iter().map(|l| ('-', *l)).chain(y.iter().map(|l| ('+', *l))));
    } else {
        let w = y.len() + 1;
        let mut t = vec![0u16; (x.len() + 1) * w];
        for i in (0..x.len()).rev() {
            for j in (0..y.len()).rev() {
                t[i * w + j] = if x[i] == y[j] { t[(i + 1) * w + j + 1] + 1 } else { t[(i + 1) * w + j].max(t[i * w + j + 1]) };
            }
        }
        let (mut i, mut j) = (0, 0);
        while i < x.len() || j < y.len() {
            if i < x.len() && j < y.len() && x[i] == y[j] {
                o.push((' ', x[i]));
                (i, j) = (i + 1, j + 1);
            } else if i < x.len() && (j == y.len() || t[(i + 1) * w + j] >= t[i * w + j + 1]) {
                o.push(('-', x[i]));
                i += 1;
            } else {
                o.push(('+', y[j]));
                j += 1;
            }
        }
    }
    o.extend(a[a.len() - post..].iter().map(|l| (' ', *l)));
    o
}
/// The changed places with a few lines around them.
fn diff(a: &str, b: &str, around: usize, most: usize) -> String {
    let s = steps(a, b);
    let near: Vec<bool> = (0..s.len()).map(|i| s[i.saturating_sub(around)..(i + around + 1).min(s.len())].iter().any(|l| l.0 != ' ')).collect();
    let (mut o, mut line, mut gap, mut n) = (String::new(), 1, true, 0);
    for (i, (c, l)) in s.iter().enumerate() {
        if near[i] {
            if gap {
                o += &format!("@@ line {line} @@\n");
            }
            o += &format!("{c}{}\n", clip(l, 400));
            n += 1;
            if n >= most {
                return o + "(more follows)\n";
            }
        }
        gap = !near[i];
        line += usize::from(*c != '-');
    }
    o
}

// ---------------------------------------------------------------- what an agent is about to do

/// How a file is about to change, as far as that is known beforehand.
#[derive(Clone)]
pub enum How {
    /// All of it is replaced.
    Whole(String),
    /// Exact pieces are replaced: old, new, and whether every place counts.
    Swap(Vec<(String, String, bool)>),
    /// The same for programs that write without checking that the old text is still there.
    Over(String, String),
    /// Lines are taken out and put in, found by the lines around them.
    Patch(Vec<String>, Vec<String>),
    Unknown,
}
impl How {
    /// The file afterwards. For a patch only its lines are right, not their order.
    fn next(&self, cur: &str) -> Option<String> {
        match self {
            How::Whole(t) => Some(t.replace("\r\n", "\n")),
            How::Swap(l) => l.iter().try_fold(cur.to_string(), |t, (old, new, all)| {
                let (old, new) = (old.replace("\r\n", "\n"), new.replace("\r\n", "\n"));
                if old.is_empty() || !t.contains(&old) { None } else { Some(if *all { t.replace(&old, &new) } else { t.replacen(&old, &new, 1) }) }
            }),
            How::Over(old, new) => How::Swap(vec![(old.clone(), new.clone(), false)]).next(cur),
            How::Patch(del, add) => {
                let mut l: Vec<&str> = cur.lines().collect();
                for d in del {
                    let i = l.iter().position(|x| x.trim_end() == d.trim_end())?;
                    l.remove(i);
                }
                l.extend(add.iter().map(String::as_str));
                Some(l.join("\n"))
            }
            How::Unknown => None,
        }
    }
}
#[derive(Default)]
pub struct Touch {
    pub reads: Vec<PathBuf>,
    pub writes: Vec<(PathBuf, How)>,
    /// It runs something that may change any file.
    pub runs: bool,
    /// What it runs, as far as that can be read.
    pub line: String,
    /// It goes on after the call is over.
    pub stays: bool,
    pub cwd: PathBuf,
}
/// What a tool call does to files. Knows the tools of Claude Code and OpenCode, and the app's own.
pub fn touch(tool: &str, i: &Value, cwd: &Path) -> Touch {
    let any = |v: &Value, l: &[&str]| l.iter().map(|k| st(v, k)).find(|s| !s.is_empty()).unwrap_or("").to_string();
    let f = any(i, &["file_path", "notebook_path", "filePath", "path"]);
    let at = |p: &str| if Path::new(p).is_absolute() { PathBuf::from(p) } else { cwd.join(p) };
    let swap = |v: &Value| (any(v, &["old_string", "oldString", "old"]), any(v, &["new_string", "newString", "new"]), v["replace_all"] == true || v["replaceAll"] == true);
    let mut t = Touch { cwd: cwd.into(), ..Default::default() };
    match tool {
        "Read" | "read" | "read_file" if !f.is_empty() => t.reads.push(at(&f)),
        "Write" | "write" | "write_file" if !f.is_empty() => t.writes.push((at(&f), How::Whole(st(i, "content").into()))),
        "Edit" | "edit" | "edit_file" if !f.is_empty() => t.writes.push((at(&f), How::Swap(vec![swap(i)]))),
        "MultiEdit" if !f.is_empty() => t.writes.push((at(&f), How::Swap(i["edits"].as_array().into_iter().flatten().map(swap).collect()))),
        "NotebookEdit" if !f.is_empty() => t.writes.push((at(&f), How::Unknown)),
        "patch" | "apply_patch" => {
            for l in any(i, &["patchText", "patch", "input"]).lines() {
                let file = ["*** Add File: ", "*** Update File: ", "*** Delete File: ", "*** Move to: "].iter().find_map(|p| l.strip_prefix(p));
                if let Some(p) = file {
                    t.writes.push((at(p.trim()), if l.starts_with("*** D") { How::Unknown } else { How::Patch(vec![], vec![]) }));
                } else if let Some((_, How::Patch(del, add))) = t.writes.last_mut() {
                    match l.split_at_checked(1) {
                        Some(("-", r)) => del.push(r.into()),
                        Some(("+", r)) => add.push(r.into()),
                        _ => {}
                    }
                }
            }
        }
        "Bash" | "PowerShell" | "bash" | "shell" | "run_command" | "execute" => {
            (t.runs, t.line) = (true, st(i, "command").into());
            t.stays = i["run_in_background"] == true || i["background"] == true;
            if !st(i, "workdir").is_empty() {
                t.cwd = at(st(i, "workdir"));
            }
        }
        // Tools from elsewhere can do anything. The app's own ones work on the workspace, not on the project.
        x if x.starts_with("mcp__") && !x.contains("switchyard") => t.runs = true,
        _ => {}
    }
    t
}
/// Git commands that throw away changes nobody has committed, or put the folder on another branch. Returns
/// the files they name, and nothing for all of them.
fn wipes(line: &str, cwd: &Path) -> Option<Vec<PathBuf>> {
    for part in line.split(['\n', ';', '|', '&']) {
        let w: Vec<&str> = part.split_whitespace().map(|w| w.trim_matches(['"', '\'', '(', ')'])).collect();
        let Some(g) = w.iter().position(|w| matches!(*w, "git" | "git.exe")) else { continue };
        let mut a = &w[g + 1..];
        while let Some(f) = a.first().filter(|f| f.starts_with('-')) {
            a = &a[if matches!(*f, "-C" | "-c") { 2.min(a.len()) } else { 1 }..];
        }
        let Some((sub, a)) = a.split_first() else { continue };
        let flag = |l: &[&str]| a.iter().any(|x| l.contains(x));
        let names: Vec<&str> = a.iter().copied().filter(|x| !x.starts_with('-') && !x.starts_with("HEAD")).collect();
        let all = names.iter().any(|n| matches!(*n, "." | "*" | ":/" | "./"));
        match *sub {
            "reset" if flag(&["--hard", "--merge", "--keep"]) => return Some(vec![]),
            "stash" if a.first().is_none_or(|x| matches!(*x, "push" | "save" | "-u" | "-a" | "-k" | "-m" | "--include-untracked" | "--all" | "--keep-index")) => return Some(vec![]),
            "clean" if a.iter().any(|x| *x == "--force" || (x.starts_with('-') && !x.starts_with("--") && x.contains('f'))) && !flag(&["-n", "--dry-run"]) => return Some(vec![]),
            "switch" if !flag(&["-c", "-C", "--create"]) => return Some(vec![]),
            "checkout" | "restore" if all => return Some(vec![]),
            "checkout" if flag(&["-b", "-B"]) => {}
            "checkout" if !a.contains(&"--") && names.iter().any(|n| !cwd.join(n).exists()) => return Some(vec![]),
            "restore" if flag(&["--staged", "-S"]) && !flag(&["--worktree", "-W"]) => {}
            "checkout" | "restore" if !names.is_empty() => return Some(names.iter().map(|n| real(&cwd.join(n))).collect()),
            _ => {}
        }
    }
    None
}

// ---------------------------------------------------------------- who works where

pub struct Start<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub via: &'a str,
    pub cwd: &'a Path,
    /// The project that `cwd` is this agent's own copy of.
    pub copy: &'a str,
    pub task: &'a str,
    pub blind: bool,
    pub run: &'a str,
    pub open: &'a str,
}
/// An agent starts to work on something. Returns when, which names this turn.
pub fn begin(w: Start) -> i64 {
    if !on() {
        return 0;
    }
    let root = root(w.cwd);
    let copy = if w.copy.is_empty() { String::new() } else { self::root(Path::new(w.copy)) };
    let mut s = lock();
    s.sweep(&root, None);
    s.who.retain(|_, w| w.on || now() - w.end < 12 * HOUR);
    let (from, at) = (s.seq + 1, now());
    let me = s.who.entry(w.id.into()).or_default();
    if me.via != w.via || me.root != root {
        me.seen.clear();
        me.due.clear();
        (me.sure, me.reads) = (false, false);
    }
    let task = clip(&w.task.split_whitespace().collect::<Vec<_>>().join(" "), 240);
    (me.name, me.via, me.root, me.copy, me.run, me.open) = (w.name.into(), w.via.into(), root, copy, w.run.into(), w.open.into());
    (me.task, me.on, me.start, me.end, me.beat, me.from) = (task, true, at, 0, at, from);
    (me.blind, me.tree) = (w.blind && !me.sure, None);
    me.calls.clear();
    me.claims.clear();
    drop(s);
    tick();
    tell();
    at
}
pub fn finish(id: &str) {
    let mut s = lock();
    s.held.retain(|_, h| h.who != id);
    let pre = format!("{id}|");
    s.reads.retain(|k, _| !k.starts_with(&pre));
    if let Some(me) = s.who.get_mut(id).filter(|w| w.on) {
        (me.on, me.end) = (false, now());
        me.calls.clear();
        drop(s);
        tell();
    }
}
/// An agent is gone: a terminal that closed, or a program in it that ended.
pub fn left(gone: impl Fn(&str, &str) -> bool) {
    let mut s = lock();
    let ids: Vec<String> = s.who.iter().filter(|(id, w)| gone(id, &w.run)).map(|(id, _)| id.clone()).collect();
    if !ids.is_empty() {
        s.held.retain(|_, h| !ids.contains(&h.who));
        s.who.retain(|id, _| !ids.contains(id));
        drop(s);
        tell();
    }
}
/// A new conversation has read nothing yet.
pub fn anew(id: &str) {
    if let Some(me) = lock().who.get_mut(id) {
        me.seen.clear();
        me.due.clear();
        me.told = 0;
    }
}
/// This agent's program announces what it does, so nothing has to be guessed about it.
pub fn proven(id: &str) {
    if let Some(me) = lock().who.get_mut(id) {
        (me.sure, me.blind, me.beat) = (true, false, now());
    }
}
pub fn sure(id: &str) -> bool {
    lock().who.get(id).is_some_and(|w| w.sure)
}
/// Who is working in this terminal in this folder, if it is one.
pub fn in_terminal(run: &str, cwd: &Path) -> String {
    let root = root(cwd);
    let s = lock();
    let mut v = s.who.iter().filter(|(_, w)| w.run == run && w.root == root && w.busy());
    let one = v.next().map(|(i, _)| i.clone()).unwrap_or_default();
    if v.next().is_some() { String::new() } else { one }
}
/// Remembers the folder as it was when this turn started, unless the turn is already another one.
pub fn tree(id: &str, at: i64, t: String) {
    if let Some(me) = lock().who.get_mut(id).filter(|w| w.start == at) {
        me.tree = Some(t);
    }
}
/// What is needed to sort out a turn after it has ended.
pub struct Turn {
    root: String,
    /// The agents: id, name, and whether they may have changed files without saying so.
    who: Vec<(String, String, bool)>,
    from: u64,
    start: i64,
    pub tree: Option<String>,
}
pub fn turn(ids: &[String]) -> Option<Turn> {
    let s = lock();
    let v: Vec<(&String, &Who)> = ids.iter().filter_map(|i| Some((i, s.who.get(i)?))).collect();
    Some(Turn {
        root: v.first()?.1.root.clone(),
        from: v.iter().map(|w| w.1.from).min()?,
        start: v.iter().map(|w| w.1.start).min()?,
        tree: v[0].1.tree.clone(),
        who: v.iter().map(|(i, w)| (i.to_string(), w.name.clone(), w.blind || w.ran >= w.start)).collect(),
    })
}
/// Watches for changes that nobody announces, for as long as an agent is working.
fn tick() {
    static RUNS: AtomicBool = AtomicBool::new(false);
    if RUNS.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_millis(2500));
        let mut s = lock();
        let roots: HashSet<String> = s.who.values().filter(|w| w.busy()).map(|w| w.root.clone()).collect();
        if roots.is_empty() {
            RUNS.store(false, Ordering::SeqCst);
            return;
        }
        let found = roots.iter().filter(|r| s.sweep(r, None)).count();
        drop(s);
        if found > 0 {
            tell();
        }
    });
}
impl Who {
    fn busy(&self) -> bool {
        self.on && (self.run.is_empty() || now() - self.beat < if self.calls.is_empty() { QUIET } else { 2 * HOUR })
    }
    fn state(&self) -> String {
        if self.busy() { "working now".into() } else { format!("finished {}", ago(self.end)) }
    }
}
fn ago(t: i64) -> String {
    match (now() - t) / 60_000 {
        ..=0 => "just now".into(),
        m @ 1..=90 => format!("{m} min ago"),
        m => format!("{} hours ago", (m + 30) / 60),
    }
}
fn many(n: usize) -> String {
    if n == 1 { "1 line".into() } else { format!("{n} lines") }
}

impl State {
    /// Keeps the earlier versions within their room.
    fn trim(&mut self) {
        let mut size: HashMap<String, u64> = fs::read_dir(home()).into_iter().flatten().flatten().filter_map(|e| Some((e.file_name().to_string_lossy().to_string(), e.metadata().ok()?.len()))).filter(|f| f.0.len() == 64).collect();
        let mut all: u64 = size.values().sum();
        while all > ROOM {
            let Some(e) = self.log.pop_front() else { return };
            for h in [e.a, e.b] {
                if !self.log.iter().any(|x| x.a == h || x.b == h) {
                    if let Some(n) = size.remove(&h) {
                        all -= n;
                        let _ = fs::remove_file(home().join(&h));
                    }
                }
            }
        }
    }
    /// The last one who changed a file.
    fn last(&self, k: &str) -> Option<&Event> {
        self.log.iter().rev().find(|e| e.t == "change" && e.k == k)
    }
    /// The path as it reads best for someone in that project.
    fn short(&self, id: &str, f: &str) -> String {
        let root = self.who.get(id).map(|w| w.root.as_str()).unwrap_or("");
        match f.get(root.len()..) {
            Some(r) if !root.is_empty() && under(&low(f), root) => r.trim_start_matches('/').into(),
            _ => f.into(),
        }
    }
    fn push(&mut self, mut e: Event) -> u64 {
        self.seq += 1;
        (e.seq, e.ts, e.k) = (self.seq, now(), low(&e.f));
        if let Some(w) = self.who.get(&e.id) {
            (e.via, e.task) = (w.via.clone(), w.task.clone());
            if e.name.is_empty() {
                e.name = w.name.clone();
            }
        }
        if let Some(w) = self.who.get(&e.other) {
            e.whose = w.name.clone();
        }
        self.log.push_back(e);
        while self.log.len() > MOST {
            self.log.pop_front();
        }
        save_soon();
        self.seq
    }
    /// Records that a file went from one state to another. Nobody's name means that nobody announced it.
    fn change(&mut self, id: &str, eye: &str, name: &str, f: &Path, old: &File, unsure: bool, new: &File) {
        let (a, b) = (old.words(), new.words());
        let (mut add, mut del) = (0, 0);
        if let (Some(a), Some(b), false) = (&a, &b, unsure) {
            for (c, _) in steps(a, b) {
                add += usize::from(c == '+');
                del += usize::from(c == '-');
            }
        }
        keep(old);
        keep(new);
        let x = if new.h.is_empty() { "D" } else if old.h.is_empty() && !unsure { "A" } else { "M" };
        self.set(f, new);
        self.push(Event { t: "change".into(), id: id.into(), eye: eye.into(), name: name.into(), f: name_of(f), x: x.into(), add, del, a: if unsure { "?".into() } else { old.h.clone() }, b: new.h.clone(), ..Default::default() });
    }
    fn set(&mut self, f: &Path, c: &File) {
        self.known.insert(key(f), Known { h: c.h.clone(), f: f.into(), stat: c.stat });
    }
    /// What others wrote in a file, from their own changes: who, their name, and the lines. `live` means only
    /// those who are still working, with what they did in this turn.
    fn work(&self, k: &str, me: &str, live: bool) -> Vec<(String, String, HashMap<String, i64>)> {
        let mut by: Vec<(String, String, Vec<(String, String)>)> = vec![];
        for e in self.log.iter().filter(|e| e.t == "change" && e.k == k && !e.id.is_empty() && e.id != me && e.ts > now() - 24 * HOUR) {
            if live && !self.who.get(&e.id).is_some_and(|w| w.busy() && e.seq >= w.from) {
                continue;
            }
            let (Some(a), Some(b)) = (kept(&e.a).and_then(|f| f.words()), kept(&e.b).and_then(|f| f.words())) else { continue };
            match by.iter_mut().find(|x| x.0 == e.id) {
                Some(x) => x.2.push((a, b)),
                None => by.push((e.id.clone(), e.name.clone(), vec![(a, b)])),
            }
        }
        by.into_iter().map(|(i, n, s)| (i, n, net(&s))).collect()
    }
    /// Whether something in this project may change files without saying so at this moment.
    fn unsure(&self, root: &str) -> bool {
        self.who.values().any(|w| w.root == root && w.busy() && (w.blind || !w.calls.is_empty()))
    }
    /// Compares the files that matter here with what is known about them, and records what changed.
    /// `by` is the agent whose command just ended. Without it, it was something outside.
    fn sweep(&mut self, root: &str, by: Option<(&str, &str)>) -> bool {
        // While the app was closed anything can have happened, so the first look only takes note.
        let base = self.based.insert(root.into());
        if !base && by.is_none() && self.unsure(root) {
            return false;
        }
        let files: Vec<(String, PathBuf)> = self.known.iter().filter(|(k, v)| under(k, root) && !self.held.contains_key(*k) && stat(&v.f).unwrap_or((0, 0)) != v.stat).map(|(k, v)| (k.clone(), v.f.clone())).collect();
        let mut found = false;
        for (k, f) in files {
            let new = look(&f);
            let was = self.known[&k].h.clone();
            if was == new.h || base {
                self.set(&f, &new);
                continue;
            }
            found = true;
            let old = kept(&was);
            let (mut id, mut name) = by.map(|b| (b.0.to_string(), String::new())).unwrap_or((String::new(), OUTSIDE.into()));
            if let Some((me, eye)) = by {
                let also: Vec<String> = self.who.iter().filter(|(i, w)| *i != me && w.root == root && w.busy() && (w.blind || !w.calls.is_empty())).map(|(_, w)| w.name.clone()).collect();
                if also.is_empty() {
                    if let Some(w) = self.who.get_mut(me) {
                        w.seen.insert(format!("{eye}|{k}"), new.h.clone());
                    }
                } else {
                    let mine = self.who.get(me).map(|w| w.name.clone()).unwrap_or_default();
                    (id, name) = (String::new(), format!("{mine} or {}", also.join(" or ")));
                }
            }
            let had = old.clone().unwrap_or_default();
            self.change(&id, by.map(|b| b.1).unwrap_or(""), &name, &f, &had, old.is_none(), &new);
            if by.is_some() {
                self.harm(&id, &name, &f, &k, &had, &new);
            }
        }
        found
    }
    /// An agent may have taken out what another one wrote. Says so to everyone, and returns the same for
    /// whoever did it.
    fn harm(&mut self, id: &str, name: &str, f: &Path, k: &str, old: &File, new: &File) -> String {
        // Something that is no text any more has none of the old lines either.
        let Some((a, b)) = old.words().zip(new.words().or(new.b.as_ref().map(|_| String::new()))) else { return String::new() };
        let mut o = String::new();
        for (other, whose, work) in self.work(k, id, false) {
            let (gone, had) = undone(&work, &a, &b);
            // A few changed lines are ordinary work on the same file.
            if other == YOU || gone.is_empty() || gone.len() * 2 < had {
                continue;
            }
            let path = name_of(f);
            let who = if name.is_empty() { self.who.get(id).map(|w| w.name.clone()).unwrap_or_default() } else { name.into() };
            let late = self.log.iter().rev().find(|e| e.t == "change" && e.k == k && e.id == other).is_some_and(|e| now() - e.ts < 2 * HOUR);
            self.push(Event { t: "lost".into(), id: id.into(), name: who.clone(), f: path.clone(), a: old.h.clone(), b: new.h.clone(), other: other.clone(), whose: whose.clone(), del: gone.len(), why: format!("{} that “{whose}” wrote are gone", many(gone.len())), ..Default::default() });
            o += &format!("Your change to {} took out {} that “{whose}” wrote, such as: {}\nIf that was not the point of your task, put them back.\n", self.short(id, &path), many(gone.len()), sample(&gone));
            if late && self.alarms.insert(format!("{other}|{k}"), now()).is_none_or(|t| now() - t > 5 * 60_000) {
                let short = path.rsplit('/').next().unwrap_or("").to_string();
                let root = self.who.get(&other).or(self.who.get(id)).map(|w| w.root.clone()).unwrap_or_default();
                let target = format!(":project:{}", top_of(&path, &root).replace('/', std::path::MAIN_SEPARATOR_STR));
                std::thread::spawn(move || notify("error", &format!("Work in {short} was overwritten"), &format!("{who} took out what “{whose}” wrote. The earlier version is kept: open the project and choose Agents to put it back."), &target, false));
            }
        }
        o
    }
    fn refuse(&mut self, id: &str, f: &Path, other: &str, text: String, short: &str) -> Res<()> {
        self.push(Event { t: "stopped".into(), id: id.into(), f: name_of(f), other: other.into(), why: short.into(), ..Default::default() });
        tell();
        Err(text)
    }
}
fn sample(l: &[String]) -> String {
    l.iter().take(3).map(|l| format!("`{}`", clip(l, 100))).collect::<Vec<_>>().join(", ")
}

// ---------------------------------------------------------------- reading and writing

/// An agent is about to read a file. What it gets is at least as new as this.
fn reading(id: &str, eye: &str, call: &str, f: &Path) {
    let (f, mut s) = (real(f), lock());
    let c = look(&f);
    let k = key(&f);
    let Some(me) = s.who.get_mut(id) else { return };
    if c.h.is_empty() {
        me.seen.insert(format!("{eye}|{k}"), String::new());
        return;
    }
    s.known.entry(k.clone()).or_insert_with(|| Known { h: c.h.clone(), f: f.clone(), stat: c.stat });
    s.reads.insert(format!("{id}|{call}|{k}"), (format!("{eye}|{k}"), c.h));
}
/// The reading is done, or it failed.
fn has_read(id: &str, call: &str, ok: bool) {
    let mut s = lock();
    let pre = format!("{id}|{call}|");
    let keys: Vec<String> = s.reads.keys().filter(|k| k.starts_with(&pre)).cloned().collect();
    for k in keys {
        let Some((at, h)) = s.reads.remove(&k) else { continue };
        if let Some(me) = s.who.get_mut(id).filter(|_| ok) {
            me.due.remove(&at);
            me.seen.insert(at, h);
            me.reads = true;
        }
    }
}
impl Who {
    /// These versions count as read from now on.
    fn knows(&mut self, which: impl Fn(&str) -> bool) {
        let l: Vec<String> = self.due.keys().filter(|k| which(k)).cloned().collect();
        for k in l {
            if let Some(h) = self.due.remove(&k) {
                self.seen.insert(k, h);
            }
        }
    }
}
/// A command that names a file has shown it, as far as anyone can tell. Without this, an agent that reads
/// with commands would be refused for ever.
fn shown(id: &str, eye: &str, line: &str) {
    let (line, pre) = (low(line), format!("{eye}|"));
    if let Some(me) = lock().who.get_mut(id) {
        me.knows(|k| k.strip_prefix(&pre).and_then(|k| k.rsplit('/').next()).is_some_and(|n| line.contains(n)));
    }
}
/// The agent has been given the reasons for what was refused. One that never says what it reads can only be
/// trusted after that.
pub fn told(id: &str) {
    if let Some(me) = lock().who.get_mut(id).filter(|w| !w.reads) {
        me.knows(|_| true);
    }
}
/// Before a tool call: may it do what it is about to do? The answer is meant for the agent.
pub fn start(id: &str, eye: &str, call: &str, t: &Touch, wait: Duration) -> Res<()> {
    if !on() {
        return Ok(());
    }
    if let Some(me) = lock().who.get_mut(id) {
        // An agent in a terminal can go on by itself after it has stopped once.
        me.on |= !me.run.is_empty();
        me.beat = now();
    }
    t.reads.iter().for_each(|f| reading(id, eye, call, f));
    for (i, (f, how)) in t.writes.iter().enumerate() {
        if let Err(e) = before(id, eye, f, how, wait) {
            release(id, &t.writes[..i]);
            return Err(e);
        }
    }
    if t.runs {
        if let Some(files) = wipes(&t.line, &t.cwd) {
            spare(id, &files)?;
        }
        running(id, call);
    }
    Ok(())
}
/// The same for a call that can't be stopped from here any more.
pub fn follow(id: &str, eye: &str, call: &str, t: &Touch) {
    if on() {
        t.reads.iter().for_each(|f| reading(id, eye, call, f));
        if t.runs {
            running(id, call);
        }
    }
}
/// After a tool call: records what it did. Returns what the agent should know about that.
pub fn end(id: &str, eye: &str, call: &str, t: &Touch, ok: bool) -> String {
    if !on() {
        return String::new();
    }
    has_read(id, call, ok);
    let mut o: String = t.writes.iter().map(|(f, _)| after(id, eye, f, ok)).collect();
    if t.runs && !t.stays {
        if ok {
            shown(id, eye, &t.line);
        }
        o += &has_run(id, eye, call);
    }
    o
}
fn release(id: &str, files: &[(PathBuf, How)]) -> Vec<(String, Hold)> {
    let mut s = lock();
    let keys: Vec<String> = files.iter().map(|(f, _)| key(&real(f))).filter(|k| s.held.get(k).is_some_and(|h| h.who == id)).collect();
    keys.into_iter().filter_map(|k| { let h = s.held.remove(&k)?; Some((k, h)) }).collect()
}
/// A call that waits for the user's permission. Meanwhile its files are free for others.
pub struct Parked {
    id: String,
    pub call: String,
    runs: bool,
    held: Vec<(String, Hold)>,
}
pub fn park(id: &str, call: &str, t: &Touch) -> Parked {
    if let Some(me) = lock().who.get_mut(id) {
        me.calls.remove(call);
    }
    Parked { id: id.into(), call: call.into(), runs: t.runs, held: release(id, &t.writes) }
}
/// The user said yes. Refuses when someone changed one of the files in the meantime.
pub fn resume(p: Parked, wait: Duration) -> Res<()> {
    let (end, id) = (Instant::now() + wait, p.id.clone());
    let keys: Vec<String> = p.held.iter().map(|h| h.0.clone()).collect();
    take_back(p, end).inspect_err(|_| lock().held.retain(|k, h| h.who != id || !keys.contains(k)))
}
fn take_back(p: Parked, end: Instant) -> Res<()> {
    for (k, mut h) in p.held {
        loop {
            let mut s = lock();
            if s.held.contains_key(&k) && Instant::now() < end {
                drop(s);
                std::thread::sleep(Duration::from_millis(80));
                continue;
            }
            let f = s.known.get(&k).map(|x| x.f.clone()).unwrap_or(PathBuf::from(&k));
            if s.held.contains_key(&k) || look(&f).h != h.old.h {
                let by = s.last(&k).filter(|e| e.id != p.id).map(|e| (e.id.clone(), e.name.clone())).unwrap_or((String::new(), low_first(OUTSIDE)));
                let path = s.short(&p.id, &name_of(&f));
                return s.refuse(&p.id, &f, &by.0, format!("{path} was changed by {} while the user was asked about this, so nothing was written. Read it again, keep what they wrote, and then make your change.", by.1), &format!("{} changed it while you were asked", by.1));
            }
            h.at = now();
            s.held.insert(k.clone(), h);
            break;
        }
    }
    if p.runs {
        running(&p.id, &p.call);
    }
    Ok(())
}
/// Refuses a Git command that would throw away what others are working on right now.
fn spare(id: &str, files: &[PathBuf]) -> Res<()> {
    let mut s = lock();
    let Some(root) = s.who.get(id).map(|w| w.root.clone()) else { return Ok(()) };
    let keys: Vec<String> = files.iter().map(|f| key(f)).collect();
    let mut hit: Vec<(String, String, String)> = vec![];
    for e in s.log.iter().filter(|e| e.t == "change" && e.id != id && under(&e.k, &root) && s.who.get(&e.id).is_some_and(|w| w.busy() && e.seq >= w.from)) {
        if (keys.is_empty() || keys.iter().any(|k| e.k == *k || under(&e.k, k))) && !hit.iter().any(|h| h.2 == e.f) {
            hit.push((e.id.clone(), e.name.clone(), e.f.clone()));
        }
    }
    let Some((other, name, f)) = hit.first().cloned() else { return Ok(()) };
    let list: Vec<String> = hit.iter().take(8).map(|h| s.short(id, &h.2)).collect();
    let text = format!("This command would throw away or move files that “{name}”, who is still working, has changed: {}. It was not run. Work on your own files one by one instead, and leave the folder's branch as it is until “{name}” has finished.", list.join(", "));
    s.refuse(id, Path::new(&f), &other, text, &format!("A Git command would have thrown away what “{name}” changed"))
}
/// May this agent change this file now?
fn before(id: &str, eye: &str, f: &Path, how: &How, wait: Duration) -> Res<()> {
    let f = real(f);
    let k = key(&f);
    let end = Instant::now() + wait;
    loop {
        let mut s = lock();
        let Some(me) = s.who.get(id) else { return Ok(()) };
        let (seen, blind, root) = (me.seen.get(&format!("{eye}|{k}")).cloned(), me.blind, me.root.clone());
        let path = s.short(id, &name_of(&f));
        if let Some(h) = s.held.get(&k).filter(|h| (h.who != id || h.eye != eye) && now() - h.at < 5 * 60_000) {
            let (other, name) = (h.who.clone(), s.who.get(&h.who).map(|w| w.name.clone()).unwrap_or_default());
            if Instant::now() < end {
                drop(s);
                std::thread::sleep(Duration::from_millis(80));
                continue;
            }
            return s.refuse(id, &f, &other, format!("“{name}” is changing {path} at this moment, so nothing was written. Do something else first. Then read the file again and make your change."), &format!("“{name}” was changing it at that moment"));
        }
        let cur = look(&f);
        // Someone was here who does not say so, such as the user in an editor.
        if s.known.get(&k).is_some_and(|x| x.h != cur.h) && !blind && !s.unsure(&root) {
            let was = s.known[&k].h.clone();
            let old = kept(&was);
            s.change("", "", OUTSIDE, &f, &old.clone().unwrap_or_default(), old.is_none(), &cur);
        }
        let text = cur.words();
        let next = text.as_deref().and_then(|t| how.next(t));
        let last = s.last(&k).filter(|e| e.b == cur.h).map(|e| e.id == id && e.eye == eye);
        let stale = match &seen {
            Some(h) => *h != cur.h,
            // A file that is gone, and that this agent never knew, leaves nothing to overwrite.
            None => last == Some(false) && !cur.h.is_empty(),
        } || (matches!(how, How::Over(..)) && next.is_none() && !cur.h.is_empty());
        // A piece that is still there word for word replaces nothing else, whatever else has changed. Some
        // programs give the whole file as the old text, which says nothing about what the agent has read.
        let whole = match how {
            How::Whole(_) => true,
            How::Over(old, _) => text.as_ref().is_some_and(|t| t.trim_end() == old.replace("\r\n", "\n").trim_end()),
            _ => false,
        };
        let part = stale && next.is_some() && !whole;
        // The new contents can also be exactly what is there.
        if stale && !part && (next.is_none() || next != text) {
            // Who it was is only certain when the last change on record led to what is there now.
            let by = last.and_then(|_| s.log.iter().rev().find(|e| e.t == "change" && e.k == k && (e.id != id || e.eye != eye)).cloned());
            let own = by.as_ref().is_some_and(|e| e.id == id);
            let name = match &by {
                Some(e) if !e.id.is_empty() && e.id != YOU => format!("“{}”", e.name),
                Some(e) => low_first(&e.name),
                None => low_first(OUTSIDE),
            };
            let who = if own { "one of your helpers".into() } else { name.clone() };
            let task = by.as_ref().filter(|e| !e.task.is_empty() && !own).map(|e| format!(" Their task: {}", e.task)).unwrap_or_default();
            let gone = cur.h.is_empty();
            if let Some(me) = s.who.get_mut(id) {
                // Writing a file once more after hearing that it was deleted is a decision, not an accident.
                (if gone { &mut me.seen } else { &mut me.due }).insert(format!("{eye}|{k}"), cur.h.clone());
            }
            let (what, ask) = if gone {
                (format!("{path} was deleted by {who}.{task}"), "Check whether your task still needs this file. If it does, write it again.")
            } else if seen.is_some() {
                (format!("{path} was changed by {who} after you read it.{task}"), "Read it again, keep what they wrote, and then make your change.")
            } else {
                (format!("{path} was changed by {who}, and you have not read that version.{task}"), "Read it, keep what they wrote, and then make your change.")
            };
            let other = by.map(|e| e.id).unwrap_or_default();
            return s.refuse(id, &f, &other, format!("{what} Nothing was written. {ask}"), &format!("It had not read what {name} {}", if gone { "did: the file was gone" } else { "changed" }));
        }
        if let (Some(a), Some(b)) = (&text, &next) {
            for (other, name, work) in s.work(&k, id, true) {
                let (gone, _) = undone(&work, a, b);
                if !gone.is_empty() {
                    let t = format!("This would undo {} that “{name}”, who is still working, wrote in {path}, such as: {}\nNothing was written. Keep those lines. If your task needs them to change, do the rest first and leave this until “{name}” has finished.", many(gone.len()), sample(&gone));
                    return s.refuse(id, &f, &other, t, &format!("It would have undone {} that “{name}” wrote", many(gone.len())));
                }
            }
        }
        s.held.insert(k, Hold { who: id.into(), eye: eye.into(), old: cur, part, at: now() });
        return Ok(());
    }
}
fn low_first(s: &str) -> String {
    s.chars().take(1).flat_map(char::to_lowercase).chain(s.chars().skip(1)).collect()
}
/// The change was made, or it was not. Returns what the agent should know about it.
pub fn after(id: &str, eye: &str, f: &Path, ok: bool) -> String {
    let f = real(f);
    let (k, mut s) = (key(&f), lock());
    if !s.who.contains_key(id) {
        return String::new();
    }
    let hold = if s.held.get(&k).is_some_and(|h| h.who == id) { s.held.remove(&k) } else { None };
    let new = look(&f);
    let part = hold.as_ref().is_some_and(|h| h.part);
    let (old, unsure) = match hold {
        Some(h) => (h.old, false),
        None => match s.known.get(&k).map(|x| x.h.clone()) {
            Some(h) if h == new.h => (new.clone(), false),
            Some(h) => { let o = kept(&h); (o.clone().unwrap_or_default(), o.is_none()) }
            None => (File::default(), true),
        },
    };
    let mut o = String::new();
    if unsure || old.h != new.h {
        s.change(id, eye, "", &f, &old, unsure, &new);
        o = s.harm(id, "", &f, &k, &old, &new);
        if part && !new.h.is_empty() {
            o += &format!("Someone else also changed {} since you read it. Your change was added to theirs.\n", s.short(id, &name_of(&f)));
        }
    }
    let wrote = unsure || old.h != new.h;
    let seen = if part { "old".into() } else { new.h };
    if let Some(me) = s.who.get_mut(id) {
        me.beat = now();
        if ok || wrote {
            me.seen.insert(format!("{eye}|{k}"), seen);
        }
        if ok && !wrote {
            me.claims.insert(k);
        }
    }
    drop(s);
    if wrote {
        tell();
    }
    o
}
/// A command starts. Whatever changes until it ends is put down to it.
fn running(id: &str, call: &str) {
    let mut s = lock();
    let Some(root) = s.who.get(id).map(|w| w.root.clone()) else { return };
    s.sweep(&root, None);
    if let Some(me) = s.who.get_mut(id) {
        me.calls.insert(call.into());
        (me.ran, me.beat) = (now(), now());
    }
}
fn has_run(id: &str, eye: &str, call: &str) -> String {
    let mut s = lock();
    let Some(me) = s.who.get_mut(id) else { return String::new() };
    if !me.calls.remove(call) {
        return String::new();
    }
    (me.ran, me.beat) = (now(), now());
    let (root, from) = (me.root.clone(), s.seq);
    let found = s.sweep(&root, Some((id, eye)));
    let lost: String = s.log.iter().filter(|e| e.seq > from && e.t == "lost" && e.id == id).map(|e| format!("Your command changed {}: {}. If that was not the point of your task, put them back.\n", s.short(id, &e.f), e.why)).collect();
    drop(s);
    if found {
        tell();
    }
    lost
}
/// The user changed files in the app itself.
pub fn by_user(files: &[PathBuf], act: impl FnOnce() -> Res) -> Res {
    by(YOU, "The user", files, act)
}
/// Runs something that changes files for an agent or the user, and records what came of it.
pub fn by(id: &str, name: &str, files: &[PathBuf], act: impl FnOnce() -> Res) -> Res {
    let old: Vec<(PathBuf, File)> = files.iter().map(|f| { let f = real(f); let c = look(&f); (f, c) }).collect();
    let r = act()?;
    if on() {
        let mut s = lock();
        for (f, c) in old {
            let new = look(&f);
            if new.h == c.h {
                continue;
            }
            // Saving again and again while typing is one change.
            let k = key(&f);
            let again = id == YOU && s.log.back().is_some_and(|e| e.id == YOU && e.k == k && e.b == c.h && now() - e.ts < 2 * 60_000);
            let first = if again { s.log.pop_back().and_then(|e| kept(&e.a)).unwrap_or(c) } else { c };
            s.change(id, "", name, &f, &first, false, &new);
        }
        drop(s);
        tell();
    }
    Ok(r)
}

/// Before a turn: what changed since the last look at this project without anyone saying so.
pub fn meanwhile(cwd: &Path, tree: &str) {
    if !on() {
        return;
    }
    let root = root(cwd);
    let was = {
        let mut s = lock();
        if s.unsure(&root) {
            return;
        }
        s.trees.insert(root, tree.into())
    };
    let Some(was) = was.filter(|w| w != tree) else { return };
    let top = real(&git::top(cwd).unwrap_or_else(|| cwd.into()));
    for f in git::changes(cwd, &was, tree).unwrap_or_default().iter().take(60) {
        let path = top.join(st(f, "p"));
        let (k, new) = (key(&path), look(&path));
        if lock().last(&k).is_some_and(|e| e.b == new.h) {
            continue;
        }
        let old = side(cwd, &was, st(f, "p"), &path);
        lock().change("", "", OUTSIDE, &path, &old, false, &new);
    }
}
/// A file as it was in a snapshot.
fn side(cwd: &Path, tree: &str, p: &str, path: &Path) -> File {
    match git::blob(cwd, tree, p) {
        Some(b) if b.len() as u64 > BIG || tools::secret_file(path) => File { h: format!("~{}", b.len()), b: None, stat: (0, -1) },
        Some(b) => of(b, (0, -1)),
        None => File::default(),
    }
}
/// After a turn: which of the files that changed meanwhile are its work. Files that only others changed
/// are left out. Files that others changed too say so in `with`.
pub fn settle(t: &Turn, cwd: &Path, files: Vec<Value>, a: &str) -> Vec<Value> {
    if !on() || files.is_empty() {
        return files;
    }
    let top = real(&git::top(cwd).unwrap_or_else(|| cwd.into()));
    let own = |i: &str| t.who.iter().any(|w| w.0 == i);
    let able: Vec<&(String, String, bool)> = t.who.iter().filter(|w| w.2).collect();
    let mut out = vec![];
    for mut f in files {
        let path = top.join(st(&f, "p"));
        let k = key(&path);
        let (old, new) = (side(cwd, a, st(&f, "p"), &path), look(&path));
        let mut s = lock();
        // The first state of a file that nobody had looked at before.
        if let Some(e) = s.log.iter_mut().find(|e| e.seq >= t.from && e.t == "change" && e.k == k && e.a == "?" && own(&e.id)) {
            keep(&old);
            e.a = old.h.clone();
            if let (Some(a), Some(b)) = (old.words(), kept(&e.b).and_then(|f| f.words())) {
                let l = steps(&a, &b);
                (e.add, e.del) = (l.iter().filter(|x| x.0 == '+').count(), l.iter().filter(|x| x.0 == '-').count());
            }
            if old.h.is_empty() {
                e.x = "A".into();
            }
        }
        let ev: Vec<(String, String, String, String)> = s.log.iter().filter(|e| e.seq >= t.from && e.t == "change" && e.k == k).map(|e| (e.id.clone(), e.name.clone(), e.a.clone(), e.b.clone())).collect();
        // Whether the changes on record lead from the state before the turn to the one now.
        let same = |h: &str, f: &File| h == f.h || kept(h).and_then(|f| f.words()).is_some_and(|w| f.words() == Some(w));
        let led = ev.last().is_some_and(|e| same(&e.3, &new));
        let whole = led && same(&ev[0].2, &old) && ev.windows(2).all(|w| w[0].3 == w[1].2);
        let mut with: HashSet<String> = ev.iter().filter(|e| !own(&e.0)).map(|e| e.1.clone()).collect();
        let mine = ev.iter().any(|e| own(&e.0));
        if whole && !mine {
            continue;
        }
        if !whole {
            // Something is missing. It was one of those who could have done it without saying so.
            let others: Vec<(String, String, bool)> = s.who.iter().filter(|(i, w)| !own(i) && w.root == t.root && (w.on || w.end >= t.start) && (w.blind || w.ran >= t.start)).map(|(i, w)| (i.clone(), w.name.clone(), true)).collect();
            let mut may: Vec<&(String, String, bool)> = able.iter().copied().chain(&others).collect();
            let said: Vec<&(String, String, bool)> = may.iter().copied().filter(|x| s.who.get(&x.0).is_some_and(|w| w.claims.contains(&k))).collect();
            if !said.is_empty() {
                may = said;
            }
            let (id, names) = match &may[..] {
                [x] => (x.0.clone(), vec![]),
                [] => (String::new(), vec![OUTSIDE.to_string()]),
                l => (String::new(), l.iter().map(|w| w.1.clone()).collect()),
            };
            if !led {
                let from = ev.last().and_then(|e| kept(&e.3)).unwrap_or(old);
                s.change(&id, "", &names.join(" or "), &path, &from, false, &new);
                if let Some(me) = s.who.get_mut(&id) {
                    me.seen.insert(format!("|{k}"), new.h);
                }
            }
            if !mine && !may.iter().any(|x| own(&x.0)) {
                continue;
            }
            with.extend(may.iter().filter(|x| !own(&x.0)).map(|x| x.1.clone()));
            if may.is_empty() {
                with.insert(OUTSIDE.into());
            }
        }
        if !with.is_empty() {
            let mut w: Vec<String> = with.into_iter().collect();
            w.sort();
            f["with"] = json!(w);
        }
        out.push(f);
    }
    save_soon();
    tell();
    out
}

// ---------------------------------------------------------------- what agents hear about each other

/// Chats without a project share the notes folder. They are only close when they change the same files.
fn loose(root: &str) -> bool {
    root == key(&real(&vault::root()))
}
impl Who {
    /// Whether it, or one of its helpers, has this file in mind.
    fn read(&self, k: &str) -> bool {
        self.seen.keys().any(|s| s.split_once('|').is_some_and(|s| s.1 == k))
    }
}
impl State {
    /// Agents whose work matters in this project.
    fn near(&self, id: &str) -> Vec<(String, Who)> {
        self.who.get(id).map(|me| self.around(id, &me.root, &me.copy)).unwrap_or_default()
    }
    fn around(&self, id: &str, root: &str, copy: &str) -> Vec<(String, Who)> {
        if loose(root) {
            return vec![];
        }
        let mut v: Vec<(String, Who)> = self.who.iter().filter(|(i, w)| i.as_str() != id && w.busy() && (w.root == root || w.copy == root || (!copy.is_empty() && (w.root == copy || w.copy == copy)))).map(|(i, w)| (i.clone(), w.clone())).collect();
        v.sort_by_key(|x| x.1.start);
        v
    }
    /// What others changed since this agent last heard about it.
    fn fresh(&self, id: &str) -> Vec<Event> {
        let Some(me) = self.who.get(id) else { return vec![] };
        let free = !loose(&me.root);
        let v: Vec<Event> = self.log.iter().filter(|e| e.seq > me.told && e.ts > now() - 12 * HOUR && under(&e.k, &me.root) && ((e.t == "change" && e.id != id) || (e.t == "lost" && (e.id == id || e.other == id))) && (free || me.read(&e.k))).cloned().collect();
        // Someone who works alone hears nothing: what the user does between two messages is the user's business.
        if v.iter().any(|e| !e.id.is_empty() && e.id != YOU) || !self.near(id).is_empty() { v } else { vec![] }
    }
    fn informed(&mut self, id: &str) {
        let n = self.seq;
        if let Some(me) = self.who.get_mut(id) {
            (me.told, me.told_at) = (n, now());
        }
    }
    /// The changes of some events, one line for each person and file, with small differences written out.
    fn list(&self, id: &str, l: &[Event], mut room: usize) -> String {
        let mut o = String::new();
        let mut names: Vec<&str> = vec![];
        for e in l.iter().filter(|e| e.t == "change") {
            if !names.contains(&e.name.as_str()) {
                names.push(&e.name);
            }
        }
        let me = self.who.get(id);
        for n in names {
            let mut files: Vec<(&str, Vec<&Event>)> = vec![];
            for e in l.iter().filter(|e| e.t == "change" && e.name == n) {
                match files.iter_mut().find(|f| f.0 == e.k) {
                    Some(f) => f.1.push(e),
                    None => files.push((&e.k, vec![e])),
                }
            }
            o += &match l.iter().rev().find(|e| e.t == "change" && e.name == n) {
                Some(e) if e.id.is_empty() || e.id == YOU => format!("- {n} changed:\n"),
                Some(e) if !e.task.is_empty() && !self.who.get(&e.id).is_some_and(|w| w.busy()) => format!("- “{n}” changed, for: {}\n", clip(&e.task, 140)),
                _ => format!("- “{n}” changed:\n"),
            };
            for (k, ev) in files.iter().take(30) {
                let (first, last) = (ev[0], ev[ev.len() - 1]);
                let what = match last.x.as_str() { "D" => "deleted".into(), _ if first.x == "A" => "new".to_string(), _ if ev.iter().all(|e| e.add + e.del == 0) => "changed".into(), _ => format!("+{} −{}", ev.iter().map(|e| e.add).sum::<usize>(), ev.iter().map(|e| e.del).sum::<usize>()) };
                o += &format!("  {} ({what})\n", self.short(id, &last.f));
                // Only for files this agent has in mind already. It reads the others when it needs them.
                let mine = me.is_some_and(|m| m.read(k));
                if let (true, true, Some(a), Some(b)) = (mine, last.x != "D", kept(&first.a).and_then(|f| f.words()), kept(&last.b).and_then(|f| f.words())) {
                    let d = diff(&a, &b, 1, 40);
                    if !d.is_empty() && d.len() < room {
                        room -= d.len();
                        o += &format!("```diff\n{d}```\n");
                    }
                }
            }
            if files.len() > 30 {
                o += &format!("  and {} more files\n", files.len() - 30);
            }
        }
        for e in l.iter().filter(|e| e.t == "lost" && e.id == id) {
            o += &format!("- You changed {}, and {} that “{}” wrote are gone. If that was not the point of your task, put them back.\n", self.short(id, &e.f), many(e.del), e.whose);
        }
        for e in l.iter().filter(|e| e.t == "lost" && e.other == id) {
            o += &format!("- {} changed {}, and {} of yours are gone. If they are still needed, put them back without undoing the rest.\n", if e.name.is_empty() { "Someone" } else { &e.name }, self.short(id, &e.f), many(e.del));
        }
        o
    }
}
/// For the start of a turn. Empty when nobody else is or was here, so it costs nothing then.
pub fn news(id: &str) -> String {
    if !on() {
        return String::new();
    }
    let mut s = lock();
    let (near, fresh) = (s.near(id), s.fresh(id));
    s.informed(id);
    if near.is_empty() && fresh.is_empty() {
        return String::new();
    }
    let root = s.who[id].root.clone();
    let mut o = String::from("<others_in_this_project>\nOther agents work on this project too. This is from Switchyard, not from the user. Their changes are already in the files. Read a file again before you change it, keep what they wrote, and leave the part they are busy with to them. A change that would undo theirs is refused with the reason.\n");
    for (_, w) in near.iter().take(12) {
        let place = if w.root == root { "" } else { ", in a separate copy, so its changes come later" };
        o += &format!("- “{}” ({}) is working now{place}{}\n", w.name, w.via, if w.task.is_empty() { String::new() } else { format!(". Task: {}", w.task) });
    }
    o += &s.list(id, &fresh, 6000);
    o + "</others_in_this_project>\n\n"
}
/// For the middle of a turn: only what is new since the last time.
pub fn more(id: &str) -> String {
    if !on() {
        return String::new();
    }
    let mut s = lock();
    let Some(at) = s.who.get(id).map(|w| w.told_at) else { return String::new() };
    let (mut near, fresh) = (s.near(id), s.fresh(id));
    near.retain(|(_, w)| w.start > at);
    s.informed(id);
    if near.is_empty() && fresh.is_empty() {
        return String::new();
    }
    let mut o = String::from("[Switchyard: news from others who work on this project]\n");
    for (_, w) in near {
        o += &format!("- “{}” ({}) has started{}\n", w.name, w.via, if w.task.is_empty() { String::new() } else { format!(". Task: {}", w.task) });
    }
    o + &s.list(id, &fresh, 4000)
}
/// Whether there is anybody to ask about.
pub fn others(id: &str) -> bool {
    if !on() {
        return false;
    }
    let s = lock();
    let Some(root) = s.who.get(id).map(|w| w.root.clone()) else { return false };
    !s.near(id).is_empty() || (!loose(&root) && s.log.iter().any(|e| e.t == "change" && !e.id.is_empty() && e.id != id && e.id != YOU && e.ts > now() - 12 * HOUR && under(&e.k, &root)))
}
/// The answer to an agent that asks who does what, or what happened to one file.
pub fn report(id: &str, cwd: &Path, file: &str) -> Res<String> {
    if !on() {
        return Err("The user has turned this off".into());
    }
    let root = root(cwd);
    let mut s = lock();
    s.sweep(&root, None);
    if !file.trim().is_empty() {
        let f = real(&if Path::new(file).is_absolute() { PathBuf::from(file) } else { cwd.join(file.trim()) });
        let k = key(&f);
        if !under(&k, &root) {
            return Err("That file is outside this project".into());
        }
        let l: Vec<String> = s.log.iter().rev().filter(|e| e.k == k && e.t == "change").take(12).map(|e| {
            let d = match (kept(&e.a).and_then(|f| f.words()), kept(&e.b).and_then(|f| f.words())) { (Some(a), Some(b)) => diff(&a, &b, 2, 160), _ => "(the contents were not kept)\n".into() };
            format!("{}, {}{}\n{d}", if e.id == id { "You".into() } else { format!("“{}”", e.name) }, ago(e.ts), if e.task.is_empty() || e.id == id { String::new() } else { format!(", for: {}", e.task) })
        }).collect();
        return Ok(if l.is_empty() { "Nobody has changed this file lately.".into() } else { clip(&format!("Newest first.\n\n{}", l.join("\n")), 20_000) });
    }
    let mut o = String::new();
    for (i, w) in s.who.iter().filter(|(_, w)| w.root == root || w.copy == root) {
        o += &format!("- {}“{}” ({}, {}){}{}\n", if i == id { "You are " } else { "" }, w.name, w.via, w.state(), if w.root == root { "" } else { ", in a separate copy" }, if w.task.is_empty() { String::new() } else { format!(". Task: {}", w.task) });
    }
    let l: Vec<Event> = s.log.iter().filter(|e| e.t == "change" && e.id != id && under(&e.k, &root) && e.ts > now() - 24 * HOUR).cloned().collect();
    o += &s.list(id, &l, 0);
    Ok(if o.is_empty() { "Nobody else works on this project.".into() } else { o })
}

// ---------------------------------------------------------------- for the window

pub fn view(cwd: &Path) -> Res {
    let root = root(cwd);
    let mut s = lock();
    s.sweep(&root, None);
    let mut who: Vec<Value> = s.who.iter().filter(|(_, w)| w.root == root || w.copy == root).map(|(i, w)| json!({ "id": i, "name": w.name, "via": w.via, "task": w.task, "on": w.busy(), "at": if w.on { w.start } else { w.end }, "open": w.open, "term": i.starts_with("term:"), "copy": w.root != root })).collect();
    who.sort_by_key(|w| (w["on"] != true, std::cmp::Reverse(w["at"].as_i64())));
    let log: Vec<Value> = s.log.iter().rev().filter(|e| under(&e.k, &root)).take(200).map(|e| {
        let mut v = json!(e);
        v["p"] = json!(e.f.get(root.len()..).unwrap_or("").trim_start_matches('/'));
        for (k, h) in [("hasA", &e.a), ("hasB", &e.b)] {
            v[k] = json!(h.len() == 64 && home().join(h).exists());
        }
        v
    }).collect();
    Ok(json!({ "on": on(), "who": who, "log": log }))
}
/// Who else works on a chat's project at this moment. `copy` is the project when the chat has its own copy.
pub fn here(id: &str, cwd: &Path, copy: &str) -> Value {
    if !on() {
        return json!({ "cwd": cwd, "who": [] });
    }
    let (r, c) = (root(cwd), if copy.is_empty() { String::new() } else { root(Path::new(copy)) });
    let l: Vec<Value> = lock().around(id, &r, &c).into_iter().map(|(i, w)| json!({ "id": i, "name": w.name, "via": w.via, "task": w.task })).collect();
    json!({ "cwd": if copy.is_empty() { cwd.to_string_lossy().to_string() } else { copy.into() }, "who": l })
}
fn entry(cwd: &Path, seq: u64) -> Res<Event> {
    let root = root(cwd);
    lock().log.iter().find(|e| e.seq == seq && under(&e.k, &root)).cloned().ok_or_else(|| "That change is no longer on record".into())
}
pub fn change(cwd: &Path, seq: u64) -> Res<String> {
    let e = entry(cwd, seq)?;
    match (kept(&e.a).and_then(|f| f.words()), kept(&e.b).and_then(|f| f.words())) {
        (Some(a), Some(b)) => Ok(diff(&a, &b, 3, 3000)),
        _ => Err("The contents of this file were not kept, because it is large or may hold secrets".into()),
    }
}
/// Puts back the version from before or after a change. What is there now is kept too.
pub fn restore(cwd: &Path, seq: u64, before: bool) -> Res {
    let e = entry(cwd, seq)?;
    let h = if before { &e.a } else { &e.b };
    let b = kept(h).and_then(|f| f.b).ok_or("That version was not kept")?;
    let f = PathBuf::from(&e.f);
    if lock().held.get(&e.k).is_some_and(|h| now() - h.at < 60_000) {
        return Err("An agent is changing this file right now. Try again in a moment.".into());
    }
    by_user(&[f.clone()], || atomic_write(&f, &b).map(|_| Value::Null))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn work(a: &str, b: &str) -> HashMap<String, i64> {
        net(&[(a.into(), b.into())])
    }
    #[test]
    fn lines_of_others_are_noticed() {
        let (a, b) = ("one\ntwo\nthree\n", "one\ntwo\nadded by b\nthree\n");
        // Writing the old text again takes the new line out. Adding another line does not.
        assert_eq!(undone(&work(a, b), b, "one\ntwo\nthree\nfour\n").0, ["added by b"]);
        assert!(undone(&work(a, b), b, "zero\none\ntwo\nadded by b\nthree\n").0.is_empty());
        // Other indentation is not a loss.
        assert!(undone(&work(a, b), b, "  one\n  two\n  added by b\n  three\n").0.is_empty());
        // Lines that were taken out and come back.
        assert_eq!(undone(&work("keep it\nold line\n", "keep it\n"), "keep it\n", "keep it\nold line\n").0, ["old line"]);
        assert!(undone(&work("keep it\nold line\n", "keep it\n"), "keep it\n", "keep it\nnew line\n").0.is_empty());
        // What someone added and took out again is nobody's work.
        let w = net(&[(a.into(), b.into()), (b.into(), a.into())]);
        assert!(w.is_empty());
    }
    #[test]
    fn texts_from_powershell_are_read() {
        let of = |b: &[u8]| File { h: "x".into(), b: Some(Arc::new(b.to_vec())), stat: (0, 0) }.text();
        assert_eq!(of(b"\xff\xfea\0\r\0\n\0\xd0\x05").unwrap(), "a\n\u{5d0}");
        assert_eq!(of(b"\xfe\xff\0a").unwrap(), "a");
        assert_eq!(of(b"a\r\nb").unwrap(), "a\nb");
        assert!(of(b"PK\0\x01").is_none() && of(b"").unwrap().is_empty());
    }
    #[test]
    fn differences_are_short() {
        let a = (1..=40).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\n");
        let b = a.replace("line 20\n", "line twenty\nline 20b\n");
        let d = diff(&a, &b, 1, 100);
        assert_eq!(d, "@@ line 19 @@\n line 19\n-line 20\n+line twenty\n+line 20b\n line 21\n");
        assert_eq!(diff("a\nb", "a\nb", 3, 100), "");
        assert!(diff("", &a, 3, 5).ends_with("(more follows)\n"));
    }
    #[test]
    fn the_next_contents_are_known_beforehand() {
        let cur = "let a = 1;\nlet b = 2;\n";
        assert_eq!(How::Swap(vec![("a = 1".into(), "a = 3".into(), false)]).next(cur).unwrap(), "let a = 3;\nlet b = 2;\n");
        assert_eq!(How::Swap(vec![("let".into(), "var".into(), true)]).next(cur).unwrap(), "var a = 1;\nvar b = 2;\n");
        assert!(How::Swap(vec![("not there".into(), "x".into(), false)]).next(cur).is_none());
        assert_eq!(How::Patch(vec!["let a = 1;".into()], vec!["let c = 4;".into()]).next(cur).unwrap(), "let b = 2;\nlet c = 4;");
        assert!(How::Patch(vec!["gone".into()], vec![]).next(cur).is_none());
    }
    #[test]
    fn tools_are_understood() {
        let d = std::env::temp_dir();
        let t = touch("Edit", &json!({ "file_path": d.join("x.rs"), "old_string": "a", "new_string": "b" }), &d);
        assert!(matches!(&t.writes[0], (p, How::Swap(l)) if p.ends_with("x.rs") && l[0].0 == "a"));
        let t = touch("edit", &json!({ "path": "y.rs", "oldString": "a", "newString": "b", "replaceAll": true }), &d);
        assert!(matches!(&t.writes[0], (p, How::Swap(l)) if *p == d.join("y.rs") && l[0].2));
        let t = touch("patch", &json!({ "patchText": "*** Begin Patch\n*** Update File: a.txt\n@@\n keep\n-old\n+new\n*** Delete File: b.txt\n*** End Patch" }), &d);
        assert!(matches!(&t.writes[0].1, How::Patch(x, y) if x == &["old"] && y == &["new"]));
        assert!(matches!(&t.writes[1].1, How::Unknown) && t.writes.len() == 2);
        assert!(touch("Bash", &json!({ "command": "ls" }), &d).runs && touch("mcp__files__move", &json!({}), &d).runs);
        assert!(!touch("mcp__switchyard__create_note", &json!({}), &d).runs);
        assert!(touch("Grep", &json!({ "path": "x" }), &d).reads.is_empty());
    }
    #[test]
    fn git_commands_that_throw_work_away() {
        let d = std::env::temp_dir().join(format!("sy-{}", rand_hex(4)));
        fs::create_dir_all(d.join("src")).unwrap();
        fs::write(d.join("a.txt"), "a").unwrap();
        for c in ["git reset --hard", "git stash", "cd x && git stash -u", "git clean -fd", "git checkout .", "git restore .", "git checkout main", "git switch main", "git -C . reset --hard HEAD~1"] {
            assert_eq!(wipes(c, &d), Some(vec![]), "{c}");
        }
        for c in ["git status", "git commit -am 'reset --hard'", "git stash list", "git stash pop", "git clean -n", "git checkout -b new", "git switch -c new", "git restore --staged a.txt", "git reset a.txt", "echo git", "git log | head"] {
            assert_eq!(wipes(c, &d), None, "{c}");
        }
        assert_eq!(wipes("git checkout -- a.txt", &d), Some(vec![real(&d.join("a.txt"))]));
        assert_eq!(wipes("git checkout HEAD a.txt src", &d).map(|v| v.len()), Some(2));
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn one_spelling_for_each_file() {
        let d = std::env::temp_dir().join(format!("sy-{}", rand_hex(4)));
        fs::create_dir_all(d.join("a")).unwrap();
        assert_eq!(key(&real(&d.join("a/../a/new/file.txt"))), key(&real(&d.join("a").join("new").join("file.txt"))));
        assert!(under(&key(&real(&d.join("a/x"))), &key(&real(&d))));
        assert!(!under(&key(&real(&d.join("ab"))), &key(&real(&d.join("a")))));
        fs::remove_dir_all(d).unwrap();
    }
}
