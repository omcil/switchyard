// Linked terminals: real shells side by side, typing in all of them, shared notes, and what agents may read.
import { test, ok, bad, eq, is, until, chat, send, look, asked, idle, said, done, proj, vault, data, p } from "./kit.mjs";
import { CTRL, go, page, button, menuItem, shot, onDisk, drag, rect } from "./ui.mjs";
import fs from "node:fs";
import http from "node:http";
const tag = Date.now().toString(36).slice(-5);
const NOTES = proj + "/terminal-notes.md";
// One for each copy of the app, so that several can be tested at once.
const PORT = 18996 + (+(process.env.CDP || 9333) - 9333);
const tail = async (id) => Buffer.from((await ok("term_tail", { id })) || "", "base64").toString("utf8");
const view = (set, start = false) => ok("linked_open", { p: set, start });
const terms = async (set, start) => (await view(set, start)).panes.map((x) => x.term);
const alive = async (id) => (await ok("terms")).some((t) => t.id === id);
const prompt = (id) => until(async () => (await tail(id)).length > 20, 25000, "a prompt");
const run = (id, line) => ok("term_write", { id, data: line + "\r" });
const shows = (id, re, w) => until(async () => re.test(await tail(id)), 20000, w || String(re));
const loose = (x = {}) => ok("term_open", { cwd: proj, shell: "cmd", title: "", cols: 90, rows: 24, ...x });
const pane = (name) => page(`.pane[aria-label="${name}"]`);
const pick = async (item) => {
  await p.until(menuItem(item), 5000);
  await p.click(menuItem(item));
};
const yes = async (title) => {
  await p.until(`document.querySelector('.dialog')?.ariaLabel===${JSON.stringify(title)}`, 4000);
  await p.click(".dialog button[type=submit]");
};
// Ctrl+W belongs to the shell while a terminal has the focus, so a tab is closed with its button.
const closeTab = () => p.click('.tab.on > button:last-child');
const focusTerm = (name) => p.click(pane(name) + " .xterm-screen");

await ok("create", { dir: "", name: "Linked " + tag, ext: "", text: "" });
const DIR = "Linked " + tag;
await ok("link", { p: DIR, cwd: proj });
let A, ids;

