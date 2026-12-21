import { test, ok, bad, eq, is, until, chat, send, look, asked, idle, said, done, raw, S, proj, vault, data, p } from "./kit.mjs";
import fs from "node:fs";
import path from "node:path";
import https from "node:https";
import { execFileSync } from "node:child_process";
const git = (...a) => execFileSync("git", ["-C", proj, ...a], { encoding: "utf8" }).trim();
const T = "Work " + Date.now().toString(36); // a fresh folder each run
const mk = (name, ext, text = "") => ok("create", { dir: T, name, ext, text });
const rd = async (x) => (await ok("read", { p: x })).text;
await ok("create", { dir: "", name: T, ext: "", text: "" });

// ---- vault
await test("vault", "create, save, rename, duplicate", async () => {
  const a = await mk("One", ".md", "hello");
  eq(a, T + "/One.md");
  const r = await ok("read", { p: a });
  const m = await ok("save", { p: a, text: "hello 2", base: r.m });
  is(m >= r.m, "new time");
  eq(fs.readFileSync(vault + "/" + a, "utf8"), "hello 2");
  const b = await ok("rename", { from: a, to: T + "/Two.md" });
  eq(b, T + "/Two.md");
  const d = await ok("duplicate", { p: b });
  eq(await rd(d), "hello 2");
  is(d !== b, d);
});
await test("vault", "a file changed by another program is not overwritten", async () => {
  const a = await mk("Clash", ".md", "v1");
  const r = await ok("read", { p: a });
  await p.sleep(30);
  fs.writeFileSync(vault + "/" + a, "changed outside");
  eq(await bad("save", { p: a, text: "mine", base: r.m }), "CONFLICT");
  eq(fs.readFileSync(vault + "/" + a, "utf8"), "changed outside");
});
await test("vault", "outside changes are noticed", async () => {
  fs.writeFileSync(`${vault}/${T}/Dropped in.md`, "x");
  const t = Date.now();
  await until(async () => p.ev(`[...document.querySelectorAll(".tree .item")].length>0`), 3000);
  await until(async () => (await ok("tree")).some((i) => i.p === T + "/Dropped in.md"), 5000, "file in tree");
  return `${Date.now() - t} ms`;
});
await test("vault", "paths can't leave the vault", async () => {
  for (const x of ["../out.md", "..\\out.md", "C:/Windows/win.ini", "/etc/passwd", "a/../../out.md", "x:stream"]) await bad("read", { p: x });
  await bad("save", { p: "../run-out.md", text: "x" });
  await bad("rename", { from: T + "/Two.md", to: "../Two.md" });
  execFileSync("cmd", ["/c", "mklink", "/J", path.win32.normalize(`${vault}/${T}/jump`), path.win32.normalize(proj)]);
  const e = await bad("read", { p: T + "/jump/README.md" });
  fs.rmdirSync(`${vault}/${T}/jump`);
  return e;
});
await test("vault", "trash and restore", async () => {
  const a = await mk("Bin me", ".md", "keep");
  const id = await ok("trash", { p: a });
  is(!fs.existsSync(vault + "/" + a), "gone");
  is(
    (await ok("trash_list")).some((i) => i.id === id),
    "listed",
  );
  eq(await ok("restore", { id }), a);
  eq(await rd(a), "keep");
});
await test("vault", "search: names, text, chats, trash", async () => {
  await mk("Zebra crossing", ".md", "walk");
  await mk("Other", ".md", "there is a quokka here");
  const t = Date.now();
  is((await ok("search", { q: "zebra" }))[0]?.p.includes("Zebra"), "name");
  is(
    (await ok("search", { q: "quokka" })).some((h) => h.x?.includes("quokka")),
    "text",
  );
  is(
    (await ok("search", { q: "codex says" })).some((h) => h.k === "chat"),
    "chat text",
  );
  return `${Date.now() - t} ms for three searches`;
});
await test("vault", "backup and import to a new folder", async () => {
  const zip = S + "/run/backup.zip",
    into = S + "/run/imported";
  fs.rmSync(zip, { force: true });
  fs.rmSync(into, { recursive: true, force: true });
  await ok("vault_export", { to: zip, chats: true });
  await ok("vault_import", { zip, into });
  eq(fs.readFileSync(`${into}/${T}/Two.md`, "utf8"), "hello 2");
  is(fs.readdirSync(into + "/.switchyard/chats").length > 5, "chats included");
  await bad("vault_import", { zip, into });
  fs.rmSync(into, { recursive: true, force: true });
  const n = fs.statSync(zip).size;
  await ok("vault_export", { to: zip, chats: false });
  is(fs.statSync(zip).size < n, "smaller without chats");
  fs.rmSync(zip);
  return n + " bytes";
});

