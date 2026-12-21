// "start" begins a long answer. run.mjs then kills the app. "check" looks at what came back.
import fs from "node:fs";
import { chat, data, done, eq, is, look, ok, p, send, test, until } from "./kit.mjs";
const dumps = data + "/webview/EBWebView/Crashpad/reports";
if (process.argv[2] === "start") {
  const c = await chat("Crash " + Date.now(), { provider: "claude" });
  await send(c, "slow");
  const g = await chat("Cut group " + Date.now(), { members: ["Ada", "Bo"].map((name) => ({ name, provider: "claude", permission: "read" })) });
  await send(g, "look");
  await until(async () => (await look(g)).live.status === "idle", 20000, "a first round");
  await send(g, "slow");
  await until(async () => (await look(g)).live.info.now?.length, 20000, "an agent to speak");
  await until(async () => ((await look(c)).live.turn?.blocks?.[0]?.s || "").length > 300, 20000, "some text");
  await p.sleep(2100); // an answer in progress is saved every two seconds
  fs.mkdirSync(dumps, { recursive: true });
  fs.writeFileSync(dumps + "/test.dmp", "memory of a crashed engine");
  process.exit(0);
}
process.argv.length = 2;
await test("crash", "a killed app comes back with the text it had, marked as cut off", async () => {
  const c = (await ok("chats"))
    .map((x) => x.p)
    .filter((x) => /\/Crash \d+\.chat/.test(x))
    .sort()
    .at(-1);
  const o = await look(c),
    m = o.messages.at(-1);
  is(m.role === "assistant" && /closed before/.test(m.error), m.error);
  is((m.blocks[0]?.s || "").length > 200, "the text was kept");
  eq(o.live.status, "idle");
  return `${m.blocks[0].s.length} characters kept`;
});
await test("crash", "a group that was talking rests, says so, and goes on when you write", async () => {
  const c = (await ok("chats"))
    .map((x) => x.p)
    .filter((x) => /\/Cut group \d+\.chat/.test(x))
    .sort()
    .at(-1);
  let o = await look(c);
  const [a, m] = o.messages.slice(-2);
  eq([a.name, a.role, m.role], ["Ada", "assistant", "event"]);
  is(/closed before/.test(a.error) && a.blocks[0].s.length > 20, "the text it had, under its name");
  is(/closed while the group was talking/.test(m.text), m.text);
  eq([o.live.status, o.meta.state], ["idle", "error"]);
  await p.sleep(800);
  eq((await look(c)).messages.length, o.messages.length, "nothing starts by itself");
  await send(c, "@Ada look");
  await until(async () => (await look(c)).live.status === "idle", 20000, "the answer");
  o = await look(c);
  const seen = JSON.parse(o.messages.at(-1).blocks[0].s.replace("SAW ", "")).msgs;
  is(seen.length >= 7 && seen[0][1] === "look", "it reads the conversation again: " + seen.length);
});
await test("crash", "what the browser engine wrote in a crash is removed at the next start", async () => {
  is(fs.existsSync(dumps), "the folder is where the engine keeps it");
  await until(() => !fs.readdirSync(dumps).some((f) => f.endsWith(".dmp")), 5000, "the dump to go");
});
done("t-crash");
