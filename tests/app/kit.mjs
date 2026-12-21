import { main } from "./cdp.mjs";
import fs from "node:fs";
import { EXE, HERE, S } from "./env.mjs";
export { EXE, HERE, S };
export const proj = S + "/run/proj",
  vault = S + "/run/vault",
  data = S + "/run/data";
export const p = await main();
export const raw = (m, a) => p.rpc(m, a);
export const ok = async (m, a) => {
  const r = await p.rpc(m, a);
  if ("err" in r) throw new Error(m + ": " + r.err);
  return r.ok;
};
export const bad = async (m, a) => {
  const r = await p.rpc(m, a);
  if (!("err" in r)) throw new Error(m + " should have been refused, got " + JSON.stringify(r.ok).slice(0, 200));
  return r.err;
};
export const eq = (a, b, w = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${w} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
export const is = (v, w) => {
  if (!v) throw new Error("not true: " + w);
};
const res = [];
const only = process.argv.slice(2).find((a) => a !== "check");
export const test = async (area, name, f) => {
  if (only && !new RegExp(only, "i").test(area + " " + name)) return;
  const t = Date.now();
  let r;
  try {
    const note = await f();
    r = { area, name, ok: true, note: note || "" };
  } catch (e) {
    r = { area, name, ok: false, note: String(e.message || e).slice(0, 500) };
  }
  r.ms = Date.now() - t;
  res.push(r);
  console.log(r.ok ? "ok  " : "FAIL", area, "|", name, "|", r.ms + "ms", r.note ? "| " + String(r.note).slice(0, 300) : "");
};
export const until = async (f, ms = 15000, w = "") => {
  const t = Date.now();
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() - t > ms) throw new Error("timed out: " + w);
    await p.sleep(60);
  }
};
export const chat = async (name, opts) => ok("chat_new", { dir: "Tests", name, opts: { permission: "ask", cwd: proj, ...opts } });
export const send = (c, text, x = {}) => ok("chat_send", { p: c, text, files: [], refs: [], skills: [], ...x });
export const look = (c) => ok("chat_open", { p: c });
export const asked = (c) => until(async () => (await look(c)).live.pending?.[0], 15000, "a question in " + c);
export const idle = async (c, ms = 20000) => {
  await until(async () => (await look(c)).live.status === "idle", ms, c + " to finish");
  return (await look(c)).messages.at(-1);
};
export const said = (m) =>
  (m.blocks || [])
    .filter((b) => b.t === "text")
    .map((b) => b.s)
    .join("");
export const done = (file) => {
  const f = `${S}/run/${file}.json`;
  const old = fs.existsSync(f) && only ? JSON.parse(fs.readFileSync(f)) : [];
  const m = new Map([...old, ...res].map((r) => [r.area + r.name, r]));
  fs.writeFileSync(f, JSON.stringify([...m.values()], null, 1));
  console.log(`${res.filter((r) => r.ok).length} of ${res.length} passed`);
  if (p.logs.length) console.log("page log:", p.logs.slice(0, 15).join("\n"));
  p.close();
  setTimeout(() => process.exit(0), 200);
};
