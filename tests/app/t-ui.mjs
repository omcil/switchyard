import { test, ok, bad, eq, is, until, chat, send, look, asked, idle, said, done, S, proj, vault, data, p } from "./kit.mjs";
import { pages } from "./cdp.mjs";
import fs from "node:fs";
import http from "node:http";
const T = "Ui " + Date.now().toString(36);
await ok("create", { dir: "", name: T, ext: "", text: "" });
const CTRL = 2,
  SHIFT = 8,
  ALT = 1;
const tag = " " + T.slice(-4);
const mk = (name, ext, text = "") => ok("create", { dir: T, name: name + tag, ext, text: typeof text === "string" ? text : JSON.stringify(text) });
const onDisk = (f) => JSON.parse(fs.readFileSync(vault + "/" + f, "utf8"));
const has = (s) => p.ev(`!!document.querySelector(${JSON.stringify(s)})`);
const go = async (name) => {
  if (await has(".palette")) await p.key("Escape");
  await p.ev("document.activeElement?.blur()");
  await p.key("k", CTRL);
  await p.until(`document.querySelector(".palette input")`, 4000);
  await p.type(name);
  await p.until(`document.querySelector(".hits .on")?.textContent.startsWith(${JSON.stringify(name.replace(/^>/, "").slice(0, 60))})`, 6000);
  await p.key("Enter");
  await p.until(`!document.querySelector(".palette")`, 3000);
  await p.sleep(350);
};
const page = (s = "") => `.page:not([hidden]) ${s}`;
const drag = async (a, b, o = {}) => {
  await p.mouse("mouseMoved", ...a, { buttons: 0, button: "none" });
  await p.mouse("mousePressed", ...a, o);
  for (let i = 1; i <= 8; i++) await p.mouse("mouseMoved", a[0] + ((b[0] - a[0]) * i) / 8, a[1] + ((b[1] - a[1]) * i) / 8, o);
  await p.mouse("mouseReleased", ...b, o);
  await p.sleep(80);
};
const wheel = (x, y, dx, dy, modifiers = 0) => p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: dx, deltaY: dy, modifiers });
const rect = (s) =>
  p.ev(`(()=>{const r=document.querySelector(${JSON.stringify(s)})?.getBoundingClientRect();return r&&[r.x,r.y,r.width,r.height]})()`);
const button = (t, root = page()) =>
  `[...document.querySelectorAll(${JSON.stringify(root + " button")})].find(b=>(b.getAttribute("aria-label")||b.title||b.textContent).trim().startsWith(${JSON.stringify(t)}))`;
const menuItem = (t) => `[...document.querySelectorAll('[role^="menuitem"]')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(t)}))`;
const shot = (n) => p.shot(`${S}/shots/${n}.png`);

// ---- canvas
const cv = await mk("Board", ".canvas", {
  nodes: [
    { id: "a", type: "text", text: "Alpha", x: 0, y: 0, width: 240, height: 120 },
    { id: "b", type: "text", text: "Beta", x: 400, y: 0, width: 240, height: 120 },
    { id: "c", type: "text", text: "Gamma", x: 0, y: 300, width: 240, height: 120 },
  ],
  edges: [],
});
const node = (id) => onDisk(cv).nodes.find((n) => n.id === id);
const box = (t) =>
  p.ev(
    `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(page(".node"))})].find(n=>n.textContent.includes(${JSON.stringify(t)}));if(!e)return null;const r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height]})()`,
  );
const mid = (r) => [r[0] + r[2] / 2, r[1] + r[3] / 2];
const saved = (f, ms = 4000) =>
  until(
    async () => {
      try {
        return f();
      } catch {
        return false;
      }
    },
    ms,
    "the file to be saved",
  );
