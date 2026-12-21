// Measures the release build. Nothing else runs meanwhile. Results go to run/perf.json.
import fs from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import os from "node:os";
process.env.CDP = "9446";
const { main, pages } = await import("./cdp.mjs");
import { EXE, HERE, S } from "./env.mjs";
const R = {};
const only = process.argv[2] || "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const ps = (f, ...a) =>
  execFileSync("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", HERE + "/" + f, ...a.map(String)], { encoding: "utf8" });
const env = (D, debug, x = "") => {
  const e = { ...process.env, SWITCHYARD_QUIET: "1", SWITCHYARD_DATA: D };
  for (const k of Object.keys(e)) if (/^(CLAUDE|ANTHROPIC|MCP_)/.test(k)) delete e[k];
  if (debug)
    e.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS =
      "--remote-debugging-port=9446 --disable-backgrounding-occluded-windows --disable-renderer-backgrounding " + x;
  else delete e.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS;
  return e;
};
const run = (D, debug) => spawn(EXE, [], { env: env(D, debug), stdio: "ignore" });
const gone = (c) => (c.exitCode !== null || c.signalCode !== null ? Promise.resolve() : new Promise((r) => c.once("exit", r)));
const page = async () => {
  for (;;) {
    try {
      const p = await main();
      if (p) return p;
    } catch {}
    await sleep(40);
  }
};
const tree = (c, over = 0) => JSON.parse(ps("tree.ps1", c.pid, over));
const own = (t) => t.procs.filter((p) => /switchyard|msedgewebview2/i.test(p.name));
const sum = (l, k) => Math.round(l.reduce((a, p) => a + p[k], 0) * 10) / 10;
const mem = (t) => {
  const l = own(t);
  return {
    privateWorkingSet: sum(l, "wsp"),
    workingSet: sum(l, "ws"),
    committed: sum(l, "priv"),
    app: sum(
      l.filter((p) => /switchyard/i.test(p.name)),
      "wsp",
    ),
    parts: l.map((p) => `${p.type || "app"} ${p.wsp}`),
    agentsAndShells: t.procs.length - l.length,
  };
};
const quit = async (c, p) => {
  if (p) {
    void p.send("Runtime.evaluate", { expression: `window.__TAURI_INTERNALS__.invoke("rpc",{method:"quit",params:{}})` }).catch(() => 0);
    await Promise.race([gone(c), sleep(8000)]);
    try {
      p.close();
    } catch {}
  } else {
    ps("close.ps1", c.pid);
    await Promise.race([gone(c), sleep(8000)]);
  }
  if (c.exitCode === null && c.signalCode === null) {
    console.log("had to end it");
    c.kill();
    await gone(c);
  }
  await sleep(700);
};
const paint = async (c, ready) => {
  const p = await page();
  await p.until(ready, 20000, 30);
  const v = await p.ev(
    `new Promise(ok=>{const o=new PerformanceObserver(l=>{ok({t0:performance.timeOrigin,fcp:performance.getEntriesByName("first-contentful-paint")[0]?.startTime,lcp:l.getEntries().at(-1).startTime})});o.observe({type:"largest-contentful-paint",buffered:true});setTimeout(()=>ok(null),3000)})`,
  );
  const t = JSON.parse(ps("tree.ps1", c.pid));
  return { p, page: Math.round(v.t0 - t.started), first: Math.round(v.t0 + v.fcp - t.started), full: Math.round(v.t0 + v.lcp - t.started) };
};
const P = S + "/run/perf";
R.machine = `${os.cpus()[0].model}, ${Math.round(os.totalmem() / 2 ** 30)} GB`;
const log = (k, v) => {
  R[k] = v;
  console.log(k, JSON.stringify(v));
};
const rpc = (p) => async (m, a) => {
  const r = await p.rpc(m, a);
  if ("err" in r) throw new Error(m + ": " + r.err);
  return r.ok;
};

