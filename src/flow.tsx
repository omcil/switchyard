// The workflow editor: steps, the lines between them, and what each run did.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RuleEdit, ruleText } from "./boards";
import { MODES, ModelPick } from "./chat";
import { useDoc } from "./doc";
import { arrange, bounds, drag, hit, port, track, uid, type Pt } from "./geometry";
import { Md } from "./md";
import { go, menu, nameOf, open, rpc, toast, use, useOn, useOpt, type Any, type MenuItem } from "./store";
import { B, Empty, Field, Icon, Lamp, num, Pick, secs, Switch, Text, useLoad, useTick, when } from "./ui";

const KINDS: [string, string, string, string][] = [
  ["agent", "Agent", "chat", "Sends a prompt to an agent"],
  ["decision", "Decision", "branch", "Goes one way or the other"],
  ["approval", "Approval", "shield", "Waits for you"],
  ["note", "Note", "note", "Writes to a note"],
  ["card", "Card", "card", "Puts data in a card"],
  ["delay", "Delay", "clock", "Waits a while"],
  ["join", "Join", "flow", "Brings paths together"],
  ["input", "Input", "right", "Where a run starts"],
  ["schedule", "Schedule", "clock", "Starts runs by itself"],
  ["output", "Output", "check", "The result"],
];
const kind = (t: string) => KINDS.find((k) => k[0] === t) || KINDS[0]!;
const [W, H] = [210, 86];
const boxOf = (n: Any) => ({ id: n.id, x: n.x, y: n.y, width: W, height: H });
const NEXT: [string, string][] = [["always", "Always"], ["pass", "On yes"], ["fail", "On no"], ["error", "If it fails"]];
const LAMP: Any = { running: "running", waiting: "waiting", pass: "done", fail: "done", error: "error", stopped: "idle", skipped: "idle" };
const SAY: Any = { running: "Working", waiting: "Needs you", pass: "Done", fail: "No", error: "Failed", stopped: "Stopped", skipped: "Skipped", done: "Finished", interrupted: "The app closed" };

