//! Real terminals on the system's own PTY.
use crate::{hooks, store::*, together, tools};
use base64::Engine;
use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde_json::{json, Value};
use std::{collections::HashMap, io::{Read, Write}, path::Path, sync::{atomic::{AtomicUsize, Ordering}, Arc, Condvar, Mutex}, time::Duration};

struct Term { master: Box<dyn MasterPty + Send>, writer: Box<dyn Write + Send>, killer: Box<dyn ChildKiller + Send + Sync>, tail: Arc<Mutex<Tail>>, seen: Arc<AtomicUsize>, info: Value }
static TERMS: Mutex<Option<HashMap<String, Term>>> = Mutex::new(None);
const TAIL: usize = 256 * 1024;

/// The last output, and the size the window had when each part was drawn. Windows redraws only what
/// changed, for the size of that moment, so output that is shown again at another size comes out garbled.
#[derive(Default)]
struct Tail { b: Vec<u8>, gone: usize, sizes: Vec<(usize, u16, u16)> }
impl Tail {
    /// Where the output ends, counted from the start of the terminal.
    fn end(&self) -> usize { self.gone + self.b.len() }
    fn add(&mut self, d: &[u8]) -> usize {
        self.b.extend_from_slice(d);
        let over = self.b.len().saturating_sub(TAIL);
        if over > 0 {
            self.b.drain(..over);
            self.gone += over;
            while self.sizes.len() > 1 && self.sizes[1].0 <= self.gone { self.sizes.remove(0); }
        }
        self.end()
    }
    fn mark(&mut self, at: usize, w: u16, h: u16) {
        match self.sizes.last_mut() {
            Some(l) if (l.1, l.2) == (w, h) => {}
            Some(l) if l.0 == at => *l = (at, w, h),
            _ => self.sizes.push((at, w, h)),
        }
    }
    /// The output in parts of one size each. A character is never cut in two.
    fn parts(&self) -> Vec<(u16, u16, &[u8])> {
        let cut = |at: usize| { let mut i = at.saturating_sub(self.gone).min(self.b.len()); while i > 0 && i < self.b.len() && self.b[i] & 0xC0 == 0x80 { i -= 1; } i };
        self.sizes.iter().enumerate().map(|(i, &(at, w, h))| {
            let a = if i == 0 { 0 } else { cut(at) };
            (w, h, &self.b[a..self.sizes.get(i + 1).map_or(self.b.len(), |n| cut(n.0)).max(a)])
        }).collect()
    }
}

pub fn shells() -> Vec<Value> {
    let mut v = vec![];
    for (id, name, exe) in [("pwsh", "PowerShell 7", "pwsh"), ("powershell", "Windows PowerShell", "powershell"), ("cmd", "Command Prompt", "cmd")] { if let Some(p) = which(exe) { v.push(json!({ "id": id, "name": name, "path": p.to_string_lossy() })); } }
    // WindowsApps\bash.exe only starts WSL, so prefer Git's own bash.
    let git = ["C:/Program Files/Git/bin/bash.exe", "C:/Program Files (x86)/Git/bin/bash.exe", "/bin/bash"].iter().map(std::path::PathBuf::from).find(|p| p.is_file());
    if let Some(p) = git { v.push(json!({ "id": "bash", "name": "Bash", "path": p.to_string_lossy() })); }
    let c = core().get("/terminal/custom"); let c = c.as_str().unwrap_or("").trim();
    if !c.is_empty() { v.push(json!({ "id": "custom", "name": "Custom shell", "path": c })); }
    v
}

