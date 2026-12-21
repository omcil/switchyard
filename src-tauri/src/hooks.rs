//! Lets Claude Code and OpenCode take part in `together.rs`, in chats and in terminals.
//! Both load a small plugin that the app writes into its own data folder. The user's settings for them stay
//! as they are: the programs find the plugin through the environment of the process or terminal that the app
//! starts. Claude Code runs this program with `--hook` for that, OpenCode's plugin talks to the app itself.
use crate::{agents, git, store::*, term, together, tools};
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};

type Env = Vec<(String, String)>;
const SEP: &str = if cfg!(windows) { ";" } else { ":" };

// ---------------------------------------------------------------- the plugin files

fn home() -> PathBuf {
    core().data.join("agents")
}
fn put(p: &Path, text: &str) -> Res<()> {
    if fs::read_to_string(p).is_ok_and(|t| t == text) { Ok(()) } else { atomic_write(p, text.as_bytes()) }
}
/// Writes the files that are missing or belong to another version or place of this program.
fn files() -> Res<PathBuf> {
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap();
    let d = home();
    let me = std::env::current_exe().map_err(|e| e.to_string())?.to_string_lossy().to_string();
    let about = |n: &str, t: &str| json!({ "name": n, "version": env!("CARGO_PKG_VERSION"), "description": t, "author": { "name": "Switchyard" } }).to_string();
    let run = |m: Option<&str>| {
        let mut v = json!({ "hooks": [{ "type": "command", "command": me, "args": ["--hook"], "timeout": 30 }] });
        if let Some(m) = m {
            v["matcher"] = json!(m);
        }
        json!([v])
    };
    let t = Some("Read|Write|Edit|MultiEdit|NotebookEdit|Bash|PowerShell|mcp__.*");
    let hooks = json!({ "hooks": { "SessionStart": run(None), "UserPromptSubmit": run(None), "PreToolUse": run(t), "PostToolUse": run(t), "PostToolUseFailure": run(t), "Stop": run(None), "SessionEnd": run(None) } });
    put(&d.join("claude/.claude-plugin/plugin.json"), &about("switchyard", "Keeps agents that work on the same project from overwriting each other"))?;
    put(&d.join("claude/hooks/hooks.json"), &hooks.to_string())?;
    put(&d.join("claude-tools/.claude-plugin/plugin.json"), &about("switchyard-work", "Shows what other agents do in the same project"))?;
    put(&d.join("claude-tools/.mcp.json"), &json!({ "mcpServers": { "switchyard": { "command": me, "args": ["--mcp"] } } }).to_string())?;
    put(&d.join("opencode/package.json"), &json!({ "name": "switchyard", "version": env!("CARGO_PKG_VERSION"), "type": "module", "main": "index.js" }).to_string())?;
    put(&d.join("opencode/index.js"), include_str!("../assets/opencode.js"))?;
    put(&d.join("opencode.json"), &json!({ "plugins": [plugin(&d)], "mcp": { "servers": { "switchyard": { "type": "local", "command": [me, "--mcp"] } } } }).to_string())?;
    // OpenCode windows share one background server, which would not know which terminal it works for.
    // In the app's terminals each one gets a server of its own. Commands that don't take that are left alone.
    put(&d.join("bin/opencode.cmd"), &format!("@echo off\r\nfor %%c in ({PLAIN}) do if /i \"%~1\"==\"%%c\" goto plain\r\n\"%SY_OPENCODE%\" --standalone %*\r\nexit /b %errorlevel%\r\n:plain\r\n\"%SY_OPENCODE%\" %*\r\n"))?;
    put(&d.join("bin/opencode"), &format!("#!/bin/sh\ncase \"$1\" in\n  {}) exec \"$SY_OPENCODE\" \"$@\" ;;\nesac\nexec \"$SY_OPENCODE\" --standalone \"$@\"\n", PLAIN.replace(' ', "|")))?;
    Ok(d)
}
const PLAIN: &str = "upgrade update uninstall acp api debug auth mcp plugin models service reload pair serve";