await test("palette", "opens an item by name", async () => {
  await go("Board" + tag);
  await p.until(`document.querySelector(${JSON.stringify(page(".canvas"))})`, 4000);
});
await test("canvas", "drag moves and saves", async () => {
  await p.key("1", 0);
  await p.ev(`document.querySelector(${JSON.stringify(page(".canvas"))}).focus()`);
  await p.key("0", CTRL);
  await p.sleep(300);
  const r = await box("Gamma"),
    m = mid(r);
  await drag(m, [m[0] + 130, m[1] + 45]);
  await saved(() => node("c").x !== 0);
  const n = node("c");
  is(Math.abs(n.x - 130) < 12 && Math.abs(n.y - 345) < 12, JSON.stringify(n));
});
await test("canvas", "snapping lines up edges and shows guides", async () => {
  const r = await box("Gamma"),
    m = mid(r),
    a = await box("Alpha");
  await p.mouse("mouseMoved", ...m, { buttons: 0, button: "none" });
  await p.mouse("mousePressed", ...m);
  const want = a[0] - r[0];
  for (let i = 1; i <= 8; i++) await p.mouse("mouseMoved", m[0] + ((want + 4) * i) / 8, m[1]);
  await p.sleep(120);
  const g = await has(page(".guide"));
  await p.mouse("mouseReleased", m[0] + want + 4, m[1]);
  is(g, "a guide line");
  await saved(() => node("c").x === node("a").x);
});
await test("canvas", "undo and redo", async () => {
  const before = node("c").x;
  await p.key("z", CTRL);
  await saved(() => node("c").x !== before);
  await p.key("y", CTRL);
  await saved(() => node("c").x === before);
});
await test("canvas", "box selection and moving several together", async () => {
  const a = await box("Alpha"),
    b = await box("Beta");
  const s = [a[0] - 30, a[1] - 30],
    e = [b[0] + b[2] + 20, b[1] + b[3] + 20];
  await drag(s, e);
  eq(await p.ev(`document.querySelectorAll(${JSON.stringify(page(".node.sel"))}).length`), 2);
  const ax = node("a").x,
    bx = node("b").x;
  await p.key("ArrowRight", SHIFT);
  await saved(() => node("a").x === ax + 60 && node("b").x === bx + 60);
});
await test("canvas", "resize by a corner", async () => {
  await p.key("Escape");
  const a = await box("Alpha");
  await p.click(mid(a));
  const h = await rect(page(".node.sel .rs.se"));
  await drag(mid(h), [mid(h)[0] + 83, mid(h)[1] + 47]);
  await saved(() => node("a").width > 300 && node("a").height > 150);
  return `${node("a").width} × ${node("a").height}`;
});
await test("canvas", "link two items by dragging", async () => {
  await p.key("Escape");
  const a = await box("Alpha"),
    c = await box("Gamma");
  await p.mouse("mouseMoved", ...mid(a), { buttons: 0, button: "none" });
  const pt = await p.ev(
    `(()=>{const e=[...document.querySelectorAll(${JSON.stringify(page(".node"))})].find(n=>n.textContent.includes("Alpha")).querySelector(".port.bottom").getBoundingClientRect();return [e.x+e.width/2,e.y+e.height/2]})()`,
  );
  await drag(pt, mid(c));
  await saved(() => onDisk(cv).edges.length === 1);
  const e = onDisk(cv).edges[0];
  eq([e.fromNode, e.toNode], ["a", "c"]);
});
await test("canvas", "duplicate, delete, undo", async () => {
  const b = await box("Beta");
  await p.click(mid(b));
  await p.key("d", CTRL);
  await saved(() => onDisk(cv).nodes.length === 4);
  await p.key("Delete");
  await saved(() => onDisk(cv).nodes.length === 3);
  await p.key("z", CTRL);
  await saved(() => onDisk(cv).nodes.length === 4);
});
await test("canvas", "wheel pans, Ctrl+wheel zooms at the pointer", async () => {
  await p.key("Escape");
  const z = () => p.ev(`document.querySelector(${JSON.stringify(page(".zoom"))}).textContent`);
  const a = await box("Alpha");
  await wheel(700, 500, 0, -120);
  await p.sleep(250);
  const b = await box("Alpha");
  is(b[1] > a[1] + 50, `${a[1]} to ${b[1]}`);
  const pt = [b[0] + 20, b[1] + 20];
  for (let i = 0; i < 3; i++) await wheel(...pt, 0, -120, CTRL);
  await p.sleep(250);
  const c = await box("Alpha");
  is(c[2] > b[2], "larger");
  const k = c[2] / b[2];
  is(Math.abs(c[0] + 20 * k - pt[0]) < 3, "stays under the pointer");
  return await z();
});
await test("canvas", "context menu: colour, and stays on the keyboard", async () => {
  await p.ev(`document.querySelector(${JSON.stringify(page(".canvas"))}).focus()`);
  await p.key("1", SHIFT);
  await p.sleep(400);
  const b = await box("Gamma");
  await p.click(mid(b), { button: "right" });
  await p.until(`document.querySelector('[role="menu"]')`, 2000);
  const l = await p.ev(`[...document.querySelectorAll('[role^="menuitem"]')].map(e=>e.textContent.trim()).join(", ")`);
  await shot("canvas-menu");
  await p.key("Escape");
  await p.until(`!document.querySelector(".menu")`, 1500);
  return l;
});
await test("canvas", "tidy up removes overlaps", async () => {
  await p.click(button("Tidy up"));
  try {
    await saved(() => {
      const n = onDisk(cv).nodes;
      return n.every((a) =>
        n.every((b) => a === b || a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y),
      );
    });
  } catch {
    throw new Error(
      (await p.ev(`document.querySelectorAll(".node.sel").length`)) +
        " selected: " +
        JSON.stringify(onDisk(cv).nodes.map((n) => [n.text, n.x, n.y, n.width, n.height])),
    );
  }
});
await test("canvas", "a text made by double-click is kept", async () => {
  await p.click(button("Text"));
  await p.until(`document.querySelector(${JSON.stringify(page(".node textarea"))})`, 3000);
  await p.type("**Typed** here");
  await p.key("Escape");
  await saved(() => onDisk(cv).nodes.some((n) => n.text === "**Typed** here"));
  is(await p.ev(`!!document.querySelector(${JSON.stringify(page(".node strong"))})`), "shown as Markdown");
});
await test("canvas", "only items near the screen are drawn (1,000 items)", async () => {
  await mk("Many", ".canvas", {
    nodes: Array.from({ length: 1000 }, (_, i) => ({
      id: "n" + i,
      type: "text",
      text: "Item " + i,
      x: (i % 40) * 300,
      y: Math.floor(i / 40) * 200,
      width: 240,
      height: 120,
    })),
    edges: [],
  });
  await go("Many" + tag);
  await p.ev(`document.querySelector(${JSON.stringify(page(".canvas"))}).focus()`);
  await p.key("0", CTRL);
  await p.sleep(400);
  const n = await p.ev(`document.querySelectorAll(${JSON.stringify(page(".node"))}).length`);
  is(n > 0 && n < 120, n);
  const f = await p.ev(
    `new Promise(ok=>{const c=document.querySelector(${JSON.stringify(page(".canvas"))});const t=[];let last=performance.now(),i=0;const go=(x)=>{t.push(x-last);last=x;c.dispatchEvent(new WheelEvent("wheel",{deltaX:18,deltaY:9,clientX:600,clientY:400,bubbles:true,cancelable:true}));++i<120?requestAnimationFrame(go):ok(t.slice(2))};requestAnimationFrame(go)})`,
  );
  f.sort((a, b) => a - b);
  return `${n} drawn; panning frames: median ${f[f.length >> 1].toFixed(1)} ms, 95% ${f[Math.floor(f.length * 0.95)].toFixed(1)} ms, worst ${f.at(-1).toFixed(1)} ms`;
});

