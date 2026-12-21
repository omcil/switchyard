// Several items at once. The same live chats are shown, never copies of them.
import { useMemo, useState, type ReactNode } from "react";
import { useDoc } from "./doc";
import { drag } from "./geometry";
import { ItemView } from "./items";
import { create, dirOf, get, kindOf, nameOf, open, set, toast, use } from "./store";
import { B, Empty, Icon, iconFor, Lamp } from "./ui";

type Mode = "tiles" | "stage" | "strip" | "wall";
/** Tiles side by side. With `keep`, the lines between them can be dragged. */
export const Columns = ({ n, cols, many, keep, children }: { n: number; cols?: number[]; many?: boolean; keep?: (cols: number[]) => void; children: ReactNode }) => {
  const [live, setLive] = useState<number[] | null>(null);
  const fr = live || (cols?.length === n ? cols : Array<number>(n).fill(1));
  const sum = fr.reduce((a, b) => a + b, 0);
  const size = (e: React.PointerEvent, i: number) => {
    const w = (e.currentTarget.parentElement as HTMLElement).clientWidth;
    let last = fr;
    drag(e, (_, dx) => {
      const d = (dx / w) * sum;
      const min = sum * 0.1;
      const x = Math.max(min - fr[i]!, Math.min(fr[i + 1]! - min, d));
      setLive((last = fr.map((f, j) => (j === i ? f + x : j === i + 1 ? f - x : f))));
    }, (moved) => (setLive(null), moved && keep!(last.map((x) => Math.round(x * 1000) / 1000))));
  };
  return (
    <div className={many ? "tiles many" : "tiles"} style={{ gridTemplateColumns: fr.map((f) => `minmax(0,${f}fr)`).join(" ") }}>
      {children}
      {keep && fr.slice(0, -1).map((_, i) => <i key={i} className="col-grip" style={{ left: `${(fr.slice(0, i + 1).reduce((a, b) => a + b, 0) / sum) * 100}%` }} onPointerDown={(e) => size(e, i)} />)}
    </div>
  );
};

type View = { v: 1; mode: Mode; items: string[]; cols?: number[]; at?: number; w?: number };
const MODES: [Mode, string, string][] = [["tiles", "Tiles", "Everything side by side"], ["stage", "Stage", "One large, the rest small"], ["strip", "Strip", "Wide columns you scroll through"], ["wall", "Wall", "Many at once, compact"]];

