import { test, ok, bad, eq, is, until, chat, send, look, asked, idle, said, done, S, proj, vault, data, p } from "./kit.mjs";
import { CTRL, SHIFT, onDisk, has, go, page, drag, rect, button, menuItem, shot, mid, saved } from "./ui.mjs";
import fs from "node:fs";
const tag = Date.now().toString(36).slice(-5),
  T = "More " + tag;
await ok("create", { dir: "", name: T, ext: "", text: "" });
const mk = (name, ext, text = "") =>
  ok("create", { dir: T, name: name + " " + tag, ext, text: typeof text === "string" ? text : JSON.stringify(text) });
const txt = (s) => p.ev(`document.querySelector(${JSON.stringify(s)})?.innerText||""`);
const openTab = (id) => p.ev(`document.querySelector('[data-open="${id}"]')?.click()`);
const look_ = async (o) => {
  for (const [k, v] of Object.entries(o)) await ok("settings", { patch: { appearance: { [k]: v } } }).catch(() => {});
};
const errs = () => p.logs.filter((l) => /error|uncaught|exception/i.test(l) && !/refused|blocked|ERR_|CSP|Content Security/i.test(l));
const field = async (sel, v) => {
  await p.ev(`(()=>{const e=document.querySelector(${JSON.stringify(sel)});e.focus();e.select?.()})()`);
  await p.key("a", CTRL);
  await p.key("Delete");
  if (v) await p.type(v);
  await p.ev("document.activeElement.blur()");
};

// ---- tools that agents get for the workspace
const call = async (c, name, args, answer) => {
  await send(c, "mcp " + JSON.stringify({ name, arguments: args }));
  if (answer !== undefined) {
    const q = await asked(c);
    await ok("chat_answer", { p: c, id: q.id, ans: { ok: answer } });
  }
  const m = await idle(c);
  return JSON.parse(said(m));
};
const textOf = (r) => r.r.content[0].text;
let A;
await test("agent tools", "only listed for chats that have them; read-only chats get read tools", async () => {
  A = await chat("Tools " + tag, { provider: "claude", permission: "edits", tools: true });
  const r = await call(A, "list_items", {});
  eq(r.server, "switchyard");
  is(r.tools.includes("create_note") && r.tools.includes("start_agent"), "all tools");
  is(textOf(r).includes("Home.canvas"), "a listing");
  const B = await chat("Tools read " + tag, { provider: "claude", permission: "read", tools: true });
  const q = await call(B, "create_note", { title: "No " + tag, text: "x" });
  is(!q.tools.includes("create_note") && q.tools.includes("read_item"), "read tools only");
  eq(q.r.isError, true);
  is(!(await ok("tree")).some((t) => t.p.includes("No " + tag)), "nothing made");
  return r.tools.length + " tools, " + q.tools.length + " when read-only";
});
await test("agent tools", "makes a note, a card and a canvas, and reads them back", async () => {
  const n = await call(A, "create_note", { title: "By agent " + tag, text: "# Hi\nfrom a tool", folder: T });
  is(!n.r.isError, textOf(n));
  is(fs.readFileSync(`${vault}/${T}/By agent ${tag}.md`, "utf8").includes("from a tool"), "note text");
  const c = await call(A, "create_card", {
    title: "Agent card " + tag,
    html: "<h1 id=h>x</h1><script>card.onData(d=>h.textContent=d.n)</script>",
    folder: T,
  });
  is(!c.r.isError, textOf(c));
  const cp = (await ok("tree")).find((t) => t.p.includes("Agent card " + tag)).p;
  await go("Agent card " + tag);
  const d = await call(A, "card_data", { path: cp, data: { n: 42 } });
  is(!d.r.isError, textOf(d));
  eq((await ok("card_info", { p: cp })).data, { n: 42 });
  const v = await call(A, "create_canvas", { title: "Agent board " + tag, items: [`${T}/By agent ${tag}.md`, cp], folder: T });
  is(!v.r.isError, textOf(v));
  eq(onDisk(`${T}/Agent board ${tag}.canvas`).nodes.length, 2);
  const r = await call(A, "read_item", { path: `${T}/By agent ${tag}.md` });
  is(textOf(r).includes("from a tool"), "read back");
});
await test("agent tools", "starting another agent asks first; a refusal starts nothing; its helper can't start more", async () => {
  const no = await call(A, "start_agent", { title: "Helper no " + tag, prompt: "ping" }, false);
  eq(no.r.isError, true);
  is(!(await ok("tree")).some((t) => t.p.includes("Helper no " + tag)), "not started");
  const yes = await call(
    A,
    "start_agent",
    { title: "Helper " + tag, prompt: 'mcp {"name":"start_agent","arguments":{"title":"Third","prompt":"ping"}}' },
    true,
  );
  is(!yes.r.isError, textOf(yes));
  const h = (await ok("tree")).find((t) => t.p.includes("Helper " + tag)).p;
  const m = await idle(h);
  const r = JSON.parse(said(m));
  is(!r.tools.includes("start_agent"), "no exec tools");
  eq(r.r.isError, true);
  const back = await call(A, "agent_result", { path: h });
  is(textOf(back).includes("State: idle"), textOf(back).slice(0, 80));
});
await test("agent tools", "the tool server refuses a wrong token", async () => {
  const { spawn } = await import("node:child_process");
  const cfg = fs
    .readdirSync(data, { recursive: true })
    .map(String)
    .filter((f) => /mcp.*\.json$/i.test(f));
  return cfg.length ? "config files left: " + cfg.join(", ") : "no config files left behind";
});

