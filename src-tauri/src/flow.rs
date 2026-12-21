//! Workflows: a graph of steps, run locally with hard limits on steps, time, tokens and loops.
use crate::{
    agents::{self, Prompt},
    sched,
    store::*,
    vault,
};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet, VecDeque},
    fs,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{channel, RecvTimeoutError, Sender},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

const TYPES: [&str; 10] = ["input", "agent", "decision", "approval", "delay", "note", "card", "output", "schedule", "join"];
const VISITS: u64 = 8;

struct Run {
    path: String,
    state: Mutex<Value>,
    stop: AtomicBool,
    asks: Mutex<HashMap<String, Sender<bool>>>,
    chats: Mutex<HashSet<String>>,
}
static RUNS: Mutex<Option<HashMap<String, Arc<Run>>>> = Mutex::new(None);

/// Checks a workflow and fills in what is missing. Used on files and on what an agent wrote.
pub fn tidy(v: &mut Value) -> Res<()> {
    let nodes = v["nodes"].as_array_mut().ok_or("A workflow needs nodes")?;
    if nodes.is_empty() || nodes.len() > 200 {
        return Err("A workflow needs 1 to 200 nodes".into());
    }
    let mut ids = HashSet::new();
    for (i, n) in nodes.iter_mut().enumerate() {
        if !TYPES.contains(&st(n, "type")) {
            return Err(format!("Unknown node type “{}”", st(n, "type")));
        }
        if st(n, "id").is_empty() || !ids.insert(st(n, "id").to_string()) {
            return Err("Every node needs its own id".into());
        }
        if st(n, "title").is_empty() {
            n["title"] = json!(format!("{}{}", st(n, "type")[..1].to_uppercase(), &st(n, "type")[1..]));
        }
        if !n["x"].is_number() || !n["y"].is_number() {
            n["x"] = json!(80 + (i % 4) * 260);
            n["y"] = json!(80 + (i / 4) * 170);
        }
    }
    if v["edges"].is_null() {
        v["edges"] = json!([]);
    }
    for (i, e) in v["edges"].as_array_mut().ok_or("Edges must be a list")?.iter_mut().enumerate() {
        if !ids.contains(st(e, "from")) || !ids.contains(st(e, "to")) {
            return Err("An edge points at a node that isn't there".into());
        }
        if st(e, "id").is_empty() {
            e["id"] = json!(format!("e{i}"));
        }
        if !["always", "pass", "fail", "error"].contains(&st(e, "when")) {
            e["when"] = json!("always");
        }
    }
    Ok(())
}
fn runs_dir(p: &str) -> std::path::PathBuf {
    vault::meta_dir().join("runs").join(vault::key(p))
}
fn live(p: &str) -> Option<Arc<Run>> {
    RUNS.lock().unwrap().as_ref().and_then(|m| m.get(p).cloned())
}
pub fn active() -> usize {
    RUNS.lock().unwrap().as_ref().map_or(0, |m| m.len())
}
/// The last runs of a workflow, newest first, with the live one in front.
pub fn runs(p: &str) -> Vec<Value> {
    let l = live(p).map(|r| r.state.lock().unwrap().clone());
    let mut v: Vec<Value> = fs::read_dir(runs_dir(p)).into_iter().flatten().flatten().filter_map(|e| read_json(&e.path()).ok()).filter(|r| l.as_ref().is_none_or(|l| l["id"] != r["id"])).collect();
    v.sort_by_key(|r| -r["start"].as_i64().unwrap_or(0));
    for r in &mut v {
        if st(r, "status") == "running" {
            r["status"] = json!("interrupted");
        }
    }
    v.truncate(20);
    v.splice(0..0, l);
    v
}
/// Approvals that wait for the user, in every running workflow.
pub fn waiting() -> Vec<Value> {
    let Some(m) = RUNS.lock().unwrap().as_ref().map(|m| m.values().cloned().collect::<Vec<_>>()) else { return vec![] };
    m.iter().flat_map(|r| {
        let s = r.state.lock().unwrap().clone();
        obj(&s["nodes"]).into_iter().filter(|(_, n)| st(n, "status") == "waiting").map(|(id, n)| json!({ "flow": r.path, "node": id, "title": n["title"], "text": n["out"] })).collect::<Vec<_>>()
    }).collect()
}
pub fn approve(p: &str, node: &str, ok: bool) -> Res<()> {
    live(p).and_then(|r| r.asks.lock().unwrap().remove(node)).ok_or("This step is no longer waiting")?.send(ok).map_err(|_| "This step is no longer waiting".into())
}
pub fn stop(p: &str) {
    if let Some(r) = live(p) {
        r.stop.store(true, Ordering::SeqCst);
        r.asks.lock().unwrap().clear();
        for c in r.chats.lock().unwrap().iter() {
            if let Ok(c) = agents::by_id(c) {
                c.stop();
            }
        }
    }
}
pub fn stop_all() {
    let all: Vec<String> = RUNS.lock().unwrap().as_ref().map(|m| m.keys().cloned().collect()).unwrap_or_default();
    all.iter().for_each(|p| stop(p));
}

