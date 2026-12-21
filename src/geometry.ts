// Shapes and lines shared by the canvas and the workflow editor.
export type Side = "top" | "right" | "bottom" | "left";
export type Box = { x: number; y: number; width: number; height: number };
export type Pt = [number, number];

export const uid = () => Math.random().toString(36).slice(2, 12);
export const center = (n: Box): Pt => [n.x + n.width / 2, n.y + n.height / 2];
export const bounds = (ns: Box[]): Box => {
  const x = Math.min(...ns.map((n) => n.x));
  const y = Math.min(...ns.map((n) => n.y));
  return { x, y, width: Math.max(...ns.map((n) => n.x + n.width)) - x, height: Math.max(...ns.map((n) => n.y + n.height)) - y };
};
export const hit = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
export const port = (n: Box, s: Side): Pt => (s === "top" ? [n.x + n.width / 2, n.y] : s === "bottom" ? [n.x + n.width / 2, n.y + n.height] : s === "left" ? [n.x, n.y + n.height / 2] : [n.x + n.width, n.y + n.height / 2]);
export const sides = (a: Box, b: Box): [Side, Side] => {
  const [ax, ay] = center(a);
  const [bx, by] = center(b);
  const gx = Math.abs(bx - ax) - (a.width + b.width) / 2;
  const gy = Math.abs(by - ay) - (a.height + b.height) / 2;
  if (gx > gy) return bx > ax ? ["right", "left"] : ["left", "right"];
  return by > ay ? ["bottom", "top"] : ["top", "bottom"];
};

/** A line with rounded corners, like track on a plan. */
export const track = ([x1, y1]: Pt, s1: Side, [x2, y2]: Pt, s2: Side) => {
  const out = (x: number, y: number, s: Side, d: number): Pt => [x + (s === "right" ? d : s === "left" ? -d : 0), y + (s === "bottom" ? d : s === "top" ? -d : 0)];
  const a = out(x1, y1, s1, 22);
  const b = out(x2, y2, s2, 22);
  const h1 = s1 === "left" || s1 === "right";
  const h2 = s2 === "left" || s2 === "right";
  const mx = (a[0] + b[0]) / 2;
  const my = (a[1] + b[1]) / 2;
  const mid: Pt[] = h1 && h2 ? [[mx, a[1]], [mx, b[1]]] : !h1 && !h2 ? [[a[0], my], [b[0], my]] : h1 ? [[b[0], a[1]]] : [[a[0], b[1]]];
  const all: Pt[] = [[x1, y1], a, ...mid, b, [x2, y2]];
  const pts = all.filter((p, i) => !i || Math.abs(p[0] - all[i - 1]![0]) + Math.abs(p[1] - all[i - 1]![1]) > 0.5);
  let d = `M${x1} ${y1}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i - 1]!;
    const c = pts[i]!;
    const n = pts[i + 1]!;
    const l1 = Math.hypot(c[0] - p[0], c[1] - p[1]) || 1;
    const l2 = Math.hypot(n[0] - c[0], n[1] - c[1]) || 1;
    const r = Math.min(14, l1 / 2, l2 / 2);
    d += `L${c[0] - ((c[0] - p[0]) / l1) * r} ${c[1] - ((c[1] - p[1]) / l1) * r}Q${c[0]} ${c[1]} ${c[0] + ((n[0] - c[0]) / l2) * r} ${c[1] + ((n[1] - c[1]) / l2) * r}`;
  }
  return `${d}L${x2} ${y2}`;
};

/** Places items in columns by their links, or in even rows when nothing is linked. */
export function arrange(ns: (Box & { id: string })[], links: [string, string][], gap = 40): Map<string, Pt> {
  const out = new Map<string, Pt>();
  if (!ns.length) return out;
  const b = bounds(ns);
  const ids = new Set(ns.map((n) => n.id));
  const es = links.filter(([f, t]) => ids.has(f) && ids.has(t) && f !== t);
  const order = [...ns].sort((a, c) => a.y - c.y || a.x - c.x);
  if (es.length) {
    const depth = new Map(ns.map((n) => [n.id, 0]));
    for (let i = 0; i < ns.length; i++) {
      let moved = false;
      for (const [f, t] of es) {
        const want = depth.get(f)! + 1;
        // Loops stop growing at the number of items.
        if (depth.get(t)! < want && want < ns.length) (depth.set(t, want), (moved = true));
      }
      if (!moved) break;
    }
    let x = b.x;
    for (const d of [...new Set(depth.values())].sort((a, c) => a - c)) {
      const col = order.filter((n) => depth.get(n.id) === d);
      let y = b.y;
      for (const n of col) (out.set(n.id, [x, y]), (y += n.height + gap));
      x += Math.max(...col.map((n) => n.width)) + gap * 2.5;
    }
    return out;
  }
  const max = Math.max(1200, Math.sqrt(ns.reduce((s, n) => s + (n.width + gap) * (n.height + gap), 0)) * 1.5);
  let [x, y, row] = [b.x, b.y, 0];
  for (const n of order) {
    if (x > b.x && x + n.width > b.x + max) [x, y, row] = [b.x, y + row + gap, 0];
    out.set(n.id, [x, y]);
    x += n.width + gap;
    row = Math.max(row, n.height);
  }
  return out;
}

/** Follows the pointer until it is released. `up` learns whether it really moved. */
export const drag = (e: { clientX: number; clientY: number }, move: (e: PointerEvent, dx: number, dy: number) => void, up: (moved: boolean, e: PointerEvent) => void) => {
  const { clientX: x, clientY: y } = e;
  let moved = false;
  // Keeps pages inside cards from swallowing the pointer.
  document.body.classList.add("dragging");
  const m = (ev: PointerEvent) => {
    if (!moved && Math.hypot(ev.clientX - x, ev.clientY - y) < 4) return;
    moved = true;
    move(ev, ev.clientX - x, ev.clientY - y);
  };
  const u = (ev: PointerEvent) => {
    document.body.classList.remove("dragging");
    removeEventListener("pointermove", m);
    removeEventListener("pointerup", u);
    removeEventListener("pointercancel", u);
    up(moved, ev);
  };
  addEventListener("pointermove", m);
  addEventListener("pointerup", u);
  addEventListener("pointercancel", u);
};