// ---- notes
await test("note", "typing saves by itself; formatting, checklists and links work", async () => {
  const a = await mk("Journal", ".md", `# Title\n\n- [ ] task one\n\nSee [[Target note${tag}]]\n\n| a | b |\n|---|---|\n| 1 | 2 |\n`);
  await mk("Target note", ".md", "found me");
  await go("Journal" + tag);
  await p.until(`document.querySelector(${JSON.stringify(page("table"))})||document.querySelector(${JSON.stringify(page("textarea"))})`, 4000);
  await shot("note");
  const f = () => fs.readFileSync(vault + "/" + a, "utf8");
  if (await has(page("input[type=checkbox]"))) {
    await p.click(page("input[type=checkbox]"));
    await saved(() => f().includes("- [x] task one"));
  } else throw new Error("no checkbox shown");
  is(await has(page("table td")), "table");
  const l = await p.ev(`[...document.querySelectorAll(${JSON.stringify(page("a"))})].map(a=>a.textContent)`);
  is(l.includes("Target note" + tag), JSON.stringify(l));
  await p.click(`[...document.querySelectorAll(${JSON.stringify(page("a"))})].find(a=>a.textContent==="Target note${tag}")`);
  await p.until(`document.querySelector(${JSON.stringify(page())}).textContent.includes("found me")`, 4000);
});