pub fn start(p: &str, input: &str, by: &str) -> Res<String> {
    let mut v = read_json(&vault::safe(p)?)?;
    tidy(&mut v)?;
    let id = format!("{}-{}", now(), rand_hex(3));
    let r = Arc::new(Run { path: p.into(), state: Mutex::new(json!({ "id": id, "start": now(), "by": by, "status": "running", "input": clip(input, 4000), "nodes": {}, "steps": 0, "tokens": 0, "log": [] })), stop: AtomicBool::new(false), asks: Mutex::new(HashMap::new()), chats: Mutex::new(HashSet::new()) });
    {
        let mut g = RUNS.lock().unwrap();
        let m = g.get_or_insert_with(HashMap::new);
        if m.contains_key(p) {
            return Err("This workflow is already running".into());
        }
        m.insert(p.into(), r.clone());
    }
    let input = input.to_string();
    std::thread::spawn(move || {
        let (status, note) = engine(&r, &v, &input);
        {
            let mut s = r.state.lock().unwrap();
            s["status"] = json!(status);
            s["note"] = json!(note);
            s["end"] = json!(now());
            for (_, n) in s["nodes"].as_object_mut().into_iter().flatten() {
                if matches!(st(n, "status"), "running" | "waiting") {
                    n["status"] = json!("stopped");
                }
            }
        }
        r.save();
        RUNS.lock().unwrap().as_mut().map(|m| m.remove(&r.path));
        r.emit();
        prune(&r.path);
        let name = vault::stem(&r.path);
        match status {
            "done" => notify("done", &format!("{name} finished"), &note, &r.path, false),
            "stopped" => {}
            _ => notify("error", &format!("{name} did not finish"), &note, &r.path, false),
        }
        sched::flow_done(&r.path, status == "done", &note);
    });
    Ok(id)
}
fn prune(p: &str) {
    let mut f: Vec<_> = fs::read_dir(runs_dir(p)).into_iter().flatten().flatten().map(|e| e.path()).collect();
    f.sort();
    for old in f.iter().rev().skip(20) {
        let _ = fs::remove_file(old);
    }
}
impl Run {
    fn emit(&self) {
        core().emit("flow", json!({ "p": self.path, "run": *self.state.lock().unwrap() }));
    }
    fn save(&self) {
        let s = self.state.lock().unwrap().clone();
        if let Err(e) = write_json(&runs_dir(&self.path).join(format!("{}.json", st(&s, "id"))), &s) {
            log(&format!("workflow log: {e}"));
        }
    }
    fn node(&self, id: &str, patch: Value) {
        {
            let mut s = self.state.lock().unwrap();
            if !s["nodes"][id].is_object() {
                s["nodes"][id] = json!({});
            }
            merge(&mut s["nodes"][id], patch);
        }
        self.emit();
    }
    fn log(&self, who: &str, what: &str) {
        if let Some(l) = self.state.lock().unwrap()["log"].as_array_mut() {
            l.push(json!({ "ts": now(), "who": who, "what": clip(what, 400) }));
            if l.len() > 400 {
                l.remove(0);
            }
        }
    }
    fn stopped(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }
}

/// What a finished step reports: pass, fail or error, and its text.
struct Out {
    how: &'static str,
    text: String,
    tokens: u64,
}