// ---- project files and git
await test("files", "list, read, new, save, rename, find", async () => {
  const l = await ok("fs_list", { cwd: proj, path: "" });
  is(
    l.some((x) => x.n === "README.md"),
    "README",
  );
  await ok("fs_new", { cwd: proj, path: "tmp/new.txt" });
  const r = await ok("fs_read", { cwd: proj, path: "tmp/new.txt" });
  await ok("fs_save", { cwd: proj, path: "tmp/new.txt", text: "hi", base: r.m });
  await ok("fs_rename", { cwd: proj, path: "tmp/new.txt", to: "tmp/old.txt" });
  eq(fs.readFileSync(proj + "/tmp/old.txt", "utf8"), "hi");
  is((await ok("fs_find", { cwd: proj, q: "old" })).length > 0, "find");
});
await test("files", "can't leave the project", async () => {
  await bad("fs_read", { cwd: proj, path: "../data/settings.json" });
  await bad("fs_save", { cwd: proj, path: "../x.txt", text: "x" });
  await bad("fs_delete", { cwd: proj, path: "" });
  return await bad("fs_read", { cwd: proj, path: "C:/Windows/win.ini" });
});
await test("files", "delete goes to the Windows Recycle Bin", async () => {
  await ok("fs_delete", { cwd: proj, path: "tmp" });
  is(!fs.existsSync(proj + "/tmp"), "gone from the folder");
});
await test("git", "status, diff, commit only the chosen files", async () => {
  fs.writeFileSync(proj + "/a.txt", "a" + Date.now() + "\n");
  fs.writeFileSync(proj + "/b.txt", "b\n");
  const s = await ok("git_status", { cwd: proj });
  is(s.files.some((f) => f.p === "a.txt") && s.files.some((f) => f.p === "b.txt"), "both listed");
  is((await ok("git_diff", { cwd: proj, path: "a.txt" })).includes("+a"), "diff");
  await ok("git_commit", { cwd: proj, files: ["a.txt"], message: "Add a" });
  eq(git("show", "--name-only", "--format=%s", "HEAD").split(/\s*\n\s*/), ["Add a", "a.txt"]);
  is(git("status", "--porcelain").includes("?? b.txt"), "b untouched");
});
await test("git", "branches", async () => {
  const was = git("branch", "--show-current");
  await ok("git_switch", { cwd: proj, branch: "try-" + T.slice(5), create: true });
  eq(git("branch", "--show-current"), "try-" + T.slice(5));
  await ok("git_switch", { cwd: proj, branch: was });
  await bad("git_switch", { cwd: proj, branch: "--orphan" });
});
await test("git", "separate copy for an agent: review, apply part, end", async () => {
  const c = await chat("Iso " + T, { provider: "claude", permission: "edits" });
  const iso = await ok("chat_isolate", { p: c });
  is(iso.dir !== proj, iso.dir);
  fs.rmSync(proj + "/claude.txt", { force: true });
  await send(c, "write");
  await idle(c);
  is(!fs.existsSync(proj + "/claude.txt"), "original untouched");
  is(fs.existsSync(iso.dir + "/claude.txt"), "in the copy");
  fs.writeFileSync(iso.dir + "/second.txt", "2\n");
  const r = await ok("iso_review", { p: c });
  eq(r.files.map((f) => f.p).sort(), ["claude.txt", "second.txt"]);
  eq(await bad("iso_end", { p: c }), "DIRTY");
  await ok("iso_apply", { p: c, files: ["claude.txt"] });
  eq(fs.readFileSync(proj + "/claude.txt", "utf8"), "ready");
  is(!fs.existsSync(proj + "/second.txt"), "only the chosen file");
  eq(await bad("iso_end", { p: c }), "DIRTY");
  await ok("iso_commit", { p: c, message: "Copy work" });
  await ok("iso_end", { p: c });
  is(!fs.existsSync(iso.dir), "copy removed");
  is(git("branch", "--list", iso.branch).length > 0, "branch kept");
  eq((await look(c)).cwd.replaceAll("\\", "/"), proj.replaceAll("\\", "/"));
});
await test("git", "removing a copy waits until bringing in is finished, so nothing is called lost", async () => {
  const c = await chat("Race " + T, { provider: "claude", permission: "edits" });
  for (let i = 0; i < 4; i++) {
    const iso = await ok("chat_isolate", { p: c });
    const f = `race-${i}.txt`;
    fs.writeFileSync(`${iso.dir}/${f}`, "x\n");
    const apply = ok("iso_apply", { p: c, files: [f] });
    // As soon as the file is there, which is before the app has noted what it took.
    await until(() => fs.existsSync(`${proj}/${f}`), 8000, "the file");
    const ends = await p.rpc("iso_end", { p: c });
    await apply;
    fs.rmSync(`${proj}/${f}`, { force: true });
    eq(ends, { ok: null }, "round " + i);
    is(!(await look(c)).meta.iso, "the copy stays gone");
  }
});
await test("git", "two agents in separate copies don't touch each other", async () => {
  const cs = [
    await chat("IsoA " + T, { provider: "claude", permission: "edits" }),
    await chat("IsoB " + T, { provider: "claude", permission: "edits" }),
  ];
  const isos = [];
  for (const c of cs) isos.push(await ok("chat_isolate", { p: c }));
  await Promise.all(cs.map((c) => send(c, "write")));
  for (const c of cs) await idle(c);
  is(isos[0].dir !== isos[1].dir, "different folders");
  for (const i of isos) is(fs.existsSync(i.dir + "/claude.txt"), i.dir);
  for (const c of cs) await ok("iso_end", { p: c, discard: true });
});

