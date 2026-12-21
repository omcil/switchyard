// Icons and the small parts every screen uses.
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { get, kindOf, set, use, type Any, type Kind, type MenuItem } from "./store";

// Drawn for this app on an 18-unit grid.
const P: Record<string, string> = {
  plus: "M9 3.5v11M3.5 9h11", terms: "M2.5 3.5h10v8h-10zM15.5 6.500v8h-10M4.500 6l1.700 1.500L4.500 9M8 9h2", x: "M4.5 4.5l9 9M13.5 4.5l-9 9", search: "M8 13A5 5 0 1 0 8 3a5 5 0 0 0 0 10zM11.8 11.8L15 15", chat: "M3 4.5h12v8H8l-3.5 3v-3H3z", note: "M4.5 2.5h6l3 3v10h-9zM10.5 2.5v3h3M6.5 9h5M6.5 12h5", canvas: "M2.5 3.5h5v5h-5zM10.5 3.5h5v3h-5zM10.5 9.5h5v5h-5zM2.5 11.5h5v3h-5z", card: "M2.5 4h13v10h-13zM2.5 7h13M5 10h3", focus: "M2.5 3.5h6v11h-6zM10.5 3.5h5v5h-5zM10.5 10.5h5v4h-5z", flow: "M3 4.5h4v3H3zM11 4.5h4v3h-4zM7 6h4M13 7.5v3.5M11 11h4v3h-4zM11 12.5H5V7.5", sketch: "M3 15l1-4 8-8 3 3-8 8zM10.5 4.5l3 3", web: "M9 15.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM2.5 9h13M9 2.5c4 4 4 9 0 13M9 2.5c-4 4-4 9 0 13", image: "M2.5 3.5h13v11h-13zM2.5 12l4-4 4 4 2-2 3 3M11 7h.5", file: "M4.5 2.5h6l3 3v10h-9zM10.5 2.5v3h3", dir: "M2.5 4.5h4l1.5 2h7.5v8h-13z", open: "M2.5 4.5h4l1.5 2h6v2H5l-2.5 6zM2.5 14.5h11l2.5-6", gear: "M9 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM9 2v2M9 14v2M2 9h2M14 9h2M4 4l1.5 1.5M12.500 12.500L14 14M14 4l-1.5 1.5M5.500 12.500L4 14", inbox: "M2.5 10l2-6h9l2 6v4.500h-13zM2.500 10h4l1 2h3l1-2h4", people: "M6.5 8.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zM2 14.5c0-5 9-5 9 0M11.5 3.800a2.5 2.5 0 0 1 0 4.500M13 10.800c2 .5 3 1.800 3 3.700", agents: "M4 3v12M4 5h5a3 3 0 0 1 3 3v1M4 13h8M14 11.500v3M11 4.500h4", stats: "M3 15V9M7 15V4M11 15v-4M15 15V7M2 15.500h14", trash: "M3.500 5h11M7 5V3h4v2M5 5l.7 10h6.600L13 5M7.500 8v4.500M10.500 8v4.500", term: "M2.500 3.500h13v11h-13zM5 7l2.500 2L5 11M9 11.500h3.500", send: "M3 9h11M9.500 4.500L14 9l-4.500 4.500", stop: "M5 5h8v8H5z", clip: "M12.500 8l-4.500 4.500a2.100 2.100 0 0 1-3-3L10 4.500a3 3 0 0 1 4.200 4.200L9 14", mic: "M9 11a2 2 0 0 0 2-2V5a2 2 0 0 0-4 0v4a2 2 0 0 0 2 2zM4.500 9a4.500 4.500 0 0 0 9 0M9 13.500v2", more: "M4 9h.01M9 9h.01M14 9h.01", down: "M5 7l4 4 4-4", right: "M7 5l4 4-4 4", left: "M11 5L7 9l4 4", check: "M3.500 9.500l3.500 3.500 7.500-8", copy: "M6.500 6.500h8v8h-8zM11.500 6.500v-3h-8v8h3", edit: "M3 15l1-4 8-8 3 3-8 8z", undo: "M6 4L3 7l3 3M3 7h7.500a4 4 0 0 1 0 8H7", redo: "M12 4l3 3-3 3M15 7H7.500a4 4 0 0 0 0 8H11", retry: "M14.500 9A5.500 5.500 0 1 1 12.500 4.800M12.500 2.500v3h-3", side: "M2.500 3.500h13v11h-13zM7 3.500v11", dock: "M2.500 3.500h13v11h-13zM11 3.500v11", max: "M3 7V3h4M11 3h4v4M15 11v4h-4M7 15H3v-4", win: "M5.500 5.500h10v9h-10zM2.500 11.500v-9h9", link: "M7.500 10.500l3-3M8 5.500l1.500-1.500a3 3 0 0 1 4.500 4.500L12.500 10M10 12.500L8.500 14A3 3 0 0 1 4 9.500L5.500 8", play: "M5.500 3.500l9 5.500-9 5.500z", clock: "M9 15.500a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13zM9 5v4l2.500 2", branch: "M5 3v12M5 10c0-3 8-1 8-5M13 3v2M4 3h2M4 15h2", shield: "M9 2.500l5.500 2v4c0 3.500-2.500 6-5.500 7-3-1-5.500-3.500-5.500-7v-4z", phone: "M5.500 2.500h7v13h-7zM8 13.500h2", plug: "M6 2.500v4M12 2.500v4M4 6.500h10v2a5 5 0 0 1-10 0zM9 13.500v2.500", pick: "M3 3l4.500 11 1.500-4.500L13.500 8zM10 10l4.500 4.500", shot: "M2.500 5.500h3l1-2h5l1 2h3v9h-13zM9 12.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5z", star: "M9 2.500l2 4.300 4.600.6-3.400 3.200.9 4.600L9 12.900l-4.100 2.300.9-4.600L2.400 7.400l4.600-.6z", bolt: "M10 2.500L4.500 10H9l-1 5.500L13.500 8H9z", eye: "M2 9c3-5 11-5 14 0-3 5-11 5-14 0zM9 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z", zoom: "M8 13A5 5 0 1 0 8 3a5 5 0 0 0 0 10zM11.800 11.800L15 15M6 8h4M8 6v4", grid: "M3 3h4.500v4.500H3zM10.500 3H15v4.500h-4.500zM3 10.500h4.500V15H3zM10.500 10.500H15V15h-4.500z", sun: "M9 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM9 1.500v2M9 14.500v2M1.500 9h2M14.500 9h2M3.700 3.700l1.400 1.400M12.900 12.900l1.400 1.400M14.300 3.700l-1.400 1.400M5.100 12.900l-1.400 1.400", book: "M3 3.500h5l1 1 1-1h5v11h-5l-1 1-1-1H3zM9 4.500v11", save: "M3 3h9l3 3v9H3zM6 3v4h5V3M6 15v-4h6v4", ext: "M10.500 3H15v4.500M15 3L8.500 9.500M12.500 10v5H3V5.500h5",
};
export const Icon = memo(({ n, s = 18 }: { n: string; s?: number }) => (
  <svg className="icon" width={s} height={s} viewBox="0 0 18 18" aria-hidden="true">
    <path d={P[n] || P.file} />
  </svg>
));
export const KIND_ICON: Record<Kind, string> = { dir: "dir", chat: "chat", note: "note", canvas: "canvas", card: "card", focus: "focus", flow: "flow", sketch: "sketch", terms: "terms", web: "web", image: "image", file: "file" };
export const iconFor = (p: string) => {
  if (!p.startsWith(":")) return KIND_ICON[kindOf(p)];
  const k = p.split(":")[1]!;
  return { settings: "gear", project: "dir", schedules: "clock", plugins: "plug", plugin: "plug" }[k] || k;
};

