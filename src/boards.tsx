// Overviews: inbox, agents, statistics, trash and schedules.
import { useMemo, useState } from "react";
import { newTerm } from "./actions";
import { MODES, ModelPick, providerName } from "./chat";
import { confirm, create, go, nameOf, open, rpc, toast, use, useOn, useOpt, type Any, type Row } from "./store";
import { ago, B, Empty, Field, Icon, iconFor, Lamp, num, Pick, secs, stamp, Switch, useLoad, useTick, when } from "./ui";

export default function Boards({ what }: { what: string }) {
  const X = { inbox: Inbox, agents: Agents, stats: Stats, trash: Trash, schedules: Schedules }[what];
  return X ? <X /> : <Empty t="There is nothing at this address." />;
}
const Board = ({ title, tools, children }: { title: string; tools?: React.ReactNode; children: React.ReactNode }) => (
  <div className="board">
    <header>
      <h1>{title}</h1>
      <span className="gap" />
      {tools}
    </header>
    {children}
  </div>
);

// ---------------------------------------------------------------- inbox

const KIND: Any = { done: "done", error: "error", ask: "waiting", schedule: "queued" };
const goTo = (t: string) => t && open(t === "settings" ? ":settings" : t === "remote" ? ":settings:remote" : t);
const Inbox = () => {
  const all = use((s) => s.inbox);
  const [only, setOnly] = useState("");
  const [waits, again] = useLoad<Any[]>(() => rpc("flow_waiting"), [all.length]);
  useOn("flow", again, []);
  const rows = Object.values(use((s) => s.rows)).filter((r) => r.status === "waiting");
  const list = only ? all.filter((i) => i.kind === only) : all;
  return (
    <Board
      title="Inbox"
      tools={<>
        <Pick label="Show" value={only} options={[["", "Everything"], ["ask", "Questions"], ["done", "Finished"], ["error", "Problems"], ["schedule", "Schedules"]]} set={setOnly} />
        <button type="button" onClick={() => void go(rpc("inbox_read", {}))}>Mark all read</button>
        <button type="button" onClick={() => void go(rpc("inbox_clear"))}>Clear</button>
      </>}
    >
      {(rows.length > 0 || (waits || []).length > 0) && (
        <section>
          <h2>Waiting for you</h2>
          {rows.map((r) => <button key={r.p} type="button" className="note-row" onClick={() => open(r.p)}><Lamp s="waiting" /><span dir="auto"><strong>{nameOf(r.p)}</strong></span></button>)}
          {(waits || []).map((w) => (
            <div key={w.flow + w.node} className="note-row">
              <Lamp s="waiting" />
              <span dir="auto"><strong>{nameOf(w.flow)}: {w.title}</strong><small>{w.text}</small></span>
              <button type="button" onClick={() => void go(rpc("flow_approve", { p: w.flow, node: w.node, ok: false }))}>Reject</button>
              <button type="button" className="main" onClick={() => void go(rpc("flow_approve", { p: w.flow, node: w.node, ok: true }))}>Approve</button>
            </div>
          ))}
        </section>
      )}
      <section>
        {list.map((i) => (
          <button key={i.id} type="button" className={`note-row ${i.read ? "" : "new"}`} onClick={() => (void rpc("inbox_read", { id: i.id }), goTo(i.target))}>
            <Lamp s={KIND[i.kind] || "idle"} />
            <span dir="auto"><strong>{i.title}</strong>{i.body && <small>{i.body}</small>}</span>
            <time title={when(i.ts)}>{ago(i.ts)}</time>
          </button>
        ))}
        {!list.length && <Empty t="Nothing here. Finished chats, questions and problems show up in this list." />}
      </section>
    </Board>
  );
};

// ---------------------------------------------------------------- agents

