// Freehand drawing and simple shapes, saved as vectors.
import { useEffect, useMemo, useRef, useState } from "react";
import { useDoc } from "./doc";
import { drag, uid, type Pt } from "./geometry";
import { addRef } from "./chat";
import { create, dirOf, go, menu, nameOf, open, rpc, toast, type Any } from "./store";
import { B, Empty, Icon } from "./ui";

type Shape = { id: string; t: "pen" | "line" | "arrow" | "box" | "oval" | "text"; c: string; w: number; p: Pt[]; s?: string };
const INKS = ["fg", "accent", "good", "info", "bad"];
const TOOLS: [string, string, string][] = [["move", "Move and select", "pick"], ["pen", "Pen", "edit"], ["line", "Line", ""], ["arrow", "Arrow", "right"], ["box", "Box", ""], ["oval", "Oval", ""], ["text", "Text", ""], ["rub", "Eraser", "x"]];
const GLYPH: Any = { line: "M4 14L14 4", box: "M3 4.500h12v9H3z", oval: "M9 14a6 4.500 0 1 0 0-9 6 4.500 0 0 0 0 9z", text: "M4 5V3.500h10V5M9 3.500v11M7 14.500h4" };
/** Keeps the points that matter (Ramer, Douglas and Peucker), so files stay small. */
export const thin = (p: Pt[], e = 0.7): Pt[] => {
  if (p.length < 3) return p;
  const [a, b] = [p[0]!, p.at(-1)!];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  let [at, far] = [0, 0];
  for (let i = 1; i < p.length - 1; i++) {
    const d = Math.abs((b[0] - a[0]) * (a[1] - p[i]![1]) - (a[0] - p[i]![0]) * (b[1] - a[1])) / l;
    if (d > far) [at, far] = [i, d];
  }
  return far <= e ? [a, b] : [...thin(p.slice(0, at + 1), e).slice(0, -1), ...thin(p.slice(at), e)];
};
const r1 = (p: Pt): Pt => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10];
const curve = (p: Pt[]) => (p.length < 2 ? `M${p[0]}h.1` : p.reduce((d, q, i) => (!i ? `M${q}` : i === p.length - 1 ? `${d}L${q}` : `${d}Q${q} ${(q[0] + p[i + 1]![0]) / 2},${(q[1] + p[i + 1]![1]) / 2}`), ""));
const box = (s: Shape) => {
  const xs = s.p.map((p) => p[0]);
  const ys = s.p.map((p) => p[1]);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  if (s.t === "text") return { x, y: y - s.w * 6, width: (s.s || "").length * s.w * 3.4 + 4, height: s.w * 7.5 };
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
};
const Draw = ({ s }: { s: Shape }) => {
  const [a, b] = [s.p[0]!, s.p.at(-1)!];
  const st = { stroke: `var(--${s.c})`, strokeWidth: s.w };
  if (s.t === "pen") return <path d={curve(s.p)} style={st} />;
  if (s.t === "text") return <text x={a[0]} y={a[1]} style={{ fill: `var(--${s.c})`, fontSize: s.w * 6 }}>{s.s}</text>;
  if (s.t === "box" || s.t === "oval") {
    const r = box(s);
    return s.t === "box" ? <rect {...r} rx={4} style={st} /> : <ellipse cx={r.x + r.width / 2} cy={r.y + r.height / 2} rx={r.width / 2} ry={r.height / 2} style={st} />;
  }
  const t = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const k = 6 + s.w * 2.5;
  const tip = (d: number) => `${b[0] - k * Math.cos(t + d)} ${b[1] - k * Math.sin(t + d)}`;
  return <path d={`M${a}L${b}${s.t === "arrow" ? `M${tip(0.45)}L${b}L${tip(-0.45)}` : ""}`} style={st} />;
};

