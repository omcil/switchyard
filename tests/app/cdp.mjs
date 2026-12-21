// Small driver for the app's WebView2 over its debug port.
import fs from "node:fs";
const PORT = (process.env.CDP ??= "9333");
export const pages = async (port = PORT) => await (await fetch(`http://127.0.0.1:${port}/json`)).json();
// The window the app calls "main", whichever order the pages are listed in.
export async function main() {
  for (const t of (await pages()).filter((t) => t.type === "page" && t.url.includes("tauri.localhost"))) {
    const p = await attach((x) => x.id === t.id);
    if ((await p.ev("window.__TAURI_INTERNALS__?.metadata?.currentWindow?.label").catch(() => "")) === "main") return p;
    p.close();
  }
  throw new Error("no main window");
}
export async function attach(match = (t) => t.type === "page", port = PORT) {
  const t = (await pages(port)).find(match);
  if (!t) throw new Error("no page");
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = no;
  });
  let id = 0;
  const wait = new Map();
  const logs = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id) {
      const [ok, no] = wait.get(m.id);
      wait.delete(m.id);
      m.error ? no(new Error(m.error.message)) : ok(m.result);
    } else if (m.method === "Runtime.consoleAPICalled")
      logs.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description).join(" ")}`);
    else if (m.method === "Runtime.exceptionThrown")
      logs.push(`EXC: ${m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text}`);
    else if (m.method === "Log.entryAdded") logs.push(`${m.params.entry.level}: ${m.params.entry.text} ${m.params.entry.url || ""}`);
  };
  const send = (method, params = {}, ms = 45000) =>
    new Promise((ok, no) => {
      const i = ++id;
      const tm = setTimeout(() => no(new Error("no answer from the page: " + method)), ms);
      wait.set(i, [(v) => (clearTimeout(tm), ok(v)), (e) => (clearTimeout(tm), no(e))]);
      ws.send(JSON.stringify({ id: i, method, params }));
    });
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Page.enable");
  const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const rpc = (m, p = {}) =>
    ev(`window.__TAURI_INTERNALS__.invoke("rpc",{method:${JSON.stringify(m)},params:${JSON.stringify(p)}}).then(r=>({ok:r}),e=>({err:String(e)}))`);
  const shot = async (f) => {
    const r = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(f, Buffer.from(r.data, "base64"));
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (expr, ms = 10000, step = 100) => {
    const t0 = Date.now();
    for (;;) {
      const v = await ev(`!!(${expr})`).catch(() => null);
      if (v) return v;
      if (Date.now() - t0 > ms) throw new Error("timeout: " + expr);
      await sleep(step);
    }
  };
  const mouse = (type, x, y, o = {}) =>
    send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, ...o });
  const at = (sel) =>
    ev(
      `(()=>{const e=typeof ${JSON.stringify(sel)}==="string"&&(${sel.startsWith("(") || sel.startsWith("document") || sel.startsWith("[...") ? sel : `document.querySelector(${JSON.stringify(sel)})`});if(!e)return null;e.scrollIntoView({block:"nearest"});const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`,
    );
  const click = async (sel, o = {}) => {
    const p = Array.isArray(sel) ? sel : await at(sel);
    if (!p) throw new Error("not found: " + sel);
    await mouse("mouseMoved", ...p, { buttons: 0, button: "none" });
    await mouse("mousePressed", ...p, o);
    await mouse("mouseReleased", ...p, o);
    await sleep(60);
  };
  const byText = (t, tag = "button") =>
    `[...document.querySelectorAll(${JSON.stringify(tag)})].filter(e=>e.offsetParent!==null&&(e.textContent.trim()===${JSON.stringify(t)}||e.getAttribute("aria-label")===${JSON.stringify(t)}||(e.title||"").startsWith(${JSON.stringify(t)}))).at(-1)`;
  const type = (text) => send("Input.insertText", { text });
  const KEYS = {
    Enter: [13, "\r"],
    Escape: [27],
    Delete: [46],
    Backspace: [8],
    Tab: [9],
    ArrowDown: [40],
    ArrowUp: [38],
    ArrowLeft: [37],
    ArrowRight: [39],
    F2: [113],
    F11: [122],
    " ": [32, " "],
  };
  const key = async (k, mod = 0) => {
    const [code, text] = KEYS[k] || [k.toUpperCase().charCodeAt(0), mod & ~8 ? undefined : k];
    const p = {
      key: k,
      code: k.length === 1 && /[a-z]/i.test(k) ? "Key" + k.toUpperCase() : k.length === 1 && /\d/.test(k) ? "Digit" + k : k,
      windowsVirtualKeyCode: code,
      modifiers: mod,
    };
    await send("Input.dispatchKeyEvent", { type: text && !(mod & 2) ? "keyDown" : "rawKeyDown", text: mod & 2 ? undefined : text, ...p });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...p });
    await sleep(50);
  };
  return { t, ws, send, ev, rpc, shot, sleep, until, mouse, at, click, byText, type, key, logs, close: () => ws.close() };
}
