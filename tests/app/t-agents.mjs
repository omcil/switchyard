import { HERE, test, ok, bad, eq, is, until, chat, send, look, asked, idle, said, done, raw, S, proj, p } from "./kit.mjs";
import fs from "node:fs";
import http from "node:http";
const rm = (f) => fs.rmSync(proj + "/" + f, { force: true });
// A small OpenAI-style server: streams text, calls a tool, drops the line, or refuses.
let mode = "ok",
  seen = [];
const srv = http.createServer((q, r) => {
  let b = "";
  q.on("data", (c) => (b += c)).on("end", async () => {
    seen.push({ url: q.url, auth: q.headers.authorization, body: b && JSON.parse(b) });
    if (q.url === "/page")
      return r
        .writeHead(200, { "content-type": "text/html" })
        .end("<title>Jam</title><script>var hidden = 1</script><p>The other word is quince.</p>");
    if (q.url.endsWith("/models")) return r.end(JSON.stringify({ data: [{ id: "tiny" }, { id: "text-embed" }] }));
    if (mode === "429") return r.writeHead(429, { "retry-after": "7" }).end(JSON.stringify({ error: { message: "Too many requests" } }));
    r.writeHead(200, { "content-type": "text/event-stream" });
    const d = (x, f) => r.write("data: " + JSON.stringify({ choices: [{ delta: x, finish_reason: f || null }] }) + "\n\n");
    if (mode === "cut") {
      d({ content: "half an ans" });
      await new Promise((k) => setTimeout(k, 150));
      return r.destroy();
    }
    const m = JSON.parse(b).messages;
    if (mode === "tool" && m.at(-1).role !== "tool") {
      d({ tool_calls: [{ index: 0, id: "c1", function: { name: "write_file", arguments: "" } }] });
      d({ tool_calls: [{ index: 0, function: { arguments: JSON.stringify({ path: process.env.ESC || "http.txt", content: "ready" }) } }] });
      d({}, "tool_calls");
    } else {
      for (const w of ["Hello", " ", "there"]) d({ content: w });
      d({}, "stop");
    }
    r.write("data: " + JSON.stringify({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 3 } }) + "\n\n");
    r.end("data: [DONE]\n\n");
  });
});
await new Promise((k) => srv.listen(18991, "127.0.0.1", k));

const fake = (n) => ({ target: `${HERE}/fake/${n}.cmd` }).target;
const stand = {
  claude: { target: fake("claude") },
  codex: { target: fake("codex") },
  gemini: { target: fake("acp") },
  antigravity: { target: fake("agy") },
};
await ok("settings_set", { key: "providers", value: stand });
await ok("settings_set", {
  key: "custom",
  value: [{ id: "my-local", name: "Local test", kind: "http", target: "http://127.0.0.1:18991/v1", args: "", env: {} }],
});
await ok("settings", { patch: { agents: { max: 4 } } });