// ---- terminals
const tail = async (id) => Buffer.from((await ok("term_tail", { id })) || "", "base64").toString("utf8");
const shells = await ok("shells");
for (const s of shells)
  await test("terminal", s.name + " runs a command and keeps colour codes", async () => {
    const t = await ok("term_open", { cwd: proj, shell: s.id, title: "", cols: 100, rows: 30 });
    await until(async () => (await tail(t.id)).length > 10, 20000, "a prompt");
    const line =
      s.id === "cmd"
        ? "echo mark%RANDOM%mark & cd"
        : s.id === "bash"
          ? "printf '\\033[31mred\\033[0m\\n'; echo mark$((40+2))mark; pwd"
          : 'Write-Host "red" -ForegroundColor Red; "mark$(40+2)mark"; (pwd).Path';
    await ok("term_write", { id: t.id, data: line + "\r" });
    await until(async () => /mark\d+mark/.test(await tail(t.id)), 20000, "output");
    const o = await tail(t.id);
    is(o.includes("proj"), "starts in the project");
    is(/\x1b\[/.test(o), "ANSI codes");
    await ok("term_resize", { id: t.id, cols: 60, rows: 20 });
    await ok("term_close", { id: t.id });
    await until(async () => !(await ok("terms")).some((x) => x.id === t.id), 5000, "closed");
  });
await test("terminal", "a lot of output: history stays bounded, app stays quick", async () => {
  const t = await ok("term_open", { cwd: proj, shell: "cmd", title: "", cols: 100, rows: 30 });
  await ok("term_write", { id: t.id, data: "for /L %i in (1,1,30000) do @echo line %i xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\r" });
  let worst = 0;
  await until(
    async () => {
      const a = Date.now();
      await ok("terms");
      worst = Math.max(worst, Date.now() - a);
      return (await tail(t.id)).includes("line 30000 ");
    },
    60000,
    "the last line",
  );
  const n = (await tail(t.id)).length;
  is(n < 1_500_000, n);
  await ok("term_close", { id: t.id });
  return `${n} characters kept, slowest reply ${worst} ms`;
});

// ---- workflows
const flow = (name, nodes, edges, limits = {}) =>
  ok("create", {
    dir: T,
    name,
    ext: ".flow",
    text: JSON.stringify({
      v: 1,
      nodes: nodes.map((n, i) => ({ x: 60 + i * 280, y: 80, title: n.id, ...n })),
      edges: edges.map(([from, to, when = "always"], i) => ({ id: "e" + i, from, to, when })),
      limits,
    }),
  });
const ran = async (f, ms = 30000) =>
  until(
    async () => {
      const r = (await ok("flow_runs", { p: f }))[0];
      return r && r.status !== "running" && r;
    },
    ms,
    "the run to end",
  );
await test("workflow", "sequence with an agent, a note and an output", async () => {
  const f = await flow(
    "Seq",
    [
      { id: "in", type: "input" },
      { id: "ag", type: "agent", provider: "claude", prompt: "ping {{input}}" },
      { id: "nt", type: "note", path: "Seq result", text: "Got: {{ag}}", mode: "replace" },
      { id: "out", type: "output", text: "All: {{ag}}" },
    ],
    [
      ["in", "ag"],
      ["ag", "nt"],
      ["nt", "out"],
    ],
  );
  await ok("flow_run", { p: f, input: "x" });
  const r = await ran(f);
  eq(r.status, "done", JSON.stringify(r).slice(0, 600));
  is((await rd(T + "/Seq result.md")).startsWith("Got: pong"), "note");
});
await test("workflow", "decision takes one branch, the other is skipped", async () => {
  const f = await flow(
    "Dec",
    [
      { id: "in", type: "input" },
      { id: "d", type: "decision", test: "contains", value: "yes" },
      { id: "a", type: "output", text: "A" },
      { id: "b", type: "output", text: "B" },
    ],
    [
      ["in", "d"],
      ["d", "a", "pass"],
      ["d", "b", "fail"],
    ],
  );
  await ok("flow_run", { p: f, input: "oh yes" });
  let r = await ran(f);
  eq([r.nodes.a.status, r.nodes.b.status], ["pass", "skipped"]);
  await ok("flow_run", { p: f, input: "no" });
  r = await ran(f);
  eq([r.nodes.a.status, r.nodes.b.status], ["skipped", "pass"]);
});
await test("workflow", "parallel steps run at the same time, then join", async () => {
  const f = await flow(
    "Par",
    [
      { id: "in", type: "input" },
      { id: "a", type: "delay", seconds: 1 },
      { id: "b", type: "delay", seconds: 1 },
      { id: "c", type: "delay", seconds: 1 },
      { id: "j", type: "join" },
    ],
    [
      ["in", "a"],
      ["in", "b"],
      ["in", "c"],
      ["a", "j"],
      ["b", "j"],
      ["c", "j"],
    ],
    { parallel: 3 },
  );
  await ok("flow_run", { p: f, input: "x" });
  const r = await ran(f);
  eq(r.status, "done");
  is(r.end - r.start < 2500, r.end - r.start);
  return `${r.end - r.start} ms for three 1 s steps`;
});
await test("workflow", "approval waits; yes and no go different ways", async () => {
  const f = await flow(
    "App",
    [
      { id: "in", type: "input" },
      { id: "ap", type: "approval" },
      { id: "y", type: "output", text: "Y" },
      { id: "n", type: "output", text: "N" },
    ],
    [
      ["in", "ap"],
      ["ap", "y", "pass"],
      ["ap", "n", "fail"],
    ],
  );
  for (const [yes, k] of [
    [true, "y"],
    [false, "n"],
  ]) {
    await ok("flow_run", { p: f, input: "go?" });
    await until(async () => (await ok("flow_waiting")).some((w) => w.flow === f), 5000, "waiting");
    await ok("flow_approve", { p: f, node: "ap", ok: yes });
    eq((await ran(f)).nodes[k].status, "pass");
  }
});
await test("workflow", "a loop is stopped by its limit", async () => {
  const f = await flow(
    "Loop",
    [
      { id: "a", type: "input", text: "x" },
      { id: "b", type: "join" },
      { id: "c", type: "delay", seconds: 0 },
    ],
    [
      ["a", "b"],
      ["b", "c"],
      ["c", "b"],
    ],
    { steps: 12 },
  );
  await ok("flow_run", { p: f, input: "" });
  const r = await ran(f);
  eq(r.status, "limit");
  return r.note || r.error || JSON.stringify(r.log.at(-1));
});
await test("workflow", "token limit stops the run", async () => {
  const f = await flow(
    "Tok",
    [
      { id: "a", type: "agent", provider: "claude", prompt: "ping" },
      { id: "b", type: "agent", provider: "claude", prompt: "ping" },
    ],
    [["a", "b"]],
    { tokens: 50 },
  );
  await ok("flow_run", { p: f, input: "" });
  const r = await ran(f);
  eq(r.status, "limit");
  is(!r.nodes.b || r.nodes.b.status !== "pass", "second agent did not run");
});
await test("workflow", "cancel stops the agent too", async () => {
  const f = await flow("Can", [{ id: "a", type: "agent", provider: "claude", prompt: "slow" }], []);
  await ok("flow_run", { p: f, input: "" });
  const c = await until(async () => (await ok("flow_runs", { p: f }))[0]?.nodes?.a?.chat, 5000, "chat");
  await until(async () => (await look(c)).live.status === "running", 8000, "running");
  await ok("flow_stop", { p: f });
  eq((await ran(f)).status, "stopped");
  eq((await look(c)).live.status, "idle");
});
await test("workflow", "error path and retries", async () => {
  const f = await flow(
    "Err",
    [
      { id: "a", type: "agent", provider: "claude", prompt: "limit", retries: 1 },
      { id: "h", type: "output", text: "handled" },
    ],
    [["a", "h", "error"]],
  );
  await ok("flow_run", { p: f, input: "" });
  const r = await ran(f);
  eq(r.status, "done");
  eq(r.nodes.h.status, "pass");
  is(
    r.log.some((l) => /again/i.test(JSON.stringify(l))),
    "retried",
  );
});
await test("workflow", "a broken file is refused with a reason", async () => {
  const a = await ok("create", { dir: T, name: "Bad", ext: ".flow", text: '{"v":1,"nodes":[{"id":"a","type":"shell"}],"edges":[]}' });
  return await bad("flow_run", { p: a, input: "" });
});

// ---- schedules
await test("schedule", "runs a workflow on time and records it", async () => {
  const f = await flow("Sch", [{ id: "a", type: "note", path: "Sch out", text: "ran", mode: "replace" }], []);
  const s = await ok("schedule_set", {
    s: { title: "Once", kind: "flow", target: f, prompt: "", on: true, rule: { every: "once", at: Date.now() + 1500 } },
  });
  const t = Date.now();
  await until(async () => (await ok("schedules")).find((x) => x.id === s.id)?.history?.[0], 15000, "a run");
  const x = (await ok("schedules")).find((x) => x.id === s.id);
  is(x.history[0].ok, JSON.stringify(x.history));
  eq(x.on, false);
  eq(await rd(T + "/Sch out.md"), "ran");
  await ok("schedule_delete", { id: s.id });
  return `ran ${x.history[0].ts - s.rule.at} ms after its time`;
});
await test("schedule", "runs an agent in a new chat", async () => {
  const s = await ok("schedule_set", {
    s: {
      title: "Agent " + T,
      kind: "chat",
      target: T,
      prompt: "ping",
      opts: { provider: "claude", permission: "read", cwd: proj },
      on: true,
      rule: { every: "day", time: "03:00" },
    },
  });
  is(s.next > Date.now(), "next time set");
  await ok("schedule_run", { id: s.id });
  const x = await until(async () => (await ok("schedules")).find((x) => x.id === s.id)?.history?.[0], 15000, "a run");
  is(x.ok && /pong/.test(x.note), JSON.stringify(x));
  await ok("schedule_delete", { id: s.id });
});
await test("schedule", "a time in the past is refused", async () =>
  bad("schedule_set", { s: { title: "x", kind: "flow", target: "a.flow", on: true, rule: { every: "once", at: Date.now() - 1000 } } }),
);

// ---- plugins
const src = process.argv[3] || path.resolve("examples/plugins/pulse");
await test("plugin", "installs switched off and with no permissions", async () => {
  const m = await ok("plugin_install", { path: src });
  eq(m.id, "pulse");
  const x = (await ok("plugins")).find((x) => x.id === "pulse");
  eq([x.on, x.grants], [false, []]);
  await bad("card_call", { plugin: "pulse", method: "notes.list", args: {} });
});
await test("plugin", "each permission is checked separately", async () => {
  await ok("plugin_set", { id: "pulse", patch: { on: true, grants: ["notes:read"] } });
  is((await ok("card_call", { plugin: "pulse", method: "notes.list", args: {} })).length > 0, "read allowed");
  await bad("card_call", { plugin: "pulse", method: "notes.create", args: { title: "x", text: "" } });
  await bad("card_call", { plugin: "pulse", method: "notes.read", args: { path: "../data/settings.json" } });
  await bad("card_call", { plugin: "pulse", method: "notes.read", args: { path: "Tests/H http.chat" } });
  await bad("card_call", { plugin: "pulse", method: "shell", args: {} });
  await bad("plugin_file", { id: "pulse", file: "../../settings.json" });
  await bad("card_call", { plugin: "../x", method: "get", args: {} });
});
await test("plugin", "bad packages are refused", async () => {
  const d = S + "/run/badplug";
  fs.rmSync(d, { recursive: true, force: true });
  fs.mkdirSync(d);
  fs.writeFileSync(d + "/plugin.json", '{"id":"../evil","name":"x","version":"1"}');
  const a = await bad("plugin_install", { path: d });
  fs.writeFileSync(d + "/plugin.json", '{"id":"evil","name":"x","version":"1","permissions":["shell"]}');
  const b = await bad("plugin_install", { path: d });
  fs.rmSync(d, { recursive: true });
  return a + " / " + b;
});
await test("plugin", "a switched-off plugin loses access at once", async () => {
  await ok("plugin_set", { id: "pulse", patch: { on: false } });
  await bad("card_call", { plugin: "pulse", method: "notes.list", args: {} });
  await ok("plugin_set", { id: "pulse", patch: { on: true, grants: ["notes:read", "notes:write", "notify"] } });
});

// ---- phone access
const post = (u, body, token, raw) =>
  new Promise((yes) => {
    const q = https.request(
      "https://127.0.0.1:4747" + u,
      {
        method: raw || "POST",
        rejectUnauthorized: false,
        headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      },
      (r) => {
        let b = "";
        const fp = r.socket.getPeerCertificate()?.fingerprint256;
        r.on("data", (c) => (b += c)).on("end", () => {
          let j = null;
          try {
            j = JSON.parse(b);
          } catch {}
          yes({ code: r.statusCode, j, b, fp });
        });
      },
    );
    q.on("error", (e) => yes({ code: 0, b: e.code }));
    q.setTimeout(40000, () => q.destroy());
    q.end(raw === "GET" ? undefined : JSON.stringify(body || {}));
  });
let tok = "";
await test("phone", "off by default: the port is closed", async () => {
  eq((await ok("remote")).on, false);
  eq((await post("/api/state", {})).code, 0);
});
await test("phone", "page loads over TLS, nothing works without pairing", async () => {
  await ok("remote_on", { on: true });
  const g = await post("/", null, "", "GET");
  eq(g.code, 200);
  is(g.b.includes("<!doctype html>"), "page");
  eq(g.fp.replaceAll(":", "").toLowerCase(), (await ok("remote")).print);
  eq((await post("/api/state", {})).code, 401);
  eq((await post("/api/state", {}, "abc")).code, 401);
  eq((await post("/settings.json", null, "", "GET")).code, 404);
});
await test("phone", "a wrong code fails, and five wrong tries end the code", async () => {
  const c = await ok("remote_code");
  for (let i = 0; i < 5; i++) eq((await post("/api/pair", { code: "WRONG" + i, name: "x" })).code, 400);
  const r = await post("/api/pair", { code: c.code, name: "x" });
  eq(r.code, 400);
  return r.j.error;
});
await test("phone", "pairing needs a yes on the computer", async () => {
  let c = await ok("remote_code");
  let w = post("/api/pair", { code: c.code, name: "Test phone" });
  let a = await until(async () => (await ok("remote")).asks[0], 5000, "request");
  await ok("remote_allow", { id: a.id, ok: false });
  eq((await w).code, 400);
  eq((await post("/api/pair", { code: c.code, name: "x" })).code, 400, "a code works once");
  c = await ok("remote_code");
  w = post("/api/pair", { code: c.code, name: "Test phone" });
  a = await until(async () => (await ok("remote")).asks[0], 5000, "request");
  await ok("remote_allow", { id: a.id, ok: true });
  tok = (await w).j.token;
  is(tok?.length === 64, "token");
  is(!fs.readFileSync(data + "/devices.json", "utf8").includes(tok), "only a hash is stored");
});
await test("phone", "chat: start, answer a permission, read the result", async () => {
  fs.rmSync(proj + "/claude.txt", { force: true });
  const s = await post("/api/state", { since: 0 }, tok);
  eq(s.code, 200);
  is(s.j.chats.length > 0, "chats");
  const c = await chat("Phone " + T, { provider: "claude" });
  eq((await post("/api/send", { p: c, text: "write" }, tok)).code, 200);
  let v;
  await until(async () => (v = (await post("/api/chat", { p: c, since: 0 }, tok)).j).pending?.length, 9000, "question on the phone");
  eq((await post("/api/answer", { p: c, id: v.pending[0].id, ok: true, always: true }, tok)).code, 200);
  await until(async () => (v = (await post("/api/chat", { p: c, since: 0 }, tok)).j).status === "idle", 9000, "end");
  eq(v.messages.at(-1).text.trim(), "done");
});
await test("phone", "limits: full-access chats, files, settings and terminals are closed", async () => {
  const c = await chat("Full " + T, { provider: "claude", permission: "full" });
  const r = await post("/api/send", { p: c, text: "ping" }, tok);
  eq(r.code, 400);
  for (const u of ["/api/settings", "/api/term_open", "/api/linked_open", "/api/linked_all", "/api/fs_read", "/api/rpc"]) eq((await post(u, { method: "quit" }, tok)).code, 400, u);
  eq((await post("/api/chat", { p: "../data/settings.json" }, tok)).code, 400);
  eq((await post("/api/chat", { p: T + "/Two.md" }, tok)).code, 400);
  return r.j.error;
});
await test("phone", "long polling answers when something changes", async () => {
  const s = await post("/api/state", { since: 0 }, tok);
  const t = Date.now();
  const w = post("/api/state", { since: s.j.rev }, tok);
  await p.sleep(700);
  const held = Date.now() - t;
  await ok("create", { dir: T, name: "Poke", ext: ".chat", text: "" }).catch(() => 0);
  const c = await chat("Poll " + T, { provider: "claude" });
  await send(c, "ping");
  await w;
  return `held ${held} ms, answered after ${Date.now() - t} ms`;
});
await test("phone", "removing the phone ends its access at once", async () => {
  const d = (await ok("remote")).devices.find((d) => d.name === "Test phone");
  await ok("remote_revoke", { id: d.id });
  eq((await post("/api/state", { since: 0 }, tok)).code, 401);
  await ok("remote_on", { on: false });
  await until(async () => (await post("/", null, "", "GET")).code === 0, 5000, "port closed");
});
await test("vault", "twelve items made at once with one name are twelve files", async () => {
  const n = "Same " + Date.now().toString(36);
  const r = await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      ok("create", { dir: "Tests", name: n, ext: i % 2 ? ".md" : ".chat", text: "" }).catch(() =>
        ok("chat_new", { dir: "Tests", name: n, opts: {} }),
      ),
    ),
  );
  eq(new Set(r).size, 12);
  for (const x of r) await ok("trash", { p: x });
});
done("t-work");