/// Edges that lead back to a step already on the path. They restart that step instead of being waited for.
fn back_edges(nodes: &[Value], edges: &[Value]) -> HashSet<usize> {
    fn visit(n: &str, edges: &[Value], on: &mut Vec<String>, seen: &mut HashSet<String>, back: &mut HashSet<usize>) {
        on.push(n.into());
        seen.insert(n.into());
        for (i, e) in edges.iter().enumerate().filter(|(_, e)| st(e, "from") == n) {
            let t = st(e, "to");
            if on.iter().any(|x| x == t) {
                back.insert(i);
            } else if !seen.contains(t) {
                visit(t, edges, on, seen, back);
            }
        }
        on.pop();
    }
    let (mut seen, mut back) = (HashSet::new(), HashSet::new());
    let roots = nodes.iter().filter(|n| !edges.iter().any(|e| st(e, "to") == st(n, "id")));
    for n in roots.chain(nodes.iter()) {
        if !seen.contains(st(n, "id")) {
            visit(st(n, "id"), edges, &mut vec![], &mut seen, &mut back);
        }
    }
    back
}

fn engine(r: &Arc<Run>, v: &Value, input: &str) -> (&'static str, String) {
    let (nodes, edges) = (v["nodes"].as_array().unwrap(), v["edges"].as_array().unwrap());
    let lim = |k: &str, d: &str| v["limits"][k].as_u64().unwrap_or_else(|| core().get(&format!("/workflows/{d}")).as_u64().unwrap_or(0)).max(1);
    let (max_steps, max_tokens, parallel) = (lim("steps", "maxSteps"), lim("tokens", "maxTokens"), lim("parallel", "parallel") as usize);
    let deadline = Instant::now() + Duration::from_secs(lim("minutes", "maxMinutes") * 60);
    let back = back_edges(nodes, edges);
    let find = |id: &str| nodes.iter().find(|n| st(n, "id") == id).unwrap();
    let mut edge: Vec<Option<bool>> = vec![None; edges.len()];
    let mut outs: HashMap<String, String> = HashMap::new();
    let mut visits: HashMap<String, u64> = HashMap::new();
    let mut ready: VecDeque<String> = nodes.iter().filter(|n| !edges.iter().enumerate().any(|(i, e)| !back.contains(&i) && st(e, "to") == st(n, "id"))).map(|n| st(n, "id").to_string()).collect();
    let (tx, rx) = channel::<(String, Out)>();
    let (mut running, mut steps, mut tokens, mut last, mut failed) = (0usize, 0u64, 0u64, String::new(), String::new());
    loop {
        while running < parallel && !ready.is_empty() && !r.stopped() {
            let id = ready.pop_front().unwrap();
            let n = find(&id).clone();
            let seen = visits.entry(id.clone()).or_default();
            *seen += 1;
            if *seen > n["maxVisits"].as_u64().unwrap_or(VISITS).clamp(1, 50) {
                stop_rest(r);
                return ("limit", format!("“{}” ran {} times, so the loop was stopped.", st(&n, "title"), *seen - 1));
            }
            steps += 1;
            if steps > max_steps {
                stop_rest(r);
                return ("limit", format!("Stopped after {max_steps} steps."));
            }
            let prev = edges.iter().enumerate().filter(|(i, e)| st(e, "to") == id && edge[*i] == Some(true)).filter_map(|(_, e)| outs.get(st(e, "from"))).cloned().collect::<Vec<_>>().join("\n\n");
            let names: Vec<(String, String)> = nodes.iter().filter_map(|n| outs.get(st(n, "id")).map(|o| (st(n, "title").to_lowercase(), o.clone()))).collect();
            let fill = { let (prev, input) = (prev.clone(), input.to_string()); move |t: &str| template(t, &input, &prev, &names) };
            r.node(&id, json!({ "status": "running", "title": n["title"], "start": now(), "end": null, "visits": *seen, "out": "", "error": "" }));
            r.state.lock().unwrap()["steps"] = json!(steps);
            r.log(st(&n, "title"), "Started");
            let (r2, tx, input) = (r.clone(), tx.clone(), input.to_string());
            running += 1;
            std::thread::spawn(move || { let o = step(&r2, &n, &fill, &prev, &input); let _ = tx.send((st(&n, "id").into(), o)); });
        }
        if running == 0 {
            break;
        }
        let (id, o) = match rx.recv_timeout(Duration::from_millis(500)) {
            Ok(x) => x,
            Err(RecvTimeoutError::Timeout) if Instant::now() < deadline => continue,
            _ => {
                stop_rest(r);
                return ("limit", "Stopped at the time limit.".into());
            }
        };
        running -= 1;
        let n = find(&id);
        tokens += o.tokens;
        r.state.lock().unwrap()["tokens"] = json!(tokens);
        r.node(&id, json!({ "status": if r.stopped() { "stopped" } else { o.how }, "end": now(), "out": clip(&o.text, 8000), "tokens": o.tokens }));
        r.log(st(n, "title"), &format!("{}: {}", o.how, o.text.lines().next().unwrap_or("")));
        r.save();
        if r.stopped() {
            if running == 0 {
                return ("stopped", "Stopped".into());
            }
            continue;
        }
        if tokens > max_tokens {
            stop_rest(r);
            return ("limit", format!("Stopped at the token limit ({max_tokens})."));
        }
        if o.how == "error" && !edges.iter().any(|e| st(e, "from") == id && st(e, "when") == "error") {
            failed = format!("{}: {}", st(n, "title"), o.text);
        }
        if o.how != "error" {
            last = o.text.clone();
        }
        outs.insert(id.clone(), o.text);
        // Settle the edges out of this step, then release steps whose inputs are all settled.
        let mut settle: VecDeque<(usize, bool)> = edges.iter().enumerate().filter(|(_, e)| st(e, "from") == id).map(|(i, e)| (i, match st(e, "when") { "always" => o.how != "error", w => w == o.how })).collect();
        while let Some((i, fired)) = settle.pop_front() {
            let to = st(&edges[i], "to").to_string();
            if back.contains(&i) {
                if fired {
                    // A new lap: everything after this point waits again.
                    let (mut q, mut seen) = (vec![to.clone()], HashSet::new());
                    while let Some(x) = q.pop() {
                        if seen.insert(x.clone()) {
                            for (j, e) in edges.iter().enumerate().filter(|(j, e)| st(e, "from") == x && !back.contains(j)) {
                                edge[j] = None;
                                q.push(st(e, "to").into());
                            }
                        }
                    }
                    edge[i] = Some(true);
                    ready.push_back(to);
                }
                continue;
            }
            edge[i] = Some(fired);
            let into: Vec<usize> = (0..edges.len()).filter(|j| !back.contains(j) && st(&edges[*j], "to") == to).collect();
            if st(find(&to), "join") == "any" {
                if fired && into.iter().filter(|j| edge[**j] == Some(true)).count() == 1 {
                    ready.push_back(to);
                }
                continue;
            }
            if into.iter().all(|j| edge[*j].is_some()) {
                if into.iter().any(|j| edge[*j] == Some(true)) {
                    ready.push_back(to);
                } else {
                    r.node(&to, json!({ "status": "skipped", "title": find(&to)["title"] }));
                    settle.extend((0..edges.len()).filter(|j| !back.contains(j) && st(&edges[*j], "from") == to).map(|j| (j, false)));
                }
            }
        }
    }
    if r.stopped() {
        return ("stopped", "Stopped".into());
    }
    if failed.is_empty() { ("done", last) } else { ("error", failed) }
}
fn stop_rest(r: &Run) {
    stop(&r.path);
}

