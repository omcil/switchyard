import { HERE, test, ok, bad, eq, is, until, chat, send, look, asked, idle, said, done, S, proj, vault, data, p } from "./kit.mjs";
import { CTRL, SHIFT, onDisk, has, go, page, drag, rect, button, menuItem, shot, mid, saved } from "./ui.mjs";
import fs from "node:fs";
import { execFileSync } from "node:child_process";
const tag = Date.now().toString(36).slice(-5),
  T = "Rest " + tag;
await ok("create", { dir: "", name: T, ext: "", text: "" });
const mk = (name, ext, text = "") =>
  ok("create", { dir: T, name: name + " " + tag, ext, text: typeof text === "string" ? text : JSON.stringify(text) });
const q = (s) => JSON.stringify(s);
const txt = (s) => p.ev(`document.querySelector(${q(s)})?.innerText||""`);
const more = async (root, item) => {
  await p.click(root);
  await p.until(menuItem(item), 4000);
  await p.click(menuItem(item));
  await p.sleep(150);
};
const fill = async (sel, v) => {
  await p.ev(`(()=>{const e=document.querySelector(${q(sel)});e.focus();e.select?.()})()`);
  await p.type(v);
};
const drop = (target, set, at = "") =>
  p.ev(
    `(()=>{const d=new DataTransfer();${set};const e=${target};if(!e)throw new Error("no target");const r=e.getBoundingClientRect();const o={bubbles:true,cancelable:true,dataTransfer:d,clientX:r.x+${at || "r.width/2"},clientY:r.y+${at || "r.height/2"}};e.dispatchEvent(new DragEvent("dragenter",o));e.dispatchEvent(new DragEvent("dragover",o));e.dispatchEvent(new DragEvent("drop",o))})()`,
  );
const png = `(()=>{const c=document.createElement("canvas");c.width=c.height=8;c.getContext("2d").fillRect(0,0,8,8);const b=atob(c.toDataURL().split(",")[1]);return new File([Uint8Array.from(b,x=>x.charCodeAt(0))],"shot.png",{type:"image/png"})})()`;
const git = (...a) => execFileSync("git", ["-C", proj, ...a], { encoding: "utf8" });