await test("providers", "discovery finds the stand-ins by custom path", async () => {
  const l = await ok("providers");
  for (const i of ["claude", "codex", "gemini", "antigravity", "my-local"]) is(l.find((x) => x.id === i)?.ready, i);
});
await test("providers", "missing program gives a clear message", async () => {
  const c = await chat("Missing", { provider: "junie" });
  await send(c, "hi");
  const m = await idle(c);
  is(/not installed/i.test(m.error), m.error);
  return m.error;
});
await test("claude", "permission: allow writes the file", async () => {
  rm("claude.txt");
  const c = await chat("C allow", { provider: "claude" });
  await send(c, "write");
  const r = await asked(c);
  is(!fs.existsSync(proj + "/claude.txt"), "nothing written before the answer");
  await ok("chat_answer", { p: c, id: r.id, ans: { ok: true, class: r.class } });
  const m = await idle(c);
  eq(said(m), "done");
  eq(fs.readFileSync(proj + "/claude.txt", "utf8"), "ready");
  eq(m.usage.out, 42);
  is(
    m.files.some((f) => f.p === "claude.txt"),
    "file summary",
  );
});
await test("claude", "undo and redo of one answer", async () => {
  const c = "Tests/C allow.chat";
  const m = (await look(c)).messages.at(-1);
  await ok("chat_undo", { p: c, id: m.id, redo: false });
  is(!fs.existsSync(proj + "/claude.txt"), "gone");
  await ok("chat_undo", { p: c, id: m.id, redo: true });
  eq(fs.readFileSync(proj + "/claude.txt", "utf8"), "ready");
  const d = await ok("chat_diff", { p: c, id: m.id, path: "claude.txt" });
  is(String(d.text || d).includes("+ready"), JSON.stringify(d).slice(0, 200));
});
await test("claude", "permission: deny", async () => {
  rm("claude.txt");
  const c = await chat("C deny", { provider: "claude" });
  await send(c, "write");
  const r = await asked(c);
  await ok("chat_answer", { p: c, id: r.id, ans: { ok: false, text: "not now" } });
  eq(said(await idle(c)), "refused");
  is(!fs.existsSync(proj + "/claude.txt"), "no file");
});
await test("claude", "read only mode refuses without asking", async () => {
  const c = await chat("C read", { provider: "claude", permission: "read" });
  await send(c, "write");
  eq(said(await idle(c)), "refused");
  is(!fs.existsSync(proj + "/claude.txt"), "no file");
});
await test("claude", "edits mode writes without asking", async () => {
  const c = await chat("C edits", { provider: "claude", permission: "edits" });
  await send(c, "write");
  eq(said(await idle(c)), "done");
});
await test("claude", "question with choices", async () => {
  const c = await chat("C question", { provider: "claude" });
  await send(c, "question");
  const r = await asked(c);
  eq(r.kind, "question");
  await ok("chat_answer", { p: c, id: r.id, ans: { ok: true, answers: { "Which colour?": "Blue" } } });
  is(said(await idle(c)).includes('"Blue"'), "answer reached the agent");
});
await test("claude", "plan approval", async () => {
  const c = await chat("C plan", { provider: "claude", permission: "read" });
  await send(c, "plan");
  const r = await asked(c);
  eq(r.kind, "plan");
  await ok("chat_answer", { p: c, id: r.id, ans: { ok: true } });
  eq(said(await idle(c)), "allow");
  eq((await look(c)).meta.permission, "ask");
});
await test("claude", "stop during a long answer", async () => {
  const c = await chat("C stop", { provider: "claude" });
  await send(c, "slow");
  await until(async () => said((await look(c)).live.turn || {}).length > 40, 9000, "streaming");
  const t = Date.now();
  await ok("chat_stop", { p: c });
  const m = await idle(c);
  is(m.stopped, "marked as stopped");
  is(said(m).length > 40, "keeps the text so far");
  return `stopped in ${Date.now() - t} ms`;
});
await test("claude", "usage limit is shown with its reset time", async () => {
  const c = await chat("C limit", { provider: "claude" });
  await send(c, "limit");
  const m = await idle(c);
  is(/limit/i.test(m.error), m.error);
  is((await look(c)).live.info.limit?.resets > Date.now(), "reset time");
});
await test("claude", "agent program crash", async () => {
  const c = await chat("C crash", { provider: "claude" });
  await send(c, "crash");
  const m = await idle(c);
  is(/boom/.test(m.error), m.error);
  await send(c, "ping");
  is(/pong/.test(said(await idle(c))), "works again after a crash");
  return m.error;
});
await test("claude", "messages sent while busy are queued in order", async () => {
  const c = await chat("C queue", { provider: "claude" });
  await send(c, "question");
  const r = await asked(c);
  await send(c, "ping");
  eq((await look(c)).live.queue.length, 1);
  await ok("chat_answer", { p: c, id: r.id, ans: { ok: true, answers: { "Which colour?": "Red" } } });
  await until(async () => (await look(c)).messages.length === 4, 9000, "both answers");
});
await test("codex", "answer, command step, tokens and session resume", async () => {
  const c = await chat("X codex", { provider: "codex" });
  await send(c, "hi");
  let m = await idle(c);
  eq(said(m), "codex says hello");
  eq(m.blocks.find((b) => b.t === "tool")?.out, "README.md");
  eq(m.usage.out, 7);
  await send(c, "more");
  eq(said(await idle(c)), "codex says again");
  return JSON.stringify(JSON.parse(fs.readFileSync(HERE + "/fake/codex-args.json"))).slice(0, 200);
});
await test("acp", "permission, plan, thought and answer", async () => {
  rm("acp.txt");
  const c = await chat("A acp", { provider: "gemini" });
  await send(c, "write");
  const r = await asked(c);
  await ok("chat_answer", { p: c, id: r.id, ans: { ok: true, class: r.class } });
  const m = await idle(c);
  eq(said(m), "done");
  eq(fs.readFileSync(proj + "/acp.txt", "utf8"), "ready");
  is(
    m.blocks.some((b) => b.t === "think"),
    "thought",
  );
});
await test("acp", "an agent that refuses the workspace tools works without them, and says so once", async () => {
  const log = HERE + "/fake/acp-calls.txt";
  const calls = () => {
    const t = fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : [];
    fs.rmSync(log, { force: true });
    return t;
  };
  const was = (await ok("boot")).settings.custom;
  const claw = (args) => ok("settings_set", { key: "custom", value: [...was, { id: "my-claw", name: "Claw", kind: "acp", target: fake("acp"), args, env: {} }] });
  const note = (m) => m.blocks.filter((b) => b.t === "note").map((b) => b.s).join("|");
  rm("acp.txt");
  const turn = async (c) => {
    await send(c, "write");
    const r = await asked(c);
    await ok("chat_answer", { p: c, id: r.id, ans: { ok: true, class: r.class } });
    return idle(c);
  };
  calls();
  await claw("--no-tools");
  const c = await chat("A claw", { provider: "my-claw" });
  let m = await turn(c);
  eq([said(m), m.error || ""], ["done", ""]);
  is(/Claw does not take .* workspace tools.*per-session MCP servers/s.test(note(m)), "the note: " + note(m));
  eq(calls(), ["session/new 1", "session/new 0"]);
  eq((await look(c)).meta.noTools, "my-claw");
  // The next start of the program keeps the same session, and does not repeat the note.
  await ok("chat_set", { p: c, patch: { permission: "edits" } });
  await send(c, "write");
  m = await idle(c);
  eq([said(m), note(m)], ["done", ""]);
  eq(calls(), ["session/load 1", "session/load 0"]);
  eq((await look(c)).meta.session, "s1");
  // With the switch off, nothing is offered, so nothing is refused.
  await ok("chat_set", { p: c, patch: { tools: false, permission: "full" } });
  await send(c, "write");
  eq(said(await idle(c)), "done");
  eq(calls(), ["session/load 0"]);
  // A newer version that takes the tools gets them.
  await claw("--takes-tools");
  await ok("chat_set", { p: c, patch: { tools: true, permission: "edits" } });
  await send(c, "write");
  eq(said(await idle(c)), "done");
  eq(calls(), ["session/load 1"]);
  eq((await look(c)).meta.noTools, "");
  // Any other failure is shown, and is not taken for a refusal.
  await claw("--broken");
  const d = await chat("A broken claw", { provider: "my-claw" });
  await send(d, "write");
  m = await idle(d);
  is(/gateway is not running/.test(m.error), "the reason: " + m.error);
  eq([calls(), note(m)], [["session/new 1"], ""]);
  // In a group, such an agent takes part like any other.
  await claw("--no-tools");
  const g = await chat("A claw group", { members: [{ name: "Ada", provider: "claude", permission: "read" }, { name: "Claw", provider: "my-claw", permission: "edits" }] });
  await send(g, "@Claw write");
  await until(async () => (await look(g)).messages.some((x) => x.role === "assistant" && x.name === "Claw" && /done/.test(said(x))), 15000, "its answer in the group");
  await ok("chat_stop", { p: g });
  calls();
  await ok("settings_set", { key: "custom", value: was });
});
await test("acp", "deny and stop", async () => {
  rm("acp.txt");
  const c = await chat("A deny", { provider: "gemini" });
  await send(c, "write");
  const r = await asked(c);
  await ok("chat_answer", { p: c, id: r.id, ans: { ok: false } });
  eq(said(await idle(c)), "refused");
  await send(c, "slow");
  await until(async () => said((await look(c)).live.turn || {}).length > 20, 9000, "streaming");
  await ok("chat_stop", { p: c });
  is((await idle(c)).stopped, "stopped");
});
await test("plain", "Antigravity-style command", async () => {
  const c = await chat("P agy", { provider: "antigravity", permission: "full" });
  await send(c, "hello there");
  const m = await idle(c);
  is(said(m).includes("plain answer to: ") && said(m).trim().endsWith("hello there"), said(m) + m.error);
  await send(c, "one line\n\nand another");
  const n = await idle(c);
  is(said(n).trim().endsWith("one line and another"), said(n) + n.error);
});
await test("http", "streams an answer and counts tokens", async () => {
  mode = "ok";
  const c = await chat("H http", { provider: "my-local", model: "tiny" });
  await send(c, "hi");
  const m = await idle(c);
  eq(said(m), "Hello there");
  eq([m.usage.in, m.usage.out], [11, 3]);
});
await test("http", "tool call asks first, then writes", async () => {
  rm("http.txt");
  mode = "tool";
  const c = await chat("H tool", { provider: "my-local", model: "tiny" });
  await send(c, "write");
  const r = await asked(c);
  is(!fs.existsSync(proj + "/http.txt"), "not yet");
  await ok("chat_answer", { p: c, id: r.id, ans: { ok: true, class: r.class } });
  eq(said(await idle(c)), "Hello there");
  eq(fs.readFileSync(proj + "/http.txt", "utf8"), "ready");
});
await test("http", "connection lost half way", async () => {
  mode = "cut";
  const c = await chat("H cut", { provider: "my-local", model: "tiny" });
  await send(c, "hi");
  const m = await idle(c);
  is(m.error, "has an error");
  is(said(m).includes("half an ans"), "keeps the part that came");
  mode = "ok";
  return m.error;
});
await test("http", "rate limit", async () => {
  mode = "429";
  const c = await chat("H 429", { provider: "my-local", model: "tiny" });
  await send(c, "hi");
  const m = await idle(c, 40000);
  is(/too many|429|limit/i.test(m.error), m.error);
  mode = "ok";
  return m.error;
});
await test("http", "server not reachable", async () => {
  await ok("settings_set", {
    key: "custom",
    value: [{ id: "my-local", name: "Local test", kind: "http", target: "http://127.0.0.1:18992/v1", args: "", env: {} }],
  });
  const c = await chat("H down", { provider: "my-local", model: "tiny" });
  await send(c, "hi");
  const m = await idle(c, 40000);
  is(/reach/i.test(m.error), m.error);
  return m.error;
});
await test("codex", "found inside the Codex desktop app when it is not on PATH", async () => {
  const { execFileSync } = await import("node:child_process");
  const ps = (c) => execFileSync("powershell.exe", ["-NoProfile", "-Command", c], { encoding: "utf8" }).trim();
  const root = ps("(Get-AppxPackage OpenAI.Codex).InstallLocation");
  if (!root) return "skipped: the Codex app is not installed";
  if (ps("(Get-Command codex -ErrorAction SilentlyContinue).Source")) return "skipped: codex is on PATH";
  try {
    await ok("settings_set", { key: "providers", value: { ...stand, codex: {} } });
    const c = (await ok("providers")).find((x) => x.id === "codex");
    is(c.ready, "ready");
    eq(c.at.toLowerCase(), (root + "\\app\\resources\\codex.exe").toLowerCase());
    eq(c.note, "In the Codex app");
    return c.at.replace(/^.*WindowsApps\\/, "");
  } finally {
    await ok("settings_set", { key: "providers", value: stand });
  }
});
await test("http", "an address without /v1 still works when the server needs it", async () => {
  // Like many local apps: only paths under /v1 exist.
  const v1 = http.createServer((q, r) => (q.url.startsWith("/v1/") ? srv.emit("request", q, r) : r.writeHead(404).end('{"detail":"Not Found"}')));
  await new Promise((k) => v1.listen(18995, "127.0.0.1", k));
  try {
    await ok("settings_set", { key: "custom", value: [{ id: "my-bare", name: "Bare", kind: "http", target: "http://127.0.0.1:18995", args: "", env: {} }] });
    mode = "ok";
    seen = [];
    const c = await chat("H bare", { provider: "my-bare" });
    await send(c, "hi");
    const m = await idle(c);
    eq(said(m), "Hello there");
    eq(seen.at(-1).url, "/v1/chat/completions");
    is(seen.every((s) => s.url.startsWith("/v1/")), seen.map((s) => s.url).join(" "));
    is((await ok("providers")).find((x) => x.id === "my-bare")?.ready, "shown as running");
  } finally {
    v1.close();
  }
});
await test("http", "a wrong address says which address and what to check", async () => {
  const none = http.createServer((q, r) => r.writeHead(404).end("Not Found"));
  await new Promise((k) => none.listen(18996, "127.0.0.1", k));
  try {
    await ok("settings_set", { key: "custom", value: [{ id: "my-wrong", name: "Wrong", kind: "http", target: "http://127.0.0.1:18996", args: "", env: {} }] });
    const c = await chat("H wrong", { provider: "my-wrong" });
    await send(c, "hi");
    const m = await idle(c, 40000);
    is(/404/.test(m.error) && m.error.includes("http://127.0.0.1:18996/models") && /\/v1/.test(m.error), m.error);
    return m.error;
  } finally {
    none.close();
  }
});
await test("keys", "API key is kept in Windows Credential Manager only", async () => {
  await ok("settings_set", {
    key: "custom",
    value: [{ id: "my-local", name: "Local test", kind: "http", target: "http://127.0.0.1:18991/v1", args: "", env: {} }],
  });
  await ok("key_set", { id: "my-local", key: "sk-test-not-a-real-key-123" });
  is(await ok("key_has", { id: "my-local" }), "has");
  seen = [];
  const c = await chat("H key", { provider: "my-local", model: "tiny" });
  await send(c, "hi");
  await idle(c);
  eq(seen.at(-1).auth, "Bearer sk-test-not-a-real-key-123");
  const walk = (d) =>
    fs
      .readdirSync(d, { withFileTypes: true })
      .flatMap((e) => (e.name === "webview" ? [] : e.isDirectory() ? walk(d + "/" + e.name) : [d + "/" + e.name]));
  const leaks = [...walk(S + "/run/data"), ...walk(S + "/run/vault")].filter((f) => {
    try {
      return fs.readFileSync(f).includes("sk-test-not-a-real");
    } catch {
      return false;
    }
  });
  eq(leaks, []);
  await ok("key_set", { id: "my-local", key: "" });
  is(!(await ok("key_has", { id: "my-local" })), "removed");
});
await test("queue", "no more than four agents run at once", async () => {
  const cs = [];
  for (let i = 0; i < 6; i++) cs.push(await chat("Q " + i, { provider: "claude" }));
  for (const c of cs) await send(c, "slow");
  let most = 0,
    waiting = 0;
  await until(
    async () => {
      const l = (await ok("chats")).filter((c) => cs.includes(c.p));
      most = Math.max(most, l.filter((c) => c.status === "running").length);
      waiting = Math.max(waiting, l.filter((c) => c.status === "queued").length);
      return most >= 4 && waiting >= 2;
    },
    15000,
    "a full queue",
  );
  await p.sleep(800);
  const l = (await ok("chats")).filter((c) => cs.includes(c.p));
  eq(l.filter((c) => c.status === "running").length, 4);
  for (const c of cs) await ok("chat_stop", { p: c });
  for (const c of cs) await idle(c);
  return `at most ${most} running, ${waiting} waiting`;
});
await test("chat", "edit, retry, delete from a message, title, clear", async () => {
  const c = await chat("E edit", { provider: "my-local", model: "tiny" });
  await send(c, "one");
  await idle(c);
  await send(c, "two");
  await idle(c);
  let o = await look(c);
  eq(o.messages.length, 4);
  await ok("chat_cut", { p: c, id: o.messages[2].id });
  eq((await look(c)).messages.length, 2);
  await ok("chat_set", { p: c, patch: { model: "tiny", permission: "read" } });
  eq((await look(c)).meta.permission, "read");
  await bad("chat_set", { p: c, patch: { id: "x" } });
  await ok("chat_clear", { p: c });
  eq((await look(c)).messages.length, 0);
});
await test("chat", "context: notes, web pages and skills reach the agent", async () => {
  await ok("create", { dir: "Tests", name: "Ref", ext: ".md", text: "The secret word is marmalade." });
  const c = await chat("R refs", { provider: "my-local", model: "tiny" });
  seen = [];
  await send(c, "what is it?", {
    refs: [
      { kind: "note", path: "Tests/Ref.md" },
      { kind: "web", path: "http://127.0.0.1:18991/page" },
    ],
    skills: (await ok("skills", { cwd: "" })).filter((s) => /reviewer/i.test(s.name)).map((s) => s.path),
  });
  await idle(c);
  const t = JSON.stringify(seen.at(-1).body.messages);
  is(t.includes("marmalade"), "note text");
  is(t.includes("quince") && !t.includes("var hidden"), "the page's text");
  is(/review/i.test(t), "skill text");
});
srv.close();
done("t-agents");
