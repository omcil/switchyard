// The infinite canvas. Files use the open JSON Canvas format.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDoc } from "./doc";
import { arrange, bounds, center, drag, hit, port, sides, track, uid, type Box, type Pt, type Side } from "./geometry";
import { ItemView } from "./items";
import { Md } from "./md";
import { ask, b64, create, dirOf, feature, get, go, kindOf, loadTree, menu, nameOf, open, remove, renameItem, rpc, set as setState, toast, use, useOpt, type Any, type MenuItem } from "./store";
import { B, Icon, iconFor, Lamp } from "./ui";

export type Node = Box & { id: string; type: "file" | "text" | "link" | "group"; file?: string; text?: string; url?: string; label?: string; color?: string };
type Edge = { id: string; fromNode: string; toNode: string; fromSide?: Side; toSide?: Side; label?: string; color?: string };
type Doc = { nodes: Node[]; edges: Edge[]; background?: string; [k: string]: Any };
const SIZE: Record<string, [number, number]> = { chat: [460, 560], note: [420, 440], card: [420, 360], web: [760, 520], image: [360, 280], sketch: [520, 400], canvas: [280, 120], flow: [620, 420], focus: [280, 120], terms: [640, 400], file: [280, 120], dir: [280, 120], text: [280, 160], group: [600, 400] };
const COLORS: [string, string][] = [["", "None"], ["1", "Red"], ["2", "Orange"], ["3", "Yellow"], ["4", "Green"], ["5", "Cyan"], ["6", "Purple"]];

/** Joins two versions of a canvas: whatever either side added, moved or removed since `base` is kept. */
export function mergeCanvas(base: string, mine: string, theirs: string): string {
  const read = (s: string): Doc => {
    try {
      return JSON.parse(s);
    } catch {
      return { nodes: [], edges: [] };
    }
  };
  const [b, m, t] = [read(base), read(mine), read(theirs)];
  const pick = <T extends { id: string }>(b: T[] = [], m: T[] = [], t: T[] = []) => {
    const at = (l: T[]) => new Map(l.map((x) => [x.id, x]));
    const [B, M, T] = [at(b), at(m), at(t)];
    const same = (x?: T, y?: T) => JSON.stringify(x) === JSON.stringify(y);
    const out = m.filter((x) => T.has(x.id) || !B.has(x.id) || !same(x, B.get(x.id))).map((x) => (same(x, B.get(x.id)) ? T.get(x.id) || x : x));
    return [...out, ...t.filter((x) => !M.has(x.id) && !B.has(x.id))];
  };
  return JSON.stringify({ ...t, ...m, nodes: pick(b.nodes, m.nodes, t.nodes), edges: pick(b.edges, m.edges, t.edges) }, null, 1);
}

