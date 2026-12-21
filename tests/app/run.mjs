// Runs the app tests on the release build: node tests/app/run.mjs [suite …] [--live] [--installer]
// They use their own copies of the app, their own data and stand-in agents, and leave your workspace alone.
import fs from "node:fs";
import { execFileSync, spawn } from "node:child_process";
import { EXE, HERE, S, script } from "./env.mjs";

const all = ["agents", "group", "linked", "together", "real", "work", "ui", "more", "rest", "crash"];
const beside = ["life", "phone"]; // these have a copy of their own, so they run next to the others
const args = process.argv.slice(2);
const named = args.filter((a) => !a.startsWith("--"));
const want = (l) => l.filter((s) => !named.length || named.includes(s));
if (!fs.existsSync(EXE)) throw new Error(`Build the app first, or set EXE. Not found: ${EXE}`);

// A fresh work folder: a small Git project, and settings that point at the stand-ins.
const run = S + "/run",
  proj = run + "/proj",
  data = run + "/data";
fs.rmSync(run, { recursive: true, force: true });
for (const d of [proj, data, S + "/shots"]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(proj + "/README.md", "# Test project\n");
const git = (...a) => execFileSync("git", ["-C", proj, ...a], { stdio: "ignore" });
git("init", "-b", "main");
git("config", "user.name", "Test");
git("config", "user.email", "test@example.invalid");
git("add", ".");
git("commit", "-m", "First");
const stand = (n) => ({ target: `${HERE}/fake/${n}.cmd` });
const providers = { claude: stand("claude"), codex: stand("codex"), gemini: stand("acp"), antigravity: stand("agy") };
fs.writeFileSync(data + "/settings.json", JSON.stringify({ vault: run + "/vault", general: { provider: "claude", onboarded: true }, providers }));

const suite = (name, ...more) =>
  new Promise((done) => {
    let out = "";
    const p = spawn(process.execPath, ["--no-warnings", `${HERE}/t-${name}.mjs`, ...more]);
    for (const s of [p.stdout, p.stderr]) s.on("data", (d) => (out += d));
    p.on("exit", (code) => (console.log(`\n== ${name}\n${out.trim()}`), done({ name, out, code })));
  });
const main = async () => {
  const got = [];
  const list = want(all);
  if (list.length || args.includes("--live")) {
    // A pretend microphone, so that dictation can be tested.
    script("start.sh", { ARGS: "--use-fake-device-for-media-stream --use-fake-ui-for-media-stream" });
    for (const s of list.filter((s) => s !== "crash")) got.push(await suite(s));
    if (args.includes("--live")) got.push(await suite("live"));
    if (list.includes("crash")) {
      await suite("crash", "start");
      script("stop.sh", { FORCE: "1" });
      script("start.sh");
      got.push(await suite("crash", "check"));
    }
    script("stop.sh");
  }
  return got;
};
const side = async () => {
  const got = [];
  for (const s of want(beside)) got.push(await suite(s));
  return got;
};
const got = (await Promise.all([main(), side()])).flat();
if (args.includes("--installer")) got.push(await suite("installer"));
// Phone access keeps its key in Windows Credential Manager, under a name made from the data folder.
const forget = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", HERE + "/forget.ps1"];
const left = execFileSync("powershell.exe", forget, { env: { ...process.env, TEST_DATA: [data, run + "/life"].join("|") }, encoding: "utf8" });
console.log("\n" + left.trim());
const count = (w) => got.reduce((n, g) => n + (g.out.match(new RegExp(`^${w}`, "gm")) || []).length, 0);
console.log(`\n${count("ok ")} passed, ${count("FAIL")} failed`);
process.exit(count("FAIL") || got.some((g) => g.code) ? 1 : 0);