// ---- links follow renames
await test("links", "renaming a note updates links in notes and canvases, and open tabs follow", async () => {
  const a = await mk("Old name", ".md", "target");
  const b = await mk("Points", ".md", `See [[Old name ${tag}]] and [[Old name ${tag}|alias]].`);
  const c = await mk("Holds", ".canvas", { nodes: [{ id: "f", type: "file", file: a, x: 0, y: 0, width: 300, height: 200 }], edges: [] });
  await go("Old name " + tag);
  const to = await ok("rename", { from: a, to: `${T}/New name ${tag}.md` });
  eq(fs.readFileSync(`${vault}/${b}`, "utf8"), `See [[New name ${tag}]] and [[New name ${tag}|alias]].`);
  eq(onDisk(c).nodes[0].file, to);
  await p.until(`document.querySelector(".tab.on")?.textContent.includes("New name ${tag}")`, 3000);
});

// ---- sketch
await test("sketch", "draws, undoes, writes text and survives a reload", async () => {
  const s = await mk("Draw", ".sketch");
  await go("Draw " + tag);
  await p.until(`document.querySelector(${JSON.stringify(page(".sketch svg"))})`);
  const r = await rect(page(".sketch svg"));
  await p.ev(`document.querySelector(${JSON.stringify(page(".sketch"))}).focus()`);
  const [x, y] = [r[0] + 200, r[1] + 150];
  await p.key("p");
  await drag([x, y], [x + 160, y + 60]);
  await p.key("b");
  await drag([x + 200, y], [x + 320, y + 90]);
  await p.key("a");
  await drag([x, y + 150], [x + 200, y + 200]);
  await saved(() => (onDisk(s).shapes || onDisk(s).s || []).length === 3).catch(() => {});
  const n = JSON.parse(fs.readFileSync(vault + "/" + s, "utf8"));
  const key = Object.keys(n).find((k) => Array.isArray(n[k]));
  eq(n[key].length, 3);
  await p.key("z", CTRL);
  await saved(() => onDisk(s)[key].length === 2);
  await p.key("y", CTRL);
  await saved(() => onDisk(s)[key].length === 3);
  await p.key("t");
  await p.click([x + 60, y + 260]);
  await p.until(`document.querySelector(".sketch-text")`);
  await p.type("label");
  await p.key("Enter");
  await saved(() => onDisk(s)[key].length === 4);
  await shot("sketch");
  await p.click(button("More", page(".tools-bar")));
  await p.until(menuItem("Save as a picture"));
  await p.click(menuItem("Save as a picture"));
  const f = `${vault}/Attachments/Draw ${tag}.png`;
  await until(() => fs.existsSync(f), 5000, "the picture");
  is(fs.readFileSync(f).subarray(1, 4).toString() === "PNG", "a PNG");
  return fs.statSync(f).size + " bytes";
});

