import { test, ok, is, chat, send, look, idle, said, done } from "./kit.mjs";
const real = (id) => async () => {
  const c = await chat("Live " + id + " " + Date.now().toString(36).slice(-4), {
    provider: id,
    model: id === "opencode" ? "opencode/big-pickle" : "",
    permission: "read",
  });
  await send(c, "Reply with exactly one word: READY");
  const m = await idle(c, 90000);
  const t = said(m).trim();
  await ok("trash", { p: c });
  if (!/ready/i.test(t)) throw new Error("got: " + (t || m.err || JSON.stringify(m).slice(0, 200)));
  return `${t} | ${m.model || ""} ${m.usage?.out || m.usage?.output || ""}`;
};
for (let i = 1; i < 5; i++) await test("live", "OpenCode answers, round " + i + " right after the last chat closed", real("opencode"));
await test("live", "OpenCode: two at once", async () => (await Promise.all([real("opencode")(), real("opencode")()])).join(" / "));
await test("live", "OpenCode: two agents talk in one group and stop by themselves", async () => {
  const one = { provider: "opencode", model: "opencode/big-pickle", permission: "read" };
  const c = await ok("chat_new", { dir: "", name: "Live group " + Date.now().toString(36).slice(-4), opts: { members: ["Ada", "Bo"].map((name) => ({ name, ...one })) } });
  await send(c, "Ada, choose a colour and name it. Bo, name the same colour Ada chose, in capital letters. One word each, then nothing more.");
  await idle(c, 180000);
  const l = (await look(c)).messages.slice(1);
  await ok("trash", { p: c });
  const words = l.map((m) => `${m.name}: ${m.role === "event" ? "[" + m.k + "]" : said(m).trim()}`).join(" / ").slice(0, 300);
  const by = (n) => l.filter((m) => m.role === "assistant" && m.name === n).map(said).join(" ");
  const colour = /[a-z]{3,}/i.exec(by("Ada"))?.[0];
  is(colour && by("Bo").toLowerCase().includes(colour.toLowerCase()), words);
  return words;
});
done("t-live");
