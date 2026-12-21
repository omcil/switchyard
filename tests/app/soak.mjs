// A long working session on the release build: memory, processes and errors over time. Run the tests once before it.
// node tests/app/soak.mjs [minutes]
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const MIN = +process.argv[2] || 10;
process.env.CDP = "9446";
const { script } = await import("./env.mjs");
script("start.sh");
process.on("exit", () => script("stop.sh"));
const { HERE, p, ok, proj, chat, send, look, idle, S } = await import("./kit.mjs");
const { go, CTRL } = await import("./ui.mjs");
const pid = fs.readFileSync(S + "/run/pid-9446.win", "utf8").trim();
const snap = async () => {
  await p.send("HeapProfiler.collectGarbage");
  const t = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-File", HERE + "/tree.ps1", pid], { encoding: "utf8" }));
  const own = t.procs.filter((x) => /switchyard|msedgewebview2/i.test(x.name));
  const s = (f) => Math.round(own.filter(f).reduce((a, x) => a + x.wsp, 0) * 10) / 10;
  return {
    all: s(() => true),
    app: s((x) => /switchyard/i.test(x.name)),
    page: s((x) => x.type === "renderer"),
    procs: t.procs.length,
    heap: Math.round((await p.ev("performance.memory.usedJSHeapSize")) / 1e5) / 10,
    dom: await p.ev("document.querySelectorAll('*').length"),
  };
};
const t0 = Date.now(),
  T = t0.toString(36).slice(-4);
const out = [],
  counts = { answers: 0, long: 0, items: 0, terminals: 0, rounds: 0 };
const keep = [];
for (let i = 0; i < 3; i++) keep.push(await chat(`Soak ${i} ${T}`, { provider: "claude", permission: "edits" }));
for (let i = 0; i < 3; i++) await go(`Soak ${i} ${T}`);
// Nothing limits a group, so one talks the whole time: an answer every two seconds or so.
const group = await ok("chat_new", { dir: "Tests", name: "Soak group " + T, opts: { cwd: proj, members: ["Ada", "Bo"].map((name) => ({ name, provider: "claude", permission: "read" })) } });
await send(group, "forever 1000");
while (Date.now() - t0 < MIN * 60000) {
  const n = ++counts.rounds;
  await go("Soak group " + T);
  await Promise.all(
    keep.map(async (c, i) => {
      await send(c, i === 0 && n % 4 === 0 ? "slow" : "ping " + n);
      await idle(c, 40000);
      counts[i === 0 && n % 4 === 0 ? "long" : "answers"]++;
    }),
  );
  const made = [];
  for (const [e, x] of [
    [".md", "# Note\n\n[[Home]]\n\n- [ ] one"],
    [
      ".canvas",
      JSON.stringify({
        nodes: Array.from({ length: 60 }, (_, i) => ({
          id: "n" + i,
          type: "text",
          text: "T" + i,
          x: (i % 10) * 280,
          y: Math.floor(i / 10) * 180,
          width: 240,
          height: 120,
        })),
        edges: [],
      }),
    ],
    [".html", '<button onclick="card.set({n:1})">x</button>'],
  ]) {
    made.push(await ok("create", { dir: "Tests", name: `Round ${n} ${T} ${e.slice(1)}`, ext: e, text: x }));
    await go(`Round ${n} ${T} ${e.slice(1)}`);
    counts.items++;
  }
  const t = await ok("term_open", { cwd: proj, cols: 100, rows: 30 }).catch(() => null);
  if (t) {
    counts.terminals++;
    await ok("term_close", { id: t.id ?? t });
  }
  for (let i = 0; i < 4; i++) await p.key("w", CTRL);
  for (const m of made) await ok("trash", { p: m });
  if (n % 4 === 1) out.push({ min: Math.round((Date.now() - t0) / 6000) / 10, ...(await snap()) });
}
const last = await snap();
await ok("chat_stop", { p: group });
await idle(group, 10000);
const said = (await look(group)).messages.filter((m) => m.role === "assistant");
Object.assign(counts, { group: said.length, groupErrors: said.filter((m) => m.error).length });
await ok("trash", { p: group });
out.push({ min: Math.round((Date.now() - t0) / 6000) / 10, ...last });
const all = await ok("trash_list");
for (const i of all.filter((i) => i.p.includes(T))) await ok("trash_remove", { id: i.id });
for (const c of keep) await ok("trash", { p: c });
fs.writeFileSync(S + "/run/soak.json", JSON.stringify({ minutes: MIN, counts, out, errors: p.logs.filter((l) => /^(EXC|error)/.test(l)) }, null, 1));
console.log(JSON.stringify(counts));
console.log(out.map((o) => JSON.stringify(o)).join("\n"));
console.log("errors:", p.logs.filter((l) => /^(EXC|error)/.test(l)).slice(0, 5));
process.exit(0);
