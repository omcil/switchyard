// A real terminal. The program keeps running in Rust when this view is closed.
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffect, useRef, useState } from "react";
import { newTerm } from "./actions";
import { askAbout } from "./items";
import { busyKeys, get, go, loadTree, menu, on, open, opt, rpc, set, useOpt, type Any, type MenuItem } from "./store";
import { B, copy, useLoad } from "./ui";

const bytes = (s: string | null) => Uint8Array.from(atob(s || ""), (c) => c.charCodeAt(0));
const theme = () => {
  const s = getComputedStyle(document.documentElement);
  const v = (k: string) => s.getPropertyValue(k).trim();
  const dark = document.documentElement.dataset.theme !== "light";
  return { background: v("--panel"), foreground: v("--fg"), cursor: v("--accent"), cursorAccent: v("--panel"), selectionBackground: dark ? "#4a5f57" : "#b9cbbf", ...(dark ? { black: "#24312d", red: "#e5786d", green: "#7cc4a4", yellow: "#f2c15a", blue: "#7fb0d6", magenta: "#c79adb", cyan: "#79c7cf", white: "#d5ded6", brightBlack: "#7d8f87", brightRed: "#f09a91", brightGreen: "#9fdcc0", brightYellow: "#f7d58b", brightBlue: "#a5cae6", brightMagenta: "#dcb9ea", brightCyan: "#a1dde3", brightWhite: "#ffffff" } : { black: "#17201d", red: "#b3402f", green: "#2f7d5b", yellow: "#8a6100", blue: "#2c6a9a", magenta: "#8a4a9f", cyan: "#1f7680", white: "#5b6a63", brightBlack: "#6f7f78", brightRed: "#c8513f", brightGreen: "#3a9069", brightYellow: "#a17303", brightBlue: "#3a7fb5", brightMagenta: "#a05cb7", brightCyan: "#2b8c97", brightWhite: "#17201d" }) };
};

/** What a terminal gets from the set it is linked in. `to` names the terminals that also get what is typed here. */
type Link = { name: string; away: string | null; to: string[] | null; menu: MenuItem[]; again: () => void; drop: () => void };