if (!only || only === "start") {
  const a = [];
  for (let i = 0; i < 3; i++) {
    fs.rmSync(P, { recursive: true, force: true });
    const c = run(P, true);
    const r = await paint(c, `document.querySelector(".welcome")`);
    a.push([r.first, r.full]);
    if (i === 2) {
      await r.p.until(`!document.querySelector(".welcome .main").disabled`, 30000);
      await r.p.click(".welcome .main");
      await r.p.until(`document.querySelector(".canvas .node")`);
      await sleep(1200);
    }
    await quit(c, r.p);
  }
  log("firstEverStart", { runs: a, medianFirstPaint: med(a.map((x) => x[0])), medianFull: med(a.map((x) => x[1])) });
  const b = [];
  for (let i = 0; i < 12; i++) {
    const c = run(P, true);
    const r = await paint(c, `document.querySelector(".canvas .node")`);
    b.push([r.page, r.first, r.full]);
    await quit(c, r.p);
  }
  log("start", {
    runs: b,
    medianPage: med(b.map((x) => x[0])),
    medianFirstPaint: med(b.map((x) => x[1])),
    medianFull: med(b.map((x) => x[2])),
    worstFull: Math.max(...b.map((x) => x[2])),
  });
  const w = [];
  for (let i = 0; i < 5; i++) {
    const c = run(S + "/run/data", true);
    const r = await paint(c, `document.querySelector(".tabs .tab")`);
    w.push([r.first, r.full]);
    await quit(c, r.p);
  }
  log("startBigWorkspace", { runs: w, medianFull: med(w.map((x) => x[1])) });
}
if (!only || only === "idle") {
  for (const [k, D] of [
    ["idle", P],
    ["idleBigWorkspace", S + "/run/data"],
  ]) {
    const c = run(D, false);
    await sleep(25000);
    const t = tree(c, 60);
    log(k, {
      ...mem(t),
      cpuSecondsPerMinute: Math.round((t.cpuSeconds / t.seconds) * 6000) / 100,
      percentOfOneCore: Math.round((t.cpuSeconds / t.seconds) * 10000) / 100,
    });
    await quit(c);
  }
}
if (!only || only === "active") {
  const c = run(S + "/run/data", true);
  const p = await page();
  const ok = rpc(p);
  await p.until(`document.querySelector(".tabs .tab")`);
  const proj = S + "/run/proj";
  const cs = [];
  for (let i = 0; i < 4; i++)
    cs.push(await ok("chat_new", { dir: "Tests", name: `Busy ${i} ${Date.now()}`, opts: { provider: "claude", permission: "ask", cwd: proj } }));
  await p.ev("document.activeElement?.blur()");
  await p.key("k", 2);
  await p.until(`document.querySelector(".palette input")`);
  await p.type(cs[0].split("/").pop().replace(".chat", ""));
  await p.until(`document.querySelector(".hits .on")?.textContent.startsWith("Busy 0")`);
  await p.key("Enter");
  const T = await ok("term_open", { cwd: proj, cols: 100, rows: 30 }).catch((e) => console.log("terminal:", e.message));
  for (const x of cs) await ok("chat_send", { p: x, text: "slow", files: [], refs: [], skills: [] });
  await sleep(3000);
  const t = tree(c, 8);
  const st = [];
  for (const x of cs) st.push((await ok("chat_open", { p: x })).live.status);
  log("active", {
    what: "4 agents streaming at once, one shown, a terminal open, the big test workspace",
    status: st,
    ...mem(t),
    percentOfOneCore: Math.round(own(t).length && (t.cpuSeconds / t.seconds) * 10000) / 100,
    note: "agents and shells are not counted",
  });
  for (const x of cs) await ok("chat_stop", { p: x });
  if (T?.id) await ok("term_close", { id: T.id });
  for (const x of cs) await ok("trash", { p: x });
  await quit(c, p);
}
if (!only || only === "tray") {
  const f = P + "/settings.json",
    s = JSON.parse(fs.readFileSync(f, "utf8"));
  s.general = { ...s.general, closeToTray: true };
  fs.writeFileSync(f, JSON.stringify(s));
  const c = run(P, true);
  const p = await page();
  await p.until(`document.querySelector(".canvas .node")`);
  p.close();
  ps("close.ps1", c.pid);
  for (;;) {
    try {
      await pages(9446);
      await sleep(100);
    } catch {
      break;
    }
  }
  await sleep(3000);
  const t = tree(c, 30);
  log("tray", { ...mem(t), percentOfOneCore: Math.round((t.cpuSeconds / t.seconds) * 10000) / 100 });
  c.kill();
  await gone(c);
  s.general.closeToTray = false;
  fs.writeFileSync(f, JSON.stringify(s));
}
const F = S + "/run/perf.json";
fs.writeFileSync(F, JSON.stringify({ ...(fs.existsSync(F) ? JSON.parse(fs.readFileSync(F)) : {}), ...R }, null, 1));
process.exit(0);