/** A button that always has a name, for mouse, keyboard and screen readers. */
export const B = ({ i, t, label, on, cls = "", run, off, s, keys }: { i?: string; t: string; label?: ReactNode; on?: boolean; cls?: string; run: (e: React.MouseEvent) => void; off?: boolean; s?: number; keys?: string }) => (
  <button type="button" className={`b ${label ? "" : "sq"} ${on ? "on" : ""} ${cls}`} title={keys ? `${t}  ${keys}` : t} aria-label={t} aria-pressed={on} disabled={off} onClick={run}>
    {i && <Icon n={i} s={s} />}
    {label}
  </button>
);
/** A signal lamp: what an agent is doing right now. */
export const Lamp = ({ s, state }: { s?: string; state?: string }) => {
  const k = s && s !== "idle" ? s : state === "error" ? "error" : state === "done" ? "done" : "idle";
  return <i className={`lamp ${k}`} role="img" aria-label={{ queued: "Waiting in line", running: "Working", waiting: "Needs you", error: "Had a problem", done: "Finished", idle: "Idle" }[k] || k} />;
};
export const Empty = ({ t, children }: { t: string; children?: ReactNode }) => (
  <div className="empty">
    <p>{t}</p>
    {children}
  </div>
);
export const Switch = ({ on, set, label, hint, off }: { on: boolean; set: (v: boolean) => void; label: string; hint?: ReactNode; off?: boolean }) => (
  <label className="field row">
    <span>
      {label}
      {hint && <small>{hint}</small>}
    </span>
    <input type="checkbox" role="switch" className="switch" checked={on} disabled={off} onChange={(e) => set(e.target.checked)} />
  </label>
);
export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => (
  <label className="field">
    <span>
      {label}
      {hint && <small>{hint}</small>}
    </span>
    {children}
  </label>
);
/** A text box that saves when you leave it or press Enter. */
export const Text = ({ value, set, rows, ...r }: { value: string; set: (v: string) => void; rows?: number } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value">) => {
  const [v, put] = useState(value);
  useEffect(() => put(value), [value]);
  const save = () => v !== value && set(v);
  return rows ? <textarea dir="auto" rows={rows} value={v} placeholder={r.placeholder} aria-label={r["aria-label"]} onChange={(e) => put(e.target.value)} onBlur={save} /> : <input dir="auto" {...r} value={v} onChange={(e) => put(e.target.value)} onBlur={save} onKeyDown={(e) => e.key === "Enter" && save()} />;
};
export const Pick = ({ value, set, options, label, cls = "" }: { value: string; set: (v: string) => void; options: [string, string][]; label: string; cls?: string }) => (
  <select className={cls} aria-label={label} title={label} value={value} onChange={(e) => set(e.target.value)}>
    {options.every((o) => o[0] !== value) && <option value={value}>{value || "Default"}</option>}
    {options.map(([v, t]) => (
      <option key={v} value={v}>
        {t}
      </option>
    ))}
  </select>
);