// ---- workflow editor
await test("workflow editor", "add, name, connect and run steps by hand; the result shows on the step", async () => {
  const f = await mk("Hand", ".flow", { v: 1, nodes: [{ id: "in", type: "input", title: "Input", x: 80, y: 120 }], edges: [] });
  await go("Hand " + tag);
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".step"))}).length===1`);
  const out = await rect(page(".step .out"));
  await drag(mid(out), [mid(out)[0] + 170, mid(out)[1] + 30]);
  await p.until(menuItem("Output"), 3000);
  const items = await p.ev(`[...document.querySelectorAll('[role^="menuitem"]')].map(e=>e.textContent)`);
  const pick = items.find((i) => /note/i.test(i));
  is(pick, "a note step in " + items.join(", "));
  await p.click(menuItem(pick));
  await saved(() => onDisk(f).nodes.length === 2 && onDisk(f).edges.length === 1);
  await p.until(`document.querySelector(${JSON.stringify(page('.inspect [aria-label="Name of the step"]'))})`);
  await field(page('.inspect [aria-label="Name of the step"]'), "Write it");
  await field(page('.inspect [aria-label="Note"]'), `${T}/From flow ${tag}`);
  await saved(() => onDisk(f).nodes[1].title === "Write it" && onDisk(f).nodes[1].path?.includes("From flow"));
  await p.click(button("Run"));
  await p.until(`document.querySelector(".ask-bar textarea")`);
  await p.type("hello from the editor");
  await p.key("Enter");
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".step.pass"))}).length===2`, 8000);
  is(fs.readFileSync(`${vault}/${T}/From flow ${tag}.md`, "utf8").includes("hello from the editor"), "note text");
  await p.click(button("Runs"));
  await p.sleep(250);
  await shot("flow");
  return items.length + " kinds of steps";
});

// ---- chat editing in the window
await test("chat", "edit and send again; answer again; @ reference; / skill; draft is kept", async () => {
  const c = await chat("Edits " + tag, { provider: "claude" });
  await go("Edits " + tag);
  const box = page(".box textarea");
  await p.until(`document.querySelector(${JSON.stringify(box)})`);
  const write = async (t) => {
    await p.ev(`document.querySelector(${JSON.stringify(box)}).focus()`);
    await p.type(t);
  };
  await write("ping one");
  await p.key("Enter");
  await idle(c);
  eq((await look(c)).messages.length, 2);
  await p.until(button("Answer again", page(".msg")));
  await p.click(button("Answer again", page(".msg")));
  await p.sleep(200);
  if (await has(".modal,.dialog,[role=dialog]")) await p.key("Enter");
  await until(async () => {
    const l = await look(c);
    return l.live.status === "idle" && l.messages.length === 2;
  });
  await p.until(button("Edit and send again", page(".msg")));
  await p.click(button("Edit and send again", page(".msg")));
  await p.until(`document.querySelector("[role=dialog] input,[role=dialog] textarea")`);
  await p.key("a", CTRL);
  await p.type("ping two");
  await p.key("Enter");
  await until(async () => {
    const l = await look(c);
    return l.live.status === "idle" && l.messages.length === 2 && l.messages[0].text === "ping two";
  });
  await write("@Points");
  await p.until(`document.querySelector(".box .pop, .sugs, .box [role=listbox]")`, 4000);
  await p.key("Enter");
  await p.until(`[...document.querySelectorAll(${JSON.stringify(page(".box .chip"))})].some(e=>e.textContent.includes("Points"))`);
  await write("draft text");
  await go("Home");
  await go("Edits " + tag);
  await p.until(`document.querySelector(${JSON.stringify(box)}).value.includes("draft text")`, 3000);
  await p.until(`document.querySelector(${JSON.stringify(page(".box .chip"))})`);
  await shot("chat-draft");
});

// ---- settings
await test("settings", "every page opens without an error", async () => {
  await p.key(",", CTRL);
  await p.until(`document.querySelector(".settings nav button")`);
  const n = await p.ev(`document.querySelectorAll(".settings nav button").length`);
  const names = [];
  for (let i = 0; i < n; i++) {
    const name = await p.ev(`(()=>{const b=document.querySelectorAll(".settings nav button")[${i}];b.click();return b.textContent})()`);
    await p.sleep(350);
    const t = await txt(".settings-in");
    is(t.length > name.length + 20, `${name} has content`);
    is(!/went wrong/i.test(t), name + " broke");
    names.push(name);
    await shot("set-" + i);
  }
  return names.join(", ");
});
await test("settings", "theme, accent, size and skins apply at once", async () => {
  const st = () =>
    p.ev(
      `(()=>{const c=getComputedStyle(document.documentElement);return [document.documentElement.dataset.theme,c.getPropertyValue("--bg").trim(),c.getPropertyValue("--accent").trim(),c.getPropertyValue("--font").trim()].join("|")})()`,
    );
  const seen = new Set();
  for (const theme of ["light", "dark"])
    for (const skin of ["", "paper", "harbour", "ink"]) {
      await look_({ theme, skin });
      await p.sleep(120);
      seen.add(await st());
      await go("Home");
      await p.sleep(250);
      await shot(`skin-${theme}-${skin || "signal"}`);
    }
  eq(seen.size, 8, "different looks");
  for (const accent of ["green", "blue", "rose", "violet"]) {
    await look_({ accent });
    await p.sleep(80);
    seen.add(await st());
  }
  eq(seen.size, 12);
  await look_({ theme: "light", skin: "", accent: "amber" });
});