const Agents = () => {
  const rows = use((s) => s.rows);
  const max = useOpt("agents.max") || 4;
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const [terms, again] = useLoad<Any[]>(() => Promise.all([rpc<Any[]>("terms"), rpc<Any[]>("linked_all")]).then(([l, sets]) => l.map((t) => ({ ...t, in: sets.find((s) => s.id === t.set) }))), []);
  useOn("terms", again, []);
  const all = Object.values(rows).filter((r) => `${r.p} ${r.provider} ${r.model} ${r.peek}`.toLowerCase().includes(q.toLowerCase()));
  useTick(1000, all.some((r) => r.status === "running"));
  const sets: [string, Row[]][] = [
    ["Needs you", all.filter((r) => r.status === "waiting")],
    ["Working", all.filter((r) => r.status === "running")],
    ["In line", all.filter((r) => r.status === "queued")],
    ["Had a problem", all.filter((r) => r.status === "idle" && r.state === "error")],
    ["Finished", all.filter((r) => r.status === "idle" && r.state !== "error" && r.last).sort((a, b) => b.last! - a.last!)],
    ["Not started", all.filter((r) => r.status === "idle" && r.state !== "error" && !r.last)],
  ];
  const busy = all.filter((r) => r.status === "running" || r.status === "waiting").length;
  const row = (r: Row) => (
    <div key={r.p} className={`agent ${sel.includes(r.p) ? "many" : ""}`}>
      <input type="checkbox" aria-label={`Select ${nameOf(r.p)}`} checked={sel.includes(r.p)} onChange={() => setSel(sel.includes(r.p) ? sel.filter((x) => x !== r.p) : [...sel, r.p])} />
      <Lamp s={r.status} state={r.state} />
      <button type="button" onClick={() => open(r.p)}>
        <strong dir="auto">{nameOf(r.p)}</strong>
        <small dir="auto">{r.peek}</small>
      </button>
      <span>{providerName(r.provider)}{(r.model || r.members != null) && <small>{r.model || `${r.members} ${r.members === 1 ? "agent" : "agents"}`}</small>}</span>
      <time>{r.status === "running" && r.started ? secs(Math.floor((Date.now() - r.started) / 1000) * 1000) : ago(r.last)}</time>
      {r.status !== "idle" ? <B i="stop" s={15} t={`Stop ${nameOf(r.p)}`} run={() => void go(rpc("chat_stop", { p: r.p }))} /> : <i />}
    </div>
  );
  return (
    <Board
      title="Agents"
      tools={<>
        <input dir="auto" value={q} placeholder="Find a chat" aria-label="Find a chat" onChange={(e) => setQ(e.target.value)} />
        {sel.length > 1 && <button type="button" onClick={() => open(`:focus:tiles|${sel.join("|")}`)}>Focus on {sel.length}</button>}
        {busy > 0 && <button type="button" onClick={() => void confirm("Stop every agent?", "Their conversations are kept and can be continued.", "Stop all").then((y) => y && all.filter((r) => r.status !== "idle").forEach((r) => void rpc("chat_stop", { p: r.p })))}>Stop all</button>}
        <button type="button" onClick={() => void create("group")}>New group</button>
        <button type="button" className="main" onClick={() => void create("chat")}>New chat</button>
      </>}
    >
      <p className="lead">{busy} of {max} places in use. <button type="button" className="link" onClick={() => open(":settings:agents")}>Change the limit</button></p>
      {sets.filter((s) => s[1].length).map(([t, l]) => <section key={t}><h2>{t} <em>{l.length}</em></h2>{l.slice(0, 100).map(row)}</section>)}
      {!all.length && <Empty t={q ? "No chat matches." : "No chats yet."} />}
      {terms && terms.length > 0 && (
        <section>
          <h2>Terminals <em>{terms.length}</em></h2>
          {terms.map((t) => <div key={t.id} className="agent"><i /><Icon n="term" s={15} /><button type="button" onClick={() => open(t.in?.p || `:term:${t.id}`)}><strong dir="auto">{t.title}</strong><small dir="ltr">{t.cwd}</small></button><span dir="auto">{t.in?.name}</span><time /><B i="x" s={15} t="End this terminal" run={() => void go(rpc("term_close", { id: t.id })).then(again)} /></div>)}
        </section>
      )}
      <p><button type="button" className="link" onClick={() => void newTerm()}>New terminal</button></p>
    </Board>
  );
};

// ---------------------------------------------------------------- statistics