export default function Flow({ p, small }: { p: string; small?: boolean }) {
  const d = useDoc(p);
  const doc = useMemo<Any>(() => {
    if (d.text === null) return null;
    try {
      const v = JSON.parse(d.text || "{}");
      return { v: 1, ...v, nodes: v.nodes || [], edges: v.edges || [] };
    } catch {
      return false;
    }
  }, [d.text]);
  const [runs, again] = useLoad<Any[]>(() => rpc("flow_runs", { p }), [p]);
  const [live, setLive] = useState<Any>(null);
  const [shown, setShown] = useState("");
  const [sel, setSel] = useState("");
  const [move, setMove] = useState<{ id: string; at: Pt } | null>(null);
  const [wire, setWire] = useState<{ from: string; how: string; to: Pt } | null>(null);
  const [ask, setAsk] = useState<string | null>(null);
  const [side, setSide] = useState(false);
  const [v, setV] = useState({ x: 20, y: 20, z: 1 });
  const box = useRef<HTMLDivElement>(null);
  const past = useRef<string[]>([]);
  const ref = useRef<Any>({});
  ref.current = { doc, v };
  useOn("flow", (e) => {
    if (e.p !== p) return;
    setLive(e.run);
    if (e.run.status !== "running") again();
  }, [p]);
  const run: Any = shown ? (live?.id === shown ? live : runs?.find((r) => r.id === shown)) : live || (runs?.[0]?.status === "running" ? runs[0] : null);
  const busy = run?.status === "running" || run?.status === "waiting";
  useTick(1000, busy);
  const put = (next: Any) => {
    past.current = [...past.current.slice(-39), d.text!];
    d.set(JSON.stringify(next, null, 1));
  };
  const fit = useCallback(() => {
    const el = box.current;
    const ns = ref.current.doc?.nodes;
    if (!el || !ns?.length) return;
    const b = bounds(ns.map(boxOf));
    const z = Math.max(0.3, Math.min(1, (el.clientWidth - 60) / b.width, (el.clientHeight - 60) / b.height));
    setV({ z, x: (el.clientWidth - b.width * z) / 2 - b.x * z, y: (el.clientHeight - b.height * z) / 2 - b.y * z });
  }, []);
  useEffect(fit, [!!doc, p]); // eslint-disable-line
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (small && !e.ctrlKey && !el.closest(".active")) return;
      e.preventDefault();
      e.stopPropagation();
      const r = el.getBoundingClientRect();
      setV((v) => {
        if (!e.ctrlKey) return { ...v, x: v.x - (e.shiftKey ? e.deltaY : e.deltaX), y: v.y - (e.shiftKey ? 0 : e.deltaY) };
        const z = Math.min(2, Math.max(0.25, v.z * Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.0075)));
        const [x, y] = [e.clientX - r.left, e.clientY - r.top];
        return { z, x: x - ((x - v.x) / v.z) * z, y: y - ((y - v.y) / v.z) * z };
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [!!doc, small]);
  if (d.err) return <Empty t={d.err} />;
  if (doc === false) return <Empty t="This workflow file is damaged. Open it in a text editor to repair it." />;
  if (!doc) return <div className="empty" />;

  const nodes: Any[] = doc.nodes.map((n: Any) => (move?.id === n.id ? { ...n, x: move!.at[0], y: move!.at[1] } : n));
  const at = new Map(nodes.map((n) => [n.id, n]));
  const pos = (e: { clientX: number; clientY: number }): Pt => {
    const r = box.current!.getBoundingClientRect();
    return [(e.clientX - r.left - v.x) / v.z, (e.clientY - r.top - v.y) / v.z];
  };
  const set = (id: string, x: Any) => put({ ...doc, nodes: doc.nodes.map((n: Any) => (n.id === id ? { ...n, ...x } : n)) });
  const add = (type: string, x?: Pt, from?: { id: string; how: string }) => {
    const r = box.current!.getBoundingClientRect();
    let [a, b] = x || pos({ clientX: r.left + r.width / 2 - 100, clientY: r.top + r.height / 2 });
    while (nodes.some((n) => Math.abs(n.x - a) < 20 && Math.abs(n.y - b) < 20)) ((a += 30), (b += 30));
    const base = kind(type)[1];
    let title = base;
    for (let i = 2; nodes.some((n) => n.title?.toLowerCase() === title.toLowerCase()); i++) title = `${base} ${i}`;
    const n: Any = { id: uid(), type, title, x: Math.round(a / 10) * 10, y: Math.round(b / 10) * 10, ...({ agent: { prompt: "{{prev}}" }, decision: { test: "contains", value: "" }, delay: { seconds: 10 }, note: { path: "", mode: "append" }, schedule: { rule: { every: "day", time: "09:00" }, on: false } } as Any)[type] };
    put({ ...doc, nodes: [...doc.nodes, n], edges: from ? [...doc.edges, { id: uid(), from: from.id, to: n.id, when: from.how }] : doc.edges });
    setSel(n.id);
  };
  const drop = (id: string) => (put({ ...doc, nodes: doc.nodes.filter((n: Any) => n.id !== id), edges: doc.edges.filter((e: Any) => e.from !== id && e.to !== id && e.id !== id) }), setSel(""));
  const start = async (input: string) => {
    setAsk(null);
    setShown("");
    await d.flush();
    const id = await go(rpc<string>("flow_run", { p, input }));
    if (id) (again(), toast("Started"));
  };
  const play = () => {
    const i = doc.nodes.find((n: Any) => n.type === "input");
    i ? setAsk(i.text || "") : void start("");
  };
  const down = (e: React.PointerEvent, n: Any) => {
    if (e.button) return;
    e.stopPropagation();
    box.current?.focus({ preventScroll: true });
    setSel(n.id);
    let last: Pt = [n.x, n.y];
    drag(e, (_, dx, dy) => setMove({ id: n.id, at: (last = [Math.round((n.x + dx / v.z) / 10) * 10, Math.round((n.y + dy / v.z) / 10) * 10]) }), (moved) => (setMove(null), moved && set(n.id, { x: last[0], y: last[1] })));
  };
  const link = (e: React.PointerEvent, from: string, how: string) => {
    e.stopPropagation();
    drag(e, (ev) => setWire({ from, how, to: pos(ev) }), (moved, ev) => {
      setWire(null);
      const x = pos(ev);
      const to = nodes.findLast((n) => hit(boxOf(n), { x: x[0], y: x[1], width: 1, height: 1 }));
      if (to && to.id !== from && moved) put({ ...doc, edges: [...doc.edges.filter((x: Any) => !(x.from === from && x.to === to.id && x.when === how)), { id: uid(), from, to: to.id, when: how }] });
      else if (moved || !to) menu(ev, adders([x[0], x[1] - H / 2], { id: from, how }));
    });
  };
  const adders = (x?: Pt, from?: { id: string; how: string }): MenuItem[] => KINDS.filter((k) => !from || !["input", "schedule"].includes(k[0])).map(([k, l, i]) => ({ label: l, icon: i, run: () => add(k, x, from) }));
  const pan = (e: React.PointerEvent) => {
    if ((e.target as HTMLElement).closest(".step,.edge")) return;
    box.current?.focus({ preventScroll: true });
    setSel("");
    const s = v;
    drag(e, (_, dx, dy) => setV({ ...s, x: s.x + dx, y: s.y + dy }), () => {});
  };
  const outs = (n: Any): [string, string][] => (n.type === "decision" || n.type === "approval" ? [["pass", n.type === "approval" ? "Approved" : "Yes"], ["fail", n.type === "approval" ? "Rejected" : "No"]] : n.type === "output" ? [] : [["always", ""]]);
  const from = (n: Any, how: string): Pt => {
    const o = outs(n);
    const i = o.findIndex((x) => x[0] === how);
    return o.length < 2 ? port(boxOf(n), "right") : [n.x + W, n.y + (i === 1 ? H - 22 : i === 0 ? 22 : H / 2)];
  };
  const N = sel && doc.nodes.find((n: Any) => n.id === sel);
  const E = sel && doc.edges.find((x: Any) => x.id === sel);
  const key = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest("input,textarea,select")) return;
    if ((e.key === "Delete" || e.key === "Backspace") && sel) drop(sel);
    else if (e.ctrlKey && e.key === "z" && past.current.length) d.set(past.current.pop()!);
    else if (e.ctrlKey && e.key === "d" && N) put({ ...doc, nodes: [...doc.nodes, { ...N, id: uid(), title: `${N.title} copy`, x: N.x + 30, y: N.y + 30 }] });
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <div className={`flow ${small ? "small" : ""}`}>
      <header className="head">
        {!busy ? <button type="button" className="main" onClick={play}><Icon n="play" s={14} />Run</button> : <button type="button" className="bad" onClick={() => void go(rpc("flow_stop", { p }))}><Icon n="stop" s={14} />Stop</button>}
        {run && <span className="run-now"><Lamp s={run.status === "running" ? "running" : run.status === "done" ? "done" : "error"} /> {SAY[run.status] || run.status} · {secs((run.end || Date.now()) - run.start)} · {run.steps} steps{run.tokens ? ` · ${num(run.tokens)} tokens` : ""}</span>}
        <span className="gap" />
        {!small && <B i="undo" t="Undo" keys="Ctrl+Z" off={!past.current.length} run={() => d.set(past.current.pop()!)} />}
        {!small && <B i="grid" t="Tidy up" run={() => { const m = arrange(nodes.map(boxOf), doc.edges.map((e: Any) => [e.from, e.to]), 50); put({ ...doc, nodes: doc.nodes.map((n: Any) => ({ ...n, x: m.get(n.id)![0], y: m.get(n.id)![1] })) }); setTimeout(fit, 50); }} />}
        <B i="max" t="Show everything" run={fit} />
        {!small && <B i="clock" t="Runs" on={side} run={() => (setSide(!side), setSel(""))} />}
        {!small && <B i="plus" t="Add a step" label="Add a step" run={(e) => menu(e, adders())} />}
      </header>
      {ask !== null && (
        <form className="ask-bar" onSubmit={(e) => (e.preventDefault(), void start(ask))}>
          <textarea autoFocus dir="auto" rows={2} value={ask} placeholder="Input for this run" aria-label="Input for this run" onChange={(e) => setAsk(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), void start(ask)); if (e.key === "Escape") setAsk(null); }} />
          <button type="button" onClick={() => setAsk(null)}>Cancel</button>
          <button type="submit" className="main">Run</button>
        </form>
      )}
      <div className="flow-in">
        <div className="flow-space" ref={box} tabIndex={0} role="application" aria-label={`Workflow ${nameOf(p)}`} onPointerDown={pan} onKeyDown={key} onContextMenu={(e) => menu(e, adders(pos(e)))}>
          <div className="world" style={{ transform: `translate(${v.x}px,${v.y}px) scale(${v.z})` }}>
            <svg className="edges">
              <defs><marker id="fa" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M1 1l8 4-8 4" /></marker></defs>
              {doc.edges.map((e: Any) => {
                const a = at.get(e.from);
                const b = at.get(e.to);
                if (!a || !b) return null;
                const p1 = from(a, e.when);
                const p2 = port(boxOf(b), "left");
                const path = p2[0] > p1[0] + 10 ? track(p1, "right", p2, "left") : loop(p1, p2, Math.max(a.y, b.y) + H + 34);
                return (
                  <g key={e.id} className={`edge ${sel === e.id ? "sel" : ""} ${e.when}`} onPointerDown={(x) => (x.stopPropagation(), setSel(e.id), box.current?.focus({ preventScroll: true }))}>
                    <path className="grab" d={path} />
                    <path d={path} markerEnd="url(#fa)" />
                    {e.when !== "always" && <text x={p1[0] + 8} y={p1[1] - 6}>{e.when === "error" ? "if it fails" : outs(a).find((o) => o[0] === e.when)?.[1] || e.when}</text>}
                  </g>
                );
              })}
              {wire && <path className="wire" d={`M${from(at.get(wire.from), wire.how).join(" ")}L${wire.to.join(" ")}`} />}
            </svg>
            {nodes.map((n) => {
              const r = run?.nodes?.[n.id];
              return (
                <div key={n.id} className={`step ${n.type} ${sel === n.id ? "sel" : ""} ${r?.status || ""}`} style={{ transform: `translate(${n.x}px,${n.y}px)`, width: W, height: H }} onPointerDown={(e) => down(e, n)} onContextMenu={(e) => (setSel(n.id), menu(e, [{ label: "Duplicate", icon: "copy", run: () => put({ ...doc, nodes: [...doc.nodes, { ...n, id: uid(), title: `${n.title} copy`, x: n.x + 30, y: n.y + 30 }] }) }, ...(r?.chat ? [{ label: "Open its chat", icon: "chat", run: () => open(r.chat) }] : []), { label: "Remove", icon: "x", danger: true, run: () => drop(n.id) }]))}>
                  <header><Icon n={kind(n.type)[2]} s={14} /><strong dir="auto">{n.title}</strong>{r && <Lamp s={LAMP[r.status] || "idle"} />}</header>
                  <p dir="auto">{r?.status === "waiting" ? "" : r ? `${SAY[r.status] || r.status}${r.end && r.start ? ` · ${secs(r.end - r.start)}` : ""}${r.visits > 1 ? ` · ${r.visits} times` : ""}` : about(n)}</p>
                  {r?.status === "waiting" && <span className="acts"><button type="button" onPointerDown={(e) => e.stopPropagation()} onClick={() => void go(rpc("flow_approve", { p, node: n.id, ok: false }))}>Reject</button><button type="button" className="main" onPointerDown={(e) => e.stopPropagation()} onClick={() => void go(rpc("flow_approve", { p, node: n.id, ok: true }))}>Approve</button></span>}
                  {outs(n).map(([how, l], i, all) => <i key={how} className="out" title={l ? `${l}: drag to a step` : "Drag to a step"} style={{ top: all.length < 2 ? H / 2 : i ? H - 22 : 22 }} onPointerDown={(e) => link(e, n.id, how)} />)}
                </div>
              );
            })}
          </div>
          {!nodes.length && <p className="canvas-hint">Right-click to add a step.</p>}
        </div>
        {!small && (N || E || side) && (
          <aside className="inspect">
            {N && <Step key={N.id} n={N} set={(x) => set(N.id, x)} run={run?.nodes?.[N.id]} titles={nodes.map((n) => n.title).filter((t) => t !== N.title)} drop={() => drop(N.id)} />}
            {E && <div className="panel"><strong>Line</strong><Field label="Is taken"><Pick label="Is taken" value={E.when} options={NEXT} set={(when) => put({ ...doc, edges: doc.edges.map((x: Any) => (x.id === E.id ? { ...x, when } : x)) })} /></Field><button type="button" onClick={() => drop(E.id)}>Remove</button></div>}
            {!N && !E && <Runs runs={runs || []} shown={shown} show={setShown} doc={doc} put={put} run={run} />}
          </aside>
        )}
      </div>
    </div>
  );
}
const loop = ([x1, y1]: Pt, [x2, y2]: Pt, y: number) => `M${x1} ${y1}h14q10 0 10 10V${y - 10}q0 10 -10 10H${x2 - 24}q-10 0 -10 -10V${y2 + 10}q0 -10 10 -10H${x2}`;
const about = (n: Any) => ({ input: n.text || "Asks when you press Run", agent: n.prompt, decision: `${{ contains: "contains", equals: "equals", empty: "is empty", starts: "starts with", more: "is more than", less: "is less than" }[n.test as "empty"] || "contains"} ${n.value || ""}`, approval: "Waits for you", delay: `${n.seconds || 0} seconds`, note: n.path || "A note next to this workflow", card: n.path ? nameOf(n.path) : "Pick a card", output: "Shows the result", schedule: `${ruleText(n.rule)}${n.on === true ? "" : " (off)"}`, join: n.join === "any" ? "Goes on at the first" : "Waits for all" })[n.type as "input"] || "";