export default function Sketch({ p, small }: { p: string; small?: boolean }) {
  const d = useDoc(p);
  const all = useMemo<Shape[] | null>(() => {
    if (d.text === null) return null;
    try {
      return JSON.parse(d.text || "{}").shapes || [];
    } catch {
      return [];
    }
  }, [d.text]);
  const [tool, setTool] = useState("pen");
  const [ink, setInk] = useState("fg");
  const [w, setW] = useState(3);
  const [now, setNow] = useState<Shape | null>(null);
  const [sel, setSel] = useState("");
  const [off, setOff] = useState<Pt>([0, 0]);
  const [write, setWrite] = useState<{ at: Pt; v: string; id?: string } | null>(null);
  const [v, setV] = useState({ x: 0, y: 0, z: 1 });
  const hist = useRef<{ past: string[]; next: string[] }>({ past: [], next: [] });
  const svg = useRef<SVGSVGElement>(null);
  const ref = useRef(all);
  ref.current = all;
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    if (small && ref.current?.length) return fit();
    const wheel = (e: WheelEvent) => {
      if (small) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const [x, y] = [e.clientX - r.left, e.clientY - r.top];
      setV((v) => {
        if (!e.ctrlKey) return { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY };
        const z = Math.min(5, Math.max(0.2, v.z * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.0075)));
        return { z, x: x - ((x - v.x) / v.z) * z, y: y - ((y - v.y) / v.z) * z };
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [!!all, small]); // eslint-disable-line
  if (d.err) return <Empty t={d.err} />;
  if (!all) return <div className="empty" />;
  const put = (shapes: Shape[]) => {
    hist.current = { past: [...hist.current.past.slice(-59), d.text!], next: [] };
    d.set(JSON.stringify({ v: 1, shapes }));
  };
  const back = (a: "past" | "next", b: "past" | "next") => {
    const t = hist.current[a].pop();
    if (t === undefined) return;
    hist.current[b].push(d.text!);
    d.set(t);
  };
  const area = () => {
    const bs = all.map(box);
    const [x, y] = [Math.min(...bs.map((b) => b.x)) - 20, Math.min(...bs.map((b) => b.y)) - 20];
    return { x, y, w: Math.max(...bs.map((b) => b.x + b.width)) + 20 - x, h: Math.max(...bs.map((b) => b.y + b.height)) + 20 - y };
  };
  function fit() {
    const el = svg.current!;
    if (!ref.current?.length) return setV({ x: 0, y: 0, z: 1 });
    const a = area();
    const z = Math.min(1.5, el.clientWidth / a.w, el.clientHeight / a.h);
    setV({ z, x: (el.clientWidth - a.w * z) / 2 - a.x * z, y: (el.clientHeight - a.h * z) / 2 - a.y * z });
  }
  const pos = (e: { clientX: number; clientY: number }): Pt => {
    const r = svg.current!.getBoundingClientRect();
    return [(e.clientX - r.left - v.x) / v.z, (e.clientY - r.top - v.y) / v.z];
  };
  const near = (q: Pt) => all.findLast((s) => {
    const b = box(s);
    const m = 8 / v.z;
    if (q[0] < b.x - m || q[0] > b.x + b.width + m || q[1] < b.y - m || q[1] > b.y + b.height + m) return false;
    if (s.t === "text" || tool === "move") return true;
    const pts = s.t === "box" ? ([[b.x, b.y], [b.x + b.width, b.y], [b.x + b.width, b.y + b.height], [b.x, b.y + b.height], [b.x, b.y]] as Pt[]) : s.t === "oval" ? (Array.from({ length: 25 }, (_, i) => [b.x + (b.width / 2) * (1 + Math.cos(i * 0.2618)), b.y + (b.height / 2) * (1 + Math.sin(i * 0.2618))]) as Pt[]) : s.p;
    return pts.some((a, i) => {
      const c = pts[i + 1] || a;
      const l = (c[0] - a[0]) ** 2 + (c[1] - a[1]) ** 2 || 1;
      const t = Math.max(0, Math.min(1, ((q[0] - a[0]) * (c[0] - a[0]) + (q[1] - a[1]) * (c[1] - a[1])) / l));
      return Math.hypot(q[0] - a[0] - t * (c[0] - a[0]), q[1] - a[1] - t * (c[1] - a[1])) < m + s.w / 2;
    });
  });
  const down = (e: React.PointerEvent) => {
    if (small) return;
    svg.current!.parentElement!.focus({ preventScroll: true });
    if (e.button === 1 || e.ctrlKey) {
      const s = v;
      return drag(e, (_, dx, dy) => setV({ ...s, x: s.x + dx, y: s.y + dy }), () => {});
    }
    if (e.button) return;
    const q = pos(e);
    if (tool === "text") return e.preventDefault(), setWrite({ at: r1(q), v: "" });
    if (tool === "move") {
      const s = near(q);
      setSel(s?.id || "");
      if (!s) return;
      let o: Pt = [0, 0];
      return drag(e, (_, dx, dy) => setOff((o = [dx / v.z, dy / v.z])), (moved) => {
        setOff([0, 0]);
        if (moved) put(all.map((x) => (x.id === s.id ? { ...x, p: x.p.map((a) => r1([a[0] + o[0], a[1] + o[1]])) } : x)));
      });
    }
    if (tool === "rub") {
      let left = all;
      const rub = (ev: { clientX: number; clientY: number }) => {
        const s = near(pos(ev));
        if (s && left.includes(s)) ((left = left.filter((x) => x !== s)), svg.current!.querySelector(`[data-id="${s.id}"]`)?.setAttribute("opacity", "0"));
      };
      rub(e);
      return drag(e, rub, () => left !== all && put(left));
    }
    const s: Shape = { id: uid(), t: tool as Shape["t"], c: ink, w, p: [r1(q)] };
    setNow(s);
    drag(e, (ev) => {
      const pts: Pt[] = (ev.getCoalescedEvents?.() || [ev]).map((x) => r1(pos(x)));
      let end = pts.at(-1) || s.p[0]!;
      if (ev.shiftKey && tool !== "pen") {
        const [dx, dy] = [end[0] - q[0], end[1] - q[1]];
        const m = Math.max(Math.abs(dx), Math.abs(dy));
        end = tool === "line" || tool === "arrow" ? (Math.abs(dx) > 2 * Math.abs(dy) ? [end[0], q[1]] : Math.abs(dy) > 2 * Math.abs(dx) ? [q[0], end[1]] : [q[0] + m * Math.sign(dx), q[1] + m * Math.sign(dy)]) : [q[0] + m * Math.sign(dx), q[1] + m * Math.sign(dy)];
      }
      s.p = tool === "pen" ? [...s.p, ...pts] : [s.p[0]!, r1(end)];
      setNow({ ...s });
    }, (moved) => {
      setNow(null);
      if (moved || tool === "pen") put([...all, { ...s, p: tool === "pen" ? thin(s.p) : s.p }]);
    });
  };
  const key = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input")) return;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && k === "z") e.shiftKey ? back("next", "past") : back("past", "next");
    else if (e.ctrlKey && k === "y") back("next", "past");
    else if ((k === "delete" || k === "backspace") && sel) (put(all.filter((s) => s.id !== sel)), setSel(""));
    else if (!e.ctrlKey && !e.altKey && "vplabotx".includes(k) && k.length === 1) setTool({ v: "move", p: "pen", l: "line", a: "arrow", b: "box", o: "oval", t: "text", x: "rub" }[k]!);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const asSvg = () => {
    const a = all.length ? area() : { x: 0, y: 0, w: 100, h: 100 };
    const css = getComputedStyle(document.documentElement);
    const g = svg.current!.querySelector("g")!.innerHTML.replace(/var\(--(\w+)\)/g, (_, c) => css.getPropertyValue(`--${c}`).trim());
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(a.w)}" height="${Math.round(a.h)}" viewBox="${a.x} ${a.y} ${a.w} ${a.h}"><rect x="${a.x}" y="${a.y}" width="100%" height="100%" fill="${css.getPropertyValue("--panel").trim()}"/><g fill="none" stroke-linecap="round" stroke-linejoin="round" font-family="Segoe UI, sans-serif">${g}</g></svg>`;
  };
  const asPng = async () => {
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(asSvg())}`;
    await img.decode();
    const c = document.createElement("canvas");
    const z = Math.min(2, 4000 / Math.max(img.width, img.height));
    c.width = img.width * z;
    c.height = img.height * z;
    c.getContext("2d")!.drawImage(img, 0, 0, c.width, c.height);
    return go(rpc("put", { dir: "Attachments", name: `${nameOf(p)}.png`, b64: c.toDataURL("image/png").split(",")[1] }));
  };
  const finish = () => {
    if (write?.v.trim()) put([...all, { id: uid(), t: "text", c: ink, w: Math.max(3, w), p: [write.at], s: write.v.trim() }]);
    setWrite(null);
  };
  return (
    <div className={`sketch ${small ? "small" : tool}`} tabIndex={0} onKeyDown={key}>
      <svg ref={svg} onPointerDown={down} role="img" aria-label={`Sketch ${nameOf(p)}`}>
        <g transform={`translate(${v.x} ${v.y}) scale(${v.z})`} fill="none" strokeLinecap="round" strokeLinejoin="round">
          {all.map((s) => <g key={s.id} data-id={s.id} className={s.id === sel ? "sel" : ""} transform={s.id === sel && (off[0] || off[1]) ? `translate(${off})` : undefined}><Draw s={s} /></g>)}
          {now && <Draw s={now} />}
        </g>
      </svg>
      {write && <input autoFocus dir="auto" className="sketch-text" aria-label="Text" style={{ left: write.at[0] * v.z + v.x, top: (write.at[1] - Math.max(3, w) * 5) * v.z + v.y, fontSize: Math.max(3, w) * 6 * v.z, color: `var(--${ink})` }} value={write.v} onChange={(e) => setWrite({ ...write, v: e.target.value })} onBlur={finish} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") finish(); if (e.key === "Escape") setWrite(null); }} />}
      {!small && (
        <div className="canvas-ui tools-bar" role="toolbar" aria-label="Drawing tools">
          {TOOLS.map(([t, l, i]) => <B key={t} t={l} i={i || undefined} on={tool === t} label={i ? undefined : <svg className="icon" width="18" height="18" viewBox="0 0 18 18"><path d={GLYPH[t]} /></svg>} run={() => (setTool(t), setSel(""))} />)}
          <hr />
          {INKS.map((c, i) => <button key={c} type="button" className={`ink ${ink === c ? "on" : ""}`} aria-label={["Ink", "Accent", "Green", "Blue", "Red"][i]} aria-pressed={ink === c} style={{ background: `var(--${c})` }} onClick={() => setInk(c)} />)}
          <input type="range" min={1} max={12} value={w} aria-label="Thickness" title="Thickness" onChange={(e) => setW(+e.target.value)} />
          <hr />
          <B i="undo" t="Undo" keys="Ctrl+Z" off={!hist.current.past.length} run={() => back("past", "next")} />
          <B i="redo" t="Redo" keys="Ctrl+Y" off={!hist.current.next.length} run={() => back("next", "past")} />
          <B i="max" t="Show everything" run={fit} />
          <B i="more" t="More" run={(e) => menu(e, [
            { label: "Give it to a new chat", icon: "chat", run: () => void asPng().then(async (f) => { if (!f) return; const c = await create("chat", dirOf(p), `About ${nameOf(p)}`); if (c) setTimeout(() => addRef(c, { kind: "file!", path: f.abs }), 500); }) },
            { label: "Save as a picture in the workspace", icon: "image", run: () => void asPng().then((f) => f && toast("Saved in Attachments", false, ["Show", () => open(f.p)])) },
            { label: "Save as SVG…", icon: "save", run: () => void go(rpc("save_as", { name: `${nameOf(p)}.svg`, text: asSvg() })) },
            "-",
            { label: "Clear the sketch", icon: "trash", danger: true, off: !all.length, run: () => put([]) },
          ])} />
        </div>
      )}
      {!all.length && !now && small && <div className="empty"><Icon n="sketch" /></div>}
    </div>
  );
}