await test("linked", "a new set starts two shells in the project, side by side", async () => {
  await go(">New linked terminals");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".pane .xterm"))}).length===2`, 15000);
  const first = (await ok("linked_all"))[0];
  is(first.live === 2, JSON.stringify(first));
  // Ended ones must not come back while the set is still open.
  await ok("linked_end", { p: first.p });
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".pane .term-end"))}).length===2`, 5000);
  await p.sleep(600);
  eq((await ok("linked_all"))[0].live, 0, "still running");
  await ok("trash", { p: first.p });
  // One in the linked folder, with plain shells, for the rest of the tests.
  A = await ok("linked_new", { dir: DIR, name: "", ids: [] });
  eq(A, `${DIR}/proj terminals.terms`);
  const f = JSON.parse(fs.readFileSync(`${vault}/${A}`, "utf8"));
  for (const x of f.panes) x.shell = "cmd";
  fs.writeFileSync(`${vault}/${A}`, JSON.stringify(f));
  ids = await terms(A, true);
  is(ids[0] && ids[1] && ids[0] !== ids[1], "two terminals");
  for (const id of ids) {
    await prompt(id);
    await until(async () => (await tail(id)).includes("proj"), 10000, "a prompt in the project folder");
  }
});
await test("linked", "two windows that open a set at once share its terminals", async () => {
  const B = await ok("linked_new", { dir: DIR, name: "Twice", ids: [] });
  const r = await Promise.all(Array.from({ length: 8 }, () => terms(B, true)));
  eq(new Set(r.map((x) => x.join())).size, 1, "different terminals");
  eq((await ok("linked_all")).find((s) => s.p === B).live, 2);
  await ok("linked_end", { p: B });
  await ok("trash", { p: B });
});
await test("linked", "typing goes to one terminal, and to all of them with the switch on", async () => {
  await go("proj terminals");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".pane .xterm"))}).length===2`, 8000);
  await focusTerm("Terminal 1");
  await p.type("echo only-%OS%-one");
  await p.key("Enter");
  await shows(ids[0], /only-Windows_NT-one/);
  is(!(await tail(ids[1])).includes("only-"), "the other one got it too");
  await p.click(button("Type in all"));
  await p.until(`document.querySelector(${JSON.stringify(page(".linked.both"))})`, 3000);
  await focusTerm("Terminal 2");
  for (const c of "echo both-%OS%-123456789") await p.type(c);
  await p.key("Enter");
  for (const id of ids) await shows(id, /both-Windows_NT-123456789/);
  await shot("linked-all");
  await p.click(button("Type in all"));
  await focusTerm("Terminal 1");
  await p.type("echo again-%OS%");
  await p.key("Enter");
  await shows(ids[0], /again-Windows_NT/);
  is(!(await tail(ids[1])).includes("again-"), "the switch stays on");
});
await test("linked", "what a terminal answers by itself stays its own; pasted text reaches all", async () => {
  await p.click(button("Type in all"));
  // Both shells start a program that asks the terminal what it is and shows every byte it gets.
  const ask = `${proj}/ask.mjs`;
  fs.writeFileSync(ask, `process.stdin.setRawMode(true);let g="";process.stdin.on("data",d=>{g+=d;if(g.includes("q")){console.log("GOT"+JSON.stringify(g)+"END");process.exit()}});if(process.argv[2])process.stdout.write("\\x1b[6n\\x1b[c\\x1b[?2004h");console.log("READY");`);
  await run(ids[0], "node ask.mjs 1");
  await run(ids[1], "node ask.mjs");
  for (const id of ids) await shows(id, /READY/);
  await p.sleep(400);
  await focusTerm("Terminal 1");
  await p.ev(`(()=>{const d=new DataTransfer();d.setData("text/plain","pasted");document.querySelector(${JSON.stringify(pane("Terminal 1") + " textarea")}).dispatchEvent(new ClipboardEvent("paste",{clipboardData:d,bubbles:true,cancelable:true}))})()`);
  await p.sleep(300);
  await p.key("q");
  const got = [];
  for (const id of ids) {
    await shows(id, /GOT.*END/s);
    got.push(JSON.parse(/GOT(".*?")END/.exec((await tail(id)).replace(/\x1b\[[\d;?]*[a-zA-Z]|[\r\n]/g, ""))[1]));
  }
  fs.rmSync(ask);
  await p.click(button("Type in all"));
  is(got[0].includes("pasted"), "first: " + JSON.stringify(got[0]));
  eq(got[1], "pastedq", "second");
  return JSON.stringify(got);
});
await test("linked", "running terminals can be linked from their menu, with what they showed", async () => {
  const [x, y] = [await loose(), await loose({ title: "Server" })];
  await prompt(x.id);
  await run(x.id, "echo before-linking");
  await shows(x.id, /before-linking\r\n/);
  await go(">Agents");
  await p.until(button("Server"), 5000);
  await p.click(button("Server"));
  await p.until(`document.querySelector(${JSON.stringify(page(".term .xterm"))})`, 5000);
  await p.click(button("More"));
  await pick("Link with");
  await shot("linked-menu");
  await pick("Command Prompt, proj");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".pane .xterm"))}).length===2`, 8000);
  const s = (await ok("linked_all")).find((s) => s.p !== A && s.live === 2);
  eq(s.p, `${DIR}/proj terminals 2.terms`);
  eq((await view(s.p)).panes.map((q) => [q.name, q.term]), [["Server", y.id], ["Command Prompt", x.id]]);
  await p.until(`document.querySelector(${JSON.stringify(pane("Command Prompt"))}).innerText.includes("before-linking")`, 5000);
  is(!(await p.ev(`[...document.querySelectorAll(".tab")].some(t=>t.textContent.trim()==="Terminal")`)), "its own tab is gone");
  is(/already linked/.test(await bad("linked_add", { p: A, id: x.id })), "linked twice");
  // Unlinking leaves it running on its own.
  const one = (await view(s.p)).panes[1];
  await ok("linked_drop", { p: s.p, pane: one.id });
  is(await alive(x.id), "it still runs");
  eq((await view(s.p)).panes.length, 1);
  await ok("linked_add", { p: s.p, id: x.id });
  await ok("linked_drop", { p: s.p, pane: (await view(s.p)).panes[1].id, end: true });
  await until(async () => !(await alive(x.id)), 5000, "it to end");
  await ok("linked_end", { p: s.p });
  await ok("trash", { p: s.p });
});
await test("linked", "a terminal that ended stays ended, keeps its text, and starts again when asked", async () => {
  await go("proj terminals");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".pane .xterm"))}).length===2`, 8000);
  await run(ids[1], "echo last-words & exit 3");
  await p.until(button("Start again", pane("Terminal 2")), 8000);
  is(/last-words[\s\S]*Ended with code 3/.test(await p.ev(`document.querySelector(${JSON.stringify(pane("Terminal 2"))}).innerText`)), "text and code");
  eq((await terms(A))[1], null);
  await p.click(button("Start again", pane("Terminal 2")));
  ids = await until(async () => { const t = await terms(A); return t[1] && t; }, 8000, "a new terminal");
  is(ids[1] !== null && (await alive(ids[0])), "both run");
  await prompt(ids[1]);
});
await test("linked", "adding, renaming and resizing are kept", async () => {
  await p.click(button("Add a terminal"));
  await pick("New Command Prompt");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".pane .xterm"))}).length===3`, 8000);
  await p.click(button("More about Terminal 3"));
  await pick("Rename");
  await p.until(`document.querySelector(".dialog input")`, 3000);
  await p.key("a", CTRL);
  await p.type("Tests בדיקות");
  await p.key("Enter");
  await p.until(`document.querySelector(${JSON.stringify(pane("Tests בדיקות"))})`, 5000);
  const r = await rect(page(".col-grip"));
  await drag([r[0] + 4, r[1] + 200], [r[0] + 104, r[1] + 200]);
  await until(async () => onDisk(A).cols?.[0] > 1.1, 4000, "the widths");
  const f = onDisk(A);
  eq(f.panes.map((x) => x.name), ["Terminal 1", "Terminal 2", "Tests בדיקות"]);
  is(!/cmd.exe|echo/.test(JSON.stringify(f)), "no commands in the file");
  await ok("linked_set", { p: A, pane: f.panes[2].id, name: "Terminal 1" });
  eq(onDisk(A).panes[2].name, "Terminal 1 2", "names stay different");
  await shot("linked");
  await ok("linked_drop", { p: A, pane: f.panes[2].id, end: true });
});