export default function Focus({ p }: { p: string }) {
  return p.startsWith(":") ? <Loose p={p} /> : <Saved p={p} />;
}
const Saved = ({ p }: { p: string }) => {
  const d = useDoc(p);
  const v = useMemo<View | null>(() => {
    try {
      return d.text === null ? null : { v: 1, mode: "tiles", items: [], ...JSON.parse(d.text || "{}") };
    } catch {
      return { v: 1, mode: "tiles", items: [] };
    }
  }, [d.text]);
  if (d.err) return <Empty t={d.err} />;
  return v && <Show v={v} set={(x) => d.set(JSON.stringify({ ...v, ...x }, null, 1))} />;
};
/** A view made on the spot. It can be saved as an item. */
const Loose = ({ p }: { p: string }) => {
  const [v, put] = useState<View>(() => {
    const [mode, ...items] = p.slice(7).split("|");
    return { v: 1, mode: (mode as Mode) || "tiles", items };
  });
  const save = async () => {
    const f = await create("focus", "", v.items.length ? v.items.slice(0, 2).map(nameOf).join(" and ") : "", JSON.stringify(v, null, 1), false);
    if (!f) return;
    const t = get().tabs.find((t) => t.p === p);
    set({ tabs: get().tabs.map((x) => (x === t ? { ...x, p: f } : x)) });
    toast("Saved. It is in the sidebar now.");
  };
  return <Show v={v} set={(x) => put({ ...v, ...x })} save={() => void save()} />;
};
const Show = ({ v, set: put, save }: { v: View; set: (v: Partial<View>) => void; save?: () => void }) => {
  const [over, setOver] = useState("");
  const items = v.items;
  const at = Math.min(v.at || 0, Math.max(0, items.length - 1));
  const n = items.length;
  const cols = v.mode === "wall" ? Math.ceil(Math.sqrt(n * 1.4)) : n <= 3 ? n : Math.ceil(Math.sqrt(n));
  const add = (p: string, before = "") => {
    if (!p || p.startsWith(":focus") || kindOf(p) === "focus") return;
    const rest = items.filter((x) => x !== p);
    const i = before ? rest.indexOf(before) : -1;
    rest.splice(i < 0 ? rest.length : i, 0, p);
    put({ items: rest });
  };
  const drop = (e: React.DragEvent, before = "") => {
    e.preventDefault();
    e.stopPropagation();
    setOver("");
    add(e.dataTransfer.getData("sy/path"), before);
  };
  const tile = (p: string, i: number, small: boolean) => (
    <Tile key={p} p={p} small={small} over={over === p} active={v.mode === "stage" ? i === at : undefined} big={v.mode === "stage" ? undefined : () => put({ mode: "stage", at: i })} close={() => put({ items: items.filter((x) => x !== p) })} enter={() => setOver(p)} drop={(e) => drop(e, p)} />
  );
  return (
    <div className="focus" onDragOver={(e) => e.preventDefault()} onDrop={(e) => drop(e)}>
      <header className="head">
        <div className="seg" role="group" aria-label="Layout">
          {MODES.map(([m, l, t]) => <button key={m} type="button" title={t} aria-pressed={v.mode === m} onClick={() => put({ mode: m })}>{l}</button>)}
        </div>
        <span className="gap" />
        <AddItem have={items} add={add} />
        {save && <button type="button" onClick={save}>Save this view</button>}
      </header>
      {!n && <Empty t="Drag chats, notes, pages or canvases here from the sidebar." />}
      {n > 0 && v.mode === "stage" && (
        <div className="stage-view">
          <div className="stage-main">{tile(items[at]!, at, false)}</div>
          {n > 1 && <div className="stage-rest" role="tablist" aria-label="Other items">{items.map((p, i) => i !== at && <Thumb key={p} p={p} run={() => put({ at: i })} />)}</div>}
        </div>
      )}
      {n > 0 && v.mode === "strip" && <div className="strip">{items.map((p, i) => <div key={p} style={{ width: v.w || 480 }}>{tile(p, i, false)}</div>)}</div>}
      {n > 0 && (v.mode === "tiles" || v.mode === "wall") && (
        <Columns n={cols} cols={v.cols} many={v.mode === "wall"} keep={v.mode === "tiles" ? (cols) => put({ cols }) : undefined}>
          {items.map((p, i) => tile(p, i, v.mode === "wall" || n > 4))}
        </Columns>
      )}
    </div>
  );
};
const Tile = ({ p, small, over, active, big, close, enter, drop }: { p: string; small: boolean; over: boolean; active?: boolean; big?: () => void; close: () => void; enter: () => void; drop: (e: React.DragEvent) => void }) => {
  const k = p.startsWith(":") ? p.split(":")[1]! : kindOf(p);
  return (
    <section className={`tile ${k} ${over ? "over" : ""}`} aria-label={nameOf(p)} onDragOver={(e) => (e.preventDefault(), e.stopPropagation(), enter())} onDrop={drop}>
      <header draggable onDragStart={(e) => e.dataTransfer.setData("sy/path", p)} onDoubleClick={big}>
        {k !== "chat" && <><Icon n={iconFor(p)} s={14} /><span dir="auto">{nameOf(p)}</span></>}
        {big && <B i="max" s={13} t="Make it the large one" run={big} />}
        <B i="open" s={13} t="Open in a tab" run={() => open(p)} />
        <B i="x" s={13} t="Take out of this view" run={close} />
      </header>
      <div><ItemView p={p} small={small} active={active} /></div>
    </section>
  );
};
const Thumb = ({ p, run }: { p: string; run: () => void }) => {
  const row = use((s) => s.rows[p]);
  return (
    <button type="button" role="tab" className="thumb" onClick={run}>
      <strong>{row ? <Lamp s={row.status} state={row.state} /> : <Icon n={iconFor(p)} s={14} />}<span dir="auto">{nameOf(p)}</span></strong>
      {row?.peek && <small dir="auto">{row.peek}</small>}
    </button>
  );
};
const AddItem = ({ have, add }: { have: string[]; add: (p: string) => void }) => {
  const tree = use((s) => s.tree);
  const left = tree.filter((t) => t.k !== "dir" && t.k !== "focus" && !have.includes(t.p));
  return (
    <select aria-label="Add an item" value="" onChange={(e) => add(e.target.value)}>
      <option value="">Add an item</option>
      {left.slice(0, 500).map((t) => <option key={t.p} value={t.p}>{nameOf(t.p)}{dirOf(t.p) ? `, in ${dirOf(t.p)}` : ""}</option>)}
    </select>
  );
};