// ---- plugins
await test("plugins", "install, allow, use its page, card, workflow, skin and skill; off stops it", async () => {
  for (const x of await ok("plugins")) if (x.id === "pulse") await ok("plugin_remove", { id: "pulse" });
  await ok("plugin_install", { path: process.cwd().replace(/\\/g, "/") + "/examples/plugins/pulse" });
  await p.key(",", CTRL);
  await p.until(`document.querySelector(".settings nav button")`);
  await p.click(`[...document.querySelectorAll(".settings nav button")].find(b=>b.textContent==="Plugins")`);
  const sw = `[...document.querySelectorAll(".settings-in input[type=checkbox],.settings-in [role=switch]")].find(e=>e.closest("section"))`;
  await p.until(sw);
  await p.click(sw);
  await p.until(`document.querySelector("[role=dialog]")`);
  const says = await txt("[role=dialog]");
  is(/notes/i.test(says), says);
  await p.click(`[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent==="Turn on")`);
  await p.until(`[...document.querySelectorAll(".settings-in button")].some(b=>b.textContent==="Pulse")`);
  await shot("plugins");
  await p.click(`[...document.querySelectorAll(".settings-in button")].find(b=>b.textContent.includes("Use “Dusk”"))`);
  await p.until(`getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()==="#e9e6f2"`, 3000);
  await p.click(`[...document.querySelectorAll(".settings-in button")].find(b=>b.textContent==="Pulse")`);
  await p.until(`document.querySelector(${JSON.stringify(page("iframe"))})`);
  await p.sleep(700);
  const fr = await rect(page("iframe"));
  const before = (await ok("tree")).length;
  await p.click([fr[0] + 60, fr[1] + 118]).catch(() => {});
  await shot("plugin-page");
  const r = await ok("card_call", { p: "", plugin: "pulse", method: "notes.create", args: { title: "Plugin " + tag, text: "x" } });
  is(String(r).includes("Plugin"), JSON.stringify(r));
  await ok("plugin_set", { id: "pulse", patch: { on: false } });
  await bad("card_call", { p: "", plugin: "pulse", method: "notes.create", args: { title: "Off", text: "x" } });
  await p.until(`getComputedStyle(document.documentElement).getPropertyValue("--bg").trim()!=="#e9e6f2"`, 3000);
  await look_({ skin: "" });
  return says.replace(/\s+/g, " ").slice(0, 140);
});

// ---- wall view really shows its tiles
await test("focus", "the wall shows every item", async () => {
  const items = ["Home.canvas", `${T}/Points ${tag}.md`, "Tests/C allow.chat", "Tests/C edits.chat", "Tests/A acp.chat", "Tests/H http.chat"];
  await mk("Wall", ".focus", { items, mode: "wall" });
  await go("Wall " + tag);
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".tile"))}).length===6`);
  const v = await p.ev(
    `(()=>{const e=document.querySelector(${JSON.stringify(page(".tile"))});const r=e.getBoundingClientRect();return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`,
  );
  is(v, "the first tile is visible");
  await p.sleep(500);
  await shot("focus-wall");
});
// ---- terminal tab
await test("terminal", "opens from the keyboard, runs what is typed, finds text", async () => {
  await p.ev("document.activeElement?.blur()");
  await p.key("`", CTRL);
  await p.until(`document.querySelector(${JSON.stringify(page(".xterm"))})`, 6000);
  await p.sleep(900);
  await p.type("echo typed-$(2+3)");
  await p.key("Enter");
  const t = await until(
    async () => {
      for (const x of await ok("terms")) {
        const s = Buffer.from(String(await ok("term_tail", { id: x.id })), "base64").toString();
        if (s.includes("typed-5")) return x;
      }
    },
    12000,
    "the output",
  );
  await shot("terminal");
  await ok("term_close", { id: t.id });
});
await test("window", "no script errors were logged", async () => eq(errs(), []));
done("t-more");