const shown = new Map<string, Terminal>();
// Keys go out in order: the next ones wait until the last ones have arrived.
const lines = new Map<string, { next: string; busy: boolean }>();
const type = async (id: string, data: string) => {
  const q = lines.get(id) || { next: "", busy: false };
  lines.set(id, q);
  q.next += data;
  if (q.busy) return;
  q.busy = true;
  while (q.next) {
    const d = q.next;
    q.next = "";
    await rpc("term_write", { id, data: d }).catch(() => {});
  }
  lines.delete(id);
};
/** What a terminal answers by itself, such as where its cursor is. That is for its own program only. */
const REPLY = /^\x1b(\[[?>]?[\d;]*[cnRuy$]|\[[IO]$|\[<[\d;]+[Mm]|\[M|[P\]])/;
let pasting = false;
const typeAll = (from: string, to: string[], data: string) => {
  void type(from, data);
  if (pasting || REPLY.test(data)) return;
  const paste = /^\x1b\[200~([\s\S]*)\x1b\[201~$/.exec(data)?.[1];
  for (const id of to.filter((x) => x !== from)) {
    const x = shown.get(id);
    if (paste === undefined || !x) void type(id, data);
    else {
      // Each shell has its own way to receive pasted text.
      pasting = true;
      x.paste(paste);
      pasting = false;
    }
  }
};

/**
 * On a zoomed canvas a terminal is drawn smaller or larger than its own size, and xterm.js would read the
 * pointer as if it were not. Its mouse events are passed on with the position it expects, also while a
 * selection is dragged outside it. Returns what removes this again.
 */
const FIXED = Symbol();
const zoomed = (el: HTMLElement) => {
  const scale = () => (el.offsetWidth ? el.getBoundingClientRect().width / el.offsetWidth : 1);
  let drag = 0;
  const pass = (e: MouseEvent, s: number) => {
    // Measured from where the text starts, as xterm.js does.
    const r = (el.querySelector(".xterm-screen") || el).getBoundingClientRect();
    e.stopImmediatePropagation();
    const f = new MouseEvent(e.type, {
      bubbles: true, cancelable: true, composed: true, view: window, detail: e.detail,
      clientX: r.left + (e.clientX - r.left) / s, clientY: r.top + (e.clientY - r.top) / s, screenX: e.screenX, screenY: e.screenY,
      button: e.button, buttons: e.buttons, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
    });
    (f as Any)[FIXED] = true;
    if (e.defaultPrevented) f.preventDefault();
    e.target?.dispatchEvent(f);
    if (f.defaultPrevented) e.preventDefault();
  };
  const near = (e: MouseEvent) => {
    if ((e as Any)[FIXED]) return;
    const s = scale();
    if (Math.abs(s - 1) < 0.01) return;
    if (e.type === "mousedown" && e.button === 0) drag = s;
    pass(e, s);
  };
  // A selection goes on while the pointer is outside the terminal.
  const far = (e: MouseEvent) => {
    if (!drag || (e as Any)[FIXED] || el.contains(e.target as Node)) return;
    const s = drag;
    if (e.type === "mouseup") drag = 0;
    pass(e, s);
  };
  const end = () => void (drag = 0);
  const near_ = ["mousedown", "mousemove", "mouseup", "click", "dblclick"] as const;
  for (const k of near_) el.addEventListener(k, near, true);
  for (const k of ["mousemove", "mouseup"] as const) window.addEventListener(k, far, true);
  window.addEventListener("mouseup", end);
  return () => {
    for (const k of near_) el.removeEventListener(k, near, true);
    for (const k of ["mousemove", "mouseup"] as const) window.removeEventListener(k, far, true);
    window.removeEventListener("mouseup", end);
  };
};

/** Running terminals that are not linked yet, and the sets there are. */
export const loose = async (not = "") => {
  const [l, sets] = await Promise.all([rpc<Any[]>("terms"), rpc<Any[]>("linked_all")]);
  return { sets, free: l.filter((t) => t.id !== not && !sets.some((s) => s.id === t.set)).map((t) => ({ ...t, label: `${t.title}, ${t.cwd.replace(/\\/g, "/").split("/").filter(Boolean).pop()}` })) };
};
const link = async (f: () => Promise<string>, ids: string[]) => {
  const p = await go(f());
  if (!p) return;
  await loadTree();
  open(p);
  // The terminals are in the set now, so their own tabs go.
  set({ tabs: get().tabs.filter((t) => !ids.some((id) => t.p === `:term:${id}`)) });
};

export default function Term({ id, active, link: l }: { id: string; active?: boolean; link?: Link }) {
  const box = useRef<HTMLDivElement>(null);
  const t = useRef<{ x: Terminal; find: SearchAddon; fit: FitAddon } | null>(null);
  const [end, setEnd] = useState<number | null>(null);
  const [find, setFind] = useState<string | null>(null);
  const [info] = useLoad<Any>(() => rpc<Any[]>("terms").then((l) => l.find((x) => x.id === id) || { gone: true }), [id]);
  const look = useOpt("appearance");
  const font = useOpt("terminal.font");
  const to = useRef(l?.to);
  to.current = l?.to;
  const fitted = useRef(() => {});
  useEffect(() => {
    const x = new Terminal({ fontFamily: "'Cascadia Code','Cascadia Mono',Consolas,monospace", fontSize: opt("terminal.font") || 13, lineHeight: 1.2, scrollback: Math.min(20000, opt("terminal.scrollback") || 3000), theme: theme(), cursorBlink: false, allowProposedApi: true, macOptionIsMeta: true });
    const fit = new FitAddon();
    const search = new SearchAddon();
    x.loadAddon(fit);
    x.loadAddon(search);
    x.open(box.current!);
    shown.set(id, x);
    t.current = { x, find: search, fit };
    let ready = false;
    let dead = false;
    let end = 0;
    const held: Any[] = [];
    const off = on("term", (d) => {
      if (d.id !== id) return;
      if (d.exit !== undefined) return setEnd(d.exit ?? 0);
      // `at` says where this output ends, so none of it is shown twice or lost while the saved part loads.
      if (!ready) held.push(d);
      else if (d.at > end) x.write(bytes(d.data));
    });
    // Questions in old output were answered long ago; answering again would type into the shell.
    let replay = false;
    Promise.all([rpc<{ end: number; parts: { cols: number; rows: number; data: string }[] } | null>("term_past", { id }), rpc<Any[]>("terms")]).then(async ([past, all]) => {
      replay = Date.now() - (all.find((t) => t.id === id)?.ts ?? 0) > 3000;
      end = past?.end || 0;
      // Each part is shown at the size it was drawn for. Only then does the terminal take the size it has here.
      for (const s of past?.parts || []) {
        if (dead) return;
        x.resize(s.cols, s.rows);
        await new Promise<void>((k) => x.write(bytes(s.data), k));
      }
      if (dead) return;
      replay = false;
      ready = true;
      for (const d of held) if (d.at > end) x.write(bytes(d.data));
      held.length = 0;
      size();
    }, () => setEnd(0));
    const size = () => {
      if (!ready || !box.current?.offsetWidth) return;
      fit.fit();
      void rpc("term_resize", { id, cols: x.cols, rows: x.rows }).catch(() => {});
    };
    let wait = 0;
    const o = new ResizeObserver(() => (clearTimeout(wait), (wait = window.setTimeout(size, 60))));
    o.observe(box.current!);
    x.onData((data) => replay || typeAll(id, to.current || [], data));
    x.attachCustomKeyEventHandler((e) => {
      if (e.type !== "keydown") return true;
      const c = e.ctrlKey && !e.altKey;
      const k = e.key.toLowerCase();
      if (c && k === "c" && (e.shiftKey || x.hasSelection())) return e.preventDefault(), void copy(x.getSelection()), x.clearSelection(), false;
      if (c && k === "v") return false;
      if (c && e.shiftKey && k === "f") return setFind(""), e.preventDefault(), false;
      // App shortcuts that a shell does not use.
      return !((c && (e.shiftKey || k === "tab" || k === "," || e.code === "Backquote")) || /^F1[12]$/.test(e.key));
    });
    fitted.current = size;
    const unzoom = zoomed(box.current!);
    return () => ((dead = true), off(), unzoom(), o.disconnect(), clearTimeout(wait), shown.get(id) === x && shown.delete(id), x.dispose(), void (t.current = null));
  }, [id]);
  useEffect(() => {
    setTimeout(() => {
      if (!t.current) return;
      t.current.x.options.theme = theme();
      t.current.x.options.fontSize = font || 13;
      // The program has to hear about it too, or it goes on drawing for the old size.
      fitted.current();
    }, 40);
  }, [look, font]);
  useEffect(() => {
    if (active) setTimeout(() => busyKeys() || t.current?.x.focus(), 60);
  }, [active]);
  const with_ = async (): Promise<MenuItem[]> => {
    const { free, sets } = await loose(id);
    const cwd = (info?.cwd || "").replace(/\\/g, "/");
    // It goes in the folder of the workspace that is linked to this project, if there is one.
    const dir = get().tree.find((t) => t.k === "dir" && t.cwd && t.cwd.replace(/\\/g, "/") === cwd)?.p || "";
    const make = (ids: string[]) => rpc<string>("linked_new", { dir, name: "", ids });
    return [
      ...free.map((t) => ({ label: t.label, icon: "term", run: () => void link(() => make([id, t.id]), [id, t.id]) })),
      { label: "A new terminal", icon: "plus", run: () => void link(() => make([id]).then((p) => rpc("linked_add", { p }).then(() => p)), [id]) },
      ...sets.map((s) => ({ label: `Add to “${s.name}”`, icon: "terms", run: () => void link(() => rpc("linked_add", { p: s.p, id }).then(() => s.p), [id]) })),
    ];
  };
  const more = async (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const at = { clientX: e.clientX, clientY: e.clientY, preventDefault() {}, stopPropagation() {} };
    const gone = end !== null || !!info?.gone;
    const own: MenuItem[] = l ? l.menu : [...(gone ? [] : [{ label: "Link with", icon: "link", sub: (await go(with_())) || [] }]), { label: "New terminal in the same folder", icon: "plus", run: () => void newTerm(info?.cwd) }, { label: "End this terminal", icon: "x", danger: true, off: gone, run: () => void rpc("term_close", { id }) }];
    menu(at, [
    { label: "Copy", icon: "copy", keys: "Ctrl+Shift+C", off: !t.current?.x.hasSelection(), run: () => void copy(t.current!.x.getSelection()) },
    { label: "Paste", run: () => void navigator.clipboard.readText().then((s) => t.current?.x.paste(s)) },
    { label: "Ask an agent about this output", icon: "chat", run: () => void ask() },
    { label: "Find", icon: "search", keys: "Ctrl+Shift+F", run: () => setFind("") },
    { label: "Clear", run: () => t.current?.x.clear() },
    "-",
    ...own,
    ]);
  };
  const ask = () => {
    const x = t.current!.x;
    let s = x.getSelection();
    if (!s) {
      const b = x.buffer.active;
      const l: string[] = [];
      for (let i = Math.max(0, b.baseY + b.cursorY - 60); i <= b.baseY + b.cursorY; i++) l.push(b.getLine(i)?.translateToString(true) || "");
      s = l.join("\n").trim();
    }
    return askAbout("Terminal output", { kind: "text", text: `Terminal output in ${info?.cwd || "a terminal"}:\n\n\`\`\`\n${s.slice(-8000)}\n\`\`\`\n` });
  };
  return (
    <div className="term">
      <header className="head">
        <strong dir="auto">{l?.name || info?.title || "Terminal"}</strong>
        <small dir="ltr">{l ? l.away : info?.cwd}</small>
        <span className="gap" />
        {find !== null && (
          <span className="find">
            <input autoFocus value={find} placeholder="Find" aria-label="Find in the terminal" onChange={(e) => (setFind(e.target.value), t.current?.find.findPrevious(e.target.value, { incremental: true }))} onKeyDown={(e) => { if (e.key === "Enter") e.shiftKey ? t.current?.find.findNext(find) : t.current?.find.findPrevious(find); if (e.key === "Escape") (setFind(null), t.current?.x.focus()); }} />
          </span>
        )}
        <B i="search" t="Find" s={15} run={() => setFind(find === null ? "" : null)} />
        <B i="more" t={l ? `More about ${l.name}` : "More"} s={15} run={(e) => void more(e)} />
      </header>
      <div className="term-in" ref={box} onContextMenu={(e) => void more(e)} />
      {(end !== null || info?.gone) && (
        <footer className="term-end">
          <span>{info?.gone ? "This terminal has ended." : `Ended${end ? ` with code ${end}` : ""}.`}</span>
          {l ? <span className="row"><button type="button" onClick={l.drop}>Remove</button><button type="button" onClick={l.again}>Start again</button></span> : <button type="button" onClick={() => void newTerm(info?.cwd)}>New terminal</button>}
        </footer>
      )}
    </div>
  );
}