/// The address of OpenCode's plugin. Letters outside ASCII are written as bytes, as in any web address.
fn plugin(d: &Path) -> String {
    let mut o = String::from("file:///");
    for b in d.join("opencode").to_string_lossy().replace('\\', "/").trim_start_matches('/').bytes() {
        if b.is_ascii_alphanumeric() || b"/:-._~".contains(&b) {
            o.push(b as char)
        } else {
            o += &format!("%{b:02X}")
        }
    }
    o
}
/// Whether this OpenCode can run with a server of its own. Asked once for each version.
pub fn alone(exe: &Path) -> bool {
    let tag = format!("{} {}", exe.display(), fs::metadata(exe).map(|m| crate::vault::mtime(&m)).unwrap_or(0));
    if let Ok(v) = with_json("opencode.json", json!({}), |v| v.clone()) {
        if st(&v, "tag") == tag {
            return v["alone"] == true;
        }
    }
    let ok = cmd(exe).arg("--help").stdin(std::process::Stdio::null()).output().is_ok_and(|o| String::from_utf8_lossy(&o.stdout).contains("--standalone"));
    let _ = with_json("opencode.json", json!({}), |v| *v = json!({ "tag": tag, "alone": ok }));
    ok
}

// ---------------------------------------------------------------- what programs get from the app

/// The same folder under a name without spaces, where Windows has one. `ollama launch` can't start a batch
/// file from a path with a space when one of its arguments has a space too.
#[cfg(windows)]
fn plain_path(d: &Path) -> String {
    use windows::{core::HSTRING, Win32::Storage::FileSystem::GetShortPathNameW};
    let long = d.to_string_lossy().to_string();
    if !long.contains(' ') {
        return long;
    }
    let mut b = vec![0u16; 1024];
    let n = unsafe { GetShortPathNameW(&HSTRING::from(long.as_str()), Some(&mut b)) } as usize;
    let s = if n > 0 && n < b.len() { String::from_utf16_lossy(&b[..n]) } else { String::new() };
    if s.is_empty() || s.contains(' ') { long } else { s }
}
#[cfg(not(windows))]
fn plain_path(d: &Path) -> String {
    d.to_string_lossy().into()
}
/// For a terminal, so that Claude Code and OpenCode take part when the user starts them there.
pub fn terminal(id: &str, has: impl Fn(&str) -> String) -> Env {
    if !together::on() {
        return vec![];
    }
    let Some((port, key)) = tools::token(&format!("term:{id}")) else { return vec![] };
    let d = match files() {
        Ok(d) => d,
        Err(e) => {
            log(&format!("agent plugins: {e}"));
            return vec![];
        }
    };
    let at = |p: &str| d.join(p).to_string_lossy().to_string();
    let mut v: Env = vec![("SY_PORT".into(), port.to_string()), ("SY_TOKEN".into(), key)];
    let all = [has("CLAUDE_CODE_PLUGIN_DIRS"), at("claude"), at("claude-tools")];
    v.push(("CLAUDE_CODE_PLUGIN_DIRS".into(), all.into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(SEP)));
    // `ollama launch opencode` uses the second of these two itself.
    if has("OPENCODE_CONFIG").is_empty() {
        v.push(("OPENCODE_CONFIG".into(), at("opencode.json")));
    } else if has("OPENCODE_CONFIG_CONTENT").is_empty() {
        v.push(("OPENCODE_CONFIG_CONTENT".into(), fs::read_to_string(d.join("opencode.json")).unwrap_or_default()));
    }
    if let Some((exe, pre)) = which("opencode").map(|p| unshim(&p)) {
        if pre.is_empty() && alone(&exe) {
            v.push(("SY_OPENCODE".into(), exe.to_string_lossy().into()));
            v.push(("PATH".into(), format!("{}{SEP}{}", plain_path(&d.join("bin")), has("PATH"))));
        }
    }
    v
}
/// For a chat with Claude Code.
pub fn claude_chat(id: &str) -> Env {
    if !together::on() {
        return vec![];
    }
    let (Some((port, key)), Ok(d)) = (tools::token(id), files()) else { return vec![] };
    let mut dirs = std::env::var("CLAUDE_CODE_PLUGIN_DIRS").unwrap_or_default();
    if !dirs.is_empty() {
        dirs += SEP;
    }
    vec![("SY_PORT".into(), port.to_string()), ("SY_TOKEN".into(), key), ("CLAUDE_CODE_PLUGIN_DIRS".into(), dirs + &d.join("claude").to_string_lossy())]
}
/// For the app's own OpenCode server, which all its OpenCode chats share. `set` is its configuration.
pub fn opencode_server(set: &mut Value) -> Env {
    if !together::on() {
        return vec![];
    }
    let (Some((port, key)), Ok(d)) = (tools::token("opencode"), files()) else { return vec![] };
    let mut l = set["plugins"].as_array().cloned().unwrap_or_default();
    l.push(json!(plugin(&d)));
    set["plugins"] = json!(l);
    vec![("SY_PORT".into(), port.to_string()), ("SY_TOKEN".into(), key)]
}