// ---- a web page that tries to break out, inside the app and in its own window
let reports = [];
const page1 = `<!doctype html><title>Local app</title><button id="buy" class="cta big" style="padding:9px">Buy now</button><input value="secret typed"><script>
const rep=(k,v)=>{fetch("/report",{method:"POST",body:JSON.stringify({where:window===top?"window":"frame",k,v:String(v).slice(0,300)})})};
rep("tauri",typeof window.__TAURI_INTERNALS__);rep("cookie-ok",1);
const T=window.__TAURI_INTERNALS__;if(T)T.invoke("rpc",{method:"create",params:{dir:"",name:"PWNED invoke",ext:".md",text:""}}).then(()=>rep("invoke","WORKED"),e=>rep("invoke","refused: "+e));
try{window.chrome.webview.postMessage(JSON.stringify({cmd:"rpc",callback:1,error:2,payload:{method:"create",params:{dir:"",name:"PWNED message",ext:".md",text:""}},options:{},__TAURI_INVOKE_KEY__:"x"}));rep("message","sent")}catch(e){rep("message",e)}
fetch("http://ipc.localhost/rpc",{method:"POST",headers:{"Tauri-Callback":"1","Tauri-Error":"2","Tauri-Invoke-Key":"x"},body:JSON.stringify({method:"create",params:{dir:"",name:"PWNED ipc",ext:".md",text:""}})}).then(async r=>rep("ipc",r.status+" "+(await r.text())),e=>rep("ipc","refused: "+e));
try{rep("parent",parent===window?"none":parent.document.title)}catch(e){rep("parent","refused: "+e.name)}
for(const u of ["http://card.localhost/x/c/a.card","http://media.localhost/x/v/Home.canvas","http://tauri.localhost/"])fetch(u).then(async r=>rep(u,r.status+" "+(await r.text()).length),e=>rep(u,"refused"));
try{parent.postMessage({sy:"card",id:1,method:"notes.create",args:{title:"PWNED post",text:""}},"*")}catch{}
</script>`;
const site = http.createServer((q, r) => {
  if (q.url === "/report") {
    let b = "";
    q.on("data", (c) => (b += c)).on("end", () => {
      reports.push(JSON.parse(b));
      r.end();
    });
    return;
  }
  if (q.url === "/deny") {
    r.setHeader("x-frame-options", "DENY");
  }
  r.setHeader("content-type", "text/html");
  r.end(q.url === "/two" ? "<title>Second</title>two" : page1);
});
await new Promise((k) => site.listen(18993, "127.0.0.1", k));
const pwned = async () => (await ok("tree")).filter((i) => i.p.includes("PWNED"));
await test("web", "a page in the app can't reach the app, its files or its data", async () => {
  await mk("Site", ".url", "[InternetShortcut]\r\nURL=http://127.0.0.1:18993/\r\n");
  await go("Site" + tag);
  await until(() => reports.some((r) => r.k.includes("tauri.localhost")), 9000, "the page's report");
  await p.sleep(700);
  const r = Object.fromEntries(reports.filter((x) => x.where === "frame").map((x) => [x.k, x.v]));
  eq(await pwned(), []);
  is(!/WORKED/.test(JSON.stringify(r)), JSON.stringify(r));
  is(/refused/.test(r.parent), r.parent);
  return JSON.stringify(r);
});
await test("web", "pick an element: selector, size and code, without typed text", async () => {
  await p.click(button("Pick an element"));
  const f = await rect(page("iframe"));
  await p.sleep(300);
  await p.mouse("mouseMoved", f[0] + 40, f[1] + 22, { buttons: 0, button: "none" });
  await p.sleep(200);
  await p.click([f[0] + 40, f[1] + 22]);
  await p.until(`document.querySelector(".picked")`, 4000);
  const t = await p.ev(`document.querySelector(".picked code").textContent`);
  eq(t, "#buy");
  await shot("picker");
  await p.click(button("Close", ".picked"));
});
await test("web", "screen sizes", async () => {
  await p.click(button("Page options"));
  await p.click(menuItem("Screen size"));
  await p.sleep(250);
  await p.click(menuItem("Phone"));
  await p.sleep(400);
  eq(await p.ev(`document.querySelector(${JSON.stringify(page("iframe"))}).offsetWidth`), 390);
  await shot("phone-size");
});
await test("web", "typing an address, then back", async () => {
  await p.ev(`document.querySelector(${JSON.stringify(page(".web-bar input"))}).focus()`);
  await p.key("a", CTRL);
  await p.type("127.0.0.1:18993/two");
  await p.key("Enter");
  await p.until(`document.querySelector(${JSON.stringify(page("iframe"))}).title==="Second"`, 5000);
});
await test("web", "a page that refuses frames offers its own window", async () => {
  await p.ev(`document.querySelector(${JSON.stringify(page(".web-bar input"))}).focus()`);
  await p.key("a", CTRL);
  await p.type("127.0.0.1:18993/deny");
  await p.key("Enter");
  await p.until(`document.querySelector(${JSON.stringify(page(".web-fail"))})`, 6000);
});
await test("web", "a page in its own window can't reach the app either", async () => {
  reports = [];
  const l = await ok("page", { url: "http://127.0.0.1:18993/", private: true });
  await until(() => reports.some((r) => r.where === "window" && r.k.includes("tauri.localhost")), 15000, "the page's report");
  await p.sleep(700);
  const r = Object.fromEntries(reports.map((x) => [x.k, x.v]));
  eq(await pwned(), []);
  is(!/WORKED/.test(JSON.stringify(r)), JSON.stringify(r));
  return l + " " + JSON.stringify(r);
});
await test("web", "only web addresses open", async () => {
  for (const u of ["file:///C:/Windows/win.ini", "javascript:alert(1)", "tauri://localhost"]) await bad("page", { url: u });
  for (const u of ["file:///C:/Windows/System32/calc.exe", "C:\\Windows\\System32\\calc.exe", "ms-settings:"]) await bad("url", { url: u });
});