await test("drag and drop", "sidebar item onto a canvas, a chat and a folder; picture into a chat", async () => {
  const n = await mk("Dragged", ".md", "x"),
    cv = await mk("Catch", ".canvas", { nodes: [], edges: [] });
  await go("Catch " + tag);
  await p.until(`document.querySelector(${q(page(".canvas"))})`);
  await drop(`document.querySelector(${q(page(".canvas"))})`, `d.setData("sy/path",${q(n)})`);
  await saved(() => onDisk(cv).nodes.some((x) => x.file === n));
  const c = await chat("Drop " + tag, { provider: "claude" });
  await go("Drop " + tag);
  await p.until(`document.querySelector(${q(page(".box textarea"))})`);
  await drop(`document.querySelector(${q(page(".box"))})`, `d.setData("sy/path",${q(n)})`);
  await p.until(`document.querySelector(${q(page(".box .chip"))})?.textContent.includes("Dragged")`);
  await drop(`document.querySelector(${q(page(".box"))})`, `d.items.add(${png})`);
  await p.until(`document.querySelector(${q(page(".box .chip img"))})`, 4000);
  await fill(page(".box textarea"), "ping with both");
  await p.key("Enter");
  await idle(c);
  const m = (await look(c)).messages[0];
  is(m.files?.length === 1 && m.refs?.length === 1, JSON.stringify(m));
  await shot("chat-files");
  const f = await ok("create", { dir: T, name: "Into " + tag, ext: "", text: "" });
  await p.until(`[...document.querySelectorAll(".tree .item")].some(e=>e.textContent.trim()==="Into ${tag}")`).catch(() => {});
  await drop(`[...document.querySelectorAll(".tree .item")].find(e=>e.textContent.trim()==="Into ${tag}")`, `d.setData("sy/path",${q(n)})`);
  await until(() => fs.existsSync(`${vault}/${f}/Dragged ${tag}.md`), 4000, "the move");
  // The links in other items are put right just after the file has moved.
  await until(() => onDisk(cv).nodes[0].file === `${f}/Dragged ${tag}.md`, 4000, "the canvas to follow");
});
await test("chat", "duplicate, instructions, save as text, start over, open as its CLI", async () => {
  const c = await chat("Extras " + tag, { provider: "claude" });
  await send(c, "ping");
  await idle(c);
  await go("Extras " + tag);
  const dots = `[...document.querySelectorAll(${q(page(".chat > .head button"))})].find(b=>(b.title||"").startsWith("More"))`;
  await p.until(dots);
  await more(dots, "Instructions and folder");
  await p.until(`document.querySelector(${q(page(".chat > .panel textarea"))})`);
  await fill(page(".chat > .panel textarea"), "Always be brief.");
  await p.ev("document.activeElement.blur()");
  await until(async () => JSON.stringify((await look(c)).meta).includes("Always be brief."), 4000, "the instructions");
  await shot("chat-panel");
  await p.click(`[...document.querySelectorAll(${q(page(".chat > .panel button"))})].find(b=>(b.title||"")==="Close")`);
  await more(dots, "Duplicate settings");
  await until(async () => (await ok("chats")).some((x) => /Extras .* 2|copy/i.test(x.p) && x.p.includes(tag)), 4000, "the copy");
  await go("Extras " + tag);
  await p.until(dots);
  const t = await ok("chat_term", { p: c });
  is(/--resume/.test(JSON.stringify(t)) || t.id, "a terminal");
  await ok("term_close", { id: t.id });
  await more(dots, "Start over");
  await p.until(`document.querySelector("[role=dialog],[role=alertdialog]")`);
  await p.click(`[...document.querySelectorAll("[role=dialog] button,[role=alertdialog] button")].find(b=>b.textContent==="Start over")`);
  await until(async () => (await look(c)).messages.length === 0, 4000, "an empty chat");
});
await test("chat", "own copy of the project, from the window: make, change, bring in, remove", async () => {
  const c = await chat("Copy " + tag, { provider: "claude", permission: "edits" });
  await go("Copy " + tag);
  const dots = `[...document.querySelectorAll(${q(page(".chat > .head button"))})].find(b=>(b.title||"").startsWith("More"))`;
  await p.until(dots);
  await more(dots, "Own copy of the project");
  const b = (t) => `[...document.querySelectorAll(${q(page(".chat > .panel button"))})].find(b=>b.textContent.trim().startsWith(${q(t)}))`;
  await p.until(b("Make a copy"));
  await p.click(b("Make a copy"));
  await p.until(b("Remove the copy"), 15000);
  fs.rmSync(proj + "/claude.txt", { force: true });
  await send(c, "write");
  await idle(c);
  await p.until(`document.querySelector(${q(page(".chat > .panel .line"))})`, 6000);
  is(!fs.existsSync(proj + "/claude.txt"), "the real folder is untouched");
  await shot("own-copy");
  await p.click(b("Bring in"));
  await until(() => fs.existsSync(proj + "/claude.txt"), 5000, "the file");
  await p.click(b("Remove the copy"));
  // The app asks first when something would be lost. Git needs a moment to find that out.
  await p.until(`document.querySelector("[role=dialog],[role=alertdialog]")||${b("Make a copy")}`, 15000);
  if (await p.ev(`!!document.querySelector("[role=dialog],[role=alertdialog]")`))
    await p.click(`[...document.querySelectorAll("[role=dialog] button,[role=alertdialog] button")].at(-1)`);
  await p.until(b("Make a copy"), 10000);
  is(!git("worktree", "list").includes("Copy"), "no worktree left");
});
await test("project", "files, editing, changes, a diff and a commit from the window", async () => {
  fs.writeFileSync(proj + "/ui.txt", "one\n");
  git("add", "ui.txt");
  git("commit", "-qm", "ui");
  await p.ev(`document.activeElement?.blur()`);
  await ok("link", { p: T, cwd: proj });
  await p.sleep(200);
  const row = `[...document.querySelectorAll(".tree .item")].find(e=>e.textContent.trim()===${q(T)})`;
  const r = await p.at(row);
  await p.click(r, { button: "right" });
  await p.until(`document.querySelector(".menu")`);
  const it = await p.ev(`[...document.querySelectorAll('[role^="menuitem"]')].map(e=>e.textContent)`);
  const proJ = it.find((i) => /project files|open the project|project/i.test(i));
  is(proJ, it.join(", "));
  await p.click(menuItem(proJ));
  await p.until(`document.querySelector(${q(page(".project"))})`);
  await fill(page(".seek"), "ui.txt");
  await p.until(`[...document.querySelectorAll(${q(page(".project .item"))})].some(e=>e.textContent.includes("ui.txt"))`);
  await p.click(`[...document.querySelectorAll(${q(page(".project .item"))})].find(e=>e.textContent.includes("ui.txt"))`);
  await p.until(`document.querySelector(${q(page('textarea[aria-label="ui.txt"]'))})`);
  await p.ev(
    `(()=>{const e=document.querySelector(${q(page('textarea[aria-label="ui.txt"]'))});e.focus();e.setSelectionRange(e.value.length,e.value.length)})()`,
  );
  await p.type("two");
  await p.key("s", CTRL);
  await until(() => fs.readFileSync(proj + "/ui.txt", "utf8").includes("two"), 4000, "the save");
  await shot("project");
  await p.click(`[...document.querySelectorAll(${q(page(".project .seg button"))})].find(b=>b.textContent.startsWith("Changes"))`);
  const line = `[...document.querySelectorAll(${q(page(".files-col .item button"))})].find(b=>b.textContent.includes("ui.txt"))`;
  await p.until(line);
  await p.click(line);
  await p.until(`document.querySelector(${q(page(".edit-col"))})?.textContent.includes("two")`);
  await shot("git");
  await p.ev(
    `document.querySelectorAll(${q(page(".files-col .item input"))}).forEach(i=>{if(!i.getAttribute("aria-label").endsWith("ui.txt")&&i.checked)i.click()})`,
  );
  await fill(page(".commit textarea"), "From the window");
  await p.click(page(".commit .main"));
  await until(() => git("log", "-1", "--format=%s").trim() === "From the window", 5000, "the commit");
  eq(git("show", "--name-only", "--format=", "HEAD").trim(), "ui.txt");
});
await test("schedules", "a schedule made in the form runs when asked, and can be turned off", async () => {
  const f = await mk("Sched", ".flow", { v: 1, nodes: [{ id: "i", type: "input", title: "Input", text: "by hand", x: 0, y: 0 }], edges: [] });
  await p.click(`[...document.querySelectorAll(".side button")].find(b=>(b.title||"").startsWith("Schedules"))`);
  await p.until(button("New schedule"));
  await p.click(button("New schedule"));
  await p.until(`document.querySelector(${q(page("form .main"))})`);
  const name = page('form input[aria-label="Name"],form input[type=text],form input:not([type])');
  await p.until(`document.querySelector(${q(name)})`);
  await fill(name, "Form " + tag);
  const set = async (label, v) =>
    p.ev(
      `(()=>{const e=[...document.querySelectorAll(${q(page("form select"))})].find(s=>s.getAttribute("aria-label")===${q(label)});Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(e,${q(v)});e.dispatchEvent(new Event("change",{bubbles:true}))})()`,
    );
  await set("Runs", "flow");
  await p.sleep(120);
  const l = await p.ev(`[...document.querySelectorAll(${q(page("form select"))})].map(s=>s.getAttribute("aria-label"))`);
  await p.ev(
    `(()=>{for(const e of document.querySelectorAll(${q(page("form select"))}))if([...e.options].some(o=>o.value===${q(f)})){Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,"value").set.call(e,${q(f)});e.dispatchEvent(new Event("change",{bubbles:true}))}})()`,
  );
  await p.sleep(150);
  await shot("schedule-form");
  await p.click(page("form .main"));
  const s = await until(async () => (await ok("schedules")).find((x) => x.title === "Form " + tag), 4000, "the schedule");
  eq(s.target, f);
  await p.until(button("Run now"));
  await ok("schedule_run", { id: s.id });
  await until(async () => (await ok("flow_runs", { p: f }))[0]?.status === "done", 6000, "the run");
  await shot("schedules");
  await ok("schedule_delete", { id: s.id });
  return l.join(", ");
});
await test("inbox and trash", "several items can be restored one right after the other", async () => {
  const l = [await mk("First back", ".md", "1"), await mk("Second back", ".md", "2"), await mk("Third back", ".md", "3")];
  for (const n of l) await ok("trash", { p: n });
  await p.click(`[...document.querySelectorAll(".side button")].find(b=>(b.title||"").startsWith("Trash"))`);
  for (const n of l) {
    const b = `[...document.querySelectorAll(${q(page(".note-row"))})].find(e=>e.textContent.includes(${q(n.split("/").pop().replace(/\.md$/, ""))}))?.querySelector("button")`;
    await p.until(b);
    await p.click(b);
    await until(() => fs.existsSync(vault + "/" + n), 3000, "the restore of " + n);
  }
});
await test("inbox and trash", "read, clear; restore from the trash and from the search box", async () => {
  const n = await mk("Lost", ".md", "find me " + tag);
  await ok("trash", { p: n });
  await p.click(`[...document.querySelectorAll(".side button")].find(b=>(b.title||"").startsWith("Trash"))`);
  const row = `[...document.querySelectorAll(${q(page(".note-row"))})].find(e=>e.textContent.includes(${q("Lost " + tag)}))`;
  await p.until(row);
  await p.click(
    `(${row}).querySelector("button")`
      .replace(/^\(/, "[...document.querySelectorAll(")
      .replace(
        /^\[\.\.\.document\.querySelectorAll\(.*$/,
        `[...document.querySelectorAll(${q(page(".note-row"))})].find(e=>e.textContent.includes(${q("Lost " + tag)})).querySelector("button")`,
      ),
  );
  await until(() => fs.existsSync(vault + "/" + n), 4000, "the restore");
  await ok("trash", { p: n });
  await p.key("k", CTRL);
  await p.until(`document.querySelector(".palette input")`);
  await p.type("Lost " + tag);
  await p.until(`[...document.querySelectorAll(".hits button,.hits [role=option]")].some(e=>e.textContent.includes("In the trash"))`, 5000);
  await p.ev(`[...document.querySelectorAll(".hits button,.hits [role=option]")].find(e=>e.textContent.includes("In the trash")).click()`);
  await until(() => fs.existsSync(vault + "/" + n), 4000, "the restore from search");
  await p.until(`!document.querySelector(".palette")`);
  // The note opens by itself after that, and would cover the inbox.
  await p.until(`[...document.querySelectorAll('[role=tab][aria-selected=true]')].some(t=>t.textContent.includes(${q("Lost " + tag)}))`, 5000);
  await p.click(`[...document.querySelectorAll(".side button")].find(b=>(b.title||"").startsWith("Inbox"))`);
  await p.until(button("Mark all read"));
  await p.click(button("Mark all read"));
  await until(async () => (await ok("inbox")).every((i) => i.read), 4000, "all read");
  await shot("inbox");
});
await test("assistant", "the side panel opens the workspace assistant, which has the tools", async () => {
  await p.ev("document.activeElement?.blur()");
  await p.key("a", CTRL | SHIFT);
  await p.until(`document.querySelector(".dock")`);
  const b = `[...document.querySelectorAll(".dock .empty button")][0]`;
  if (await p.ev(`!!${b}`)) await p.click(b);
  await p.until(`document.querySelector(".dock .box textarea")`, 6000);
  const a = (await ok("chats")).find((c) => c.assistant);
  is(a, "an assistant chat");
  await ok("chat_set", { p: a.p, patch: { provider: "claude" } });
  await fill(".dock .box textarea", 'mcp {"name":"list_agents","arguments":{}}');
  await p.key("Enter");
  const m = await idle(a.p);
  is(JSON.parse(said(m)).tools.includes("create_workflow"), "workspace tools");
  await shot("assistant");
  await p.key("b", CTRL | SHIFT);
  await p.until(`!document.querySelector(".dock")`);
});
await test("look", "wallpaper, animated background, minimal mode, changed shortcut", async () => {
  const w = await ok("put", {
    dir: "Attachments",
    name: "wall.png",
    b64: await p.ev(
      `(()=>{const c=document.createElement("canvas");c.width=64;c.height=64;const x=c.getContext("2d");const g=x.createLinearGradient(0,0,64,64);g.addColorStop(0,"#2c6");g.addColorStop(1,"#26c");x.fillStyle=g;x.fillRect(0,0,64,64);return c.toDataURL().split(",")[1]})()`,
    ),
  });
  await ok("settings", { patch: { appearance: { wallpaper: w.p, opacity: 80 } } });
  await p.until(`document.documentElement.dataset.wall==="on"`);
  await go("Home");
  await p.sleep(400);
  await shot("wallpaper");
  await ok("settings", { patch: { appearance: { wallpaper: "", opacity: 100, animated: true } } });
  await p.until(`document.querySelector(".wall.moving")`);
  await ok("settings", { patch: { appearance: { animated: false } } });
  await ok("settings_set", { key: "shortcuts", value: { side: "Ctrl+Shift+Y" } });
  await p.sleep(150);
  const had = await has(".side");
  await p.key("y", CTRL | SHIFT);
  await p.sleep(150);
  eq(await has(".side"), !had);
  await p.key("y", CTRL | SHIFT);
  await ok("settings_set", { key: "shortcuts", value: {} });
});
await test("start with Windows", "off at first; on writes the entry for this user, off removes it", async () => {
  eq(await ok("autostart"), false);
  eq(await ok("autostart", { on: true }), true);
  eq(await ok("autostart", { on: false }), false);
});
await test("voice", "a recording goes to your own speech program and the words land in the message", async () => {
  await ok("settings", { patch: { voice: { mode: "command", command: `"${HERE}/fake/speech.cmd" {file}` } } });
  const c = await chat("Voice " + tag, { provider: "claude" });
  await go("Voice " + tag);
  const mic = `[...document.querySelectorAll(${q(page(".box .bar button"))})].find(b=>/dictat|speak|record|voice/i.test((b.title||"")+(b.getAttribute("aria-label")||"")))`;
  await p.until(mic);
  await p.click(mic);
  await p.sleep(1500);
  await shot("voice");
  await p.click(mic);
  await p.until(`document.querySelector(${q(page(".box textarea"))}).value.length>0`, 8000);
  const v = await p.ev(`document.querySelector(${q(page(".box textarea"))}).value`);
  await ok("settings", { patch: { voice: { mode: "windows", command: "" } } });
  eq(v.trim(), "spoken words");
});
await test("web", "screenshot goes to a chat; keep a page as an item", async () => {
  const http = await import("node:http");
  const s = http.createServer((_, r) => r.end("<title>Local page</title><h1>hello</h1>")).listen(18994, "127.0.0.1");
  const u = await mk("Page", ".url", "[InternetShortcut]\r\nURL=http://127.0.0.1:18994/\r\n");
  await go("Page " + tag);
  await p.until(`document.querySelector(${q(page(".web iframe"))})`);
  await p.sleep(500);
  const dots = `[...document.querySelectorAll(${q(page(".web-bar button"))})].find(b=>(b.title||"").startsWith("Page options"))`;
  await more(dots, "Take a screenshot");
  const f = await until(
    () =>
      fs
        .readdirSync(vault + "/Attachments")
        .find((x) => x.endsWith(".png") && fs.statSync(vault + "/Attachments/" + x).mtimeMs > Date.now() - 6000 && !/wall|shot|Draw/.test(x)),
    6000,
    "the picture",
  );
  s.close();
  return f;
});
await test("statistics", "an answer is counted, and the page shows it", async () => {
  const day = async () => {
    const d = (await ok("stats")).days;
    return d[Object.keys(d).sort().at(-1)]?.claude || { ok: 0, out: 0 };
  };
  const a = await day();
  const c = await chat("Count " + tag, { provider: "claude" });
  await send(c, "ping");
  await idle(c);
  const b = await day();
  eq([b.ok - a.ok, b.out - a.out], [1, 42]);
  await p.click(`[...document.querySelectorAll(".side button")].find(b=>(b.title||"").startsWith("Statistics"))`);
  await p.until(`document.querySelector(${q(page("svg"))})`);
  is((await txt(page(""))).includes("Claude Code"), "the provider is named");
});
await test("notifications", "a muted chat still reaches the inbox", async () => {
  const c = await chat("Quiet " + tag, { provider: "claude" });
  await ok("chat_set", { p: c, patch: { mute: true } });
  await send(c, "ping");
  await idle(c);
  await until(async () => (await ok("inbox")).some((i) => JSON.stringify(i).includes("Quiet " + tag)), 4000, "the inbox entry");
});
await test("editors", "a command of your own opens a file; quotes keep paths with spaces", async () => {
  const out = `${S}/run/opened.txt`;
  fs.rmSync(out, { force: true });
  await ok("settings", { patch: { general: { editorCmd: `"${HERE}/fake/editor.cmd" --at {file} "${out}"` } } });
  await ok("open_in", { editor: "custom", path: proj + "/README.md" });
  await until(() => fs.existsSync(out) && fs.readFileSync(out, "utf8").includes("README.md"), 6000, "the editor");
  await ok("settings", { patch: { general: { editorCmd: "" } } });
  await bad("open_in", { editor: "custom", path: proj + "/README.md" });
  return (await ok("editors")).map((e) => e.name).join(", ");
});
await test("card", "internet access is off, is given for this version only, and ends when the code changes", async () => {
  const c = await mk("Net", ".html", "<script>fetch('https://example.invalid/')</script>");
  const net = async () => (await ok("card_info", { p: c })).net;
  eq(await net(), false);
  await ok("card_grant", { p: c, on: true });
  eq(await net(), true);
  fs.appendFileSync(`${vault}/${c}`, "<!-- changed -->");
  eq(await net(), false);
});
await test("canvas", "small map and minimal mode", async () => {
  await mk("Map", ".canvas", {
    nodes: Array.from({ length: 6 }, (_, i) => ({ id: "m" + i, type: "text", text: "M" + i, x: i * 400, y: 0, width: 200, height: 100 })),
    edges: [],
  });
  await go("Map " + tag);
  const map = page(".minimap");
  await p.until(`document.querySelector(${q(map)})`);
  await ok("settings", { patch: { canvas: { minimap: false } } });
  await p.until(`!document.querySelector(${q(map)})`);
  await ok("settings", { patch: { canvas: { minimap: true } } });
  await p.until(`document.querySelector(${q(map)})`);
  await p.key("F11");
  await p.until(`document.querySelector(".app.bare")&&!document.querySelector(".side")`);
  await p.key("F11");
  await p.until(`document.querySelector(".side")`);
});
await test("canvas", "a group carries what is inside it, and nothing else", async () => {
  const c = await mk("Group", ".canvas", {
    nodes: [
      { id: "g", type: "group", label: "Box", x: 0, y: 0, width: 400, height: 260 },
      { id: "in", type: "text", text: "Inside", x: 60, y: 90, width: 180, height: 80 },
      { id: "out", type: "text", text: "Outside", x: 560, y: 90, width: 180, height: 80 },
    ],
    edges: [],
  });
  await go("Group " + tag);
  const head = `[...document.querySelectorAll(${q(page(".node-head"))})].find(e=>e.textContent.includes("Box"))`;
  await p.until(head);
  await p.ev(`document.querySelector(${q(page(".canvas"))}).focus()`);
  await p.key("0", CTRL);
  await p.sleep(300);
  const a = await p.at(head);
  await drag(a, [a[0] + 60, a[1] + 120]);
  const at = (i) => onDisk(c).nodes.find((n) => n.id === i);
  await saved(() => at("g").y > 60);
  is(Math.abs(at("in").x - 60 - at("g").x) < 1 && Math.abs(at("in").y - 90 - at("g").y) < 1, "the inner item kept its place in the group");
  eq([at("out").x, at("out").y], [560, 90]);
});
await test("note", "a tag opens a search for it", async () => {
  await mk("Tagged", ".md", "One #plum" + tag);
  await go("Tagged " + tag);
  const t = page(".tag");
  await p.until(`document.querySelector(${q(t)})`);
  await p.click(t);
  await p.until(`[...document.querySelectorAll(".hits button,.hits [role=option]")].some(e=>e.textContent.includes("Tagged"))`, 5000);
  await p.key("Escape");
});
done("t-rest");
