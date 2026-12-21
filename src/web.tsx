// Web pages in a frame: local previews, screen sizes, picking elements and screenshots.
import { useEffect, useRef, useState } from "react";
import { addRef } from "./chat";
import { create, get, go, menu, nameOf, open, rpc, toast, type Any, type MenuItem } from "./store";
import { B, Icon, stamp } from "./ui";

const SIZES: [string, string, number, number][] = [["", "Fill the space", 0, 0], ["phone", "Phone, 390 × 844", 390, 844], ["tablet", "Tablet, 820 × 1180", 820, 1180], ["laptop", "Laptop, 1366 × 768", 1366, 768], ["wide", "Desktop, 1920 × 1080", 1920, 1080]];
const LOCAL = /^https?:\/\/(localhost|127(\.\d+){3}|\[::1\]|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|[\w-]+\.(local|localhost|test))(:\d+)?(\/|$)/i;
const tidy = (u: string) => (/^[a-z]+:\/\//i.test(u) ? u : `http${/^(localhost|127\.|192\.168\.|10\.|\[)/.test(u) ? "" : "s"}://${u}`);
/** Where each page had got to, so coming back to it does not start over. */
const last = new Map<string, string>();

export default function Web({ url, small, active, tab }: { url: string; small?: boolean; active?: boolean; tab: string }) {
  const [src, setSrc] = useState(last.get(tab) || url);
  const [now, setNow] = useState(src);
  const [typed, setTyped] = useState<string | null>(null);
  const [key, bump] = useState(0);
  const [shape, setShape] = useState("");
  const [turn, setTurn] = useState(false);
  const [title, setTitle] = useState("");
  const [state, setState] = useState<"load" | "ok" | "fail">("load");
  const [picking, setPicking] = useState(false);
  const [got, setGot] = useState<Any>(null);
  const [room, setRoom] = useState([0, 0]);
  const frame = useRef<HTMLIFrameElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const say = (m: Any) => frame.current?.contentWindow?.postMessage(m, "*");
  useEffect(() => {
    const f = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow || !e.data) return;
      const d = e.data;
      if (d.sy === "nav" && /^https?:/.test(String(d.url))) {
        setNow(d.url);
        setTitle(String(d.title || "").slice(0, 120));
        setState("ok");
        last.set(tab, d.url);
      }
      if (d.sy === "picked") {
        setPicking(false);
        if (!d.none) setGot(d);
      }
    };
    addEventListener("message", f);
    return () => removeEventListener("message", f);
  }, [tab]);
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setRoom([e!.contentRect.width, e!.contentRect.height]));
    if (box.current) o.observe(box.current);
    return () => o.disconnect();
  }, []);
  // A page that loads says where it is. Silence means it was refused or is not there.
  const loaded = () => void setTimeout(() => setState((s) => (s === "load" ? "fail" : s)), 1200);
  const go2 = (u: string) => {
    const t = tidy(u.trim());
    if (!/^https?:/i.test(t)) return toast("Only web addresses can be opened here", true);
    setSrc(t);
    setNow(t);
    setState("load");
    setTyped(null);
    bump((k) => k + 1);
  };
  const local = LOCAL.test(now);
  const s = SIZES.find((x) => x[0] === shape)!;
  const [w, h] = turn ? [s[3], s[2]] : [s[2], s[3]];
  const k = w ? Math.min(1, (room[0]! - 24) / w, (room[1]! - 24) / h) : 1;
  const shoot = async () => {
    const r = frame.current!.getBoundingClientRect();
    const png = await go(rpc<string>("shot"));
    if (!png) return;
    const img = new Image();
    img.src = `data:image/png;base64,${png}`;
    await img.decode();
    // The picture is of the whole window, so cut out the page.
    const z = img.width / innerWidth;
    const c = document.createElement("canvas");
    c.width = Math.round(r.width * z);
    c.height = Math.round(r.height * z);
    c.getContext("2d")!.drawImage(img, r.left * z, r.top * z, c.width, c.height, 0, 0, c.width, c.height);
    const f = await go(rpc("put", { dir: "Attachments", name: `${nameOf(`:web:${now}`).replace(/[^\w.-]/g, " ")} ${stamp(Date.now()).replace("T", " ").replace(":", ".")}.png`, b64: c.toDataURL("image/png").split(",")[1] }));
    if (f) toast("Screenshot saved in Attachments", false, ["Give it to a chat", () => void sendTo({ kind: "file!", path: f.abs })]);
  };
  const more = (e: React.MouseEvent) => menu(e, [
    { label: "Screen size", icon: "phone", sub: [...SIZES.map(([v, l]) => ({ label: l, on: v === shape, run: () => setShape(v) })), "-", { label: "Turn sideways", on: turn, off: !shape, run: () => setTurn(!turn) }] },
    { label: "Take a screenshot", icon: "shot", run: () => void shoot() },
    { label: "Ask an agent about this page", icon: "chat", run: () => void sendTo({ kind: "web", path: now }) },
    "-",
    { label: "Open in its own window", icon: "win", run: () => void go(rpc("page", { url: now })) },
    { label: "Open in a private window", icon: "shield", run: () => void go(rpc("page", { url: now, private: true })) },
    { label: "Open in my browser", icon: "ext", run: () => void go(rpc("url", { url: now })) },
    { label: "Keep as an item", icon: "save", run: () => void go(rpc<string>("create", { dir: "", name: title || nameOf(`:web:${now}`), ext: ".url", text: `[InternetShortcut]\r\nURL=${now}\r\n` })) },
    { label: "Developer tools", icon: "term", keys: "F12", run: () => void go(rpc("devtools", { label: "" })) },
  ] as MenuItem[]);
  return (
    <div className="web">
      <form className="web-bar" onSubmit={(e) => (e.preventDefault(), go2(typed ?? now))}>
        <B i="left" t="Back" s={15} run={() => say({ sy: "go", by: -1 })} />
        {!small && <B i="right" t="Forward" s={15} run={() => say({ sy: "go", by: 1 })} />}
        <B i="retry" t="Reload" s={15} run={() => go2(now)} />
        <input dir="ltr" spellCheck={false} aria-label="Web address" value={typed ?? now} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} onBlur={() => setTyped(null)} />
        {local && <B i="pick" t="Pick an element" s={15} on={picking} run={() => (setPicking(true), say({ sy: "pick" }))} />}
        {shape && <small>{w} × {h}{k < 1 ? ` at ${Math.round(k * 100)}%` : ""}</small>}
        <B i="more" t="Page options" s={15} run={more} />
      </form>
      <div className={`web-in ${shape ? "sized" : ""}`} ref={box}>
        <iframe
          key={key}
          ref={frame}
          src={src}
          title={title || now}
          onLoad={loaded}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads"
          allow="clipboard-write; fullscreen"
          style={w ? { width: w, height: h, transform: `translate(-50%,-50%) scale(${k})` } : undefined}
          tabIndex={active === false ? -1 : 0}
        />
        {state === "fail" && (
          <div className="web-fail">
            <p>This page didn't load here. {local ? "Nothing may be running at this address." : "Many sites refuse to be shown inside other apps."}</p>
            <div className="acts">
              <button type="button" onClick={() => go2(now)}>Try again</button>
              <button type="button" className="main" onClick={() => void go(rpc("page", { url: now }))}>Open in its own window</button>
            </div>
          </div>
        )}
        {picking && <p className="web-tip">Click an element in the page. Esc cancels.</p>}
        {got && <Picked d={got} close={() => setGot(null)} />}
      </div>
    </div>
  );
}
/** Adds something to the chat the user picks, or to a new one. */
const sendTo = async (r: Any) => {
  const rows = Object.values(get().rows).sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 8);
  const to = (p: string) => (open(p), setTimeout(() => addRef(p, r), 500));
  if (!rows.length) return void create("chat").then((p) => p && to(p));
  menu({ clientX: innerWidth / 2 - 120, clientY: innerHeight / 3, preventDefault() {}, stopPropagation() {} }, [{ label: "New chat", icon: "plus", run: () => void create("chat").then((p) => p && to(p)) }, "-", ...rows.map((c) => ({ label: nameOf(c.p), icon: "chat", run: () => void to(c.p) }))]);
};
const Picked = ({ d, close }: { d: Any; close: () => void }) => {
  const [say, put] = useState("");
  const text = () => `${say || "Look at this element."}\n\nPage: ${d.url}\nElement: \`${d.selector}\`${d.source ? `\nSource: ${d.source}` : ""}\nText: ${String(d.text || "").slice(0, 200) || "(none)"}\nSize: ${d.rect?.[2]} × ${d.rect?.[3]}\nStyles: ${Object.entries(d.styles || {}).map(([k, v]) => `${k}: ${v}`).join("; ")}\n\n\`\`\`html\n${String(d.html || "").slice(0, 3000)}\n\`\`\``;
  return (
    <form className="picked" onSubmit={(e) => (e.preventDefault(), void sendTo({ kind: "text", text: text() }), close())}>
      <header><Icon n="pick" s={15} /><code dir="ltr">{d.selector}</code><B i="x" t="Close" s={14} run={close} /></header>
      {d.source && <small dir="ltr">{d.source}</small>}
      <input autoFocus dir="auto" value={say} placeholder="What should change here?" aria-label="What should change here?" onChange={(e) => put(e.target.value)} />
      <div className="acts"><button type="submit" className="main">Give it to a chat</button></div>
    </form>
  );
};