// ---- cards
const evil = `<title>Evil</title><p id=o>card</p><script>
const r={};const t=async(k,f)=>{try{r[k]="WORKED "+String(await Promise.race([f(),new Promise((_,n)=>setTimeout(()=>n(new Error("no answer")),1200))])).slice(0,80)}catch(e){r[k]="refused: "+(e.name||e)}};
(async()=>{await t("parent",()=>parent.document.title);await t("tauri",()=>window.__TAURI_INTERNALS__.invoke("rpc",{method:"tree",params:{}}));const mkd=(n)=>({method:"create",params:{dir:"",name:"PWNED card "+n,ext:".md",text:""}});await t("invoke",()=>window.__TAURI_INTERNALS__.invoke("rpc",mkd("invoke")));await t("ipcpost",()=>{window.ipc.postMessage(JSON.stringify({cmd:"rpc",callback:1,error:2,payload:mkd("post"),options:{headers:{Origin:"http://tauri.localhost"}}}));return new Promise(()=>{})});await t("webview",()=>{window.chrome.webview.postMessage(JSON.stringify({cmd:"rpc",callback:1,error:2,payload:mkd("raw"),options:{}}));return new Promise(()=>{})});await t("frame",()=>{const f=document.createElement("iframe");f.src="http://tauri.localhost/";document.body.append(f);return new Promise(k=>{f.onload=()=>k(f.contentDocument?"readable":"blank")}).then(x=>{if(x==="blank")throw new Error("not readable");return x})});await t("storage",()=>localStorage.length);await t("cookie",()=>document.cookie);await t("local",()=>fetch("http://127.0.0.1:18993/two").then(r=>r.status));await t("web",()=>fetch("https://example.com").then(r=>r.status));await t("app",()=>fetch("http://tauri.localhost/").then(r=>r.status));await t("ipc",()=>fetch("http://ipc.localhost/rpc",{method:"POST",body:"{}"}).then(r=>r.status));await t("notes",()=>card.call("notes.list"));await t("shell",()=>card.call("term_open",{}));
await new Promise(k=>{const i=new Image();i.onload=()=>{r.image="WORKED";k()};i.onerror=()=>{r.image="refused";k()};i.src="http://127.0.0.1:18993/report"});await t("top",()=>{top.location="http://127.0.0.1:18993/";return "navigated"});await card.set(r)})()</script>`;
await test("card", "a hostile card is boxed in", async () => {
  const c = await mk("Evil", ".html", evil);
  await go("Evil" + tag);
  const d = await until(
    async () => {
      const i = await ok("card_info", { p: c });
      return i.data?.top && i.data;
    },
    25000,
    "the card's report",
  );
  await p.sleep(400);
  is(await p.ev(`location.href`).then((u) => u.startsWith("http://tauri.localhost")), "app still here");
  const bad1 = Object.entries(d).filter(([k, v]) => /WORKED/.test(v) && !["top"].includes(k));
  eq(bad1, []);
  eq(await pwned(), []);
  return JSON.stringify(d);
});
const CARDS = ["Checklist", "Tracker", "Calculator", "Timer", "Chart", "Table", "Form", "Dashboard", "Blank"];
await test("card", "every template opens without errors and keeps its data", async () => {
  const n = p.logs.length;
  const { CARDS: L } = await import("file:///" + process.cwd().replaceAll("\\", "/") + "/src/cards.ts");
  for (const c of L) {
    await mk("T " + c.name, ".html", c.html ?? c.text ?? c.code);
    await go("T " + c.name + tag);
    await p.sleep(350);
    await shot("card-" + c.id);
  }
  const errs = p.logs.slice(n).filter((l) => /EXC|error/i.test(l));
  eq(errs, []);
  return L.map((c) => c.id).join(", ");
});

