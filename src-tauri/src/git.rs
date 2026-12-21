//! Git through the user's own installation: status, diffs, worktrees and per-turn snapshots.
use crate::store::*;
use serde_json::{json, Value};
use std::{fs, io::Write, path::{Path, PathBuf}, process::Stdio};

/// Git for Windows puts a launcher on PATH that takes four times as long as Git itself.
fn exe() -> &'static (PathBuf, Option<std::ffi::OsString>) {
    static EXE: std::sync::OnceLock<(PathBuf, Option<std::ffi::OsString>)> = std::sync::OnceLock::new();
    EXE.get_or_init(|| {
        let Some(g) = which("git") else { return ("git".into(), None) };
        let root = g.parent().filter(|d| d.ends_with("cmd")).and_then(Path::parent);
        match root.map(|r| (r.join("mingw64/bin/git.exe"), r.join("usr/bin"))).filter(|(r, _)| r.is_file()) {
            Some((r, u)) => {
                // The launcher also adds these folders, which filters and hooks may need.
                let mut p = vec![r.parent().unwrap().to_path_buf(), u];
                p.extend(std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default());
                (r, std::env::join_paths(p).ok())
            }
            None => (g, None),
        }
    })
}
fn run_env(cwd: &Path, args: &[&str], env: &[(&str, String)], input: Option<&[u8]>) -> Res<Vec<u8>> {
    let (exe, path) = exe();
    let mut c = cmd(exe);
    if let Some(p) = path { c.env("PATH", p); }
    c.current_dir(cwd).args(["-c", "core.quotepath=off"]).args(args).env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    for (k, v) in env { c.env(k, v); }
    let mut ch = c.spawn().map_err(|e| format!("Git could not start: {e}"))?;
    let mut si = ch.stdin.take().unwrap();
    let data = input.map(|b| b.to_vec());
    let t = std::thread::spawn(move || { if let Some(d) = data { let _ = si.write_all(&d); } });
    let o = ch.wait_with_output().map_err(|e| e.to_string())?;
    let _ = t.join();
    if o.status.success() { Ok(o.stdout) } else { Err(String::from_utf8_lossy(&o.stderr).trim().to_string()) }
}
fn run(cwd: &Path, args: &[&str]) -> Res<String> { run_env(cwd, args, &[], None).map(|b| String::from_utf8_lossy(&b).into()) }
pub fn top(cwd: &Path) -> Option<PathBuf> { run(cwd, &["rev-parse", "--show-toplevel"]).ok().map(|s| PathBuf::from(s.trim())).filter(|p| p.is_dir()) }

pub fn status(cwd: &str) -> Res {
    let d = Path::new(cwd);
    let Some(t) = top(d) else { return Ok(json!({ "repo": false })) };
    let out = run(&t, &["status", "--porcelain=v1", "-b", "-z", "-uall"])?;
    let mut it = out.split('\0');
    let head = it.next().unwrap_or("").trim_start_matches("## ").to_string();
    let mut files = vec![];
    while let Some(l) = it.next() {
        if l.len() < 4 { continue }
        let (xy, p) = l.split_at(3);
        if xy.starts_with(['R', 'C']) { it.next(); }
        files.push(json!({ "x": xy.trim(), "p": p }));
        if files.len() >= 2000 { break }
    }
    let branches = run(&t, &["branch", "--format=%(refname:short)"]).unwrap_or_default();
    let branch = head.trim_start_matches("No commits yet on ").split("...").next().unwrap_or("").to_string();
    Ok(json!({ "repo": true, "root": t.to_string_lossy(), "branch": branch, "track": head, "files": files, "branches": branches.lines().collect::<Vec<_>>() }))
}
pub fn diff(cwd: &str, path: &str) -> Res<String> {
    let t = top(Path::new(cwd)).ok_or("Not a Git repository")?;
    let tree = snapshot(&t)?.ok_or("Could not read the folder")?;
    let base = run(&t, &["rev-parse", "HEAD^{tree}"]).map(|s| s.trim().to_string()).unwrap_or(EMPTY.into());
    diff_trees(&t, &base, &tree, path)
}
const EMPTY: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
pub fn switch(cwd: &str, branch: &str, create: bool) -> Res {
    let d = Path::new(cwd);
    if branch.starts_with('-') { return Err("Not a branch name".into()) }
    // Git itself refuses when this would overwrite uncommitted work.
    if create { run(d, &["switch", "-c", branch])?; } else { run(d, &["switch", branch])?; }
    status(cwd)
}

