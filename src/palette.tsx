// Ctrl+K: find anything by name or content, run any command, or add something to a canvas.
import { useEffect, useMemo, useRef, useState } from "react";
import { ACTIONS, isCanvas, keyFor } from "./actions";
import { activePath, create, dirOf, go, nameOf, open, rpc, set, toast, use, type Any } from "./store";
import { Icon } from "./ui";

type Hit = { key: string; icon: string; name: string; about?: string; keys?: string; run: (e: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean }) => void; rank: number };
/** How well `q` fits `s`: lower is better, null is no match. Letters may be apart but must be in order. */
export const score = (s: string, q: string): number | null => {
  if (!q) return 0;
  const t = s.toLowerCase();
  const at = t.indexOf(q);
  if (at >= 0) return at === 0 ? 0 : /[\s/_-]/.test(t[at - 1]!) ? 1 : 2;
  let i = 0;
  let gaps = 0;
  for (const c of q) {
    const j = t.indexOf(c, i);
    if (j < 0) return null;
    gaps += j - i;
    i = j + 1;
  }
  return gaps > q.length * 4 ? null : 4 + gaps / 10;
};

export default function Palette({ first }: { first: string }) {
  // "\0add" means: choose something to place on the canvas at this point.
  const at = first.startsWith("\0add") ? JSON.parse(first.slice(4)) : null;
  const [q, setQ] = useState(at ? "" : first);
  const [found, setFound] = useState<Any[]>([]);
  const [sel, setSel] = useState(0);
  const [done, setDone] = useState("");
  const wait = useRef(false);
  const tree = use((s) => s.tree);
  const tabs = use((s) => s.tabs);
  const list = useRef<HTMLDivElement>(null);
  const close = () => set({ palette: null });
  const text = q.trim().toLowerCase();
  useEffect(() => {
    if (text.length < 2 || text.startsWith(">")) return setFound([]);
    let on = true;
    const t = setTimeout(() => void rpc<Any[]>("search", { q: text }).then((r) => on && (setFound(r), setDone(text)), () => on && setDone(text)), 140);
    return () => void ((on = false), clearTimeout(t));
  }, [text]);
  const place = (p: string) => dispatchEvent(new CustomEvent("sy-place", { detail: { p, at } }));
  const hits = useMemo(() => {
    const out: Hit[] = [];
    const cmd = text.startsWith(">");
    const w = cmd ? text.slice(1).trim() : text;
    const take = (p: string): Hit["run"] => (e) => {
      if (at) return place(p);
      if (e.shiftKey && isCanvas(activePath())) return void dispatchEvent(new CustomEvent("sy-place", { detail: { p } }));
      open(p, e.altKey ? "window" : e.ctrlKey ? "back" : "front");
    };
    if (!cmd) {
      const recent = new Map(tabs.map((t, i) => [t.p, i]));
      for (const t of tree) {
        if (t.k === "dir") continue;
        const r = score(nameOf(t.p), w) ?? ((x) => (x === null ? null : x + 3))(score(t.p, w));
        if (r !== null) out.push({ key: t.p, icon: t.k, name: nameOf(t.p), about: dirOf(t.p), rank: r + (recent.has(t.p) ? -0.5 : 0) + (w ? 0 : (Date.now() - t.m) / 1e12), run: take(t.p) });
      }
      const named = new Set(out.map((h) => h.key));
      for (const f of found) {
        if (f.trash) out.push({ key: "t" + f.trash, icon: "trash", name: nameOf(f.p), about: "In the trash. Choose it to restore.", rank: 30, run: () => void go(rpc<string>("restore", { id: f.trash })).then((p) => p && (toast("Restored"), open(p))) });
        else if (!named.has(f.p)) out.push({ key: f.p, icon: f.k, name: nameOf(f.p), about: f.x || dirOf(f.p), rank: f.x ? 10 : 2, run: take(f.p) });
      }
    }
    if (!at && (w || cmd))
      for (const a of ACTIONS) {
        if (a.id === "search" || (a.when && !a.when())) continue;
        const r = score(a.name, w);
        if (r !== null) out.push({ key: ">" + a.id, icon: a.icon, name: a.name, keys: keyFor(a), rank: cmd ? r : r + 2.5, run: () => a.run() });
      }
    if (w && !at && !cmd) out.push({ key: "+", icon: "chat", name: `Ask in a new chat: ${q.trim()}`, rank: 40, run: () => void create("chat", "", q.trim().slice(0, 48)).then((p) => p && go(rpc("chat_send", { p, text: q.trim() }))) });
    return out.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name)).slice(0, 60);
  }, [text, tree, found, tabs]); // eslint-disable-line
  useEffect(() => setSel(0), [text]);
  // `void`: newer WebView2 versions return a promise here, which React would call as a clean-up.
  useEffect(() => void list.current?.children[sel]?.scrollIntoView({ block: "nearest" }), [sel]);
  const run = (h: Hit | undefined, e: { ctrlKey: boolean; altKey: boolean; shiftKey: boolean }) => h && (close(), h.run(e));
  // Enter before the search has answered waits for it, so it never starts a chat by accident.
  const early = hits[sel]?.key === "+" && text.length > 1 && done !== text;
  useEffect(() => {
    if (!wait.current || done !== text) return;
    wait.current = false;
    run(hits[0], { ctrlKey: false, altKey: false, shiftKey: false });
  });
  return (
    <div className="veil top" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={at ? "Add to the canvas" : "Search"}>
        <input
          autoFocus
          dir="auto"
          role="combobox"
          aria-expanded="true"
          aria-controls="hits"
          aria-activedescendant={hits[sel] ? `hit-${sel}` : undefined}
          value={q}
          placeholder={at ? "Add something from the workspace" : "Search names and text, or type > for commands"}
          onChange={(e) => ((wait.current = false), setQ(e.target.value))}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "ArrowDown") setSel((sel + 1) % Math.max(1, hits.length));
            else if (e.key === "ArrowUp") setSel((sel - 1 + hits.length) % Math.max(1, hits.length));
            else if (e.key === "Enter") early ? (wait.current = true) : run(hits[sel], e);
            else if (e.key === "Escape") close();
            else return;
            e.preventDefault();
            e.stopPropagation();
          }}
        />
        <div className="hits" id="hits" role="listbox" ref={list}>
          {hits.map((h, i) => (
            <button type="button" role="option" id={`hit-${i}`} key={h.key} aria-selected={i === sel} className={i === sel ? "on" : ""} onMouseMove={() => i !== sel && setSel(i)} onClick={(e) => run(h, e)}>
              <Icon n={h.icon} s={16} />
              <span dir="auto">{h.name}</span>
              {h.about && <small dir="auto">{h.about}</small>}
              {h.keys && <kbd>{h.keys}</kbd>}
            </button>
          ))}
          {!hits.length && <p className="hint">Nothing matches “{q}”</p>}
        </div>
        {!at && <footer><span><kbd>Enter</kbd> open</span><span><kbd>Ctrl</kbd> in the background</span><span><kbd>Alt</kbd> new window</span>{isCanvas(activePath()) && <span><kbd>Shift</kbd> place on canvas</span>}</footer>}
      </div>
    </div>
  );
}