// ---------------------------------------------------------------- what they say

/// Runs instead of the app when Claude Code calls a hook. Says nothing when the app does not answer.
pub fn hook_main() {
    let mut b = String::new();
    let _ = std::io::stdin().read_to_string(&mut b);
    let Ok(Value::Object(mut v)) = serde_json::from_str(&b) else { return };
    // What a tool answered can be long, and nobody needs it here.
    v.retain(|k, _| !matches!(k.as_str(), "tool_response" | "transcript_path" | "last_assistant_message"));
    if let Ok(r) = tools::ask_app(json!({ "hook": { "from": "claude", "v": v } })) {
        if r.as_object().is_some_and(|o| !o.is_empty()) {
            println!("{r}");
        }
    }
}
/// `who` is a chat, a terminal, or the app's OpenCode server.
pub fn heard(who: &str, v: &Value) -> Value {
    if !together::on() {
        return json!({});
    }
    if st(v, "from") == "claude" { claude(who, &v["v"]) } else { opencode(who, v) }
}
/// An agent in a terminal gets a task.
fn begin(who: &str, id: &str, via: &str, cwd: &Path, task: &str) -> String {
    let t = term::list().into_iter().find(|t| who.ends_with(st(t, "id"))).map(|t| st(&t, "title").to_string()).unwrap_or_default();
    let name = if t.is_empty() || t == via { via.to_string() } else { format!("{via} in {t}") };
    let at = together::begin(together::Start { id, name: &name, via, cwd, task, run: who, open: who, copy: "", blind: false });
    together::proven(id);
    let (id2, cwd) = (id.to_string(), cwd.to_path_buf());
    // Beside it, because the agent waits for the answer.
    std::thread::spawn(move || {
        if let Ok(Some(t)) = git::snapshot(&cwd) {
            together::meanwhile(&cwd, &t);
            together::tree(&id2, at, t);
        }
    });
    together::news(id)
}
/// It has finished. What its commands changed is in the difference between the two snapshots.
fn stop(id: &str, cwd: &Path) {
    let Some(t) = together::turn(&[id.to_string()]) else { return };
    together::finish(id);
    let cwd = cwd.to_path_buf();
    std::thread::spawn(move || {
        let Some(a) = t.tree.clone() else { return };
        if let Ok(Some(b)) = git::snapshot(&cwd) {
            together::settle(&t, &cwd, git::changes(&cwd, &a, &b).unwrap_or_default(), &a);
        }
    });
}
fn claude(who: &str, v: &Value) -> Value {
    let (s, sub, at, call) = (st(v, "session_id"), st(v, "agent_id"), st(v, "hook_event_name"), st(v, "tool_use_id"));
    let term = who.starts_with("term:");
    let id = if term { format!("{who}/{s}") } else { who.to_string() };
    // Another Claude Code that a chat started by a command counts as its helper.
    let eye = if term || agents::by_id(who).is_ok_and(|c| c.m("session") == s) { sub.to_string() } else { format!("{s}{sub}") };
    let cwd = PathBuf::from(st(v, "cwd"));
    let say = |t: String| if t.is_empty() { json!({}) } else { json!({ "hookSpecificOutput": { "hookEventName": at, "additionalContext": t } }) };
    let may = |d: &str, why: &str| json!({ "hookSpecificOutput": { "hookEventName": at, "permissionDecision": d, "permissionDecisionReason": why } });
    together::proven(&id);
    match at {
        "SessionStart" if st(v, "source") == "clear" => together::anew(&id),
        "UserPromptSubmit" if term => return say(begin(who, &id, "Claude Code", &cwd, st(v, "prompt"))),
        "PreToolUse" => {
            let name = st(v, "tool_name");
            if name.starts_with("mcp__plugin_switchyard") {
                return may("allow", "It only shows what others did in this project");
            }
            if let Err(e) = together::start(&id, &eye, call, &together::touch(name, &v["tool_input"], &cwd), together::WAIT) {
                return may("deny", &e);
            }
        }
        "PostToolUse" | "PostToolUseFailure" => {
            let t = together::touch(st(v, "tool_name"), &v["tool_input"], &cwd);
            return say(together::end(&id, &eye, call, &t, at == "PostToolUse") + &together::more(&id));
        }
        "Stop" if term => stop(&id, &cwd),
        "SessionEnd" if term => together::left(|i, _| i == id),
        _ => {}
    }
    json!({})
}
fn opencode(who: &str, v: &Value) -> Value {
    let (s, root, call) = (st(v, "session"), st(v, "root"), st(v, "call"));
    let term = who.starts_with("term:");
    let id = if term {
        format!("{who}/{root}")
    } else {
        // The server also runs sessions that belong to no chat, for example to ask for the models.
        let Some(c) = agents::with_session(root) else { return json!({}) };
        c.id.clone()
    };
    let eye = if s == root { "" } else { s };
    let cwd = PathBuf::from(st(v, "cwd"));
    together::proven(&id);
    let t = together::touch(st(v, "tool"), &v["input"], &cwd);
    match st(v, "at") {
        "prompt" if term => json!({ "text": begin(who, &id, "OpenCode", &cwd, st(v, "text")) }),
        "before" => match together::start(&id, eye, call, &t, together::WAIT) {
            Ok(_) => json!({}),
            Err(e) => json!({ "deny": e }),
        },
        "after" => {
            let o = together::end(&id, eye, call, &t, v["ok"] == true);
            json!({ "text": if v["hears"] == true { o + &together::more(&id) } else { o } })
        }
        "idle" if term => {
            stop(&id, &cwd);
            json!({})
        }
        _ => json!({}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn opencode_gets_an_address_it_can_load() {
        assert_eq!(plugin(Path::new("C:\\My data\\א")), "file:///C:/My%20data/%D7%90/opencode");
    }
    #[test]
    fn a_folder_without_spaces_is_the_same_folder() {
        let d = std::env::temp_dir().join(format!("sy {} א", rand_hex(4)));
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("x"), "here").unwrap();
        // Windows can be set up without short names. Then the path stays as it is.
        let p = plain_path(&d);
        assert!(fs::read_to_string(Path::new(&p).join("x")).unwrap() == "here", "{p}");
        assert_eq!(plain_path(Path::new("C:\\none")), "C:\\none");
        fs::remove_dir_all(d).unwrap();
    }
    #[test]
    fn only_some_opencode_commands_pass_through() {
        for c in ["run", "mini", "session", "stats"] {
            assert!(!PLAIN.split(' ').any(|p| p == c), "{c}");
        }
        assert!(PLAIN.split(' ').any(|p| p == "service"));
    }
}