const titleOf = (n: Node) => (n.type === "file" ? nameOf(n.file!) : n.type === "link" ? n.url!.replace(/^https?:\/\//, "") : n.type === "group" ? n.label || "Group" : (n.text || "").split("\n")[0]!.replace(/^#+\s*/, "").slice(0, 60) || "Text");
const pathOf = (n: Node) => (n.type === "link" ? `:web:${n.url}` : n.file!);
const Body = memo(({ p, active }: { p: string; active: boolean }) => <ItemView p={p} small active={active} />);

type NodeProps = { n: Node; sel: boolean; active: boolean; far: boolean; edit: boolean; hit: boolean; down: (e: React.PointerEvent, n: Node, how: string) => void; text: (id: string, t: string) => void; ctx: (e: React.MouseEvent, n: Node) => void; full: (id: string) => void; stopEdit: () => void };
const NodeView = memo(({ n, sel, active, far, edit, hit, down, text, ctx, full, stopEdit }: NodeProps) => {
  const row = use((s) => (n.file ? s.rows[n.file] : undefined));
  const missing = use((s) => n.type === "file" && s.loaded && !s.tree.some((t) => t.p === n.file));
  const title = titleOf(n);
  const move = (e: React.PointerEvent) => down(e, n, "move");
  let body = null;
  if (far && n.type !== "text") body = <div className="far" dir="auto">{title}{row?.peek && <small>{row.peek}</small>}</div>;
  else if (missing) body = <div className="empty"><p>“{n.file}” is gone. It may be in the trash.</p></div>;
  else if (n.type !== "text") body = <Body p={pathOf(n)} active={active} />;
  else if (!edit) body = <Md text={n.text || "*Double-click to write*"} />;
  else body = <textarea autoFocus dir="auto" defaultValue={n.text} aria-label="Text" onBlur={(e) => (text(n.id, e.target.value), stopEdit())} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Escape") e.currentTarget.blur(); }} />;
  return (
    <div
      className={`node ${n.type} ${n.file ? kindOf(n.file) : ""} ${sel ? "sel" : ""} ${active ? "active" : ""} ${hit ? "hit" : ""} ${n.color ? `c${n.color}` : ""}`}
      style={{ transform: `translate(${n.x}px,${n.y}px)`, width: n.width, height: n.height }}
      onContextMenu={(e) => { if (!(active && (e.target as HTMLElement).closest(".node-body"))) ctx(e, n); }}
    >
      {n.type !== "text" && (
        <div className="node-head" onPointerDown={move} onDoubleClick={() => (n.type === "group" ? text(n.id, "\0label") : full(n.id))}>
          {row ? <Lamp s={row.status} state={row.state} /> : <Icon n={n.type === "link" ? "web" : n.type === "group" ? "canvas" : iconFor(n.file!)} s={14} />}
          <span dir="auto">{title}</span>
          {n.type !== "group" && <B i="max" s={13} t="Fill the canvas" run={() => full(n.id)} />}
        </div>
      )}
      {n.type !== "group" && (
        <div className="node-body">
          {body}
          {!active && !edit && <div className="shield" onPointerDown={move} onDoubleClick={() => n.type === "text" && text(n.id, "\0edit")} />}
        </div>
      )}
      {sel && ["n", "e", "s", "w", "ne", "nw", "se", "sw"].map((h) => <i key={h} className={`rs ${h}`} onPointerDown={(e) => down(e, n, `size-${h}`)} />)}
      {n.type !== "group" && !far && (["top", "right", "bottom", "left"] as Side[]).map((s) => <i key={s} className={`port ${s}`} title="Drag to link" onPointerDown={(e) => down(e, n, `link-${s}`)} />)}
    </div>
  );
});

type View = { x: number; y: number; z: number };
const views: Record<string, View> = {};
const viewOf = (p: string): View => {
  if (!views[p]) {
    try {
      views[p] = JSON.parse(localStorage.getItem("view:" + p) || "null") || { x: 40, y: 40, z: 1 };
    } catch {
      views[p] = { x: 40, y: 40, z: 1 };
    }
  }
  return views[p]!;
};
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "off";

export default function Canvas({ p }: { p: string }) {
  const d = useDoc(p, mergeCanvas);
  const doc = useMemo<Doc | null>(() => {
    if (d.text === null) return null;
    try {
      const v = JSON.parse(d.text || "{}");
      return { ...v, nodes: v.nodes || [], edges: v.edges || [] };
    } catch {
      return null;
    }
  }, [d.text]);
  const [live, setLive] = useState<Map<string, Partial<Node>> | null>(null); // Positions while dragging.
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [active, setActive] = useState("");
  const [edit, setEdit] = useState("");
  const [edge, setEdge] = useState("");
  const [full, setFull] = useState("");
  const [find, setFind] = useState<{ q: string; i: number } | null>(null);
  const [mar, setMar] = useState<Box | null>(null);
  const [wire, setWire] = useState<{ from: Node; side: Side; to: Pt } | null>(null);
  const [guides, setGuides] = useState<["x" | "y", number][]>([]);
  const [area, setArea] = useState<Box>({ x: -1e9, y: -1e9, width: 2e9, height: 2e9 });
  const [far, setFar] = useState(false);
  const opt = useOpt("canvas") || {};
  const box = useRef<HTMLDivElement>(null);
  const world = useRef<HTMLDivElement>(null);
  const bg = useRef<HTMLDivElement>(null);
  const here = useRef<SVGRectElement>(null);
  const pct = useRef<HTMLButtonElement>(null);
  const view = useRef(viewOf(p));
  const hist = useRef<{ past: string[]; next: string[] }>({ past: [], next: [] });
  const space = useRef(false);
  const kept = useRef<string[]>([]);
  const nodes = useMemo(() => (doc?.nodes || []).map((n) => (live?.has(n.id) ? { ...n, ...live.get(n.id) } : n)), [doc, live]);
  const ref = useRef({ nodes, doc, sel, active, area });
  ref.current = { nodes, doc, sel, active, area };

  // ---- changes and history
  const put = useCallback((next: Doc) => {
    const was = JSON.stringify(ref.current.doc, null, 1);
    const now = JSON.stringify(next, null, 1);
    if (was === now) return;
    hist.current = { past: [...hist.current.past.slice(-39), was], next: [] };
    ref.current.doc = next;
    d.set(now);
  }, [d.set]);
  const change = useCallback((f: (d: Doc) => Partial<Doc>) => void (ref.current.doc && put({ ...ref.current.doc, ...f(ref.current.doc) })), [put]);
  const patch = useCallback((m: Map<string, Partial<Node>>) => change((d) => ({ nodes: d.nodes.map((n) => (m.has(n.id) ? { ...n, ...m.get(n.id) } : n)) })), [change]);
  const step = (dir: "past" | "next") => {
    const h = hist.current;
    const t = h[dir].at(-1);
    if (!t) return;
    const now = JSON.stringify(ref.current.doc, null, 1);
    hist.current = dir === "past" ? { past: h.past.slice(0, -1), next: [...h.next, now] } : { past: [...h.past, now], next: h.next.slice(0, -1) };
    d.set(t);
  };

  // ---- the view. Panning moves one layer and only draws again when new items come near.
  const apply = useCallback(() => {
    const v = view.current;
    const el = box.current;
    if (!el || !world.current) return;
    world.current.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.z})`;
    if (bg.current) {
      const g = 24 * v.z * (v.z < 0.5 ? 4 : 1);
      bg.current.style.backgroundSize = `${g}px ${g}px`;
      bg.current.style.backgroundPosition = `${v.x}px ${v.y}px`;
    }
    if (pct.current) pct.current.textContent = `${Math.round(v.z * 100)}%`;
    const [w, h] = [el.clientWidth, el.clientHeight];
    for (const [k, x] of [["x", -v.x / v.z], ["y", -v.y / v.z], ["width", w / v.z], ["height", h / v.z]] as const) here.current?.setAttribute(k, String(x));
    const pad = 500;
    const a = { x: (-v.x - pad) / v.z, y: (-v.y - pad) / v.z, width: (w + pad * 2) / v.z, height: (h + pad * 2) / v.z };
    setArea((o) => (Math.max(Math.abs(o.x - a.x), Math.abs(o.y - a.y), Math.abs(o.width - a.width), Math.abs(o.height - a.height)) * v.z > 250 ? a : o));
    setFar(v.z < 0.38);
  }, []);
  const frame = useRef(0);
  const look = useCallback((x: number, y: number, z: number, smooth = false) => {
    view.current = views[p] = { x, y, z };
    if (world.current) world.current.style.transition = smooth && !still() ? "transform .22s ease-out" : "";
    if (!frame.current) frame.current = requestAnimationFrame(() => ((frame.current = 0), apply()));
  }, [apply, p]);
  const ready = !!doc;
  useLayoutEffect(apply, [apply, ready]);
  useEffect(() => {
    const keep = () => localStorage.setItem("view:" + p, JSON.stringify(view.current));
    const o = new ResizeObserver(apply);
    if (box.current) o.observe(box.current);
    addEventListener("beforeunload", keep);
    return () => (removeEventListener("beforeunload", keep), o.disconnect(), keep());
  }, [p, apply, ready]);
  const zoomAt = useCallback((z: number, cx?: number, cy?: number, smooth = false) => {
    const el = box.current!;
    const v = view.current;
    const x = cx ?? el.clientWidth / 2;
    const y = cy ?? el.clientHeight / 2;
    z = Math.min(2.5, Math.max(0.15, z));
    look(x - ((x - v.x) / v.z) * z, y - ((y - v.y) / v.z) * z, z, smooth);
  }, [look]);
  const fit = useCallback((ns: Box[] = ref.current.nodes) => {
    const el = box.current!;
    if (!ns.length) return look(40, 40, 1, true);
    const b = bounds(ns);
    const z = Math.max(0.15, Math.min(1, (el.clientWidth - 80) / b.width, (el.clientHeight - 130) / b.height));
    look((el.clientWidth - b.width * z) / 2 - b.x * z, (el.clientHeight - 50 - b.height * z) / 2 - b.y * z, z, true);
  }, [look]);
  const pos = (e: { clientX: number; clientY: number }): Pt => {
    const r = box.current!.getBoundingClientRect();
    const v = view.current;
    return [(e.clientX - r.left - v.x) / v.z, (e.clientY - r.top - v.y) / v.z];
  };
  const mid = (): Pt => {
    const r = box.current!.getBoundingClientRect();
    return pos({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2.4 });
  };
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const v = view.current;
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        return zoomAt(v.z * Math.exp(-Math.max(-40, Math.min(40, e.deltaY)) * 0.0075), e.clientX - r.left, e.clientY - r.top);
      }
      if ((e.target as HTMLElement).closest(".node.active .node-body,.canvas-ui,.canvas-full")) return;
      e.preventDefault();
      const k = e.deltaMode === 1 ? 30 : 1;
      const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
      look(v.x - dx * k, v.y - dy * k, v.z);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [look, zoomAt, ready]);

  // ---- pointer work
  const pan = (e: React.PointerEvent) => {
    e.preventDefault();
    const s = { ...view.current };
    drag(e, (_, dx, dy) => look(s.x + dx, s.y + dy, s.z), () => {});
  };
  const snapTo = (b: Box, skip: Set<string>): Pt => {
    const t = 7 / view.current.z;
    const near = { x: t, y: t };
    const off = { x: 0, y: 0 };
    const line: Partial<Record<"x" | "y", number>> = {};
    if (opt.guides !== false)
      for (const n of ref.current.nodes) {
        if (skip.has(n.id) || !hit(n, ref.current.area)) continue;
        for (const [k, w] of [["x", "width"], ["y", "height"]] as const)
          for (const a of [b[k], b[k] + b[w] / 2, b[k] + b[w]])
            for (const c of [n[k], n[k] + n[w] / 2, n[k] + n[w]]) if (Math.abs(c - a) < near[k]) ((near[k] = Math.abs(c - a)), (off[k] = c - a), (line[k] = c));
      }
    if (opt.snap !== false) for (const k of ["x", "y"] as const) if (line[k] === undefined) off[k] = Math.round(b[k] / 12) * 12 - b[k];
    setGuides((["x", "y"] as const).filter((k) => line[k] !== undefined).map((k) => [k, line[k]!]));
    return [off.x, off.y];
  };
  const resize = (e: React.PointerEvent, n: Node, h: string) => {
    let last: Box = n;
    drag(e, (ev, dx, dy) => {
      dx /= view.current.z;
      dy /= view.current.z;
      const b = { x: n.x, y: n.y, width: n.width, height: n.height };
      if (h.includes("e")) b.width = n.width + dx;
      if (h.includes("s")) b.height = n.height + dy;
      if (h.includes("w")) b.width = n.width - dx;
      if (h.includes("n")) b.height = n.height - dy;
      if (opt.snap !== false && !ev.altKey) for (const k of ["width", "height"] as const) if (b[k] !== n[k]) b[k] = Math.round(b[k] / 12) * 12;
      b.width = Math.max(140, b.width);
      b.height = Math.max(60, b.height);
      if (h.includes("w")) b.x = n.x + n.width - b.width;
      if (h.includes("n")) b.y = n.y + n.height - b.height;
      last = b;
      setLive(new Map([[n.id, b]]));
    }, (moved) => (setLive(null), moved && patch(new Map([[n.id, last]]))));
  };
  const down = useCallback((e: React.PointerEvent, n: Node, how: string) => {
    if (e.button === 1 || space.current) return pan(e);
    if (e.button !== 0) return;
    e.stopPropagation();
    box.current?.focus({ preventScroll: true });
    setEdge("");
    if (how.startsWith("size-")) return resize(e, n, how.slice(5));
    if (how.startsWith("link-")) {
      const side = how.slice(5) as Side;
      return drag(e, (ev) => setWire({ from: n, side, to: pos(ev) }), (moved, ev) => {
        setWire(null);
        if (!moved) return;
        const [x, y] = pos(ev);
        const to = ref.current.nodes.findLast((t) => t.id !== n.id && t.type !== "group" && hit(t, { x, y, width: 1, height: 1 }));
        if (to) change((d) => ({ edges: [...d.edges.filter((x) => !(x.fromNode === n.id && x.toNode === to.id)), { id: uid(), fromNode: n.id, toNode: to.id }] }));
      });
    }
    const S = ref.current.sel;
    let ids = S.has(n.id) ? new Set(S) : e.shiftKey ? new Set([...S, n.id]) : new Set([n.id]);
    if (!S.has(n.id)) setSel(new Set(ids));
    if (ref.current.active !== n.id) setActive("");
    // A group carries everything whose middle is inside it.
    for (const g of ref.current.nodes) {
      if (g.type !== "group" || !ids.has(g.id)) continue;
      for (const c of ref.current.nodes) {
        const [x, y] = center(c);
        if (c.id !== g.id && hit(g, { x, y, width: 1, height: 1 })) ids.add(c.id);
      }
    }
    let start = ref.current.nodes.filter((x) => ids.has(x.id));
    let copied = false;
    let last = new Map<string, Partial<Node>>();
    drag(e, (ev, dx, dy) => {
      if (ev.altKey && !copied && !last.size) {
        copied = true;
        start = start.map((x) => ({ ...x, id: uid() }));
        change((d) => ({ nodes: [...d.nodes, ...start] }));
        ids = new Set(start.map((x) => x.id));
        setSel(new Set(ids));
      }
      dx /= view.current.z;
      dy /= view.current.z;
      const b = bounds(start);
      const [sx, sy] = ev.ctrlKey ? (setGuides([]), [0, 0]) : snapTo({ ...b, x: b.x + dx, y: b.y + dy }, ids);
      last = new Map(start.map((x) => [x.id, { x: x.x + dx + sx, y: x.y + dy + sy }]));
      setLive(last);
    }, (moved) => {
      setLive(null);
      setGuides([]);
      if (moved) return patch(last);
      if (e.shiftKey && S.has(n.id)) setSel(new Set([...S].filter((x) => x !== n.id)));
      else if (!e.shiftKey) {
        setSel(new Set([n.id]));
        if (n.type !== "group") setActive(n.id);
      }
    });
  }, [change, patch, opt.snap, opt.guides]); // eslint-disable-line

  const empty = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest(".node,.canvas-ui,.canvas-full,.edge")) return;
    box.current?.focus({ preventScroll: true });
    if (e.button === 1 || space.current) return pan(e);
    if (e.button !== 0) return;
    const [x, y] = pos(e);
    const was = e.shiftKey ? ref.current.sel : new Set<string>();
    setActive("");
    setEdge("");
    drag(e, (ev) => {
      const [a, b] = pos(ev);
      const r = { x: Math.min(a, x), y: Math.min(b, y), width: Math.abs(a - x), height: Math.abs(b - y) };
      const all = (n: Node) => n.x > r.x && n.y > r.y && n.x + n.width < r.x + r.width && n.y + n.height < r.y + r.height;
      setMar(r);
      setSel(new Set([...was, ...ref.current.nodes.filter((n) => (n.type === "group" ? all(n) : hit(n, r))).map((n) => n.id)]));
    }, (moved) => (setMar(null), !moved && !e.shiftKey && setSel(new Set())));
  };

  // ---- adding and removing
  const add = useCallback((n: Partial<Node> & { type: Node["type"] }, at?: Pt) => {
    const [w, h] = SIZE[n.file ? kindOf(n.file) : n.type === "link" ? "web" : n.type] || SIZE.file!;
    let [x, y] = at || mid();
    if (!at) ((x -= w / 2), (y -= h / 2));
    x = Math.round(x / 12) * 12;
    y = Math.round(y / 12) * 12;
    // Step aside until the new item does not sit exactly on another one.
    while (ref.current.nodes.some((o) => Math.abs(o.x - x) < 12 && Math.abs(o.y - y) < 12)) ((x += 36), (y += 36));
    const node = { id: uid(), x, y, width: w, height: h, ...n } as Node;
    change((d) => ({ nodes: n.type === "group" ? [node, ...d.nodes] : [...d.nodes, node] }));
    setSel(new Set([node.id]));
    if (n.type === "text") setEdit(node.id);
    else if (n.type !== "group") setActive(node.id);
  }, [change]); // eslint-disable-line
  const make = async (k: string, at?: Pt) => {
    const dir = dirOf(p);
    if (k === "text") return add({ type: "text", text: "" }, at);
    if (k === "file") return setState({ palette: "\0add" + JSON.stringify(at || mid()) });
    if (k === "web") {
      const u = (await ask({ title: "Web page", value: "http://localhost:3000", input: true, ok: "Add" }))?.trim();
      if (u) add({ type: "link", url: webUrl(u) }, at);
      return;
    }
    if (k === "card") {
      const { CARDS } = await import("./cards");
      const v = await ask({ title: "New card", options: CARDS.map((c) => [c.id, c.name]), value: CARDS[0]!.id, ok: "Add" });
      const c = CARDS.find((c) => c.id === v);
      const f = c && (await create("card", dir, c.name, c.html, false));
      if (f) add({ type: "file", file: f, width: c.w, height: c.h }, at);
      return;
    }
    if (k === "term") {
      // A set with one terminal, so that it is a file like the rest and starts again after a restart.
      const f = await go(rpc<string>("linked_new", { dir, name: "Terminal", ids: [], n: 1 }));
      if (f) (await loadTree(), add({ type: "file", file: f }, at));
      return;
    }
    const f = await create(k, dir, "", "", false);
    if (f) add({ type: "file", file: f }, at);
  };
  useEffect(() => {
    const f = (e: Event) => {
      const x = (e as CustomEvent).detail;
      if (x.p !== p) add({ type: "file", file: x.p }, x.at);
    };
    addEventListener("sy-place", f);
    return () => removeEventListener("sy-place", f);
  }, [add, p]);
  const bring = async (fs: Iterable<File>, at: Pt) => {
    let i = 0;
    for (const f of fs) {
      const r = await go(rpc("put", { dir: "Attachments", name: f.name || "Pasted.png", b64: await b64(f) }));
      if (r) add({ type: "file", file: r.p }, [at[0] + i * 36, at[1] + i++ * 36]);
    }
  };
  const drop = async (e: React.DragEvent) => {
    e.preventDefault();
    const at = pos(e);
    const path = e.dataTransfer.getData("sy/path");
    const url = e.dataTransfer.getData("text/uri-list");
    if (path === p) return toast("A canvas can't contain itself");
    if (path) add({ type: "file", file: path }, at);
    else if (e.dataTransfer.files.length) await bring(e.dataTransfer.files, at);
    else if (/^https?:/.test(url)) add({ type: "link", url: url.split("\n")[0]!.trim() }, at);
  };
  const picked = () => ref.current.nodes.filter((n) => ref.current.sel.has(n.id));
  const take = () => {
    const ids = ref.current.sel;
    if (!ids.size) return;
    change((d) => ({ nodes: d.nodes.filter((n) => !ids.has(n.id)), edges: d.edges.filter((e) => !ids.has(e.fromNode) && !ids.has(e.toNode)) }));
    const files = ref.current.nodes.filter((n) => ids.has(n.id) && n.file).length;
    const mark = hist.current;
    toast(`Taken off the canvas.${files ? ` ${files === 1 ? "The item itself is" : "The items themselves are"} still in the sidebar.` : ""}`, false, ["Undo", () => hist.current === mark && step("past")]);
    setSel(new Set());
    setActive("");
  };
  const twice = () => {
    const made = picked().map((n) => ({ ...n, id: uid(), x: n.x + 36, y: n.y + 36 }));
    change((d) => ({ nodes: [...d.nodes, ...made] }));
    setSel(new Set(made.map((n) => n.id)));
  };
  const group = () => {
    const ns = picked();
    const b = ns.length ? bounds(ns) : { x: mid()[0] - 300, y: mid()[1] - 200, width: 552, height: 320 };
    add({ type: "group", label: "Group", width: b.width + 48, height: b.height + 80 }, [b.x - 24, b.y - 56]);
  };
  const tidy = () => {
    const ns = (picked().length > 1 ? picked() : ref.current.nodes).filter((n) => n.type !== "group");
    patch(new Map([...arrange(ns, ref.current.doc!.edges.map((e) => [e.fromNode, e.toNode]))].map(([id, [x, y]]) => [id, { x, y }])));
    setTimeout(() => fit(), 60);
  };
  const align = (k: string) => {
    const ns = picked();
    const b = bounds(ns);
    const f: Record<string, (n: Node) => Partial<Node>> = { left: () => ({ x: b.x }), center: (n) => ({ x: b.x + (b.width - n.width) / 2 }), right: (n) => ({ x: b.x + b.width - n.width }), top: () => ({ y: b.y }), middle: (n) => ({ y: b.y + (b.height - n.height) / 2 }), bottom: (n) => ({ y: b.y + b.height - n.height }), width: () => ({ width: ns[0]!.width }), height: () => ({ height: ns[0]!.height }) };
    patch(new Map(ns.map((n) => [n.id, f[k]!(n)])));
  };
  const order = (front: boolean) => change((d) => {
    const a = d.nodes.filter((n) => ref.current.sel.has(n.id));
    const b = d.nodes.filter((n) => !ref.current.sel.has(n.id));
    return { nodes: front ? [...b, ...a] : [...a, ...b] };
  });
  const focusOn = (mode = "tiles") => {
    const ps = picked().filter((n) => n.type === "file" || n.type === "link").map(pathOf);
    ps.length ? open(`:focus:${mode}|${ps.join("|")}`) : toast("Select some items first");
  };
  const rename = async (n: Node) => {
    const v = await ask({ title: "Name of the group", value: n.label || "", input: true, ok: "Rename" });
    if (v !== null) patch(new Map([[n.id, { label: v }]]));
  };
  const toNote = async (n: Node) => {
    const f = await create("note", dirOf(p), titleOf(n), n.text, false);
    if (f) change((d) => ({ nodes: d.nodes.map((x) => (x.id === n.id ? { ...x, type: "file", file: f, text: undefined, width: Math.max(320, x.width), height: Math.max(240, x.height) } : x)) }));
  };
  const ctx = useCallback((e: React.MouseEvent, n: Node) => {
    if (!ref.current.sel.has(n.id)) (setSel(new Set([n.id])), (ref.current.sel = new Set([n.id])));
    const many = ref.current.sel.size > 1;
    const one = !many;
    const items: MenuItem[] = [];
    if (one && n.type !== "group" && n.type !== "text") items.push({ label: "Open in a tab", icon: "open", run: () => open(pathOf(n)) }, { label: "Open in a new window", icon: "win", run: () => open(pathOf(n), "window") }, { label: "Fill the canvas", icon: "max", run: () => setFull(n.id) });
    if (one && n.type === "text") items.push({ label: "Edit", icon: "edit", run: () => setEdit(n.id) }, { label: "Turn into a note", icon: "note", run: () => void toNote(n) });
    if (one && n.type === "group") items.push({ label: "Rename", icon: "edit", run: () => void rename(n) });
    items.push({ label: "Focus", icon: "focus", sub: [["tiles", "Tiles"], ["stage", "Stage"], ["strip", "Strip"], ["wall", "Wall"]].map(([k, l]) => ({ label: l!, run: () => focusOn(k) })) }, "-", { label: "Duplicate on canvas", icon: "copy", keys: "Ctrl+D", run: twice }, { label: "Group", icon: "canvas", keys: "Ctrl+G", run: group });
    if (many) items.push({ label: "Align", icon: "grid", sub: [["left", "Left"], ["center", "Centre"], ["right", "Right"], ["top", "Top"], ["middle", "Middle"], ["bottom", "Bottom"], ["width", "Same width"], ["height", "Same height"]].map(([k, l]) => ({ label: l!, run: () => align(k!) })) }, { label: "Tidy up", icon: "grid", run: tidy });
    items.push({ label: "Colour", icon: "sun", sub: COLORS.map(([c, l]) => ({ label: l, on: (n.color || "") === c, run: () => patch(new Map(picked().map((x) => [x.id, { color: c || undefined }]))) })) }, { label: "Bring to front", run: () => order(true) }, { label: "Send to back", run: () => order(false) }, "-", { label: "Take off the canvas", icon: "x", keys: "Del", run: take });
    if (one && n.type === "file") items.push({ label: "Rename item", icon: "edit", run: () => void renameItem(n.file!) }, { label: "Move item to trash", icon: "trash", danger: true, run: () => void remove(n.file!) });
    menu(e, items);
  }, [change, patch]); // eslint-disable-line
  const textOf = useCallback((id: string, t: string) => {
    const n = ref.current.nodes.find((x) => x.id === id);
    if (!n) return;
    if (t === "\0edit") setEdit(id);
    else if (t === "\0label") void rename(n);
    else if (t !== n.text) patch(new Map([[id, { text: t }]]));
  }, [patch]); // eslint-disable-line
  const stopEdit = useCallback(() => setEdit(""), []);

  const background = doc?.background || "dots";
  const blank = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest(".node,.canvas-ui,.canvas-full")) return;
    const at = pos(e);
    const item = (label: string, icon: string, k: string): MenuItem => ({ label, icon, run: () => void make(k, at) });
    menu(e, [
      item("New chat", "chat", "chat"),
      item("New group chat", "people", "group"),
      item("New note", "note", "note"),
      item("Text", "edit", "text"),
      item("Card", "card", "card"),
      ...(feature("web") ? [item("Web page", "web", "web")] : []),
      ...(feature("sketch") ? [item("Sketch", "sketch", "sketch")] : []),
      ...(feature("term") ? [item("Terminal", "term", "term")] : []),
      item("Something from the workspace", "plus", "file"),
      "-",
      { label: "Tidy up", icon: "grid", run: tidy },
      { label: "Show everything", icon: "max", keys: "Shift+1", run: () => fit() },
      { label: "Background", icon: "image", sub: [["dots", "Dots"], ["lines", "Lines"], ["plain", "Plain"]].map(([k, l]) => ({ label: l!, on: background === k, run: () => change(() => ({ background: k })) })) },
    ]);
  };
  const found = useMemo(() => (find?.q ? nodes.filter((n) => `${titleOf(n)} ${n.text || ""} ${n.file || ""}`.toLowerCase().includes(find.q.toLowerCase())) : []), [find?.q, nodes]);
  const key = (e: React.KeyboardEvent) => {
    const t = e.target as HTMLElement;
    const c = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const did = () => (e.preventDefault(), e.stopPropagation());
    if (c && k === "f" && !t.closest(".node.active,.canvas-full")) return did(), setFind({ q: "", i: -1 });
    if (k === "escape" && full) return did(), setFull("");
    if (t.closest("input,textarea,select,.xterm,.canvas-full")) {
      // Programs in a terminal use Escape themselves.
      if (k === "escape" && active && !t.closest(".xterm")) (did(), setActive(""), box.current?.focus());
      return;
    }
    const n = e.shiftKey ? 60 : 12;
    const move = (dx: number, dy: number) => (ref.current.sel.size ? patch(new Map(picked().map((x) => [x.id, { x: x.x + dx, y: x.y + dy }]))) : look(view.current.x - dx * 5, view.current.y - dy * 5, view.current.z));
    if (c) {
      if (k === "a") setSel(new Set(nodes.map((n) => n.id)));
      else if (k === "d") twice();
      else if (k === "g") group();
      else if (k === "z") step(e.shiftKey ? "next" : "past");
      else if (k === "y") step("next");
      else if (k === "0") zoomAt(1, undefined, undefined, true);
      else if (k === "=" || k === "+") zoomAt(view.current.z * 1.25, undefined, undefined, true);
      else if (k === "-") zoomAt(view.current.z / 1.25, undefined, undefined, true);
      else return;
    } else if (e.shiftKey && e.code === "Digit1") fit();
    else if (e.shiftKey && e.code === "Digit2" && picked().length) fit(picked());
    else if (k === "delete" || k === "backspace") edge ? (change((d) => ({ edges: d.edges.filter((x) => x.id !== edge) })), setEdge("")) : take();
    else if (k === "arrowleft") move(-n, 0);
    else if (k === "arrowright") move(n, 0);
    else if (k === "arrowup") move(0, -n);
    else if (k === "arrowdown") move(0, n);
    else if (k === "enter" && picked()[0]) picked()[0]!.type === "text" ? setEdit(picked()[0]!.id) : setActive(picked()[0]!.id);
    else if (k === "escape") (setSel(new Set()), setActive(""), setEdge(""));
    else if (k === " ") space.current = true;
    else return;
    did();
  };
  useEffect(() => {
    const up = (e: KeyboardEvent) => void (e.key === " " && (space.current = false));
    addEventListener("keyup", up);
    return () => removeEventListener("keyup", up);
  }, []);

  if (d.err) return <div className="empty"><p>{d.err}</p></div>;
  if (!doc) return <div className="empty">{d.text !== null && <p>This canvas file is damaged. Open it in a text editor to repair it.</p>}</div>;

  // Only what is near the screen is drawn. Pages and cards stay loaded for a while after scrolling away.
  const near = new Set(nodes.filter((n) => hit(n, area)).map((n) => n.id));
  if (!far) for (const n of nodes) if (near.has(n.id) && (n.type === "link" || (n.file && kindOf(n.file) === "card"))) kept.current = [n.id, ...kept.current.filter((x) => x !== n.id)].slice(0, 10);
  const shown = nodes.filter((n) => near.has(n.id) || kept.current.includes(n.id) || n.id === active);
  const at = new Map(nodes.map((n) => [n.id, n]));
  const F = full ? at.get(full) : undefined;
  const draw = (n: Node) => <NodeView key={n.id} n={n} sel={sel.has(n.id)} active={active === n.id} far={far} edit={edit === n.id} hit={!!find && found[find.i]?.id === n.id} down={down} text={textOf} ctx={ctx} full={setFull} stopEdit={stopEdit} />;
  return (
    <div
      className={`canvas bg-${background}`}
      ref={box}
      tabIndex={0}
      role="application"
      aria-label={`Canvas ${nameOf(p)}`}
      onPointerDown={empty}
      onContextMenu={blank}
      onKeyDown={key}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => void drop(e)}
      onDoubleClick={(e) => !(e.target as HTMLElement).closest(".node,.canvas-ui,.canvas-full,.edge") && void make("chat", pos(e))}
      onPaste={(e) => {
        if ((e.target as HTMLElement).closest("input,textarea")) return;
        const t = e.clipboardData.getData("text/plain").trim();
        if (e.clipboardData.files.length) void bring(e.clipboardData.files, mid());
        else if (/^https?:\/\/\S+$/.test(t)) add({ type: "link", url: t });
        else if (t) add({ type: "text", text: t });
      }}
    >
      <div className="canvas-bg" ref={bg} />
      <div className="world" ref={world}>
        {shown.filter((n) => n.type === "group").map(draw)}
        <svg className="edges">
          <defs>
            <marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto">
              <path d="M1 1l8 4-8 4" />
            </marker>
          </defs>
          {doc.edges.map((e) => {
            const a = at.get(e.fromNode);
            const b = at.get(e.toNode);
            if (!a || !b) return null;
            const [s, t] = sides(a, b);
            const [s1, s2] = [e.fromSide || s, e.toSide || t];
            const [p1, p2] = [port(a, s1), port(b, s2)];
            const path = track(p1, s1, p2, s2);
            const only = (f: (e: Edge) => Edge) => change((d) => ({ edges: d.edges.map((x) => (x.id === e.id ? f(x) : x)) }));
            const label = async () => {
              const v = await ask({ title: "Label", value: e.label || "", input: true, ok: "Save" });
              if (v !== null) only((x) => ({ ...x, label: v || undefined }));
            };
            return (
              <g key={e.id} className={`edge ${edge === e.id ? "sel" : ""}`} onPointerDown={(ev) => (ev.stopPropagation(), setEdge(e.id), setSel(new Set()), box.current?.focus({ preventScroll: true }))} onDoubleClick={() => void label()} onContextMenu={(ev) => menu(ev, [{ label: e.label ? "Change label" : "Add label", icon: "edit", run: () => void label() }, { label: "Turn around", icon: "retry", run: () => only((x) => ({ ...x, fromNode: x.toNode, toNode: x.fromNode, fromSide: undefined, toSide: undefined })) }, { label: "Remove", icon: "x", danger: true, run: () => change((d) => ({ edges: d.edges.filter((x) => x.id !== e.id) })) }])}>
                <path className="grab" d={path} />
                <path d={path} markerEnd="url(#arrow)" />
                {e.label && <text x={(p1[0] + p2[0]) / 2} y={(p1[1] + p2[1]) / 2 - 6}>{e.label}</text>}
              </g>
            );
          })}
          {wire && <path className="wire" d={`M${port(wire.from, wire.side).join(" ")}L${wire.to.join(" ")}`} />}
        </svg>
        {shown.filter((n) => n.type !== "group" && n.id !== full).map(draw)}
        {guides.map(([k, v]) => <i key={k} className={`guide ${k}`} style={k === "x" ? { left: v } : { top: v }} />)}
        {mar && <i className="marquee" style={{ left: mar.x, top: mar.y, width: mar.width, height: mar.height }} />}
      </div>
      {F && (
        <div className="canvas-full">
          <header>
            <Icon n={F.type === "text" ? "edit" : iconFor(pathOf(F))} s={15} />
            <span dir="auto">{titleOf(F)}</span>
            {F.type !== "text" && <B i="open" t="Open in a tab" run={() => open(pathOf(F))} />}
            <B i="x" t="Back to the canvas" keys="Esc" run={() => setFull("")} />
          </header>
          <div>{F.type === "text" ? <Md text={F.text || ""} /> : <ItemView p={pathOf(F)} active />}</div>
        </div>
      )}
      {!doc.nodes.length && <p className="canvas-hint">Double-click anywhere to start a chat, or drag things here from the sidebar.</p>}
      {find && (
        <div className="canvas-ui find">
          <input
            autoFocus
            dir="auto"
            value={find.q}
            placeholder="Find on this canvas"
            aria-label="Find on this canvas"
            onChange={(e) => setFind({ q: e.target.value, i: -1 })}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape") (setFind(null), box.current?.focus());
              if (e.key === "Enter" && found.length) {
                const i = (find.i + (e.shiftKey ? found.length - 1 : 1) + found.length) % found.length;
                setFind({ ...find, i });
                fit([found[i]!]);
              }
            }}
          />
          <small>{find.q ? (found.length ? `${Math.max(1, find.i + 1)} of ${found.length}` : "None") : ""}</small>
          <B i="x" t="Close" s={14} run={() => setFind(null)} />
        </div>
      )}
      {!F && (
        <div className="canvas-ui tools-bar" role="toolbar" aria-label="Canvas tools">
          <B i="chat" t="New chat" run={() => void make("chat")} />
          <B i="note" t="New note" run={() => void make("note")} />
          <B i="edit" t="Text" run={() => void make("text")} />
          <B i="card" t="Card" run={() => void make("card")} />
          {feature("web") && <B i="web" t="Web page" run={() => void make("web")} />}
          {feature("sketch") && <B i="sketch" t="Sketch" run={() => void make("sketch")} />}
          {feature("term") && <B i="term" t="Terminal" run={() => void make("term")} />}
          <B i="plus" t="Add from the workspace" run={() => void make("file")} />
          <hr />
          <B i="undo" t="Undo" keys="Ctrl+Z" off={!hist.current.past.length} run={() => step("past")} />
          <B i="redo" t="Redo" keys="Ctrl+Y" off={!hist.current.next.length} run={() => step("next")} />
          <B i="grid" t="Tidy up" run={tidy} />
          <B i="focus" t="Focus on the selection" off={!sel.size} run={() => focusOn()} />
          <hr />
          <button type="button" ref={pct} className="b zoom" title="Zoom to 100%  Ctrl+0" onClick={() => zoomAt(1, undefined, undefined, true)}>{Math.round(view.current.z * 100)}%</button>
          <B i="max" t="Show everything" keys="Shift+1" run={() => fit()} />
        </div>
      )}
      {opt.minimap !== false && !F && nodes.length > 2 && <MiniMap nodes={nodes} sel={sel} here={here} look={(x, y) => { const el = box.current!; const z = view.current.z; look(el.clientWidth / 2 - x * z, el.clientHeight / 2 - y * z, z); }} />}
    </div>
  );
}
export const webUrl = (u: string) => (/^[a-z]+:\/\//i.test(u) ? u : `http${/^(localhost|127\.|192\.168\.|10\.|\[)/.test(u) ? "" : "s"}://${u}`);

const MiniMap = ({ nodes, sel, here, look }: { nodes: Node[]; sel: Set<string>; here: React.RefObject<SVGRectElement | null>; look: (x: number, y: number) => void }) => {
  const rows = use((s) => s.rows);
  const b = bounds(nodes);
  const pad = Math.max(b.width, b.height) * 0.06 + 50;
  const at = (e: React.PointerEvent<SVGSVGElement>) => {
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
    look(pt.x, pt.y);
  };
  return (
    <svg className="canvas-ui minimap" viewBox={`${b.x - pad} ${b.y - pad} ${b.width + pad * 2} ${b.height + pad * 2}`} role="img" aria-label="Map of the canvas" onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), at(e))} onPointerMove={(e) => e.buttons > 0 && at(e)}>
      {nodes.map((n) => <rect key={n.id} x={n.x} y={n.y} width={n.width} height={n.height} rx={12} className={`${n.type} ${sel.has(n.id) ? "sel" : ""} ${(n.file && rows[n.file]?.status) || ""}`} />)}
      <rect className="here" ref={here} />
    </svg>
  );
};
export const placeItem = (p: string, at?: Pt) => {
  const c = get().tabs.find((t) => t.id === get().active)?.p;
  if (c && kindOf(c) === "canvas") dispatchEvent(new CustomEvent("sy-place", { detail: { p, at } }));
  else open(p);
};