pub fn open(cwd: &str, shell: &str, argv: &[String], env: &[(String, String)], title: &str, cols: u16, rows: u16) -> Res {
    let pair = native_pty_system().openpty(PtySize { rows: rows.clamp(2, 500), cols: cols.clamp(10, 1000), pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())?;
    let mut c;
    let name;
    let mut kind = String::new();
    if let Some((exe, rest)) = argv.split_first() { c = CommandBuilder::new(exe); c.args(rest); name = title.to_string(); }
    else {
        let all = shells();
        let want = if shell.is_empty() { core().get("/terminal/shell").as_str().unwrap_or("").to_string() } else { shell.into() };
        let s = all.iter().find(|s| st(s, "id") == want).or(all.first()).ok_or("No shell was found")?;
        c = CommandBuilder::new(st(s, "path"));
        if st(s, "id").contains("p") && st(s, "id") != "custom" { c.arg("-NoLogo"); }
        if st(s, "id") == "bash" { c.args(["--login", "-i"]); }
        kind = st(s, "id").into();
        name = if title.is_empty() { st(s, "name").into() } else { title.into() };
    }
    if Path::new(cwd).is_dir() { c.cwd(cwd); }
    c.env("TERM", "xterm-256color"); c.env("COLORTERM", "truecolor");
    for (k, v) in env { c.env(k, v); }
    let id = rand_hex(6);
    for (k, v) in hooks::terminal(&id, |k| c.get_env(k).map(|v| v.to_string_lossy().to_string()).unwrap_or_default()) { c.env(k, v); }
    let mut child = pair.slave.spawn_command(c).map_err(|e| format!("Could not start the shell: {e}"))?;
    drop(pair.slave);
    let (cols, rows) = (cols.clamp(10, 1000), rows.clamp(2, 500));
    let tail = Arc::new(Mutex::new(Tail { sizes: vec![(0, cols, rows)], ..Default::default() }));
    let seen = Arc::new(AtomicUsize::new(0));
    let mut rd = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let info = json!({ "id": id, "title": name, "cwd": cwd, "shell": kind, "pid": child.process_id(), "ts": now() });
    let t = Term { writer: pair.master.take_writer().map_err(|e| e.to_string())?, killer: child.clone_killer(), master: pair.master, tail: tail.clone(), seen: seen.clone(), info: info.clone() };
    TERMS.lock().unwrap().get_or_insert_with(HashMap::new).insert(id.clone(), t);
    core().emit("terms", json!({}));
    // Output is batched, so a flood of text does not become a flood of events.
    let q = Arc::new((Mutex::new((Vec::<u8>::new(), false)), Condvar::new()));
    let q2 = q.clone();
    let id4 = id.clone();
    std::thread::spawn(move || {
        let mut b = [0u8; 16384];
        let mut first = cfg!(windows);
        while let Ok(n) = rd.read(&mut b) {
            if n == 0 { break }
            // Windows holds back all output until someone says where the cursor is. Answering here
            // means a terminal also runs while no tab shows it.
            let skip = if std::mem::take(&mut first) && b[..n].starts_with(b"\x1b[6n") { let _ = write(&id4, "\x1b[1;1R"); 4 } else { 0 };
            if n == skip { continue }
            let b = &b[skip..];
            let n = n - skip;
            let mut g = q2.0.lock().unwrap();
            while g.0.len() > 1 << 20 { g = q2.1.wait_timeout(g, Duration::from_millis(50)).unwrap().0; }
            g.0.extend_from_slice(&b[..n]);
            seen.fetch_add(n, Ordering::SeqCst);
            q2.1.notify_all();
        }
    });
    let id2 = id.clone();
    let q3 = q.clone();
    std::thread::spawn(move || loop {
        let mut g = q3.0.lock().unwrap();
        while g.0.is_empty() && !g.1 { g = q3.1.wait(g).unwrap(); }
        if g.0.is_empty() { break }
        drop(g);
        std::thread::sleep(Duration::from_millis(8));
        let d = std::mem::take(&mut q3.0.lock().unwrap().0);
        q3.1.notify_all();
        let end = tail.lock().unwrap().add(&d);
        core().emit("term", json!({ "id": id2, "data": B64.encode(&d), "at": end }));
    });
    let id3 = id.clone();
    std::thread::spawn(move || {
        let code = child.wait().map(|s| s.exit_code()).unwrap_or(1);
        std::thread::sleep(Duration::from_millis(120));
        q.0.lock().unwrap().1 = true; q.1.notify_all();
        // ConPTY keeps its pipe open until the console is dropped.
        if let Some(m) = TERMS.lock().unwrap().as_mut() { m.remove(&id3); }
        let who = format!("term:{id3}");
        tools::revoke(&who);
        together::left(|_, run| run == who);
        core().emit("term", json!({ "id": id3, "exit": code }));
        core().emit("terms", json!({}));
    });
    Ok(info)
}
pub fn write(id: &str, data: &str) -> Res<()> {
    let mut g = TERMS.lock().unwrap();
    let t = g.as_mut().and_then(|m| m.get_mut(id)).ok_or("This terminal has ended")?;
    t.writer.write_all(data.as_bytes()).and_then(|_| t.writer.flush()).map_err(|e| e.to_string())
}
pub fn resize(id: &str, cols: u16, rows: u16) {
    let (cols, rows) = (cols.clamp(10, 1000), rows.clamp(2, 500));
    if let Some(t) = TERMS.lock().unwrap().as_mut().and_then(|m| m.get_mut(id)) {
        // What was read so far was drawn at the old size, also the part that is still on its way to the tail.
        t.tail.lock().unwrap().mark(t.seen.load(Ordering::SeqCst), cols, rows);
        let _ = t.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
    }
}
pub fn close(id: &str) {
    let t = TERMS.lock().unwrap().as_mut().and_then(|m| m.remove(id));
    if let Some(mut t) = t { if let Some(p) = t.info["pid"].as_u64() { kill_tree(p as u32); } let _ = t.killer.kill(); }
}
pub fn list() -> Vec<Value> { TERMS.lock().unwrap().as_ref().map(|m| m.values().map(|t| t.info.clone()).collect()).unwrap_or_default() }
pub fn tail(id: &str) -> Value { TERMS.lock().unwrap().as_ref().and_then(|m| m.get(id)).map(|t| json!(B64.encode(&t.tail.lock().unwrap().b))).unwrap_or(Value::Null) }
/// Everything needed to show the terminal again as it was: each part with its size, and where the output ends.
pub fn past(id: &str) -> Value {
    let g = TERMS.lock().unwrap();
    let Some(t) = g.as_ref().and_then(|m| m.get(id)) else { return Value::Null };
    let t = t.tail.lock().unwrap();
    json!({ "end": t.end(), "parts": t.parts().iter().map(|(w, h, b)| json!({ "cols": w, "rows": h, "data": B64.encode(b) })).collect::<Vec<_>>() })
}
fn info(id: &str, f: impl FnOnce(&mut Value)) {
    if let Some(t) = TERMS.lock().unwrap().as_mut().and_then(|m| m.get_mut(id)) { f(&mut t.info); }
    core().emit("terms", json!({}));
}
/// Says which set of linked terminals this one belongs to, and its place there. Empty means none.
pub fn tag(id: &str, set: &str, pane: &str) { info(id, |i| { i["set"] = json!(set); i["pane"] = json!(pane); }); }
pub fn title(id: &str, name: &str) { info(id, |i| i["title"] = json!(name)); }
/// What the terminal shows and showed, as plain lines.
pub fn text(id: &str) -> Option<String> {
    let tail = TERMS.lock().unwrap().as_ref()?.get(id)?.tail.clone();
    // Copied first, so that typing and new output don't wait for this.
    let p: Vec<(u16, u16, Vec<u8>)> = tail.lock().unwrap().parts().into_iter().map(|(w, h, b)| (w, h, b.to_vec())).collect();
    Some(plain(&p.iter().map(|(w, h, b)| (*w, *h, &b[..])).collect::<Vec<_>>()))
}
/// One line of a screen. `joined` means that it goes on from the line above, which was too long.
#[derive(Default, Clone)]
struct Row { c: Vec<char>, joined: bool }
/// The lines, the first one on the screen (all above it has scrolled away), and the cursor.
#[derive(Default, Clone)]
struct Screen { l: Vec<Row>, top: usize, x: usize, y: usize }
impl Screen {
    fn row(&mut self) -> &mut Row {
        let n = self.top + self.y;
        while self.l.len() <= n { self.l.push(Row::default()); }
        &mut self.l[n]
    }
    fn down(&mut self, h: usize) { if self.y + 1 >= h { self.top += 1 } else { self.y += 1 } }
    /// Does what the terminal in the window does when its size changes: rows leave or come back at the
    /// top, and long lines are folded again.
    fn resize(&mut self, (w, h): (usize, usize), (w2, h2): (usize, usize), fold: bool) {
        if h2 < h {
            let drop = (h - h2).min(h - 1 - self.y);
            self.l.truncate(self.top + h - drop);
            self.top += h - h2 - drop;
            self.y -= h - h2 - drop;
        } else if self.y == h - 1 {
            let back = (h2 - h).min(self.top);
            self.top -= back;
            self.y += back;
        }
        if w2 != w && !fold {
            for r in &mut self.l { r.c.truncate(w2); }
        } else if w2 != w {
            self.row();
            let (cur, old) = (self.top + self.y, std::mem::take(&mut self.l));
            let (mut now, mut x, mut i) = (0, 0, 0);
            while i < old.len() {
                let end = (i + 1..old.len()).find(|&k| !old[k].joined).unwrap_or(old.len());
                let (mut t, mut at) = (Vec::new(), None);
                for k in i..end {
                    if k == cur { at = Some((k - i) * w + self.x); }
                    t.resize((k - i) * w, ' ');
                    t.extend(old[k].c.iter().take(w));
                }
                while t.last() == Some(&' ') { t.pop(); }
                let first = self.l.len();
                self.l.push(Row { c: t.iter().take(w2).copied().collect(), joined: false });
                self.l.extend(t.chunks(w2).skip(1).map(|c| Row { c: c.to_vec(), joined: true }));
                if let Some(a) = at {
                    now = (first + a / w2).min(self.l.len() - 1);
                    x = (a - (now - first) * w2).min(w2 - 1);
                }
                i = end;
            }
            self.top = if self.top == 0 { 0 } else { (self.top + now).saturating_sub(cur) }.clamp((now + 1).saturating_sub(h2), now);
            (self.x, self.y) = (x, now - self.top);
        }
        self.x = self.x.min(w2 - 1);
    }
}
/// Follows the output the way a screen does, since programs write over earlier text. Colours are left out.
fn plain(parts: &[(u16, u16, &[u8])]) -> String {
    let (mut s, mut sizes): (Vec<char>, Vec<(usize, usize, usize)>) = (vec![], vec![]);
    for (w, h, b) in parts {
        sizes.push((s.len(), *w as usize, *h as usize));
        s.extend(String::from_utf8_lossy(b).chars());
    }
    let Some(&(_, mut w, mut h)) = sizes.first() else { return String::new() };
    let (mut t, mut i, mut next) = (Screen::default(), 0usize, 1usize);
    let (mut kept, mut mark) = (None::<Screen>, (0usize, 0usize));
    let cut = |r: &mut Row, a: usize, b: usize| for c in r.c.iter_mut().take(b).skip(a) { *c = ' ' };
    loop {
        while let Some(&(_, w2, h2)) = sizes.get(next).filter(|z| z.0 <= i) {
            t.resize((w, h), (w2, h2), kept.is_none());
            if let Some(k) = &mut kept { k.resize((w, h), (w2, h2), true); }
            (w, h, next) = (w2, h2, next + 1);
        }
        let Some(&c) = s.get(i) else { break };
        i += 1;
        match c {
            '\r' => t.x = 0,
            '\n' => { t.down(h); t.row().joined = false }
            '\x08' => t.x = t.x.saturating_sub(1),
            '\t' => t.x = (t.x / 8 * 8 + 8).min(w - 1),
            '\x1b' => {
                let Some(&k) = s.get(i) else { break };
                i += 1;
                match k {
                    '[' => {
                        let a = i;
                        while i < s.len() && !('@'..='~').contains(&s[i]) { i += 1; }
                        let Some(&f) = s.get(i) else { break };
                        let p: String = s[a..i].iter().collect();
                        i += 1;
                        let n = |j: usize, d: usize| p.trim_start_matches(['?', '>', '=']).split(';').nth(j).and_then(|v| v.parse::<usize>().ok()).filter(|v| *v > 0).unwrap_or(d).min(10_000);
                        t.row();
                        let (x, at) = (t.x, t.top + t.y);
                        match f {
                            'A' => t.y = t.y.saturating_sub(n(0, 1)),
                            'B' | 'e' => t.y = (t.y + n(0, 1)).min(h - 1),
                            'C' | 'a' => t.x = (x + n(0, 1)).min(w - 1),
                            'D' => t.x = x.saturating_sub(n(0, 1)),
                            'E' => { t.y = (t.y + n(0, 1)).min(h - 1); t.x = 0 }
                            'F' => { t.y = t.y.saturating_sub(n(0, 1)); t.x = 0 }
                            'G' | '`' => t.x = (n(0, 1) - 1).min(w - 1),
                            'd' => t.y = (n(0, 1) - 1).min(h - 1),
                            'H' | 'f' => { t.y = (n(0, 1) - 1).min(h - 1); t.x = (n(1, 1) - 1).min(w - 1) }
                            'K' => {
                                let r = &mut t.l[at];
                                match n(0, 0) { 0 => { r.c.truncate(x); r.joined &= x > 0 } 1 => cut(r, 0, x + 1), _ => *r = Row::default() }
                            }
                            'J' => match n(0, 0) {
                                0 => { t.l[at].c.truncate(x); t.l.truncate(at + 1) }
                                1 => { for r in &mut t.l[t.top..at] { *r = Row::default(); } cut(&mut t.l[at], 0, x + 1) }
                                2 => t.l.truncate(t.top),
                                _ => { t.l.drain(..t.top.min(t.l.len())); t.top = 0 }
                            },
                            'X' => cut(&mut t.l[at], x, x + n(0, 1)),
                            'P' => { let r = &mut t.l[at].c; let e = (x + n(0, 1)).min(r.len()); if x < e { r.drain(x..e); } }
                            '@' => { let r = &mut t.l[at].c; if x < r.len() { for _ in 0..n(0, 1).min(w) { r.insert(x, ' '); } r.truncate(w) } }
                            's' => mark = (x, t.y),
                            'u' if p.is_empty() => (t.x, t.y) = (mark.0.min(w - 1), mark.1.min(h - 1)),
                            // Full-screen programs draw on a screen of their own and give the old one back.
                            'h' if p == "?1049" && kept.is_none() => kept = Some(std::mem::take(&mut t)),
                            'l' if p == "?1049" => if let Some(k) = kept.take() { t = k },
                            _ => {}
                        }
                    }
                    // Titles, links and other messages for the window.
                    ']' | 'P' | '_' | '^' | 'X' => while i < s.len() { i += 1; if s[i - 1] == '\x07' { break } if s[i - 1] == '\x1b' { i += 1; break } },
                    '(' | ')' | '*' | '+' | '#' | ' ' => i += 1,
                    '7' => mark = (t.x, t.y),
                    '8' => (t.x, t.y) = (mark.0.min(w - 1), mark.1.min(h - 1)),
                    'M' => t.y = t.y.saturating_sub(1),
                    'c' => t = Screen::default(),
                    _ => {}
                }
            }
            c if c.is_control() => {}
            c => {
                if t.x >= w { t.x = 0; t.down(h); t.row().joined = true; }
                let x = t.x;
                let r = &mut t.row().c;
                while r.len() <= x { r.push(' '); }
                r[x] = c;
                t.x += 1;
            }
        }
    }
    let l: Vec<String> = t.l.iter().map(|r| r.c.iter().collect::<String>().trim_end().to_string()).collect();
    l.join("\n").trim_matches('\n').to_string()
}
pub fn close_all() { for t in list() { close(st(&t, "id")); } }

#[cfg(test)]
mod tests {
    use super::*;
    fn p(s: &str) -> String { plain(&[(20, 4, s.as_bytes())]) }
    fn at(l: &[(u16, u16, &str)]) -> String { plain(&l.iter().map(|(w, h, s)| (*w, *h, s.as_bytes())).collect::<Vec<_>>()) }
    #[test]
    fn plain_text_without_colours_or_titles() {
        assert_eq!(p("\x1b]0;title\x07\x1b[32mgreen\x1b[0m שלום\r\nnext\x1b(B"), "green שלום\nnext");
        assert_eq!(p("\x1b]8;;http://x\x1b\\link\x1b]8;;\x1b\\!"), "link!");
    }
    #[test]
    fn text_written_over_is_gone() {
        assert_eq!(p("10%\r55%\r100%"), "100%");
        assert_eq!(p("long line\rshort\x1b[K"), "short");
        assert_eq!(p("ab\x08c"), "ac");
        assert_eq!(p("one\r\ntwo\x1b[1;1Hfirst"), "first\ntwo");
        assert_eq!(p("abcdef\x1b[3D\x1b[2X!"), "abc! f");
        assert_eq!(p("abcdef\x1b[1;2H\x1b[2P"), "adef");
    }
    #[test]
    fn lines_that_scrolled_away_are_kept() {
        assert_eq!(p("1\r\n2\r\n3\r\n4\r\n5\r\n6"), "1\n2\n3\n4\n5\n6");
        // Row 1 is now the third line, not the first.
        assert_eq!(p("1\r\n2\r\n3\r\n4\r\n5\r\n6\x1b[Hx"), "1\n2\nx\n4\n5\n6");
        assert_eq!(p(&"z".repeat(25)), format!("{}\n{}", "z".repeat(20), "z".repeat(5)));
    }
    #[test]
    fn a_full_screen_program_gives_the_screen_back() {
        assert_eq!(p("before\x1b[?1049h\x1b[2Jeditor\x1b[?1049l after"), "before after");
    }
    #[test]
    fn broken_output_does_no_harm() {
        for s in ["\x1b", "\x1b[", "\x1b[99999;99999Hx", "\x1b]never ends", "\x1b[4J\x1b[2J\x1b[1Jx", "\x1b[9999@a\x1b[0P", "\x1b[3J\x1b[H\x1b[J"] { p(s); }
        plain(&[(10, 2, &[0xff, 0x1b, b'[', 0xc3])]);
    }
    #[test]
    fn output_from_another_width_leaves_nothing_behind() {
        // Two full lines; then the window is narrower and only those ten columns are wiped; then it is wide again.
        let blank = format!("\x1b[H{}\r\n{}", " ".repeat(10), " ".repeat(10));
        let a = "abcdefghijklmnopqrst\r\nABCDEFGHIJKLMNOPQRST";
        assert_eq!(at(&[(20, 4, a), (10, 4, &format!("{blank}\r\n{blank}\x1b[3;1H\x1b[J\x1b[Hsecret")), (20, 4, "")]).lines().last(), Some("secret"));
        assert!(plain(&[(20, 4, format!("{a}{blank}\x1b[Hsecret").as_bytes())]).contains("klmnopqrst"), "shown at one width it would be garbled");
    }
    #[test]
    fn long_lines_are_folded_again() {
        assert_eq!(at(&[(20, 4, "0123456789abcdefghij"), (10, 4, ""), (20, 4, "")]), "0123456789abcdefghij");
        assert_eq!(at(&[(20, 4, "one\r\n0123456789abcde"), (10, 4, "!")]), "one\n0123456789\nabcde!");
        assert_eq!(at(&[(10, 4, "0123456789abcde"), (20, 4, "!")]), "0123456789abcde!");
        // Lines that the user ended stay apart.
        assert_eq!(at(&[(10, 4, "0123456789\r\nabc"), (20, 4, "!")]), "0123456789\nabc!");
    }
    #[test]
    fn a_change_of_height_moves_the_screen() {
        assert_eq!(at(&[(20, 4, "1\r\n2\r\n3\r\n4"), (20, 2, "\x1b[Hx")]), "1\n2\nx\n4");
        assert_eq!(at(&[(20, 2, "1\r\n2\r\n3\r\n4"), (20, 4, "\x1b[Hx")]), "x\n2\n3\n4");
        assert_eq!(at(&[(20, 4, "1\r\n2"), (20, 2, "\r\n3")]), "1\n2\n3");
    }
    #[test]
    fn sizes_stay_with_their_output() {
        let mut t = Tail { sizes: vec![(0, 80, 24)], ..Default::default() };
        t.add("aé".as_bytes());
        t.mark(2, 80, 24);
        t.mark(2, 60, 24);
        t.mark(2, 40, 24);
        // The mark is inside a character, so it moves to its start.
        assert_eq!(t.parts(), [(80, 24, "a".as_bytes()), (40, 24, "é".as_bytes())]);
        // A mark for output that is still on its way.
        t.mark(5, 30, 10);
        assert_eq!(t.parts()[2], (30, 10, "".as_bytes()));
        t.add(b"bbcc");
        assert_eq!((t.parts()[1].2, t.parts()[2].2), ("ébb".as_bytes(), "cc".as_bytes()));
        t.add(&vec![b'x'; TAIL]);
        assert_eq!((t.parts().len(), t.parts()[0].0, t.parts()[0].2.len(), t.end()), (1, 30, TAIL, TAIL + 7));
    }
    #[test]
    fn any_mix_of_sizes_and_output_is_safe() {
        let mut n = 7u32;
        let mut r = |m: u32| { n = n.wrapping_mul(1103515245).wrapping_add(12345) >> 1; n % m };
        let bits = ["\r\n", "word ", "0123456789012345678901234567890", "\x1b[H", "\x1b[2J", "\x1b[3J", "\x1b[K", "\x1b[5;9H", "\x1b[?1049h", "\x1b[?1049l", "\x1b[J", "\x1b[1J", "\x1b7", "\x1b8", "\x1b[9X", "\x1bM", "\x1b[99B", "\x1b[4P"];
        for _ in 0..3000 {
            let l: Vec<(u16, u16, String)> = (0..r(6) + 1).map(|_| ((10 + r(30)) as u16, (2 + r(8)) as u16, (0..r(12)).map(|_| bits[r(bits.len() as u32) as usize]).collect())).collect();
            plain(&l.iter().map(|(w, h, s)| (*w, *h, s.as_bytes())).collect::<Vec<_>>());
        }
    }
}