/// Where snapshots of `cwd` are stored. Repositories use their own object store; small plain
/// folders use a private one in the app's data folder, so nothing is added to them.
struct Snap { top: PathBuf, env: Vec<(&'static str, String)>, index: PathBuf }
fn snap(cwd: &Path) -> Res<Option<Snap>> {
    let tmp = core().data.join("tmp");
    fs::create_dir_all(&tmp).map_err(|e| e.to_string())?;
    let index = tmp.join(format!("index-{}", rand_hex(6)));
    if let Some(t) = top(cwd) {
        if let Ok(p) = run(&t, &["rev-parse", "--git-path", "index"]) { let _ = fs::copy(t.join(p.trim()), &index); }
        return Ok(Some(Snap { top: t, env: vec![("GIT_INDEX_FILE", index.to_string_lossy().into())], index }));
    }
    if cwd.starts_with(crate::vault::root()) || !small(cwd, 3000) { return Ok(None) }
    let gd = core().data.join("shadow").join(crate::vault::key(&cwd.to_string_lossy()));
    if !gd.join("HEAD").exists() { fs::create_dir_all(&gd).map_err(|e| e.to_string())?; run(&gd, &["init", "--bare", "-q", "."])?; }
    let excl = gd.join("info/exclude");
    let _ = fs::create_dir_all(gd.join("info"));
    let _ = fs::write(excl, "node_modules\n.venv\nvenv\ntarget\ndist\n__pycache__\n.env\n");
    Ok(Some(Snap { top: cwd.into(), env: vec![("GIT_DIR", gd.to_string_lossy().into()), ("GIT_WORK_TREE", cwd.to_string_lossy().into()), ("GIT_INDEX_FILE", index.to_string_lossy().into())], index }))
}
fn small(d: &Path, cap: usize) -> bool {
    let (mut n, mut stack) = (0, vec![d.to_path_buf()]);
    while let Some(x) = stack.pop() {
        for e in fs::read_dir(&x).into_iter().flatten().flatten() {
            let name = e.file_name(); let name = name.to_string_lossy();
            if matches!(&*name, "node_modules" | ".venv" | "venv" | "target" | "dist" | "__pycache__") { continue }
            n += 1;
            if n > cap || e.metadata().map(|m| m.len() > 50_000_000).unwrap_or(false) { return false }
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) { stack.push(e.path()); }
        }
    }
    true
}
/// Records the folder as a Git tree without touching the user's index, branches or stash.
pub fn snapshot(cwd: &Path) -> Res<Option<String>> {
    let Some(s) = snap(cwd)? else { return Ok(None) };
    let r = run_env(&s.top, &["add", "-A", "."], &s.env, None).and_then(|_| run_env(&s.top, &["write-tree"], &s.env, None));
    let _ = fs::remove_file(&s.index);
    r.map(|b| Some(String::from_utf8_lossy(&b).trim().to_string()))
}
fn envs(cwd: &Path) -> Res<(PathBuf, Vec<(&'static str, String)>)> { snap(cwd)?.map(|s| { let _ = fs::remove_file(&s.index); (s.top, s.env.into_iter().filter(|e| e.0 != "GIT_INDEX_FILE").collect()) }).ok_or("This folder has no snapshots".into()) }
fn diff_trees(cwd: &Path, a: &str, b: &str, path: &str) -> Res<String> { let one = [path.to_string()]; diff_files(cwd, a, b, if path.is_empty() { &[] } else { &one }) }
fn diff_files(cwd: &Path, a: &str, b: &str, paths: &[String]) -> Res<String> {
    let (t, e) = envs(cwd)?;
    let mut args = vec!["diff", "--no-color", "--no-ext-diff", a, b];
    // So many names would not fit in one command line.
    if !paths.is_empty() && paths.len() < 200 { args.push("--"); args.extend(paths.iter().map(String::as_str)); }
    run_env(&t, &args, &e, None).map(|o| clip(&String::from_utf8_lossy(&o), 400_000))
}
pub fn tree_diff(cwd: &str, a: &str, b: &str, paths: &[String]) -> Res<String> { sha_ok(a)?; sha_ok(b)?; diff_files(Path::new(cwd), a, b, paths) }
fn sha_ok(s: &str) -> Res<()> { if s.len() >= 40 && s.chars().all(|c| c.is_ascii_hexdigit()) { Ok(()) } else { Err("Unknown snapshot".into()) } }
pub fn changes(cwd: &Path, a: &str, b: &str) -> Res<Vec<Value>> {
    if a == b { return Ok(vec![]) }
    let (t, e) = envs(cwd)?;
    let o = run_env(&t, &["diff", "--numstat", "--no-renames", "-z", a, b], &e, None)?;
    let s = run_env(&t, &["diff", "--name-status", "--no-renames", "-z", a, b], &e, None)?;
    let s = String::from_utf8_lossy(&s).to_string();
    let parts: Vec<&str> = s.split('\0').collect();
    Ok(String::from_utf8_lossy(&o).split('\0').filter_map(|l| {
        let mut f = l.splitn(3, '\t');
        let (add, del, p) = (f.next()?, f.next()?, f.next()?);
        let x = parts.chunks(2).find(|c| c.get(1) == Some(&p)).map(|c| c[0]).unwrap_or("M");
        Some(json!({ "p": p, "x": x, "add": add.parse::<u64>().unwrap_or(0), "del": del.parse::<u64>().unwrap_or(0) }))
    }).take(500).collect())
}
/// One file as it was in a snapshot, with the line endings it has on disk.
pub fn blob(cwd: &Path, tree: &str, path: &str) -> Option<Vec<u8>> {
    let (t, e) = envs(cwd).ok()?;
    run_env(&t, &["cat-file", "--filters", &format!("{tree}:{path}")], &e, None).ok()
}
/// Puts files back from `to` where they still look like `from`. Files edited since are left alone and reported.
/// With `only`, other files are not touched, because someone else changed them.
pub fn revert(cwd: &str, from: &str, to: &str, only: Option<&[String]>) -> Res {
    sha_ok(from)?; sha_ok(to)?;
    let c = Path::new(cwd);
    let (t, e) = envs(c)?;
    let (mut done, mut kept) = (vec![], vec![]);
    let blob = |tree: &str, p: &str| run_env(&t, &["rev-parse", "--verify", "-q", &format!("{tree}:{p}")], &e, None).ok().map(|b| String::from_utf8_lossy(&b).trim().to_string());
    for f in changes(c, from, to)? {
        let p = st(&f, "p").to_string();
        if only.is_some_and(|o| !o.contains(&p)) { continue }
        let path = crate::vault::safe_in(&t, &p)?;
        let cur = path.is_file().then(|| run_env(&t, &["hash-object", "--", &p], &e, None).ok().map(|b| String::from_utf8_lossy(&b).trim().to_string())).flatten();
        if cur != blob(from, &p) { kept.push(p); continue }
        match blob(to, &p) {
            Some(_) => atomic_write(&path, &run_env(&t, &["cat-file", "--filters", &format!("{to}:{p}")], &e, None)?)?,
            None => fs::remove_file(&path).map_err(|e| e.to_string())?,
        }
        done.push(p);
    }
    Ok(json!({ "done": done, "kept": kept }))
}

// A chat's own copy of a repository: a worktree on its own branch.
pub fn isolate(cwd: &str, name: &str, id: &str) -> Res {
    let t = top(Path::new(cwd)).ok_or("This folder is not a Git repository, so it can't have its own copy.")?;
    let base = run(&t, &["rev-parse", "HEAD"]).map_err(|_| "Make a first commit, then try again.")?.trim().to_string();
    let slug: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect::<String>().split('-').filter(|s| !s.is_empty()).take(5).collect::<Vec<_>>().join("-");
    let branch = format!("switchyard/{}{}", if slug.is_empty() { String::new() } else { slug + "-" }, &id[..6.min(id.len())]);
    let dir = format!("{}-{}", t.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(), &id[..8.min(id.len())]);
    // The branch of an earlier copy stays, because it can hold commits. So the next copy gets a number.
    let nth = |i: usize| if i == 1 { String::new() } else { format!("-{i}") };
    let (branch, dir) = (1..)
        .map(|i| (format!("{branch}{}", nth(i)), core().data.join("worktrees").join(format!("{dir}{}", nth(i)))))
        .find(|(b, d)| !d.exists() && run(&t, &["rev-parse", "--verify", "--quiet", &format!("refs/heads/{b}")]).is_err())
        .unwrap();
    fs::create_dir_all(dir.parent().unwrap()).map_err(|e| e.to_string())?;
    run(&t, &["worktree", "add", "-b", &branch, &dir.to_string_lossy(), &base])?;
    Ok(json!({ "repo": t.to_string_lossy(), "dir": dir.to_string_lossy(), "branch": branch, "base": base }))
}
fn iso_base(iso: &Value) -> &str { let a = st(iso, "applied"); if a.is_empty() { st(iso, "base") } else { a } }
pub fn iso_review(iso: &Value) -> Res {
    let d = Path::new(st(iso, "dir"));
    let tree = snapshot(d)?.ok_or("The copy is gone")?;
    let base = run(d, &["rev-parse", &format!("{}^{{tree}}", iso_base(iso))])?.trim().to_string();
    Ok(json!({ "files": changes(d, &base, &tree)?, "diff": diff_trees(d, &base, &tree, "")?, "tree": tree, "base": base }))
}
/// Brings chosen changes into the original folder, uncommitted. Nothing is written unless all of it applies.
pub fn iso_apply(iso: &Value, files: &[String]) -> Res<String> {
    let d = Path::new(st(iso, "dir"));
    let r = iso_review(iso)?;
    let (base, tree) = (st(&r, "base"), st(&r, "tree"));
    let mut a = vec!["diff", "--binary", "--no-renames", base, tree, "--"];
    a.extend(files.iter().map(String::as_str));
    let patch = run_env(d, &a, &[], None)?;
    if patch.is_empty() { return Err("There is nothing new to bring in.".into()) }
    let repo = Path::new(st(iso, "repo"));
    run_env(repo, &["apply", "--check", "--whitespace=nowarn", "-"], &[], Some(&patch)).map_err(|e| format!("Your folder has changes that clash with these, so nothing was changed.\n{e}"))?;
    run_env(repo, &["apply", "--whitespace=nowarn", "-"], &[], Some(&patch))?;
    // Remember exactly what was taken, so files left out still show up next time.
    let index = core().data.join("tmp").join(format!("index-{}", rand_hex(6)));
    let env = [("GIT_INDEX_FILE", index.to_string_lossy().to_string())];
    let t = run_env(d, &["read-tree", base], &env, None).and_then(|_| run_env(d, &["apply", "--cached", "--whitespace=nowarn", "-"], &env, Some(&patch))).and_then(|_| run_env(d, &["write-tree"], &env, None));
    let _ = fs::remove_file(&index);
    t.map(|b| String::from_utf8_lossy(&b).trim().to_string())
}
pub fn iso_diff(iso: &Value, path: &str) -> Res<String> {
    let d = Path::new(st(iso, "dir"));
    let t = snapshot(d)?.ok_or("Could not read the copy")?;
    let base = run(d, &["rev-parse", &format!("{}^{{tree}}", st(iso, "base"))])?;
    diff_trees(d, base.trim(), &t, path)
}
/// Commits only the named files. Other changes, staged or not, stay as they are.
pub fn commit(cwd: &str, files: &[String], msg: &str) -> Res<String> {
    let t = top(Path::new(cwd)).ok_or("Not a Git repository")?;
    if files.is_empty() { return Err("Pick the files to commit".into()) }
    let mut add = vec!["add", "--"]; add.extend(files.iter().map(|f| f.as_str()));
    run(&t, &add)?;
    let mut c = vec!["commit", "-m", msg, "--only", "--"]; c.extend(files.iter().map(|f| f.as_str()));
    run(&t, &c)
}
pub fn iso_commit(iso: &Value, msg: &str) -> Res<String> { let d = Path::new(st(iso, "dir")); run(d, &["add", "-A"])?; run(d, &["commit", "-m", msg]) }
/// Removes the copy. Its branch stays, so committed work is never lost.
pub fn iso_end(iso: &Value, discard: bool) -> Res<()> {
    let d = Path::new(st(iso, "dir"));
    if d.exists() {
        // Work is safe when it was committed here or already brought into the original folder.
        let safe = discard || run(d, &["status", "--porcelain"])?.trim().is_empty() || iso_review(iso)?["files"].as_array().is_some_and(|f| f.is_empty());
        if !safe { return Err("DIRTY".into()) }
        run(Path::new(st(iso, "repo")), &["worktree", "remove", "--force", st(iso, "dir")])?;
    }
    Ok(())
}