const MEASURE: [string, string][] = [["n", "Answers"], ["tok", "Tokens"], ["cost", "Reported cost"]];
const nice = (m: number) => {
  if (m <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(m));
  return [1, 2, 4, 5, 10].map((x) => x * p).find((x) => x >= m)!;
};
const Stats = () => {
  const [d] = useLoad<Any>(() => rpc("stats"), []);
  const [span, setSpan] = useState("30");
  const [by, setBy] = useState("n");
  const [table, setTable] = useState(false);
  const [tip, setTip] = useState<{ i: number; x: number } | null>(null);
  const v = useMemo(() => {
    if (!d) return null;
    // A provider keeps its colour for good: places go by first use, and the fifth and later share one.
    const seen: string[] = [];
    for (const day of Object.keys(d.days).sort()) for (const p of Object.keys(d.days[day])) if (!seen.includes(p)) seen.push(p);
    const days = Array.from({ length: +span }, (_, i) => {
      const t = new Date();
      t.setHours(12, 0, 0, 0);
      t.setDate(t.getDate() - (+span - 1 - i));
      const k = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, "0")}-${String(t.getDate()).padStart(2, "0")}`;
      return { k, t, p: d.days[k] || {} };
    });
    const total = { ok: 0, fail: 0, in: 0, out: 0, cost: 0, ms: 0 } as Any;
    for (const x of days) for (const p of Object.values<Any>(x.p)) for (const k in total) total[k] += p[k] || 0;
    return { seen, days, total };
  }, [d, span]);
  if (!v) return <div className="empty" />;
  const val = (x: Any) => (!x ? 0 : by === "n" ? x.ok + x.fail : by === "tok" ? x.in + x.out : x.cost);
  const show = (n: number) => (by === "cost" ? `$${n.toFixed(n < 1 ? 3 : 2)}` : by === "tok" ? num(n) : String(n));
  const main = v.seen.slice(0, 4);
  const rest = v.seen.slice(4);
  const sets = [...main.map((p, i) => ({ name: providerName(p), c: `var(--c${i + 1})`, f: (x: Any) => val(x[p]) })), ...(rest.length ? [{ name: "Other", c: "var(--muted)", f: (x: Any) => rest.reduce((s, p) => s + val(x[p]), 0) }] : [])];
  const used = sets.filter((s) => v.days.some((x) => s.f(x.p) > 0));
  const max = nice(Math.max(...v.days.map((x) => used.reduce((s, u) => s + u.f(x.p), 0))));
  const [W, H] = [920, 220];
  const band = W / v.days.length;
  const bar = Math.min(24, band * 0.66);
  const T = v.total;
  const day = (t: Date) => t.toLocaleDateString([], { day: "numeric", month: "short" });
  return (
    <Board
      title="Statistics"
      tools={<>
        <Pick label="Days" value={span} options={[["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]]} set={setSpan} />
        <Pick label="Measure" value={by} options={MEASURE} set={setBy} />
        <button type="button" aria-pressed={table} onClick={() => setTable(!table)}>{table ? "Show the chart" : "Show as a table"}</button>
      </>}
    >
      <p className="lead">Counted on this computer only. Nothing is sent anywhere. Tokens and cost are what each provider reports; some report none.</p>
      <dl className="tiles-row">
        <div><dt>Answers</dt><dd>{T.ok + T.fail}</dd></div>
        <div><dt>Failed</dt><dd>{T.fail}</dd></div>
        <div><dt>Tokens in</dt><dd>{num(T.in)}</dd></div>
        <div><dt>Tokens out</dt><dd>{num(T.out)}</dd></div>
        <div><dt>Reported cost</dt><dd>${T.cost.toFixed(2)}</dd></div>
        <div><dt>Agent time</dt><dd>{secs(T.ms)}</dd></div>
      </dl>
      {!used.length ? <Empty t="No answers in this period." /> : table ? (
        <table className="grid-table">
          <thead><tr><th>Day</th>{used.map((u) => <th key={u.name}>{u.name}</th>)}</tr></thead>
          <tbody>{v.days.filter((x) => used.some((u) => u.f(x.p))).reverse().map((x) => <tr key={x.k}><td>{day(x.t)}</td>{used.map((u) => <td key={u.name}>{show(u.f(x.p))}</td>)}</tr>)}</tbody>
        </table>
      ) : (
        <figure className="plot">
          {used.length > 1 && <figcaption>{used.map((u) => <span key={u.name}><i style={{ background: u.c }} />{u.name}</span>)}</figcaption>}
          <svg viewBox={`-44 -8 ${W + 48} ${H + 32}`} role="img" aria-label={`${MEASURE.find((m) => m[0] === by)![1]} per day`} onPointerLeave={() => setTip(null)}>
            {[0, 0.5, 1].map((f) => <g key={f}><line x1={0} x2={W} y1={H - H * f} y2={H - H * f} className="axis" /><text x={-8} y={H - H * f + 4} textAnchor="end">{by === "n" && (max * f) % 1 ? "" : show(max * f)}</text></g>)}
            {v.days.map((x, i) => {
              let y = H;
              const parts = used.map((u) => ({ u, n: u.f(x.p) })).filter((a) => a.n > 0);
              const left = i * band + (band - bar) / 2;
              return (
                <g key={x.k} onPointerEnter={() => setTip({ i, x: ((left + bar / 2 + 44) / (W + 48)) * 100 })}>
                  <rect x={i * band} y={0} width={band} height={H} fill="transparent" />
                  {parts.map(({ u, n }, j) => {
                    const h = Math.max(1.5, (n / max) * H - (j ? 2 : 0));
                    const top = y - h - (j ? 2 : 0);
                    y = top;
                    const r = j === parts.length - 1 ? Math.min(4, h, bar / 2) : 0;
                    return <path key={u.name} style={{ fill: u.c }} opacity={tip && tip.i !== i ? 0.55 : 1} d={`M${left} ${top + h}V${top + r}q0 ${-r} ${r} ${-r}h${bar - 2 * r}q${r} 0 ${r} ${r}V${top + h}z`} />;
                  })}
                  {i % Math.ceil(v.days.length / 8) === 0 && <text x={left + bar / 2} y={H + 18} textAnchor="middle">{day(x.t)}</text>}
                </g>
              );
            })}
          </svg>
          {tip && (
            <div className="tip" style={{ left: `${Math.min(82, Math.max(10, tip.x))}%` }}>
              <strong>{day(v.days[tip.i]!.t)}</strong>
              {used.map((u) => u.f(v.days[tip.i]!.p) > 0 && <span key={u.name}><i style={{ background: u.c }} />{u.name}<b>{show(u.f(v.days[tip.i]!.p))}</b></span>)}
              {!used.some((u) => u.f(v.days[tip.i]!.p)) && <span>No answers</span>}
            </div>
          )}
        </figure>
      )}
      {d.recent.length > 0 && (
        <section>
          <h2>Latest answers</h2>
          <div className="scroll-x">
            <table className="grid-table">
              <thead><tr><th>Chat</th><th>Provider</th><th>When</th><th>Took</th><th>In</th><th>Out</th><th>Cost</th></tr></thead>
              <tbody>{d.recent.slice(0, 40).map((r: Any, i: number) => <tr key={i}><td dir="auto"><Lamp s={r.ok ? "done" : "error"} /> {r.title}</td><td>{providerName(r.provider)}</td><td>{ago(r.ts)}</td><td>{secs(r.ms)}</td><td>{num(r.in)}</td><td>{num(r.out)}</td><td>{r.cost ? `$${r.cost.toFixed(4)}` : ""}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
      )}
    </Board>
  );
};

// ---------------------------------------------------------------- trash

const Trash = () => {
  const [l, again] = useLoad<Any[]>(() => rpc("trash_list"), []);
  const days = useOpt("storage.trashDays") ?? 30;
  useOn("vault", (d) => d.why !== "write" && again(), []);
  // No message: the row goes away, and a message would cover the button of the next one.
  const back = async (i: Any) => void (await go(rpc("restore", { id: i.id })), again());
  const gone = async (i: Any) => {
    if (await confirm(`Delete “${nameOf(i.p)}” for good?`, "This can't be undone.", "Delete for good")) (await go(rpc("trash_remove", { id: i.id })), again());
  };
  return (
    <Board title="Trash" tools={l && l.length > 0 && <button type="button" className="bad" onClick={() => void confirm(`Delete all ${l.length} items for good?`, "This can't be undone. Your project folders are not touched.", "Empty the trash").then(async (y) => { if (y) (await go(rpc("trash_empty")), again()); })}>Empty the trash</button>}>
      <p className="lead">{days > 0 ? `Items are deleted for good after ${days} days.` : "Items stay here until you delete them."}</p>
      {(l || []).map((i) => (
        <div key={i.id} className="note-row">
          <Icon n={i.k} s={16} />
          <span dir="auto"><strong>{nameOf(i.p)}</strong><small>{i.p}{i.note ? ` · ${i.note}` : ""}</small></span>
          <time title={when(i.ts)}>{ago(i.ts)}</time>
          <button type="button" onClick={() => void back(i)}>Restore</button>
          <B i="trash" s={15} t="Delete for good" run={() => void gone(i)} />
        </div>
      ))}
      {l && !l.length && <Empty t="The trash is empty." />}
    </Board>
  );
};

// ---------------------------------------------------------------- schedules

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const ruleText = (r: Any) => {
  if (!r) return "";
  if (r.every === "once") return r.at ? `Once, ${when(r.at)}` : "Once";
  if (r.every === "minutes") return `Every ${r.minutes || 60} minutes`;
  if (r.every === "hour") return "Every hour";
  return `${{ day: "Every day", weekdays: "Monday to Friday", week: (r.days || []).map((d: number) => DAYS[d]).join(", ") }[r.every as "day"]} at ${r.time || "09:00"}`;
};
export const RuleEdit = ({ rule, set }: { rule: Any; set: (r: Any) => void }) => {
  const r = { every: "day", time: "09:00", minutes: 60, days: [1], ...rule };
  return (
    <div className="rule">
      <Pick label="Repeats" value={r.every} options={[["once", "Once"], ["minutes", "Every few minutes"], ["hour", "Every hour"], ["day", "Every day"], ["weekdays", "Monday to Friday"], ["week", "On some days"]]} set={(every) => set({ ...r, every, at: every === "once" ? r.at || Date.now() + 3600_000 : undefined })} />
      {r.every === "once" && <input type="datetime-local" aria-label="When" value={stamp(r.at || Date.now() + 3600_000)} onChange={(e) => e.target.value && set({ ...r, at: new Date(e.target.value).getTime() })} />}
      {r.every === "minutes" && <label>every <input type="number" min={5} max={10080} value={r.minutes} aria-label="Minutes" onChange={(e) => set({ ...r, minutes: +e.target.value })} /> minutes</label>}
      {["day", "weekdays", "week"].includes(r.every) && <input type="time" aria-label="Time" value={r.time} onChange={(e) => e.target.value && set({ ...r, time: e.target.value })} />}
      {r.every === "week" && <div className="days" role="group" aria-label="Days">{DAYS.map((d, i) => <button key={d} type="button" aria-pressed={r.days.includes(i)} onClick={() => set({ ...r, days: r.days.includes(i) ? r.days.filter((x: number) => x !== i) : [...r.days, i].sort() })}>{d}</button>)}</div>}
    </div>
  );
};
const blank = { title: "", kind: "chat", target: "", prompt: "", opts: { permission: "read", provider: "", model: "" }, retries: 0, rule: { every: "day", time: "09:00" }, on: true };
const Schedules = () => {
  const [l, again] = useLoad<Any[]>(() => rpc("schedules"), []);
  const [edit, setEdit] = useState<Any>(null);
  const missed = useOpt("schedule.runMissedHours") ?? 12;
  useOn("schedule", again, []);
  const put = async (s: Any) => {
    if ((await go(rpc("schedule_set", { s }))) === undefined) return;
    setEdit(null);
    again();
  };
  return (
    <Board title="Schedules" tools={<button type="button" className="main" onClick={() => setEdit(blank)}>New schedule</button>}>
      <p className="lead">These run while Switchyard is open, also from the tray. {missed > 0 ? `One missed in the last ${missed} hours runs when you open the app.` : "Missed ones are skipped."}</p>
      {edit && <EditSchedule s={edit} set={setEdit} save={() => void put(edit)} close={() => setEdit(null)} />}
      {(l || []).map((s) => (
        <div key={s.id} className="note-row">
          <input type="checkbox" role="switch" className="switch" aria-label={`${s.title} is on`} checked={s.on !== false} onChange={(e) => void put({ ...s, on: e.target.checked })} />
          <span dir="auto">
            <strong>{s.title}</strong>
            <small>{ruleText(s.rule)}{s.on !== false && s.next ? ` · next ${when(s.next)}` : ""}</small>
            {s.history?.[0] && <small className={s.history[0].ok ? "" : "warn"}>Last: {when(s.history[0].ts)}. {s.history[0].note}</small>}
          </span>
          {s.kind === "flow" && <button type="button" onClick={() => open(s.target)}><Icon n={iconFor(s.target)} s={14} />Open</button>}
          <button type="button" onClick={() => void go(rpc("schedule_run", { id: s.id })).then(() => toast("Started"))}>Run now</button>
          <B i="edit" s={15} t="Edit" run={() => setEdit(s)} />
          <B i="trash" s={15} t="Delete" run={() => void confirm(`Delete the schedule “${s.title}”?`, "Chats and workflows it started stay.", "Delete").then(async (y) => { if (y) (await go(rpc("schedule_delete", { id: s.id })), again()); })} />
        </div>
      ))}
      {l && !l.length && !edit && <Empty t="Nothing is scheduled. A schedule can send a prompt to a chat or run a workflow." />}
    </Board>
  );
};
const EditSchedule = ({ s, set, save, close }: { s: Any; set: (s: Any) => void; save: () => void; close: () => void }) => {
  const tree = use((x) => x.tree);
  const providers = use((x) => x.providers) || [];
  const general = useOpt<Any>("general") || {};
  const put = (p: Any) => set({ ...s, ...p });
  const o = s.opts || {};
  const provider = o.provider || general.provider || "";
  const flows = tree.filter((t) => t.k === "flow").map((t) => [t.p, nameOf(t.p)] as [string, string]);
  const into: [string, string][] = [["/", "A new chat each time"], ...tree.filter((t) => t.k === "dir").map((t) => [t.p, `A new chat each time, in ${t.p}`] as [string, string]), ...tree.filter((t) => t.k === "chat").map((t) => [t.p, nameOf(t.p)] as [string, string])];
  const fresh = !s.target.endsWith(".chat");
  return (
    <form className="panel" onSubmit={(e) => (e.preventDefault(), save())}>
      <Field label="Name"><input autoFocus dir="auto" required value={s.title} onChange={(e) => put({ title: e.target.value })} /></Field>
      <Field label="Runs"><Pick label="Runs" value={s.kind} options={[["chat", "A prompt"], ["flow", "A workflow"]]} set={(kind) => put({ kind, target: kind === "flow" ? flows[0]?.[0] || "" : "/" })} /></Field>
      {s.kind === "flow" ? <Field label="Workflow"><Pick label="Workflow" value={s.target} options={flows} set={(target) => put({ target })} /></Field> : (
        <>
          <Field label="Sent to"><Pick label="Sent to" value={s.target || "/"} options={into} set={(target) => put({ target })} /></Field>
          <Field label="Prompt"><textarea dir="auto" required rows={4} value={s.prompt} onChange={(e) => put({ prompt: e.target.value })} /></Field>
          {fresh && <Field label="Agent"><span className="row"><Pick label="Provider" value={provider} options={providers.filter((p) => p.ready).map((p) => [p.id, p.name])} set={(v) => put({ opts: { ...o, provider: v, model: "" } })} /><ModelPick provider={provider} value={o.model || ""} set={(model) => put({ opts: { ...o, model } })} /></span></Field>}
          {fresh && <Field label="It may" hint="Nobody may be there to answer, so questions wait in the inbox."><Pick label="Permission" value={o.permission || "read"} options={MODES.map((m) => [m[0], m[1]])} set={(permission) => put({ opts: { ...o, permission } })} /></Field>}
        </>
      )}
      <Field label="When"><RuleEdit rule={s.rule} set={(rule) => put({ rule })} /></Field>
      <Field label="Tries again after a failure"><Pick label="Retries" value={String(s.retries || 0)} options={[["0", "No"], ["1", "Once"], ["2", "Twice"], ["3", "Three times"]]} set={(v) => put({ retries: +v })} /></Field>
      <Switch label="On" on={s.on !== false} set={(on) => put({ on })} />
      <div className="acts"><button type="button" onClick={close}>Cancel</button><button type="submit" className="main">Save</button></div>
    </form>
  );
};