// ---- notes
const box = page(".linked-notes textarea");
const text = () => p.ev(`document.querySelector(${JSON.stringify(box)})?.value`);
await test("notes", "are a file in the project; nothing is made until you write", async () => {
  is(!fs.existsSync(NOTES), "a file before anyone wrote");
  await p.click(button("Notes"));
  await p.until(`document.querySelector(${JSON.stringify(box)})?.disabled===false`, 4000);
  await p.sleep(600);
  is(!fs.existsSync(NOTES), "made by looking");
  await p.click(box);
  await p.type("Goal: ship it\nשלום\n");
  await until(() => fs.existsSync(NOTES) && fs.readFileSync(NOTES, "utf8") === "Goal: ship it\nשלום\n", 4000, "the file");
});
await test("notes", "what an agent writes appears, and your own typing at the same time is kept", async () => {
  fs.appendFileSync(NOTES, "agent: step 1 done\n");
  await until(async () => (await text()).endsWith("step 1 done\n"), 5000, "the agent's line");
  // Both change the file within the same moment, in different places.
  await p.ev(`(()=>{const b=document.querySelector(${JSON.stringify(box)});b.focus();b.setSelectionRange(13,13)})()`);
  await p.type(" today");
  fs.appendFileSync(NOTES, "agent: step 2 done\n");
  const want = "Goal: ship it today\nשלום\nagent: step 1 done\nagent: step 2 done\n";
  await until(() => fs.readFileSync(NOTES, "utf8") === want, 6000, "both changes in the file");
  await until(async () => (await text()) === want, 4000, "both changes on screen");
  eq(await p.ev(`document.querySelector(${JSON.stringify(box)}).selectionStart`), 19, "the caret");
});
await test("notes", "two changes of the same words are never lost: you choose", async () => {
  await p.ev(`(()=>{const b=document.querySelector(${JSON.stringify(box)});b.focus();b.setSelectionRange(6,10)})()`);
  await p.type("MINE");
  fs.writeFileSync(NOTES, fs.readFileSync(NOTES, "utf8").replace("ship", "THEIRS"));
  await p.until(button("Keep mine"), 5000);
  is(fs.readFileSync(NOTES, "utf8").includes("THEIRS") && (await text()).includes("MINE"), "both still there");
  await p.click(button("Keep mine"));
  await until(() => /MINE/.test(fs.readFileSync(NOTES, "utf8")) && !/THEIRS/.test(fs.readFileSync(NOTES, "utf8")), 4000, "mine");
  // Line endings that another program chose stay.
  fs.writeFileSync(NOTES, "one\r\ntwo\r\n");
  await until(async () => (await text()) === "one\ntwo\n", 5000, "the new text");
  await p.ev(`(()=>{const b=document.querySelector(${JSON.stringify(box)});b.focus();b.setSelectionRange(8,8)})()`);
  await p.type("three");
  await until(() => fs.readFileSync(NOTES, "utf8") === "one\r\ntwo\r\nthree", 4000, "the file");
  await shot("linked-notes");
  await p.click(button("Close the notes"));
});

