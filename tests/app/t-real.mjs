// The real Claude Code and OpenCode on the same project, with a pretend model that does what the test says.
// They use settings folders of their own, so the user's sign-ins and settings are neither read nor changed.
// Programs that are not installed are skipped.
import { S, test, ok, eq, is, until, idle, said, done } from "./kit.mjs";
import { b64 } from "./fake/steps.mjs";
import { log, HTTP, PORT, providers, finish, LINES, project, agent, nameOf, g, go, tell, reached, results, view, R, E, cR, cW, cE, at, term, tail, type } from "./shared.mjs";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
const has = (c) => {
  try {
    return execFileSync("cmd", ["/c", `${c} --version`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").at(-1);
  } catch {
    return "";
  }
};
const home = `${S}/run/homes`;
const env = {
  claude: { CLAUDE_CONFIG_DIR: `${home}/claude`, ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_API_KEY: "pretend", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" },
  opencode: {
    ...Object.fromEntries(["CONFIG", "DATA", "CACHE", "STATE"].map((k) => [`XDG_${k}_HOME`, `${home}/opencode/${k.toLowerCase()}`])),
    OPENCODE_TEST_HOME: `${home}/opencode/home`,
    OPENCODE_DISABLE_AUTOUPDATE: "1",
    OPENCODE_DISABLE_MODELS_FETCH: "1",
    OPENCODE_CONFIG_CONTENT: JSON.stringify({ model: "pretend/pretend", providers: { pretend: { name: "Pretend", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL: `http://127.0.0.1:${PORT}/v1`, apiKey: "none" }, models: { pretend: { name: "Pretend" } } } } }),
  },
};
for (const d of ["claude", "opencode/home", "opencode/config", "opencode/data", "opencode/cache", "opencode/state"]) fs.mkdirSync(`${home}/${d}`, { recursive: true });
fs.writeFileSync(`${home}/claude/.claude.json`, JSON.stringify({ hasCompletedOnboarding: true }));
await providers([
  HTTP,
  { id: "real-claude", name: "Claude Code", kind: "claude", target: "claude", args: "", env: env.claude },
]);
const old = (await ok("boot")).settings.providers || {};
await ok("settings_set", { key: "providers", value: { ...old, opencode: { env: env.opencode } } });
const oR = (path) => ({ tool: "read", args: { path } });
const oW = (path, content) => ({ tool: "write", args: { path, content } });
const oE = (path, oldString, newString) => ({ tool: "edit", args: { path, oldString, newString } });
const versions = { "Claude Code": has("claude"), OpenCode: has("opencode") };
versions["OpenCode through Ollama"] = versions.OpenCode && has("ollama").replace("Warning: ", "");
// `ollama launch` sets OpenCode up by itself, and keeps what it chose in the home folder.
const { OPENCODE_CONFIG_CONTENT: _, ...bare } = env.opencode;
env.ollama = { ...bare, USERPROFILE: `${home}/ollama`.replaceAll("/", "\\"), OLLAMA_HOST: `127.0.0.1:${PORT}` };
fs.mkdirSync(`${home}/ollama`, { recursive: true });
console.log("found:", JSON.stringify(versions));
/** What a real program got back from each tool, from what it told the model last. */
const answer = async (c) => JSON.parse(/RESULTS ([\s\S]*)$/.exec(said(await idle(c, 90000)))?.[1] || "[]");

const kinds = [
  ["Claude Code", "real-claude", { model: "pretend" }, cR, cW, cE],
  ["OpenCode", "opencode", {}, oR, oW, oE],
].filter((k) => versions[k[0]]);
for (const [name, id, x, read, write, edit] of kinds)
  await test("real " + name, "in a chat: stopped, told why, and both changes stay", async () => {
    const d = project();
    const f = (p) => (id === "real-claude" ? `${d.d}/${p}`.replaceAll("/", "\\") : p);
    const [a, b] = [await agent("Real", id, d, x), await agent("Ben", "pretend", d)];
    await tell(a, [read(f("a.txt")), at("a", write(f("a.txt"), "all new\n")), read(f("a.txt")), edit(f("a.txt"), "line 2\n", "line 2 by Real\n"), write(f("own.txt"), "mine\n"), at("c", read(f("a.txt")))], "Change the second line.");
    await until(async () => { try { await reached(a, 1); return true; } catch { return false; } }, 60000, "the first read");
    await tell(b, [R("a.txt"), E("a.txt", "line 9", "line 9 by Ben"), at("b", R("a.txt"))], "Change the ninth line.");
    await reached(b, 2);
    go("a");
    await until(async () => (await view(d)).log.some((e) => e.p === "own.txt"), 30000, "its own file, as it says itself");
    go("b");
    const rb = (await results(b)).res;
    go("c");
    const r = await answer(a);
    // Claude Code compares a file with what it has read by itself, and does so first.
    is(/changed by “Ben [^”]+” after you read it.*Nothing was written/s.test(r[1]) || (id === "real-claude" && /modified since read/.test(r[1])), "stopped: " + r[1]);
    is(fs.readFileSync(log, "utf8").split("\n").some((l) => /Change the second line/.test(l) && l.includes("news from others") && l.includes("+line 9 by Ben")), "hears who it was");
    is(r[0].includes(`“${nameOf(b)}”`) === false && /line 9 by Ben/.test(r[2]), "reads the new version: " + r[2]);
    eq(d.read(), LINES.join("\n").replace("line 2\n", "line 2 by Real\n").replace("line 9", "line 9 by Ben") + "\n", "both changes");
    is(rb[2].includes("own.txt (new)") && rb[2].includes("+line 2 by Real"), "the other one hears about it: " + rb[2]);
    const v = await view(d);
    is(v.log.some((e) => e.p === "own.txt" && e.name === nameOf(a)) && !v.log.some((e) => /another program/.test(e.name)), "on record: " + JSON.stringify(v.log.map((e) => [e.p, e.t, e.name])));
    // The next message tells it what happened since.
    await tell(b, [R("a.txt"), E("a.txt", "line 7", "line 7 by Ben")]);
    await results(b);
    await tell(a, [read(f("a.txt"))], "Look again.");
    await answer(a);
    const q = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((q) => JSON.stringify(q.j.messages || "").includes("Look again.")).at(-1);
    is(JSON.stringify(q.j).includes("others_in_this_project") && JSON.stringify(q.j).includes("+line 7 by Ben"), "news at the start");
    return versions[name];
  });

/** A file with the settings, because a real user has them in place already. */
const settings = (d, e) => fs.writeFileSync(`${d.d}/.git/env.cmd`, "@echo off\r\nchcp 65001>nul\r\n" + Object.entries(e).map(([k, v]) => `set "${k}=${v}"`).join("\r\n") + "\r\n");
for (const [label, kind, line, read, write, edit] of [
  ["Claude Code", "claude", (t) => `claude -p "${t}" --model pretend --permission-mode acceptEdits`, cR, cW, cE],
  ["OpenCode", "opencode", (t) => `opencode run --auto "${t}"`, oR, oW, oE],
  ["OpenCode through Ollama", "ollama", (t) => `ollama launch opencode --model pretend -y -- run --auto "${t}"`, oR, oW, oE],
].filter((k) => versions[k[0]]))
  await test("real " + label, "in a terminal: takes part without any setting up", async () => {
    const name = label.split(" through")[0];
    const d = project();
    settings(d, env[kind]);
    const f = (p) => (kind === "claude" ? `${d.d}/${p}`.replaceAll("/", "\\") : p);
    const a = await agent("Ada", "pretend", d);
    await tell(a, [R("a.txt"), E("a.txt", "line 2\n", "line 2 by Ada\n"), at("a", R("a.txt"))], "Change the second line.");
    await reached(a, 2);
    const t = await term(d);
    const ask = kind === "claude" ? { tool: "mcp__plugin_switchyard-work_switchyard__project_work", args: {} } : { tool: "execute", args: { code: "return await tools.switchyard.project_work({})" } };
    await type(t.id, "call .git\\env.cmd");
    await ok("term_write", { id: t.id, data: line(`Change the ninth line. ${b64([write(f("a.txt"), "all new\n"), read(f("a.txt")), edit(f("a.txt"), "line 9", "line 9 by T"), ask, { ...read(f("a.txt")), gate: g("t") }])}`) + "\r" });
    await until(() => d.read().includes("line 9 by T"), 60000, "the agent in the terminal").catch(async (e) => { throw new Error(e.message + "\n" + (await tail(t.id)).slice(-900)); });
    const w = (await view(d)).who.find((x) => x.term);
    is(w?.on && w.name === `${name} in Left` && w.task.startsWith("Change the ninth line."), JSON.stringify(w));
    go("a");
    const ra = (await results(a)).res;
    is(ra[2].includes(`“${name} in Left” (${name}) has started`) && ra[2].includes("+line 9 by T"), "the chat hears about it: " + ra[2]);
    go("t");
    await until(async () => !(await view(d)).who.find((x) => x.term)?.on, 40000, "the turn to end");
    await until(async () => /RESULTS/.test(await tail(t.id)), 30000, "its answer");
    // What the program told the model, word for word.
    const q = fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).j).filter((j) => JSON.stringify(j.messages || "").includes("Change the ninth line.") && (j.tools || []).length).at(-1);
    const all = JSON.stringify(q);
    for (const s of [`a.txt was changed by “${nameOf(a)}”`, "Nothing was written", "others_in_this_project", `You are “${name} in Left”`]) is(all.includes(s), `${s} in what the model got: ${all.slice(-3000)}`);
    eq(d.read(), LINES.join("\n").replace("line 2\n", "line 2 by Ada\n").replace("line 9", "line 9 by T") + "\n", "both changes");
    await ok("term_close", { id: t.id });
    return versions[label];
  });
await ok("settings_set", { key: "providers", value: old });
await finish();
done("real");
