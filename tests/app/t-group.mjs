import { test, ok, bad, eq, is, until, chat, send, look, asked, idle, said, done, proj, vault, p } from "./kit.mjs";
import { CTRL, go, page, button, menuItem, shot, rect, onDisk } from "./ui.mjs";
import fs from "node:fs";
const tag = Date.now().toString(36).slice(-5);
const three = (x = {}) => ["Ada", "Bo", "Cy"].map((name) => ({ name, provider: "claude", permission: "read", ...x }));
const group = (name, members = three()) => ok("chat_new", { dir: "Tests", name: name + " " + tag, opts: { members, cwd: proj } });
const id = async (c, name) => (await look(c)).meta.members.find((m) => m.name === name).id;
const words = (c) => c.messages.filter((m) => m.role === "assistant").map((m) => `${m.name}: ${said(m)}`);
const saw = (m) => JSON.parse(said(m).replace("SAW ", ""));
const rests = async (c, ms = 60000) => (await idle(c, ms), await look(c));
const since = async (c, f) => {
  const n = (await look(c)).messages.length;
  await f();
  const v = await rests(c);
  return { ...v, messages: v.messages.slice(n) };
};

let A;
await test("group", "agents take turns, and each sees what the others said under their names", async () => {
  A = await group("Turns");
  const r = await since(A, () => send(A, "look שלום"));
  const a = r.messages.filter((m) => m.role === "assistant");
  eq(a.map((m) => m.name).join(), "Ada,Bo,Cy");
  eq(saw(a[0]).msgs, [["User", "look שלום"]]);
  eq(saw(a[1]).msgs.map((m) => m[0]).join(), "User,Ada");
  eq(saw(a[2]).msgs.map((m) => m[0]).join(), "User,Ada,Bo");
  is(saw(a[2]).msgs[1][1].startsWith("SAW"), "the words of the first agent");
  eq(saw(a[0]).members, "Ada, Bo, Cy");
  is(/It is your turn, Bo/.test(saw(a[1]).why), saw(a[1]).why);
  // The first two heard the third, had nothing to add, and the group rests by itself.
  eq(r.messages.filter((m) => m.k === "pass").map((m) => m.name).join(), "Ada,Bo");
  eq([r.live.status, r.meta.state], ["idle", "done"]);
});
await test("group", "the next message brings only what is new, in the same session", async () => {
  const before = (await look(A)).messages.filter((m) => m.role === "assistant").map(saw);
  const r = await since(A, () => send(A, "again"));
  const a = r.messages.filter((m) => m.role === "assistant").map(saw);
  // Bo had already heard Cy before it passed, so only the new message is left.
  eq(a[0].msgs, [["User", "again"]]);
  eq(a[2].msgs.map((m) => m[0]).join(), "User,Ada,Bo");
  eq(a.map((x) => x.sid), before.map((x) => x.sid), "sessions");
});
await test("group", "goes on for as long as they have something to add: no limit on rounds", async () => {
  const c = await group("Rounds");
  const r = await since(c, () => send(c, "rounds 20"));
  const w = words(r);
  eq(w.length, 60);
  eq(w.slice(0, 4), ["Ada: Ada 1", "Bo: Bo 1", "Cy: Cy 1", "Ada: Ada 2"]);
  eq(w.at(-1), "Cy: Cy 20");
  const u = r.messages.filter((m) => m.usage).length;
  is(u >= 62, "every turn says what it used: " + u);
  return "60 answers and " + (u - 60) + " passes";
});
await test("group", "@name asks one agent; that agent can hand the turn to another", async () => {
  let r = await since(A, () => send(A, "@bo only you"));
  eq(r.messages.map((m) => m.name || m.role).join(), "user,Bo");
  is(/asked you by name, Bo/.test(saw(r.messages[1]).why), "told why");
  r = await since(A, () => send(A, "@Ada hand to Cy"));
  eq(words(r).map((w) => w.slice(0, 7)), ["Ada: @C", "Cy: SAW"]);
  is(/Ada gave you the next turn, Cy/.test(saw(r.messages[2]).why), saw(r.messages[2]).why);
});
await test("group", "@all asks everyone at the same time, once; Stop ends the whole group", async () => {
  let r = await since(A, () => send(A, "@all hello"));
  eq(words(r).length, 3);
  for (const m of r.messages.slice(1)) eq(saw(m).msgs.at(-1), ["User", "@all hello"], "nobody sees the others' answers");
  await send(A, "@all slow");
  await until(async () => (await look(A)).live.info.now?.filter((x) => x.status === "running").length === 3, 15000, "three at once");
  await ok("chat_stop", { p: A });
  r = await rests(A, 8000);
  eq(r.messages.at(-1).text, "Stopped by the user");
  eq(r.meta.state, "stopped");
  is(r.messages.slice(-4, -1).every((m) => m.stopped), "each answer is marked as stopped");
});
await test("group", "Stop ends a conversation that would never end, and it stays ended", async () => {
  const c = await group("Forever");
  await send(c, "forever");
  await until(async () => words(await look(c)).length > 8, 20000, "some turns");
  await ok("chat_stop", { p: c });
  const n = (await rests(c, 8000)).messages.length;
  await p.sleep(1200);
  const v = await look(c);
  eq([v.messages.length, v.live.status], [n, "idle"]);
  // A message in the middle changes the subject for everyone, without waiting for the end.
  await send(c, "forever");
  await until(async () => words(await look(c)).length > 12, 20000, "more turns");
  await send(c, "look at something else");
  const r = await rests(c);
  is(words(r).slice(-3).every((w) => w.includes("SAW")), words(r).slice(-3).join("|"));
});
await test("group", "each agent keeps its own permission, and its question carries its name", async () => {
  const c = await group("Rights", [...three().slice(0, 1), { ...three()[1], permission: "ask" }, { ...three()[2], permission: "edits" }]);
  await send(c, "@all write");
  const q = await asked(c);
  eq([q.name, q.kind], ["Bo", "tool"]);
  is(/by-Bo\.txt/.test(q.title), q.title);
  eq((await ok("chats")).find((x) => x.p === c).status, "waiting");
  await ok("chat_answer", { p: c, id: q.id, ans: { ok: true } });
  const r = await rests(c);
  const w = words(r);
  is(w.includes("Ada: may not") && w.includes("Bo: wrote it"), w.join("|"));
  eq(w.at(-1), "Cy: wrote it", "the one that edits on its own comes after the others");
  eq([fs.existsSync(proj + "/by-Ada.txt"), fs.existsSync(proj + "/by-Bo.txt"), fs.existsSync(proj + "/by-Cy.txt")], [false, true, true]);
  // What changed while two worked side by side is kept apart, and can be put back.
  const f = r.messages.find((m) => m.k === "files");
  eq(f.files.map((x) => x.p), ["by-Bo.txt"]);
  eq(r.messages.at(-1).files.map((x) => x.p), ["by-Cy.txt"]);
  for (const m of [f, r.messages.at(-1)]) await ok("chat_undo", { p: c, id: m.id });
  is(!fs.existsSync(proj + "/by-Bo.txt") && !fs.existsSync(proj + "/by-Cy.txt"), "both put back");
});
await test("group", "agents join and leave in the middle of the conversation", async () => {
  const c = await group("Doors", three().slice(0, 2));
  await send(c, "forever");
  await until(async () => words(await look(c)).length > 3, 20000, "some turns");
  const d = await ok("group_add", { p: c, opts: { name: "Dee", provider: "claude", permission: "read" } });
  await until(async () => words(await look(c)).some((w) => w.startsWith("Dee: ")), 15000, "the new one to speak");
  await ok("group_drop", { p: c, m: await id(c, "Bo") });
  const n = words(await look(c)).length;
  await until(async () => words(await look(c)).length > n + 5, 15000, "more turns");
  is(!words(await look(c)).slice(n + 1).some((w) => w.startsWith("Bo")), "the one that left is silent");
  await ok("chat_stop", { p: c });
  const r = await rests(c);
  eq(r.messages.filter((m) => ["join", "leave"].includes(m.k)).map((m) => m.text), ["Dee joined", "Bo left"]);
  // Someone who joins later still gets the whole conversation.
  await ok("group_add", { p: c, opts: { name: "Eve", provider: "claude", permission: "read" } });
  const e = saw((await since(c, () => send(c, "@Eve look"))).messages.at(-1));
  is(e.msgs[0][1] === "forever" && e.msgs.some((m) => m[0] === "Bo") && e.msgs.length > 10, "sees the start: " + e.msgs.length);
  eq(onDisk(c).members.map((m) => m.name), ["Ada", "Dee", "Eve"]);
  is(onDisk(c).members[1].id === d, "the id it was given");
  await ok("group_name", { p: c, m: d, name: "Ada" });
  eq((await look(c)).meta.members[1].name, "Ada 2");
  eq((await since(c, () => send(c, "@ada 2 hi"))).messages.at(-1).name, "Ada 2");
});
await test("group", "an ordinary chat becomes a group and keeps its conversation", async () => {
  const c = await chat("Grows " + tag, { provider: "claude" });
  await send(c, "ping");
  await idle(c);
  await ok("group_add", { p: c, opts: { provider: "claude" } });
  const v = await look(c);
  eq(v.meta.members.map((m) => [m.name, m.permission]), [["Claude Code", "ask"], ["Claude Code 2", "ask"]]);
  eq(v.messages[1].name, "Claude Code");
  const m = saw((await since(c, () => send(c, "@Claude Code 2 look"))).messages.at(-1)).msgs;
  eq(m.map((x) => x[0]), ["User", "Claude Code", "Switchyard", "User"]);
  is(m[1][1].startsWith("pong"), m[1][1]);
});
await test("group", "different programs answer in one group; one that fails does not hold up the rest", async () => {
  const c = await group("Mixed", [...three().slice(0, 2), { provider: "codex", permission: "read" }, { provider: "antigravity", permission: "read" }]);
  let r = await since(c, () => send(c, "@codex and @OpenAI Codex and @google please"));
  eq(words(r).map((w) => w.split(":")[0]), ["OpenAI Codex", "Google Antigravity"]);
  for (const n of ["OpenAI Codex", "Google Antigravity"]) await ok("group_drop", { p: c, m: await id(c, n) });
  r = await since(c, () => send(c, "break"));
  const b = r.messages.filter((m) => m.name === "Bo");
  eq(b.length, 1, "asked once");
  is(b[0].error, "the reason is shown");
  is(saw(r.messages.find((m) => m.name === "Ada")).you === "Ada", "the other one answered");
});
await test("group", "a remark that ends in a pass is shown but does not start another round", async () => {
  const r = await since(A, () => send(A, "quiet"));
  eq(words(r).slice(1), ["Bo: Nothing from me.", "Cy: Nothing from me."]);
  eq(r.messages.length, 4);
});
await test("group", "answering again and starting over make everyone read afresh", async () => {
  const v = await look(A);
  const u = v.messages.filter((m) => m.role === "user");
  await ok("chat_cut", { p: A, id: u[1].id });
  let m = saw((await since(A, () => send(A, "@Cy look"))).messages.at(-1)).msgs;
  eq(m.map((x) => x[0]), ["User", "Ada", "Bo", "Cy (you)", "User"]);
  await ok("chat_clear", { p: A });
  m = saw((await since(A, () => send(A, "@Cy look"))).messages.at(-1)).msgs;
  eq(m, [["User", "@Cy look"]]);
});
await test("group", "a workflow step and a file reach the group", async () => {
  fs.writeFileSync(proj + "/hint.txt", "x");
  await ok("chat_send", { p: A, text: "@Ada look", files: [proj + "/hint.txt"], refs: [], skills: [] });
  await rests(A);
  const f = await ok("create", { dir: "Tests", name: "Ask group " + tag, ext: ".flow", text: JSON.stringify({ v: 1, nodes: [{ id: "in", type: "input", title: "in", x: 0, y: 0 }, { id: "a", type: "agent", title: "a", chat: A, prompt: "quiet {{input}}", x: 300, y: 0 }], edges: [{ id: "e", from: "in", to: "a", when: "always" }] }) });
  await ok("flow_run", { p: f, input: "now" });
  const r = await until(async () => { const x = (await ok("flow_runs", { p: f }))[0]; return x && x.status !== "running" && x; }, 30000, "the run");
  eq(r.status, "done", JSON.stringify(r).slice(0, 400));
  is(/^Ada: SAW/.test(r.nodes.a.text ?? r.nodes.a.out ?? JSON.stringify(r.nodes.a)) || JSON.stringify(r.nodes.a).includes("Ada: SAW"), JSON.stringify(r.nodes.a).slice(0, 300));
});
await test("group", "a workflow can stop a group, and leaves the members of its own chat alone", async () => {
  const flow = (name, n) => ok("create", { dir: "Tests", name: name + " " + tag, ext: ".flow", text: JSON.stringify({ v: 1, nodes: [{ id: "in", type: "input", title: "in", x: 0, y: 0 }, { id: "a", type: "agent", title: "a", x: 300, y: 0, ...n }], edges: [{ id: "e", from: "in", to: "a", when: "always" }] }) });
  const end = (f, n) => until(async () => { const l = await ok("flow_runs", { p: f }); return l.length === n && l[0].status !== "running" && l[0]; }, 30000, "the run");
  const c = await group("Reined");
  const f = await flow("Rein", { chat: c, prompt: "forever" });
  await ok("flow_run", { p: f, input: "" });
  await until(async () => words(await look(c)).length > 3, 20000, "some turns");
  await ok("flow_stop", { p: f });
  eq((await end(f, 1)).status, "stopped");
  eq((await rests(c, 8000)).messages.at(-1).text, "Stopped by the user");
  const own = await flow("Own", { provider: "claude", prompt: "ping" });
  await ok("flow_run", { p: own, input: "" });
  eq((await end(own, 1)).status, "done");
  const o = (await ok("chats")).find((x) => x.p.includes("Own " + tag)).p;
  await ok("group_add", { p: o, opts: { provider: "claude", permission: "read" } });
  await ok("flow_run", { p: own, input: "" });
  eq((await end(own, 2)).status, "done");
  const m = (await look(o)).meta;
  eq([m.provider, m.members.length], ["group", 2]);
});
await test("group", "safe edges: no members, settings that belong to one agent, copies, agents' own tools", async () => {
  const e = await ok("chat_new", { dir: "Tests", name: "Empty " + tag, opts: { members: [] } });
  is(/Add an agent/.test(await bad("chat_send", { p: e, text: "hi" })), "says what to do");
  await bad("chat_set", { p: A, patch: { permission: "full" } });
  await bad("chat_set", { p: A, m: await id(A, "Bo"), patch: { cwd: "C:/" } });
  await bad("group_drop", { p: A, m: "nobody" });
  const d = await ok("duplicate", { p: A });
  const [x, y] = [(await look(A)).meta.members, (await look(d)).meta.members];
  eq(y.map((m) => m.name), x.map((m) => m.name));
  is(!y.some((m) => x.some((n) => n.id === m.id)), "ids of their own");
  // A copy of the file made outside the app also gets its own agents, with the conversation.
  fs.copyFileSync(`${vault}/${A}`, `${vault}/Tests/Outside ${tag}.chat`);
  const o = await look(`Tests/Outside ${tag}.chat`);
  is(o.messages.length > 0 && !o.meta.members.some((m) => x.some((n) => n.id === m.id)), "copy");
  // An ordinary agent can read a group but not write in it.
  const c = await chat("Outsider " + tag, { provider: "claude", permission: "full", tools: true });
  await send(c, "mcp " + JSON.stringify({ name: "send_to_agent", arguments: { path: A, prompt: "hi" } }));
  is(/Only the user can write there/.test(said(await idle(c))), "refused");
});