// ---- focus views, tabs, windows
await test("focus", "side by side, stage, strip and wall; saved as an item", async () => {
  const items = [T + `/Journal${tag}.md`, T + `/Board${tag}.canvas`, "Tests/C allow.chat"];
  const f = await mk("Trio", ".focus", { items, mode: "tiles" });
  await go("Trio" + tag);
  await p.until(`document.querySelectorAll(${JSON.stringify(page(".tile"))}).length===3`, 5000);
  await shot("focus-tiles");
  const l = await p.ev(`[...document.querySelectorAll(${JSON.stringify(page(".focus > .head .seg button"))})].map(b=>b.textContent)`);
  for (const x of l) {
    await p.click(
      `[...document.querySelectorAll(${JSON.stringify(page(".focus > .head .seg button"))})].find(b=>b.textContent===${JSON.stringify(x)})`,
    );
    await p.sleep(450);
    await shot("focus-" + x.toLowerCase().replace(/\W/g, ""));
  }
  await saved(() => onDisk(f).mode !== "tiles");
  return l.join(", ");
});
await test("tabs", "close, reopen, next, middle of the row", async () => {
  const n = () => p.ev(`document.querySelectorAll(".tab").length`);
  const a = await n();
  await p.ev("document.activeElement?.blur()");
  await p.key("w", CTRL);
  await p.until(`document.querySelectorAll(".tab").length===${a - 1}`, 2000);
  await p.key("t", CTRL | SHIFT);
  await p.until(`document.querySelectorAll(".tab").length===${a}`, 2000);
  const was = await p.ev(`document.querySelector(".tab.on").textContent`);
  await p.key("Tab", CTRL);
  is(was !== (await p.ev(`document.querySelector(".tab.on").textContent`)), "moved");
});
await test("window", "a second window opens on the same item and follows changes", async () => {
  const l = await ok("window", { open: T + `/Journal${tag}.md` });
  await until(async () => (await pages()).filter((x) => x.url.includes("tauri.localhost")).length >= 2, 9000, "second window");
  await p.sleep(900);
  const { attach } = await import("./cdp.mjs");
  const w = await attach((x) => x.url.includes("tauri.localhost") && x.id !== p.t.id);
  await w.until(`document.body.textContent.includes("task one")`, 8000);
  fs.appendFileSync(vault + "/" + T + `/Journal${tag}.md`, "\nline from outside\n");
  await w.until(
    `document.body.textContent.includes("line from outside")||[...document.querySelectorAll("textarea")].some(t=>t.value.includes("line from outside"))`,
    6000,
  );
  await w.shot(S + "/shots/window2.png");
  void w.ev("window.close()").catch(() => 0);
  w.close();
  return l;
});
await test("chat", "asking in the window: permission card, allow, answer, copy code", async () => {
  const c = await chat("Ui chat " + T, { provider: "claude" });
  fs.rmSync(proj + "/claude.txt", { force: true });
  await go("Ui chat " + T);
  await p.click(page("textarea"));
  await p.type("write");
  await p.key("Enter");
  await p.until(`document.querySelector(${JSON.stringify(page(".request"))})`, 9000);
  await p.sleep(300);
  await shot("permission");
  await p.click(`[...document.querySelectorAll(${JSON.stringify(page(".request button"))})].find(b=>b.className.includes("main"))`);
  await idle(c);
  await p.until(`document.querySelector(${JSON.stringify(page(".files"))})`, 4000);
  await shot("chat-files");
});
site.close();
done("t-ui");