// ---- what agents may read
const call = async (c, name, args, answer, always) => {
  await send(c, "mcp " + JSON.stringify({ name, arguments: args }));
  let q;
  if (answer !== undefined) {
    q = await asked(c);
    await ok("chat_answer", { p: c, id: q.id, ans: { ok: answer, always, class: q.class } });
  }
  const r = JSON.parse(said(await idle(c)));
  return { q, text: r.r.content[0].text, err: !!r.r.isError };
};
let C;
await test("agents", "a terminal is read only after you allow it, also in a read-only chat", async () => {
  await run(ids[0], "cls & echo \x1b[32msecret\x1b[0m-%OS%-word");
  await shows(ids[0], /secret.*Windows_NT-word/);
  C = await chat("Reader " + tag, { provider: "claude", permission: "read", tools: true });
  const l = await call(C, "list_terminals", {});
  is(l.text.includes(`id ${ids[0]}: Terminal 1`) && l.text.includes("terminal-notes.md"), l.text);
  // The question as the user sees it.
  await go("Reader " + tag);
  await send(C, "mcp " + JSON.stringify({ name: "read_terminal", arguments: { id: ids[0] } }));
  const seen = await asked(C);
  await p.until(`document.querySelector(".page:not([hidden])")?.innerText.includes("Read what the terminal")`, 5000);
  await shot("linked-question");
  await ok("chat_answer", { p: C, id: seen.id, ans: { ok: false } });
  await idle(C);
  const no = await call(C, "read_terminal", { id: ids[0] }, false);
  eq([no.q.title, no.q.class, no.err], ["Read what the terminal “Terminal 1” in “proj terminals” shows", "terminal", true]);
  is(!no.text.includes("Windows_NT"), no.text);
  const r = await call(C, "read_terminal", { id: ids[0], lines: 5 }, true);
  is(/secret-Windows_NT-word/.test(r.text) && !r.text.includes("\x1b"), r.text);
  // Once is once, and full access needs no questions.
  is((await call(C, "read_terminal", { id: ids[0] }, true)).q, "asked again");
  const F = await chat("Full " + tag, { provider: "claude", permission: "full", tools: true });
  is(/Windows_NT/.test((await call(F, "read_terminal", { id: ids[0] })).text), "full access");
});
await test("agents", "“from now on” covers that one terminal only", async () => {
  await call(C, "read_terminal", { id: ids[0] }, true, true);
  is(!(await call(C, "read_terminal", { id: ids[0] })).q, "still asks");
  is((await call(C, "read_terminal", { id: ids[1] }, false)).err, "the other one");
});
await test("agents", "the switch lets every agent read this set, until it is off", async () => {
  await go("proj terminals");
  await p.click(button("Let agents read"));
  await yes("Let agents read these terminals?");
  await p.until(button("Agents can read"), 4000);
  const D = await chat("Other " + tag, { provider: "claude", permission: "ask", tools: true });
  is(/Windows_NT/.test((await call(D, "read_terminal", { id: ids[0] })).text), "reads without a question");
  // The permission is not in the file, where an agent could write it.
  eq(Object.keys(onDisk(A)).sort(), ["cols", "cwd", "id", "panes", "v"]);
  is(JSON.parse(fs.readFileSync(data + "/linked.json", "utf8"))[onDisk(A).id] === true, "kept in the app's data");
  const copy = await ok("duplicate", { p: A });
  const v = await view(copy, true);
  eq(v.read, false, "a copy");
  is(v.id !== onDisk(A).id && !v.panes.some((x) => ids.includes(x.term)), "a copy has its own terminals");
  await ok("linked_end", { p: copy });
  await ok("trash", { p: copy });
  await p.click(button("Agents can read"));
  await p.until(button("Let agents read"), 4000);
  is((await call(D, "read_terminal", { id: ids[0] }, false)).err, "asks again");
});
await test("agents", "terminals that are not linked can't be listed or read, and nothing can be typed", async () => {
  const t = await loose({ title: "Private" });
  const l = await call(C, "list_terminals", {});
  is(!l.text.includes(t.id) && !l.text.includes("Private"), l.text);
  const r = await call(C, "read_terminal", { id: t.id });
  is(r.err && /No linked terminal/.test(r.text), r.text);
  is((await call(C, "term_write", { id: ids[0], data: "x" })).err, "typing");
  const f = await call(C, "read_item", { path: A });
  is(!f.text.includes(ids[0]) && /read_terminal/.test(f.text), f.text);
  await ok("term_close", { id: t.id });
});
await test("agents", "a model without its own program is asked in the same way", async () => {
  let seen = [];
  const srv = http.createServer((q, r) => {
    let b = "";
    q.on("data", (c) => (b += c)).on("end", () => {
      if (q.url.endsWith("/models")) return r.end(JSON.stringify({ data: [{ id: "tiny" }] }));
      const m = JSON.parse(b).messages;
      seen.push(m.at(-1));
      r.writeHead(200, { "content-type": "text/event-stream" });
      const d = (x, f) => r.write("data: " + JSON.stringify({ choices: [{ delta: x, finish_reason: f || null }] }) + "\n\n");
      if (m.at(-1).role === "tool" || m.at(-1).content.includes("just look")) (d({ content: "done" }), d({}, "stop"));
      else (d({ tool_calls: [{ index: 0, id: "c1", function: { name: "read_terminal", arguments: JSON.stringify({ id: m.at(-1).content.includes("second") ? ids[1] : ids[0] }) } }] }), d({}, "tool_calls"));
      r.end("data: [DONE]\n\n");
    });
  });
  await new Promise((k) => srv.listen(PORT, "127.0.0.1", k));
  const was = (await ok("boot")).settings.custom;
  await ok("settings_set", { key: "custom", value: [...was, { id: "linked-local", name: "Local", kind: "http", target: `http://127.0.0.1:${PORT}/v1`, args: "", env: {} }] });
  const c = await chat("Local " + tag, { provider: "linked-local", model: "tiny", tools: true, permission: "read" });
  await send(c, "first");
  let q = await asked(c);
  eq(q.class, "terminal");
  await ok("chat_answer", { p: c, id: q.id, ans: { ok: true, always: true, class: q.class } });
  await idle(c);
  is(/Windows_NT/.test(seen.at(-1).content), "the text");
  await send(c, "first");
  await idle(c);
  is(/Windows_NT/.test(seen.at(-1).content), "from now on");
  await send(c, "second");
  q = await asked(c);
  await ok("chat_answer", { p: c, id: q.id, ans: { ok: false } });
  await idle(c);
  is(/Error/.test(seen.at(-1).content), "the other terminal was not covered");
  // Pointing at a set in your own message is permission to send what it shows.
  await send(c, "just look", { refs: [{ kind: "terms", path: A }] });
  await idle(c);
  is(/<reference kind="terms"[\s\S]*## Terminal 1[\s\S]*Windows_NT[\s\S]*<\/reference>/.test(seen.at(-1).content), seen.at(-1).content.slice(0, 300));
  await ok("settings_set", { key: "custom", value: was });
  srv.close();
});
// ---- files and places
await test("linked", "a damaged file says so, and one made by hand works", async () => {
  fs.writeFileSync(`${vault}/${DIR}/Broken.terms`, "{ not json");
  is(/damaged/.test(await bad("linked_open", { p: `${DIR}/Broken.terms` })), "message");
  eq(fs.readFileSync(`${vault}/${DIR}/Broken.terms`, "utf8"), "{ not json", "left alone");
  fs.writeFileSync(`${vault}/${DIR}/Hand.terms`, JSON.stringify({ cwd: "C:/no/such/folder", panes: [{ id: "a", name: "One", shell: "cmd" }, { id: "a", name: "Same" }, { name: "No id" }] }));
  const v = await view(`${DIR}/Hand.terms`, true);
  eq([v.panes.length, v.lost], [1, "C:/no/such/folder"]);
  is(v.id.length > 8 && v.panes[0].term, "started");
  await go("Hand");
  await p.until(`document.querySelector(${JSON.stringify(page(".linked"))})?.innerText.includes("can't be found")`, 6000);
  await closeTab();
  await ok("linked_end", { p: `${DIR}/Hand.terms` });
  is(/damaged|not linked/.test(await bad("linked_open", { p: "Home.canvas" })), "another kind of file");
  for (const f of ["Broken", "Hand"]) await ok("trash", { p: `${DIR}/${f}.terms` });
});
await test("linked", "renaming keeps the terminals; a narrow window shows them one above the other", async () => {
  const to = `${DIR}/Moved.terms`;
  await ok("rename", { from: A, to });
  eq(await terms(to), ids);
  A = to;
  await go("Moved");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".pane .xterm"))}).length===2`, 8000);
  await p.send("Emulation.setDeviceMetricsOverride", { width: 760, height: 800, deviceScaleFactor: 1, mobile: false });
  await p.sleep(400);
  const r = await p.ev(`[...document.querySelectorAll(${JSON.stringify(page(".pane"))})].map(x=>{const r=x.getBoundingClientRect();return [r.x,r.y,r.width]})`);
  await shot("linked-narrow");
  await p.send("Emulation.clearDeviceMetricsOverride");
  await ok("settings", { patch: { appearance: { theme: "dark" } } });
  await p.until(`document.documentElement.dataset.theme==="dark"`, 3000);
  await p.sleep(300);
  await shot("linked-dark");
  await ok("settings", { patch: { appearance: { theme: "light" } } });
  is(r[0][0] === r[1][0] && r[1][1] > r[0][1], JSON.stringify(r));
});
await test("linked", "closing the tab leaves them running; opening it again shows the same ones", async () => {
  await closeTab();
  await p.until(`[...document.querySelectorAll(".toasts *")].some(x=>/keep running/.test(x.textContent))`, 4000);
  is((await alive(ids[0])) && (await alive(ids[1])), "they run");
  await go("Moved");
  await p.until(`document.querySelector(${JSON.stringify(pane("Terminal 1"))})?.innerText.includes("Windows_NT")`, 8000);
  eq(await terms(A), ids);
});
await test("linked", "output that arrives while a terminal opens is shown once, and none is lost", async () => {
  const f = `${proj}/count.mjs`;
  fs.writeFileSync(f, `let n=0;const t=setInterval(()=>{process.stdout.write(++n+";");if(n===250){clearInterval(t);console.log("end")}},3)`);
  await run(ids[0], "cls");
  for (let i = 0; i < 3; i++) {
    await closeTab();
    await run(ids[0], "cls & node count.mjs");
    await until(async () => /;[3-9]\d;/.test((await tail(ids[0])).split("\x1b[H").at(-1)), 8000, "the count to start");
    await go("Moved");
    const all = Array.from({ length: 250 }, (_, i) => i + 1 + ";").join("") + "end";
    const shown = () => p.ev(`[...document.querySelectorAll(${JSON.stringify(pane("Terminal 1") + " .xterm-rows > div")})].map(x=>x.textContent).join("").replace(/\\s/g,"")`);
    await until(async () => (await shown()).includes("end"), 10000, "the end");
    const t = await shown();
    is(t.includes(all), "round " + i + ": " + t.slice(0, 300));
  }
  fs.rmSync(f);
});
await test("linked", "what was drawn at another width is shown and read without leftovers", async () => {
  const wide = "0123456789".repeat(9);
  for (let i = 0; i < 4; i++) {
    await run(ids[0], `cls & for /L %i in (1,1,12) do @echo ${wide}`);
    await until(async () => (await tail(ids[0])).split(wide.slice(0, 30)).length > 8, 8000, "the long lines");
    await p.click(button("Notes"));
    await p.sleep(i * 40);
    await run(ids[0], `cls & echo after-%OS%-${i}`);
    await p.click(button("Close the notes"));
    is(await p.ev(`!${button("Close the notes")}`), "the notes are closed");
    await shows(ids[0], new RegExp(`after-Windows_NT-${i}`));
    await p.sleep(400);
    const left = (t) => t.split("\n").map((x) => x.trim()).filter((x) => /01234|56789/.test(x));
    const full = await chat(`Width ${i} ${tag}`, { provider: "claude", permission: "full", tools: true });
    const r = (await call(full, "read_terminal", { id: ids[0], lines: 5 })).text;
    is(r.includes("after-Windows_NT-" + i) && !left(r).length, "read: " + r);
    await closeTab();
    await go("Moved");
    await p.until(`document.querySelector(${JSON.stringify(pane("Terminal 1"))})?.innerText.includes("after-Windows_NT-${i}")`, 8000);
    const t = await p.ev(`document.querySelector(${JSON.stringify(pane("Terminal 1") + " .xterm-rows")}).innerText`);
    eq(left(t), [], "shown");
  }
});
await test("linked", "the message that they keep running goes away when they are opened again", async () => {
  const says = `[...document.querySelectorAll(".toast")].some(x=>/“Moved” keep running/.test(x.textContent))`;
  await closeTab();
  await p.until(says, 4000);
  await go("Moved");
  is(!(await p.ev(says)), "the message is still there");
  await p.click(button("Notes"));
  await p.click(button("Close the notes"));
  is(await p.ev(`!${button("Close the notes")}`), "the notes are closed");
});
await test("linked", "a new font size reaches the program in the terminal", async () => {
  const size = async () => {
    const mark = Math.random().toString(36).slice(2, 8);
    await run(ids[0], `node -p "'${mark}'+process.stdout.columns"`);
    return +/(\d+)/.exec((await until(async () => new RegExp(mark + "\\d+(?!['\\d])").exec((await tail(ids[0])).replace(/'[^']*'/g, "")), 8000, "the width"))[0].slice(6))[1];
  };
  const a = await size();
  await ok("settings", { patch: { terminal: { font: 20 } } });
  await p.sleep(500);
  const b = await size();
  await ok("settings", { patch: { terminal: { font: 13 } } });
  await p.sleep(500);
  is(b < a * 0.8, `${a} columns, then ${b}`);
  eq(await size(), a, "back again");
});
await test("linked", "ending all of them, then opening starts new ones", async () => {
  const other = await ok("linked_new", { dir: DIR, name: "Other " + tag, ids: [(await loose()).id] });
  await go("Other " + tag);
  await closeTab();
  await p.until(`document.querySelectorAll(".toast").length>0`, 4000);
  await go("Moved");
  ids = await terms(A);
  // The message about the tab that was closed is still there. It must not cover the menu.
  is(await p.ev(`document.querySelectorAll(".toast").length>0`), "a message on the screen");
  await p.click(button("More about these terminals"));
  await pick("End all of them");
  await yes("End all of these terminals?");
  await until(async () => !(await alive(ids[0])) && !(await alive(ids[1])), 6000, "the old ones to end");
  eq(await terms(A), [null, null], "they came back");
  await closeTab();
  await go("Moved");
  const now = await until(async () => { const t = await terms(A); return t.every(Boolean) && t; }, 8000, "new ones");
  is(!now.some((x) => ids.includes(x)), "fresh terminals");
  await ok("linked_end", { p: other });
  await ok("linked_end", { p: A });
  await until(async () => !(await ok("terms")).some((t) => t.set === onDisk(A).id), 5000, "the last ones to end");
});
await test("canvas", "a terminal on a canvas is live, and is still there when the canvas opens again", async () => {
  const cv = await ok("create", { dir: DIR, name: "Board " + tag, ext: ".canvas", text: JSON.stringify({ nodes: [], edges: [] }) });
  await go("Board " + tag);
  await p.until(`document.querySelector(${JSON.stringify(page(".canvas"))})`, 5000);
  await p.click(button("Terminal"));
  await p.until(`document.querySelector(${JSON.stringify(page(".node .xterm"))})`, 15000);
  const set = (await ok("linked_all")).find((s) => s.p.startsWith(DIR + "/Terminal"));
  is(set, "a set of terminals next to the canvas");
  eq(onDisk(set.p).panes.map((x) => x.name), ["Terminal"]);
  await until(() => onDisk(cv).nodes?.[0]?.file === set.p, 4000, "the canvas to keep it");
  const [id] = await terms(set.p);
  is(id, "a running terminal");
  await prompt(id);
  await p.click(page(".node .xterm-screen"));
  await p.type("echo on-the-canvas-" + tag);
  await p.key("Enter");
  await shows(id, new RegExp("on-the-canvas-" + tag));
  // Escape is for the program in the terminal, not for leaving it.
  await p.key("Escape");
  is(await p.ev(`!!document.activeElement?.closest(".node.active .xterm")`), "Escape left the terminal");
  // Zoomed out, the mouse still selects what it is dragged over.
  const mid = await p.ev(`(()=>{const b=document.querySelector(${JSON.stringify(page(".canvas"))}).getBoundingClientRect();return [b.left+b.width/2,b.top+60]})()`);
  for (let i = 0; i < 3; i++) await p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: mid[0], y: mid[1], deltaX: 0, deltaY: 30, modifiers: 2 });
  await p.sleep(500);
  const z = parseInt(await p.ev(`document.querySelector(${JSON.stringify(page(".b.zoom"))}).textContent`));
  is(z < 80, "zoomed to " + z + "%");
  const [x0, y, cw] = await p.ev(`(()=>{const k=[...document.querySelector(${JSON.stringify(page(".node .xterm-rows"))}).children].find(d=>d.textContent.includes("on-the-canvas-${tag}"));const b=k.getBoundingClientRect();return [b.left,b.top+b.height/2,b.width/k.textContent.length]})()`);
  await p.mouse("mouseMoved", x0 + cw * 0.3, y, { buttons: 0, button: "none" });
  await p.mouse("mousePressed", x0 + cw * 0.3, y);
  for (let i = 1; i <= 6; i++) await p.mouse("mouseMoved", x0 + cw * (0.3 + (7.4 * i) / 6), y, { buttons: 1 });
  await p.mouse("mouseReleased", x0 + cw * 7.7, y);
  const sel = await p.ev(`[...document.querySelectorAll(${JSON.stringify(page(".node .xterm-selection div"))})].map(d=>d.getBoundingClientRect()).filter(b=>b.height>0).map(b=>[b.left,b.width])`);
  eq(sel.length, 1, "one line selected");
  is(Math.abs(sel[0][0] - x0) < cw / 2 && Math.abs(sel[0][1] - cw * 8) < cw / 2, `selected ${JSON.stringify(sel)} for 8 letters of ${cw.toFixed(1)} from ${x0.toFixed(0)}`);
  await p.key("0", CTRL);
  await closeTab();
  await go("Board " + tag);
  await p.until(`document.querySelector(${JSON.stringify(page(".node .xterm-rows"))})?.textContent.includes("on-the-canvas-${tag}")`, 10000);
  eq(await terms(set.p), [id], "the same terminal");
  await ok("linked_end", { p: set.p });
});
await test("window", "a chat or a terminal that comes forward does not take the keys from the search", async () => {
  const c = await chat("Front " + tag, { provider: "claude", permission: "read" });
  for (const name of ["Front " + tag, "Moved"]) {
    await go(name);
    await go("Welcome");
    // Closing the tab in front brings the other one forward, and the search opens in the same moment.
    await p.ev(`document.querySelector(".tab.on > button:last-child").click()`);
    await p.key("k", CTRL);
    await p.until(`document.querySelector(".palette input")`, 3000);
    await p.sleep(400);
    is(await p.ev(`document.activeElement===document.querySelector(".palette input")`), name + " took the focus");
    await p.key("Escape");
  }
  eq((await look(c)).messages.length, 0);
  await ok("linked_end", { p: A });
});
await test("window", "no script errors were logged", async () => eq(p.logs.filter((l) => /error|uncaught|exception/i.test(l) && !/ERR_/.test(l)), []));
fs.rmSync(NOTES, { force: true });
done("t-linked");
