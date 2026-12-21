// What the tests with several agents on one project have in common: projects, agents that follow steps, and terminals.
import { HERE, S, ok, until, chat, send, look, idle, said } from "./kit.mjs";
import { b64, open as openGate } from "./fake/steps.mjs";
import { model } from "./fake/model.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
export const tag = Date.now().toString(36).slice(-5);
/** The pretend model. Each suite has a port of its own, and so has each copy of the app. */
export const PORT = (/real/.test(process.argv[1]) ? 18971 : 18981) + (+(process.env.CDP || 9333) - 9333);
export const log = `${S}/run/model-${tag}.jsonl`;
const srv = await model(PORT, log);
export const claude = `${HERE}/fake/claude.cmd`;
const before = (await ok("boot")).settings;
await ok("settings", { patch: { agents: { max: 12 } } });
/** Adds providers for the time of the test. */
export const providers = (l) => ok("settings_set", { key: "custom", value: [...(before.custom || []).filter((c) => !l.some((x) => x.id === c.id)), ...l] });
export const HTTP = { id: "pretend", name: "Pretend", kind: "http", target: `http://127.0.0.1:${PORT}/v1`, args: "", env: {} };
export const finish = async () => {
  await ok("settings", { patch: { agents: { max: before.agents.max } } });
  await providers([]);
  srv.close();
  srv.closeAllConnections();
};
export const LINES = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`);
export let n = 0;
/** A small Git project of its own for each test. */
export const project = (files = { "a.txt": LINES.join("\n") + "\n" }) => {
  const d = `${S}/run/shared ${tag} ${++n}`;
  fs.mkdirSync(d, { recursive: true });
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(`${d}/${f}`, t);
  const git = (...a) => execFileSync("git", ["-C", d, ...a], { stdio: "ignore" });
  git("init", "-b", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.invalid");
  git("config", "core.autocrlf", "false");
  git("add", ".");
  git("commit", "-m", "First");
  return { d, read: (f = "a.txt") => fs.readFileSync(`${d}/${f}`, "utf8"), has: (f) => fs.existsSync(`${d}/${f}`), git };
};
export const agent = (name, provider, d, x = {}) => chat(`${name} ${tag} ${n}`, { provider, cwd: d.d, permission: "full", ...(provider === "pretend" ? { model: "pretend" } : {}), ...x });
export const nameOf = (c) => c.split("/").pop().replace(/\.chat$/, "");
export const g = (s) => `${tag}${n}${s}`;
export const go = (s) => openGate(g(s));
export const tell = (c, list, text = "Do this.") => send(c, `${text} ${b64(list.map((s) => (s.gate ? { ...s, gate: g(s.gate) } : s)))}`);
/** Waits until an agent has finished this many tool calls of the turn that runs. */
export const reached = (c, k) =>
  until(async () => ((await look(c)).live.turn?.blocks || []).filter((b) => b.t === "tool" && /ok|err/.test(b.status)).length >= k, 20000, `${k} tool calls in ${c}`);
/** What each tool gave back, and what was said about others at the start (Claude stand-in only). */
export const results = async (c) => {
  const t = said(await idle(c, 40000));
  const v = JSON.parse(/RESULTS ([\s\S]*)$/.exec(t)?.[1] || "null");
  if (!v) throw new Error("no results: " + t.slice(0, 300));
  return Array.isArray(v) ? { res: v } : v;
};
export const view = (d) => ok("together", { cwd: d.d });
export const R = (path) => ({ tool: "read_file", args: { path } });
export const W = (path, content) => ({ tool: "write_file", args: { path, content } });
export const E = (path, old, now) => ({ tool: "edit_file", args: { path, old, new: now } });
export const X = (command) => ({ tool: "run_command", args: { command } });
export const cR = (file_path) => ({ tool: "Read", args: { file_path } });
export const cW = (file_path, content) => ({ tool: "Write", args: { file_path, content } });
export const cE = (file_path, old_string, new_string) => ({ tool: "Edit", args: { file_path, old_string, new_string } });
export const at = (gate, s) => ({ ...s, gate });

export const term = (d, x = {}) => ok("term_open", { cwd: d.d, shell: "cmd", title: "Left", cols: 120, rows: 30, ...x });
export const tail = async (id) => Buffer.from((await ok("term_tail", { id })) || "", "base64").toString("utf8");
export const type = async (id, line) => {
  await until(async () => (await tail(id)).includes(">"), 20000, "a prompt");
  await ok("term_write", { id, data: line + "\r" });
};
