// Installed copy: run it, install over it, uninstall it. Uses its own data folder.
import fs from "node:fs";
import { execFileSync } from "node:child_process";
process.env.CDP = "9447";
const { main } = await import("./cdp.mjs");
import { HERE, S, SETUP, script } from "./env.mjs";
const D = S + "/run/instdata",
  I = S + "/run/inst";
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
const sh = (f) => script(f, { CDP: "9447", DATA: D, EXE: I + "/switchyard.exe" });
const ps = (c) => execFileSync("powershell.exe", ["-NoProfile", "-Command", c], { encoding: "utf8" }).trim();
const until = async (f, ms, w) => {
  const t = Date.now();
  for (;;) {
    if (await f()) return;
    if (Date.now() - t > ms) throw new Error("timed out: " + w);
    await sleep(80);
  }
};
const RUN = `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -EA 0).Switchyard`,
  ENTRY = `[bool](Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall' -EA 0 | Where-Object { $_.GetValue('DisplayName') -like 'Switchyard*' })`;
const LINKS = `@(Get-ChildItem "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs","$([Environment]::GetFolderPath('Desktop'))" -Filter 'Switchyard*' -EA 0).Count`;
let p, ok;
const start = async () => {
  sh("start.sh");
  p = await main();
  ok = async (m, a) => {
    const r = await p.rpc(m, a);
    if ("err" in r) throw new Error(m + ": " + r.err);
    return r.ok;
  };
};
const setup = (exe, args) =>
  new Promise((r) =>
    r(
      execFileSync("powershell.exe", ["-NoProfile", "-Command", `(Start-Process -FilePath $env:X -ArgumentList $env:A -PassThru -Wait).ExitCode`], {
        env: { ...process.env, X: exe.replace(/\//g, "\\"), A: args },
        encoding: "utf8",
      }).trim(),
    ),
  );
fs.rmSync(D, { recursive: true, force: true });
let note;
await test("installer", "installs without questions; the installed copy sets itself up and saves a note", async () => {
  const code = await setup(SETUP, "/S /D=" + I.replace(/\//g, "\\"));
  is(code === "0", "exit " + code);
  await start();
  await p.until(`document.querySelector(".welcome")`);
  await p.until(`!document.querySelector(".welcome .main").disabled`, 30000);
  await p.click(".welcome .main");
  await p.until(`document.querySelector(".canvas .node")`);
  note = await ok("create", { dir: "", name: "Stays", ext: ".md", text: "still here" });
  is(await ok("autostart", { on: true }), "starts with Windows");
  is(ps(RUN).includes("inst\\switchyard.exe"), "the entry points at the installed copy: " + ps(RUN));
  const files = fs.readdirSync(I, { recursive: true }).filter((f) => fs.statSync(I + "/" + f).isFile());
  return `${files.length} files, ${files.reduce((n, f) => n + fs.statSync(I + "/" + f).size, 0).toLocaleString("en")} bytes`;
});
await test("installer", "installing again while it runs ends it, keeps settings and files", async () => {
  const pid = +fs.readFileSync(S + "/run/pid-9447.win", "utf8");
  p.close();
  const code = await setup(SETUP, "/S /D=" + I.replace(/\//g, "\\"));
  is(code === "0", "exit " + code);
  let alive = true;
  try {
    process.kill(pid, 0);
  } catch {
    alive = false;
  }
  sh("stop.sh");
  await start();
  await p.until(`document.querySelector(".canvas .node")`);
  is(!(await p.ev(`!!document.querySelector(".welcome")`)), "already set up");
  is(
    (await ok("read", { p: note })).text?.includes?.("still here") ?? JSON.stringify(await ok("read", { p: note })).includes("still here"),
    "the note",
  );
  p.close();
  sh("stop.sh");
  return alive ? "the old copy kept running" : "the old copy was closed";
});
await test("installer", "uninstalling removes the program, shortcuts and entries, and leaves the workspace", async () => {
  const code = await setup(I + "/uninstall.exe", "/S");
  await until(() => !fs.existsSync(I + "/switchyard.exe") && ps(ENTRY) === "False", 15000, "the uninstall");
  is(ps(RUN) === "", "start entry left: " + ps(RUN));
  is(ps(LINKS) === "0", "shortcuts left");
  await until(() => !fs.existsSync(I) || !fs.readdirSync(I).length, 5000, "an empty folder");
  is(fs.existsSync(D + "/vault/Stays.md"), "the note stays");
  return "exit " + code;
});
fs.writeFileSync(S + "/run/t-inst.json", JSON.stringify(res, null, 1));
console.log(res.filter((r) => r.ok).length, "of", res.length, "passed");
process.exit(0);