const Step = ({ n, set, run, titles, drop }: { n: Any; set: (x: Any) => void; run: Any; titles: string[]; drop: () => void }) => {
  const providers = use((s) => s.providers) || [];
  const tree = use((s) => s.tree);
  const general = useOpt<Any>("general") || {};
  const provider = n.provider || general.provider || "";
  const vars = <small>You can use {["{{input}}", "{{prev}}", "{{date}}", ...titles.slice(0, 4).map((t) => `{{${t}}}`)].join(", ")}</small>;
  const T = (k: string, label: string, rows = 4, hint?: React.ReactNode) => <label className="field"><span>{label}{hint}</span><Text rows={rows} value={n[k] || ""} set={(v) => set({ [k]: v })} aria-label={label} /></label>;
  const Num = (k: string, label: string, d: number, min: number, max: number) => <Field label={label}><input type="number" min={min} max={max} value={n[k] ?? d} onChange={(e) => set({ [k]: Math.max(min, Math.min(max, +e.target.value || min)) })} /></Field>;
  return (
    <div className="panel">
      <Field label={kind(n.type)[1]}><Text value={n.title || ""} aria-label="Name of the step" set={(title) => title.trim() && set({ title: title.trim() })} /></Field>
      {n.type === "input" && T("text", "Suggested input", 4)}
      {n.type === "agent" && (
        <>
          {T("prompt", "Prompt", 8, vars)}
          <Field label="Agent"><span className="row"><Pick label="Provider" value={provider} options={providers.filter((p) => p.ready || p.id === provider).map((p) => [p.id, p.name])} set={(v) => set({ provider: v, model: "" })} /><ModelPick provider={provider} value={n.model || ""} set={(model) => set({ model })} /></span></Field>
          <Field label="It may" hint={MODES.find((m) => m[0] === (n.permission || "read"))?.[2]}><Pick label="Permission" value={n.permission || "read"} options={MODES.map((m) => [m[0], m[1]])} set={(permission) => set({ permission })} /></Field>
          <Field label="Uses"><Pick label="Chat" value={n.chat || ""} options={[["", "Its own chat"], ...tree.filter((t) => t.k === "chat").map((t) => [t.p, nameOf(t.p)] as [string, string])]} set={(chat) => set({ chat })} /></Field>
          <Switch label="Remember earlier runs" hint="Otherwise each run starts a fresh session" on={n.keep === true} set={(keep) => set({ keep })} />
          {Num("retries", "Tries again after a failure", 0, 0, 5)}
          {Num("minutes", "Gives up after (minutes)", 20, 1, 240)}
        </>
      )}
      {n.type === "decision" && (
        <>
          {T("of", "Looks at", 2, <small>Empty means the previous result</small>)}
          <Field label="Yes when it"><Pick label="Test" value={n.test || "contains"} options={[["contains", "contains"], ["equals", "equals"], ["starts", "starts with"], ["empty", "is empty"], ["more", "has a number above"], ["less", "has a number below"]]} set={(test) => set({ test })} /></Field>
          {n.test !== "empty" && <Field label="Value"><Text value={n.value || ""} aria-label="Value" set={(value) => set({ value })} /></Field>}
          <Switch label="Turn the answer around" on={n.not === true} set={(not) => set({ not })} />
        </>
      )}
      {n.type === "approval" && T("text", "What you see", 4, <small>Empty means the previous result</small>)}
      {n.type === "delay" && Num("seconds", "Waits (seconds)", 10, 1, 86400)}
      {n.type === "note" && (
        <>
          <Field label="Note" hint="A name, or a path such as Reports/Weekly"><Text value={n.path || ""} aria-label="Note" set={(path) => set({ path })} /></Field>
          <Field label="It"><Pick label="How" value={n.mode || "append"} options={[["append", "adds to the end"], ["replace", "replaces the text"], ["new", "makes a new note each time"]]} set={(mode) => set({ mode })} /></Field>
          {T("text", "Text", 4, vars)}
        </>
      )}
      {n.type === "card" && (
        <>
          <Field label="Card"><Pick label="Card" value={n.path || ""} options={[["", "Pick a card"], ...tree.filter((t) => t.k === "card").map((t) => [t.p, nameOf(t.p)] as [string, string])]} set={(path) => set({ path })} /></Field>
          {T("text", "Data", 3, <small>JSON goes in as it is. Other text becomes the field “text”.</small>)}
        </>
      )}
      {n.type === "output" && T("text", "Result", 3, <small>Empty means the previous result</small>)}
      {n.type === "schedule" && (
        <>
          <Switch label="On" on={n.on === true} set={(on) => set({ on })} />
          <RuleEdit rule={n.rule} set={(rule) => set({ rule })} />
        </>
      )}
      {n.type === "join" && <Field label="Goes on"><Pick label="Goes on" value={n.join || "all"} options={[["all", "when all paths are here"], ["any", "at the first path"]]} set={(join) => set({ join })} /></Field>}
      {Num("maxVisits", "Runs at most (times per run)", 8, 1, 50)}
      <button type="button" onClick={drop}>Remove this step</button>
      {run && (
        <section>
          <h2>{SAY[run.status] || run.status}{run.tokens ? ` · ${num(run.tokens)} tokens` : ""}</h2>
          {run.chat && <button type="button" onClick={() => open(run.chat)}><Icon n="chat" s={14} />Open its chat</button>}
          {run.out && <Md text={run.out} />}
        </section>
      )}
    </div>
  );
};
const Runs = ({ runs, shown, show, doc, put, run }: { runs: Any[]; shown: string; show: (id: string) => void; doc: Any; put: (d: Any) => void; run: Any }) => {
  const def = useOpt<Any>("workflows") || {};
  const l = doc.limits || {};
  const Num = (k: string, label: string, d: number, max: number) => <Field label={label}><input type="number" min={1} max={max} value={l[k] ?? d} onChange={(e) => put({ ...doc, limits: { ...l, [k]: Math.max(1, Math.min(max, +e.target.value || 1)) } })} /></Field>;
  return (
    <div className="panel">
      <strong>Runs</strong>
      {runs.map((r) => <button key={r.id} type="button" className={`line ${shown === r.id ? "on" : ""}`} onClick={() => show(shown === r.id ? "" : r.id)}><Lamp s={r.status === "done" ? "done" : r.status === "running" ? "running" : "error"} /><span>{when(r.start)}</span><small>{r.by}</small></button>)}
      {!runs.length && <small>This workflow has not run yet.</small>}
      {run && (
        <details open={!!shown}>
          <summary>What happened</summary>
          {run.note && <Md text={run.note} />}
          <ol className="log">{(run.log || []).map((x: Any, i: number) => <li key={i}><time title={when(x.ts)}>{new Date(x.ts).toLocaleTimeString()}</time> <b dir="auto">{x.who}</b> <span dir="auto">{x.what.replace(/^[a-z]+(?=: )/, (w: string) => SAY[w] || w)}</span></li>)}</ol>
        </details>
      )}
      <details>
        <summary>Limits for one run</summary>
        {Num("steps", "Steps", def.maxSteps || 40, 500)}
        {Num("minutes", "Minutes", def.maxMinutes || 60, 1440)}
        {Num("tokens", "Tokens", def.maxTokens || 200000, 100_000_000)}
        {Num("parallel", "Steps at the same time", def.parallel || 3, 8)}
      </details>
    </div>
  );
};

