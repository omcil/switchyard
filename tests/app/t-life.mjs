// Starts, closes and restarts its own copy of the app (port 9444, own data folder).
import fs from "node:fs";
import { spawnSync, execFileSync } from "node:child_process";
process.env.CDP = "9444";
const { main, pages } = await import("./cdp.mjs");
import { HERE, S, script } from "./env.mjs";
const D = S + "/run/life";
const res = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const test = async (area, name, f) => {
  const t = Date.now();
  let r;
  try {
    r = { area, name, ok: true, note: (await f()) || "" };
  } catch (e) {
    r = { area, name, ok: false, note: String(e.message || e).slice(0, 400) };
  }
  r.ms = Date.now() - t;
  res.push(r);
  console.log(r.ok ? "ok  " : "FAIL", area, "|", name, "|", r.ms + "ms", r.note ? "| " + r.note : "");
};
const is = (v, w) => {
  if (!v) throw new Error("not true: " + w);
};
const eq = (a, b, w = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${w} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const sh = (f, env = {}) => script(f, { CDP: "9444", DATA: D, ...env });
const pid = () => +fs.readFileSync(S + "/run/pid-9444.win", "utf8");
const alive = (p) => {
  try {
    process.kill(p, 0);
    return true;
  } catch {
    return false;
  }
};
const win = (p) => {
  const o = execFileSync("tasklist", ["/fi", `PID eq ${p}`, "/fo", "csv", "/nh"], { encoding: "utf8" });
  return o.includes("switchyard");
};
const start = async () => {
  const t = Date.now();
  sh("start.sh");
  const p = await main();
  await p.until(`document.querySelector(".tabs,.welcome")`, 15000);
  p.ms = Date.now() - t;
  return withOk(p);
};
const withOk = (p) => {
  p.ok = async (m, a) => {
    const r = await p.rpc(m, a);
    if ("err" in r) throw new Error(m + ": " + r.err);
    return r.ok;
  };
  return p;
};
const until = async (f, ms, w) => {
  const t = Date.now();
  for (;;) {
    const v = await f();
    if (v) return v;
    if (Date.now() - t > ms) throw new Error("timed out: " + w);
    await sleep(60);
  }
};
fs.rmSync(D, { recursive: true, force: true });
let p = await start();
const V = D.replace(/\//g, "/") + "/vault";
await test("first start", "asks for the basics, finds agents, makes a vault and opens Home", async () => {
  await p.until(`document.querySelector(".welcome")`);
  await p.until(`!document.querySelector(".welcome .main").disabled`, 30000);
  await p.shot(S + "/shots/welcome.png");
  is(
    (await p.ev(`document.querySelector(".welcome code").textContent`)).replace(/\\/g, "/").includes("/run/life/vault"),
    "the vault is inside the data folder",
  );
  await p.click(".welcome .main");
  await p.until(`!document.querySelector(".welcome")&&document.querySelector(".tab.on")?.textContent.includes("Home")`);
  await p.sleep(500);
  await p.shot(S + "/shots/first-home.png");
  is(fs.existsSync(V + "/Welcome.md") && fs.existsSync(V + "/Home.canvas"), "files");
  return (
    "agents: " +
    (await p.ok("providers"))
      .filter((x) => x.ready)
      .map((x) => x.name)
      .join(", ")
  );
});
await test("restore", "tabs, canvas place, card data, notes and sizes come back after a restart", async () => {
  const n = await p.ok("create", { dir: "", name: "Kept", ext: ".md", text: "hello" });
  const c = await p.ok("create", {
    dir: "",
    name: "Count",
    ext: ".html",
    text: `<button id=b>+</button><output id=o></output><script>let d={n:0};const draw=()=>{o.textContent=d.n};card.get().then(x=>{d={n:0,...x};draw()});b.onclick=()=>{d.n++;draw();card.set(d)}</script>`,
  });
  await p.ev("document.activeElement?.blur()");
  for (const x of ["Kept", "Count"]) {
    await p.key("k", 2);
    await p.until(`document.querySelector(".palette input")`);
    await p.type(x);
    await p.until(`document.querySelector(".hits .on")?.textContent.startsWith(${JSON.stringify(x)})`);
    await p.key("Enter");
    await p.sleep(500);
  }
  const r = await p.ev(`(()=>{const r=document.querySelector(".page:not([hidden]) iframe").getBoundingClientRect();return [r.x,r.y]})()`);
  for (let i = 0; i < 3; i++) await p.click([r[0] + 24, r[1] + 24]);
  await until(async () => (await p.ok("card_info", { p: c })).data?.n === 3, 4000, "three clicks saved");
  await p.key("k", 2);
  await p.until(`document.querySelector(".palette input")`);
  await p.type("Home");
  await p.until(`document.querySelector(".hits .on")?.textContent.startsWith("Home")`);
  await p.key("Enter");
  await p.sleep(400);
  await p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: 700, y: 400, deltaX: 0, deltaY: 300 });
  await p.sleep(900);
  const st = () =>
    p.ev(
      `JSON.stringify([[...document.querySelectorAll(".tab")].map(t=>t.textContent.trim()),document.querySelector(".tab.on").textContent.trim(),document.querySelector(".page:not([hidden]) .world").style.transform])`,
    );
  const a = await st();
  p.close();
  sh("stop.sh");
  p = await start();
  await p.until(`document.querySelector(".page:not([hidden]) .world")`);
  await p.sleep(500);
  eq(await st(), a);
  eq((await p.ok("card_info", { p: c })).data.n, 3);
  eq(fs.readFileSync(V + "/" + n, "utf8"), "hello");
  return `back in ${p.ms} ms with ${a}`;
});
const shut = (id) => {
  is(win(id), "the process is our own program");
  const o = spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", HERE + "/close.ps1", String(id)], { encoding: "utf8" });
  is(/closed [1-9]/.test(o.stdout), o.stdout + o.stderr);
};
await test("close", "closing the last window ends the program", async () => {
  const id = pid();
  p.close();
  shut(id);
  await until(() => !alive(id), 6000, "the program to end");
  p = await start();
  return `open again in ${p.ms} ms`;
});
await test("tray", "with the tray on, a closed window frees its memory, work goes on, and the tray icon brings it back", async () => {
  await p.ok("settings", { patch: { general: { closeToTray: true } } });
  const id = pid();
  const at = Date.now() + 2500;
  const w = await p.ok("create", {
    dir: "",
    name: "Note maker",
    ext: ".flow",
    text: JSON.stringify({
      v: 1,
      nodes: [
        { id: "i", type: "input", title: "Input", text: "from the tray", x: 0, y: 0 },
        { id: "n", type: "note", title: "N", path: "Made in the tray", mode: "new", x: 300, y: 0 },
      ],
      edges: [{ id: "e", from: "i", to: "n", when: "always" }],
    }),
  });
  await p.ok("schedule_set", { s: { title: "Soon", kind: "flow", target: w, on: true, rule: { every: "once", at } } });
  p.close();
  shut(id);
  await until(
    async () => {
      try {
        await pages();
        return false;
      } catch {
        return true;
      }
    },
    8000,
    "the window's browser to end",
  );
  is(alive(id), "the program stays");
  const mem = /mem (\d+)/.exec(
    spawnSync("powershell", ["-NoProfile", "-Command", `"mem " + [int]((Get-Process -Id ${id}).PrivateMemorySize64/1MB)`], { encoding: "utf8" })
      .stdout,
  )?.[1];
  await until(() => fs.readdirSync(V).some((f) => f.startsWith("Made in the tray")), 8000, "the scheduled note");
  let note = `${mem} MB while in the tray; the schedule ran with no window`;
  spawnSync("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", HERE + "/close.ps1", String(id), "-Tray"]);
  const t = Date.now();
  p = await until(() => main().catch(() => 0), 10000, "a window after the click on the tray icon");
  await p.until(`document.querySelector(".tab")`);
  note += `; a click on the tray icon opened it in ${Date.now() - t} ms`;
  is(alive(id) && win(id), "still the same program");
  withOk(p);
  await p.ok("settings", { patch: { general: { closeToTray: false } } });
  return note;
});
await test("restore", "a damaged settings or layout file doesn't stop the app", async () => {
  p.close();
  sh("stop.sh");
  fs.writeFileSync(D + "/layout.json", "{ broken");
  const s = fs.readFileSync(D + "/settings.json", "utf8");
  fs.writeFileSync(D + "/settings.json", s.slice(0, s.length / 2));
  p = await start();
  const ok1 = await p.ev(`!!document.querySelector(".tabs")`);
  is(ok1, "the window is there");
  const left = fs.readdirSync(D).filter((f) => /settings|layout/.test(f));
  p.close();
  sh("stop.sh");
  fs.writeFileSync(D + "/settings.json", s);
  p = await start();
  return left.join(", ");
});
p.close();
sh("stop.sh");
fs.writeFileSync(S + "/run/t-life.json", JSON.stringify(res, null, 1));
console.log(res.filter((r) => r.ok).length, "of", res.length, "passed");
process.exit(0);