// ---- the screen
const strip = page(".crew");
await test("group screen", "a new group asks who joins, and shows them in a row", async () => {
  await p.key("k", CTRL);
  await p.until(`document.querySelector(".palette input")`, 4000);
  await p.type(">New group chat");
  await p.until(`document.querySelector(".hits .on")?.textContent.startsWith("New group chat")`, 6000);
  await p.key("Enter");
  await p.until(`document.querySelector(${JSON.stringify(page(".start"))})?.textContent.includes("Choose who joins")`, 6000);
  await p.until(button("Claude Code", page(".start")), 8000);
  await shot("group-new");
  await p.click(button("Claude Code", page(".start")));
  await p.until(`document.querySelectorAll(${JSON.stringify(strip + ">button:not(.b)")}).length===1`, 5000);
  await p.click(button("Add an agent", strip));
  await p.until(menuItem("Claude Code"), 3000);
  await p.click(menuItem("Claude Code"));
  await p.until(`document.querySelectorAll(${JSON.stringify(strip + ">button:not(.b)")}).length===2`, 5000);
  is(await p.ev(`document.querySelector(${JSON.stringify(page(".start"))})?.textContent.includes("There is no limit")`), "the rules stay until somebody writes");
  is(await p.ev(`!document.querySelector(${JSON.stringify(page(".head .ctx"))})`), "one bar can't speak for several agents");
  return p.ev(`[...document.querySelectorAll(${JSON.stringify(strip + ">button:not(.b)")})].map(b=>b.textContent).join(", ")`);
});
await test("group screen", "@ offers the agents and everyone; picking one writes the name", async () => {
  await p.ev(`document.querySelector(${JSON.stringify(page("textarea"))}).focus()`);
  await p.type("@cla");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".sugs button"))}).length>=2`, 4000);
  await p.key("ArrowDown");
  await p.key("Enter");
  await p.type("look");
  eq(await p.ev(`document.querySelector(${JSON.stringify(page("textarea"))}).value`), "@Claude Code 2 look");
  await p.key("Enter");
  await p.until(`document.querySelector(${JSON.stringify(page(".msg.assistant .who"))})?.textContent.includes("Claude Code 2")`, 8000);
  await p.until(`/tokens in 1 turn/.test(document.querySelector(${JSON.stringify(strip + " .used")})?.textContent)`, 5000);
});
await test("group screen", "shows every agent while it writes, and one button stops them all", async () => {
  await p.ev(`document.querySelector(${JSON.stringify(page("textarea"))}).focus()`);
  await p.type("@all slow");
  await p.key("Escape");
  await p.key("Enter");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".msg[aria-busy] .md"))}).length===2`, 10000);
  await p.sleep(500);
  await shot("group-live");
  eq(await p.ev(`document.querySelectorAll(${JSON.stringify(strip + " .lamp.running")}).length`), 2);
  await p.click(button("Stop the whole group"));
  await p.until(`!document.querySelector(${JSON.stringify(page(".msg[aria-busy]"))})&&document.querySelector(${JSON.stringify(page(".list"))}).textContent.includes("Stopped by the user")`, 8000);
  eq(await p.ev(`document.querySelectorAll(${JSON.stringify(page(".msg.assistant"))}).length`), 3, "no answer is shown twice");
});
await test("group screen", "members can be changed, and full access is asked about first", async () => {
  await p.click(button("Members", strip));
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".member"))}).length===2`, 3000);
  await p.ev(`(()=>{const s=document.querySelector(${JSON.stringify(page(".member select.mode"))});s.value="full";s.dispatchEvent(new Event("change",{bubbles:true}))})()`);
  await p.until(`document.querySelector("[role=dialog]")?.textContent.includes("full access")`, 3000);
  await p.click(`[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent==="Cancel")`);
  await p.until(`!document.querySelector("[role=dialog]")`, 2000);
  eq(await p.ev(`document.querySelector(${JSON.stringify(page(".member select.mode"))}).value`), "ask");
  await p.ev(`(()=>{const s=document.querySelector(${JSON.stringify(page(".member select.mode"))});s.value="read";s.dispatchEvent(new Event("change",{bubbles:true}))})()`);
  await p.until(`document.querySelector(${JSON.stringify(page(".member select.mode.read"))})`, 3000);
  await p.click(button("More about Claude Code", page(".member")));
  await p.sleep(200);
  await shot("group-members");
  const w = await p.ev(`(()=>{const l=document.querySelector(${JSON.stringify(page(".panel"))});return l.scrollWidth<=l.clientWidth+1})()`);
  is(w, "nothing is wider than the panel");
  is((await rect(page(".member .switch")))[2] < 60, "the switch keeps its size");
  is((await rect(page(".member-row")))[3] < 45, "a member fits on one line");
  await p.click(button("Take Claude Code 2 out", page(".member")));
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".member"))}).length===1`, 4000);
  await p.click(button("Close", page(".panel")));
});
await test("group screen", "an ordinary chat gets an agent from its menu; a question shows who asks", async () => {
  const c = await chat("Menu " + tag, { provider: "claude" });
  await go("Menu " + tag);
  await p.until(button("More", page(".head")), 4000);
  await p.click(button("More", page(".head")));
  await p.click(menuItem("Add an agent"));
  await p.until(`document.querySelectorAll('.menu [role^="menuitem"]').length&&${menuItem("Claude Code")}`, 3000);
  await p.click(menuItem("Claude Code"));
  await p.until(`document.querySelectorAll(${JSON.stringify(strip + ">button:not(.b)")}).length===2`, 5000);
  await send(c, "@Claude Code write");
  await p.until(`document.querySelector(${JSON.stringify(page(".request"))})?.textContent.includes("Claude Code asks")`, 8000);
  await shot("group-asks");
  await p.click(button("Deny", page(".request")));
  await until(async () => words(await look(c)).some((w) => w.includes("may not")), 8000, "the answer");
  is((await rect(page(".crew")))[3] < 60, "the row of members stays on one line");
});
done("t-group");