const Items = ({ items, close }: { items: MenuItem[]; close: () => void }) => {
  const [sub, setSub] = useState(-1);
  return items.map((m, i) =>
    m === "-" ? (
      <hr key={i} />
    ) : (
      <div key={i} className="mi" onMouseEnter={() => setSub(m.sub ? i : -1)} onKeyDown={(e) => {
        // Left and right open and close a submenu, as in other Windows menus.
        const to = e.key === "ArrowRight" && m.sub && sub !== i ? i : e.key === "ArrowLeft" && sub === i ? -1 : null;
        if (to === null) return;
        e.stopPropagation();
        const box = e.currentTarget;
        setSub(to);
        setTimeout(() => box.querySelector<HTMLElement>(to < 0 ? "button" : ".sub button")?.focus(), 0);
      }}>
        <button type="button" role="menuitem" aria-haspopup={!!m.sub} disabled={m.off} className={m.danger ? "danger" : ""} aria-expanded={m.sub ? sub === i : undefined} onClick={() => (m.sub ? setSub(i) : (close(), m.run?.()))}>
          {m.on ? <Icon n="check" s={15} /> : m.icon ? <Icon n={m.icon} s={15} /> : <i />}
          <span>{m.label}</span>
          {m.sub ? <Icon n="right" s={13} /> : m.keys && <kbd>{m.keys}</kbd>}
        </button>
        {sub === i && (
          <div className="menu sub" role="menu">
            <Items items={m.sub!} close={close} />
          </div>
        )}
      </div>
    ),
  );
};
export function Menu() {
  const m = use((s) => s.menu);
  const ref = useRef<HTMLDivElement>(null);
  const close = () => set({ menu: null });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !m) return;
    const r = el.getBoundingClientRect();
    const x = Math.max(6, Math.min(m.x, innerWidth - r.width - 6));
    el.style.left = `${x}px`;
    el.style.top = `${Math.max(6, Math.min(m.y, innerHeight - r.height - 6))}px`;
    el.classList.toggle("flip", x + r.width + 200 > innerWidth);
    const back = document.activeElement as HTMLElement | null;
    el.querySelector("button")?.focus({ preventScroll: true });
    return () => back?.focus?.({ preventScroll: true });
  }, [m]);
  if (!m) return null;
  return (
    <div className="veil clear" onPointerDown={close} onContextMenu={(e) => (e.preventDefault(), close())}>
      <div
        className="menu"
        role="menu"
        ref={ref}
        onPointerDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          const all = [...ref.current!.querySelectorAll<HTMLElement>("button:not(:disabled)")];
          const i = all.indexOf(document.activeElement as HTMLElement);
          if (e.key === "Escape") close();
          else if (e.key === "ArrowDown") all[(i + 1) % all.length]?.focus();
          else if (e.key === "ArrowUp") all[(i - 1 + all.length) % all.length]?.focus();
          else return;
          e.preventDefault();
          e.stopPropagation();
        }}
      >
        <Items items={m.items} close={close} />
      </div>
    </div>
  );
}
export function Question() {
  const a = use((s) => s.ask);
  const [v, put] = useState("");
  useEffect(() => put(a?.value || ""), [a]);
  if (!a) return null;
  const ok = () => a.done(a.input || a.options ? v : "yes");
  return (
    <div className="veil" onPointerDown={(e) => e.target === e.currentTarget && a.done(null)} onKeyDown={(e) => e.key === "Escape" && a.done(null)}>
      <form role="dialog" aria-modal="true" aria-label={a.title} className="dialog" onSubmit={(e) => (e.preventDefault(), ok())}>
        <h2>{a.title}</h2>
        {a.text && <p dir="auto">{a.text}</p>}
        {a.input && <input dir="auto" autoFocus value={v} onFocus={(e) => e.target.select()} onChange={(e) => put(e.target.value)} />}
        {a.options && <Pick label={a.title} value={v} set={put} options={a.options} />}
        <div className="acts">
          <button type="button" onClick={() => a.done(null)}>
            Cancel
          </button>
          <button type="submit" autoFocus={!a.input} className={a.danger ? "bad" : "main"}>
            {a.ok || "OK"}
          </button>
        </div>
      </form>
    </div>
  );
}
export const Toasts = () => (
  <div className="toasts" role="status">
    {use((s) => s.toasts).map((t) => (
      <div key={t.id} className={`toast ${t.bad ? "bad" : ""}`}>
        <span dir="auto">{t.text}</span>
        {t.act && (
          <button type="button" onClick={() => (t.act![1](), set({ toasts: get().toasts.filter((x) => x !== t) }))}>
            {t.act[0]}
          </button>
        )}
        <B i="x" t="Dismiss" s={14} run={() => set({ toasts: get().toasts.filter((x) => x !== t) })} />
      </div>
    ))}
  </div>
);
/** Drag to change a width. */
export const Grip = ({ w, set, side }: { w: number; set: (w: number) => void; side: "l" | "r" }) => (
  <div
    className={`grip ${side}`}
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize panel"
    tabIndex={0}
    onKeyDown={(e) => {
      const d = e.key === "ArrowLeft" ? -20 : e.key === "ArrowRight" ? 20 : 0;
      if (d) set(w + (side === "r" ? d : -d));
    }}
    onPointerDown={(e) => {
      const x = e.clientX;
      const el = e.currentTarget;
      el.setPointerCapture(e.pointerId);
      const move = (m: PointerEvent) => set(w + (side === "r" ? m.clientX - x : x - m.clientX));
      const up = () => (el.removeEventListener("pointermove", move), el.removeEventListener("pointerup", up));
      el.addEventListener("pointermove", move);
      el.addEventListener("pointerup", up);
    }}
  />
);
export const ago = (t?: number) => {
  if (!t) return "";
  const s = (Date.now() - t) / 1000;
  return s < 60 ? "now" : s < 3600 ? `${Math.floor(s / 60)} min` : s < 86400 ? `${Math.floor(s / 3600)} h` : s < 604800 ? `${Math.floor(s / 86400)} d` : new Date(t).toLocaleDateString();
};
/** The local date and time as `2026-01-31T09:00`, for file names and date fields. */
export const stamp = (t: number) => new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
export const when = (t: number) => new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
export const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : n < 1073741824 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1073741824).toFixed(2)} GB`);
export const num = (n: number) => (n < 1000 ? String(Math.round(n)) : n < 1e6 ? `${(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${(n / 1e6).toFixed(1)}M`);
export const secs = (ms: number) => (ms < 60000 ? `${Math.max(0, ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : `${Math.floor(ms / 60000)} min ${Math.round((ms % 60000) / 1000)} s`);
export const copy = (t: string) => navigator.clipboard.writeText(t);
export const useTick = (ms: number, on: boolean) => {
  const [, f] = useState(0);
  useEffect(() => {
    if (!on) return;
    const i = setInterval(() => f((x) => x + 1), ms);
    return () => clearInterval(i);
  }, [ms, on]);
};
/** Loads something once per key and again on demand. */
export function useLoad<T = Any>(f: () => Promise<T>, deps: Any[]): [T | undefined, () => void, string] {
  const [v, put] = useState<T>();
  const [err, bad] = useState("");
  const [k, again] = useState(0);
  useEffect(() => {
    let on = true;
    f().then((x) => on && (put(x), bad("")), (e) => on && bad(String(e)));
    return () => void (on = false);
  }, [...deps, k]); // eslint-disable-line
  return [v, () => again((x) => x + 1), err];
}