/// Fills {{input}}, {{prev}}, {{date}}, {{time}} and {{step title}}. Filled text is not filled again.
fn template(t: &str, input: &str, prev: &str, names: &[(String, String)]) -> String {
    let (mut o, mut rest) = (String::new(), t);
    while let Some(i) = rest.find("{{") {
        let Some(e) = rest[i..].find("}}") else { break };
        o += &rest[..i];
        let k = rest[i + 2..i + e].trim().to_lowercase();
        match k.as_str() {
            "input" => o += input,
            "prev" => o += prev,
            "date" => o += &chrono::Local::now().format("%Y-%m-%d").to_string(),
            "time" => o += &chrono::Local::now().format("%H:%M").to_string(),
            _ => match names.iter().find(|n| n.0 == k) {
                Some(n) => o += &n.1,
                None => o += &rest[i..i + e + 2],
            },
        }
        rest = &rest[i + e + 2..];
    }
    o + rest
}

fn step(r: &Arc<Run>, n: &Value, fill: &dyn Fn(&str) -> String, prev: &str, input: &str) -> Out {
    let out = |how, text: String| Out { how, text, tokens: 0 };
    let own = |k: &str, d: &str| fill(if st(n, k).is_empty() { d } else { st(n, k) });
    match st(n, "type") {
        "input" => out("pass", if input.is_empty() { fill(st(n, "text")) } else { input.into() }),
        "schedule" | "join" => out("pass", if prev.is_empty() { input.into() } else { prev.into() }),
        "output" => out("pass", own("text", "{{prev}}")),
        "delay" => {
            let end = Instant::now() + Duration::from_secs(n["seconds"].as_u64().unwrap_or(1).min(86_400));
            while Instant::now() < end && !r.stopped() {
                std::thread::sleep(Duration::from_millis(100).min(end.saturating_duration_since(Instant::now())));
            }
            out("pass", prev.into())
        }
        "decision" => {
            let (a, b) = (own("of", "{{prev}}"), fill(st(n, "value")));
            let (la, lb) = (a.to_lowercase(), b.to_lowercase());
            let num = |s: &str| s.split(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-')).find_map(|x| x.parse::<f64>().ok());
            let yes = match st(n, "test") {
                "equals" => la.trim() == lb.trim(),
                "empty" => a.trim().is_empty(),
                "starts" => la.trim_start().starts_with(lb.trim()),
                "more" => matches!((num(&a), num(&b)), (Some(a), Some(b)) if a > b),
                "less" => matches!((num(&a), num(&b)), (Some(a), Some(b)) if a < b),
                _ => !lb.is_empty() && la.contains(&lb),
            };
            out(if yes != (n["not"] == true) { "pass" } else { "fail" }, a)
        }
        "approval" => {
            let id = st(n, "id");
            let (tx, rx) = channel();
            r.asks.lock().unwrap().insert(id.into(), tx);
            let t = own("text", "{{prev}}");
            r.node(id, json!({ "status": "waiting", "out": clip(&t, 8000) }));
            notify("ask", &format!("{} needs your approval", vault::stem(&r.path)), &t, &r.path, false);
            match rx.recv() { Ok(true) => out("pass", prev.into()), Ok(false) => out("fail", prev.into()), Err(_) => out("error", "Stopped".into()) }
        }
        "note" => match write_note(&fill(st(n, "path")), &own("text", "{{prev}}"), st(n, "mode"), &r.path) { Ok(p) => out("pass", p), Err(e) => out("error", e) },
        "card" => {
            let t = own("text", "{{prev}}");
            let data = serde_json::from_str::<Value>(t.trim().trim_start_matches("```json").trim_matches('`').trim()).ok().filter(Value::is_object).unwrap_or(json!({ "text": t, "updated": now() }));
            match crate::web::card_set(st(n, "path"), data) { Ok(_) => out("pass", t), Err(e) => out("error", e) }
        }
        "agent" => agent(r, n, &own("prompt", "{{prev}}")),
        t => out("error", format!("Unknown step “{t}”")),
    }
}
fn write_note(path: &str, text: &str, mode: &str, flow: &str) -> Res<String> {
    let path = path.trim().trim_matches('/');
    let path = if path.is_empty() { format!("{} result", vault::stem(flow)) } else { path.trim_end_matches(".md").into() };
    let full = if path.contains('/') || vault::dir_of(flow).is_empty() { format!("{path}.md") } else { format!("{}/{path}.md", vault::dir_of(flow)) };
    let f = vault::safe(&full)?;
    if !f.exists() || mode == "new" {
        return vault::create(&vault::dir_of(&full), &vault::stem(&full), ".md", text);
    }
    let old = fs::read_to_string(&f).unwrap_or_default();
    vault::keep(&full)?;
    vault::save(&full, &if mode == "replace" { text.to_string() } else { format!("{}\n\n{text}", old.trim_end()) }, None)?;
    Ok(full)
}
fn agent(r: &Arc<Run>, n: &Value, prompt: &str) -> Out {
    let err = |e: String| Out { how: "error", text: e, tokens: 0 };
    let name = vault::clean_name(&format!("{} - {}", vault::stem(&r.path), st(n, "title")));
    let dir = [vault::dir_of(&r.path), "Workflow chats".into()].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("/");
    let chosen = st(n, "chat");
    let p = if chosen.is_empty() { format!("{dir}/{name}.chat") } else { chosen.into() };
    // Permission never goes above what the step says, and steps can't start agents of their own.
    let opts = json!({ "provider": n["provider"], "model": n["model"], "permission": if st(n, "permission").is_empty() { "read" } else { st(n, "permission") }, "cwd": n["cwd"], "effort": n["effort"], "spawned": true });
    let c = match vault::safe(&p).map(|f| f.exists()) {
        Ok(true) => agents::get(&p),
        Ok(false) if chosen.is_empty() => agents::new_chat(&dir, &name, &opts).and_then(|p| agents::get(&p)),
        _ => Err(format!("The chat “{p}” is missing")),
    };
    let c = match c { Ok(c) => c, Err(e) => return err(e) };
    // Once you add an agent to a step's own chat it is a group, and its members have settings of their own.
    if chosen.is_empty() && !c.is_group() {
        let m = c.meta();
        let mut patch = json!({});
        for k in ["provider", "model", "permission", "cwd", "effort"] {
            if !st(&opts, k).is_empty() && opts[k] != m[k] {
                patch[k] = opts[k].clone();
            }
        }
        // The provider goes first, because changing it resets the model.
        if let Some(x) = patch.get("provider").cloned() {
            let _ = c.set(json!({ "provider": x }));
            patch["model"] = json!(st(&opts, "model"));
        }
        if let Err(e) = c.set(patch) {
            return err(e);
        }
    }
    r.chats.lock().unwrap().insert(c.id.clone());
    r.node(st(n, "id"), json!({ "chat": c.path() }));
    let tries = n["retries"].as_u64().unwrap_or(0).min(5) + 1;
    let limit = Duration::from_secs(n["minutes"].as_u64().unwrap_or(20).clamp(1, 240) * 60);
    let (mut tokens, mut last) = (0, String::new());
    for i in 0..tries {
        if r.stopped() {
            return err("Stopped".into());
        }
        if i > 0 {
            r.log(st(n, "title"), &format!("Trying again ({i} of {}): {last}", tries - 1));
            std::thread::sleep(Duration::from_secs(2 * i));
        }
        let rx = match c.ask(Prompt { text: prompt.into(), from: vault::stem(&r.path), fresh: n["keep"] != true && chosen.is_empty(), ..Default::default() }) { Ok(x) => x, Err(e) => return err(e) };
        match rx.recv_timeout(limit) {
            Ok(e) => {
                tokens += e.tokens;
                if e.ok {
                    // An agent can judge: a last line of FAIL takes the “fail” path.
                    let verdict = e.text.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").to_uppercase();
                    let fail = verdict.trim_matches(|c: char| !c.is_alphanumeric()).starts_with("FAIL");
                    return Out { how: if fail { "fail" } else { "pass" }, text: e.text, tokens };
                }
                if e.stopped {
                    return Out { how: "error", text: "Stopped".into(), tokens };
                }
                last = e.error;
            }
            Err(_) => {
                c.stop();
                last = "It took too long".into();
            }
        }
    }
    Out { how: "error", text: last, tokens }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn templates_fill_once() {
        let n = vec![("plan".to_string(), "P {{input}}".to_string())];
        assert_eq!(template("{{ Input }} {{prev}} {{Plan}} {{nope}} {{", "i", "p", &n), "i p P {{input}} {{nope}} {{");
    }
    #[test]
    fn finds_loops() {
        let n: Vec<Value> = ["a", "b", "c"].iter().map(|i| json!({ "id": i })).collect();
        let e = vec![json!({ "from": "a", "to": "b" }), json!({ "from": "b", "to": "c" }), json!({ "from": "c", "to": "b" })];
        assert_eq!(back_edges(&n, &e), HashSet::from([2]));
    }
    #[test]
    fn refuses_broken_graphs() {
        assert!(tidy(&mut json!({ "nodes": [] })).is_err());
        assert!(tidy(&mut json!({ "nodes": [{ "id": "a", "type": "shell" }] })).is_err());
        assert!(tidy(&mut json!({ "nodes": [{ "id": "a", "type": "input" }], "edges": [{ "from": "a", "to": "z" }] })).is_err());
        let mut ok = json!({ "nodes": [{ "id": "a", "type": "input" }] });
        tidy(&mut ok).unwrap();
        assert_eq!(ok["nodes"][0]["title"], "Input");
    }
}
