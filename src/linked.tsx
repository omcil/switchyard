// Linked terminals: several terminals on the same work, side by side, with notes they share.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Columns } from "./focus";
import Term, { loose } from "./term";
import Together from "./together";
import { ask, confirm, go, menu, nameOf, open, rpc, toast, useOn, type Any, type MenuItem } from "./store";
import { B, copy, Empty, useLoad } from "./ui";

type Pane = { id: string; name: string; term: string | null; away: string | null };
type View = { id: string; cwd: string; lost: string | null; panes: Pane[]; cols: number[] | null; read: boolean; notes: string; err: string };

export default function Linked({ p, active }: { p: string; active?: boolean }) {
  // Only opening the set starts terminals. Later looks must not bring back one that was ended.
  const opened = useRef(false);
  const [v, again, err] = useLoad<View>(() => {
    const start = !opened.current;
    opened.current = true;
    return rpc("linked_open", { p, start });
  }, [p]);
  const [all, setAll] = useState(false);
  const [side, setSide] = useState(() => localStorage.getItem("terminal-notes") || "");
  const notes = side === "open";
  const work = side === "agents";
  // The last terminal in each place, so that what it showed stays on screen after it ended.
  const last = useRef(new Map<string, string>());
  const wait = useRef(0);
  const soon = () => (clearTimeout(wait.current), void (wait.current = window.setTimeout(again, 40)));
  useOn("terms", soon, [p]);
  useOn("vault", (d) => d.p === p && d.why === "write" && soon(), [p]);
  useEffect(() => () => clearTimeout(wait.current), []);
  useEffect(() => void (v?.err && toast(v.err, true)), [v?.err]);
  if (err && !v) return <Empty t={err} />;
  if (!v) return <div className="empty" />;
  const run = (m: string, a: Any = {}) => go(rpc(m, { p, ...a })).then(again);
  const ids = v.panes.flatMap((x) => x.term || []);
  const both = all && ids.length > 1;
  const show = (what: "" | "open" | "agents") => (setSide(what), localStorage.setItem("terminal-notes", what));
  const allow = async () => {
    if (!v.read && !(await confirm("Let agents read these terminals?", "Every agent in this workspace can then read what these terminals show, without asking you. That includes passwords or keys that appear in them. Agents can't type here.", "Allow", false))) return;
    await run("linked_allow", { on: !v.read });
  };
  const add = async (e: React.MouseEvent) => {
    const at = still(e);
    const [shells, l] = await Promise.all([rpc<Any[]>("shells"), loose()]);
    menu(at, [
      ...shells.map((s) => ({ label: `New ${s.name}`, icon: "plus", run: () => void run("linked_add", { shell: s.id }) })),
      ...(l.free.length ? (["-"] as MenuItem[]) : []),
      ...l.free.map((t) => ({ label: `Link ${t.label}`, icon: "link", run: () => void run("linked_add", { id: t.id }) })),
    ]);
  };
  const folder = async () => {
    const cwd = (await go(rpc<string[]>("pick", { what: "folder", title: "Project folder" })))?.[0];
    if (!cwd) return;
    await run("linked_set", { cwd });
    if (ids.length) toast("New terminals start there. The ones that run now stay in their folder.");
  };
  const end = async () => {
    if (await confirm("End all of these terminals?", "Whatever runs in them stops. They start fresh when you open this again.", "End them")) void (await go(rpc("linked_end", { p })));
  };
  const rename = async (x: Pane) => {
    const name = (await ask({ title: "Rename the terminal", value: x.name, input: true, ok: "Rename" }))?.trim();
    if (name && name !== x.name) await run("linked_set", { pane: x.id, name });
  };
  return (
    <div className={`linked ${both ? "both" : ""} ${v.panes.length === 1 ? "one" : ""}`}>
      <header className="head">
        <strong dir="auto">{nameOf(p)}</strong>
        <small dir="ltr" title={v.cwd}>{v.cwd}</small>
        <span className="gap" />
        <B i="term" t="Type in all terminals at once" label={<span>Type in all</span>} on={both} off={ids.length < 2} run={() => setAll(!both)} />
        <B i="note" t="Notes the terminals share" label={<span>Notes</span>} on={notes} run={() => show(notes ? "" : "open")} />
        <B i="agents" t="What agents do in this folder" label={<span>Agents</span>} on={work} run={() => show(work ? "" : "agents")} />
        <B i="eye" t={v.read ? "Agents can read these terminals. Click to stop that" : "Let agents read these terminals"} label={<span>{v.read ? "Agents can read" : "Let agents read"}</span>} on={v.read} run={() => void allow()} />
        <B i="plus" t="Add a terminal" run={(e) => void add(e)} />
        <B i="more" t="More about these terminals" run={(e) => menu(e, [{ label: "Choose another folder", icon: "dir", run: () => void folder() }, { label: "Open in a new window", icon: "win", run: () => open(p, "window") }, "-", { label: "End all of them", icon: "x", danger: true, off: !ids.length, run: () => void end() }])} />
      </header>
      {v.lost && <p className="hint warn"><span dir="ltr">{v.lost}</span> can't be found, so new terminals start in the workspace folder. <button type="button" className="link" onClick={() => void folder()}>Choose another folder</button></p>}
      <div className="linked-in">
        {!v.panes.length && <Empty t="No terminals here yet."><button type="button" className="main" onClick={() => void run("linked_add")}>New terminal</button></Empty>}
        {v.panes.length > 0 && (
          <Columns n={v.panes.length <= 3 ? v.panes.length : Math.ceil(Math.sqrt(v.panes.length))} cols={v.cols || undefined} keep={(cols) => void run("linked_set", { cols })}>
            {v.panes.map((x, i) => {
              if (x.term) last.current.set(x.id, x.term);
              const id = x.term || last.current.get(x.id);
              const again = () => void run("linked_start", { pane: x.id });
              const drop = () => void run("linked_drop", { pane: x.id, end: true });
              return (
                <section key={x.id} className="pane" aria-label={x.name}>
                  {id ? (
                    <Term
                      key={id}
                      id={id}
                      active={i === 0 ? active : undefined}
                      link={{
                        name: x.name, away: x.away, to: both ? ids : null, again, drop,
                        menu: [
                          { label: "Rename", icon: "edit", run: () => void rename(x) },
                          { label: "Unlink, and keep it running", icon: "link", run: () => void run("linked_drop", { pane: x.id }).then(() => x.term && open(`:term:${x.term}`, "back")) },
                          { label: "End and remove", icon: "x", danger: true, run: drop },
                        ],
                      }}
                    />
                  ) : (
                    <Empty t={`“${x.name}” has ended.`}>
                      <span className="row"><button type="button" onClick={drop}>Remove</button><button type="button" className="main" onClick={again}>Start again</button></span>
                    </Empty>
                  )}
                </section>
              );
            })}
          </Columns>
        )}
        {notes && <Notes key={v.cwd} p={p} file={v.notes} close={() => show("")} />}
        {work && (
          <aside className="linked-notes" aria-label="Agents">
            <header className="head"><strong>Agents here</strong><span className="gap" /><B i="x" s={14} t="Close" run={() => show("")} /></header>
            <Together cwd={v.cwd} />
          </aside>
        )}
      </div>
    </div>
  );
}
/** Where a menu goes when it opens a moment after the click. */
const still = (e: React.MouseEvent) => ({ clientX: e.clientX, clientY: e.clientY, preventDefault() {}, stopPropagation() {} });

// ---------------------------------------------------------------- notes

/** Joins two changes of the same text, or gives null when both changed the same lines. */
const join = (base: string, mine: string, theirs: string) => {
  const cut = (to: string) => {
    let a = 0;
    while (a < base.length && a < to.length && base[a] === to[a]) a++;
    let b = 0;
    while (b < base.length - a && b < to.length - a && base[base.length - 1 - b] === to[to.length - 1 - b]) b++;
    return [a, base.length - b, to.slice(a, to.length - b)] as const;
  };
  if (mine === theirs || mine === base) return theirs;
  if (theirs === base) return mine;
  const [m, t] = [cut(mine), cut(theirs)];
  const [x, y] = m[1] <= t[0] ? [m, t] : [t, m];
  if (x[1] > y[0]) return null;
  // Both added something at the same place: one line each.
  const gap = x[1] === y[0] && x[2] && y[2] && !x[2].endsWith("\n") && !y[2].startsWith("\n") ? "\n" : "";
  return base.slice(0, x[0]) + x[2] + gap + base.slice(x[1], y[0]) + y[2] + base.slice(y[1]);
};
/** A file in the project. Agents and other programs change it too, so it is read again while it is open. */
const Notes = ({ p, file, close }: { p: string; file: string; close: () => void }) => {
  const [text, put] = useState<string | null>(null);
  const [clash, setClash] = useState<{ text: string; m: number } | null>(null);
  const [err, setErr] = useState("");
  const box = useRef<HTMLTextAreaElement>(null);
  const caret = useRef<[number, number] | null>(null);
  const r = useRef({ m: -1, base: "", crlf: false, mine: null as string | null, busy: false, held: false, gone: false, timer: 0 });
  const read = async (m?: number) => {
    const d = await rpc<{ text: string; m: number } | null>("linked_notes", { p, m });
    if (!d) return null;
    r.current.crlf = d.text.includes("\r\n");
    return { m: d.m, text: d.text.replace(/\r\n/g, "\n") };
  };
  const take = (t: string) => {
    const b = box.current;
    if (b && document.activeElement === b) {
      // Text that arrives above the caret pushes it down.
      const old = b.value;
      let same = 0;
      while (same < old.length && old[same] === t[same]) same++;
      const by = (n: number) => (n > same ? Math.max(same, n + t.length - old.length) : n);
      caret.current = [by(b.selectionStart), by(b.selectionEnd)];
    }
    if (!r.current.gone) put(t);
  };
  useLayoutEffect(() => {
    if (caret.current) box.current?.setSelectionRange(...caret.current);
    caret.current = null;
  }, [text]);
  const save = async (): Promise<void> => {
    const x = r.current;
    clearTimeout(x.timer);
    if (x.mine === null || x.busy || x.held) return;
    const mine = x.mine;
    x.busy = true;
    try {
      x.m = await rpc<number>("linked_notes_save", { p, text: x.crlf ? mine.replace(/\n/g, "\r\n") : mine, base: Math.max(0, x.m) });
      x.base = mine;
      if (x.mine === mine) x.mine = null;
      setErr("");
    } catch (e) {
      if (String(e) !== "CONFLICT") setErr(String(e));
      else {
        const d = await read();
        const t = d && join(x.base, x.mine ?? mine, d.text);
        if (d && t !== null) (Object.assign(x, { m: d.m, base: d.text, mine: t === d.text ? null : t }), take(t!));
        else if (d) ((x.held = true), setClash(d));
      }
    }
    x.busy = false;
    if (x.mine !== null && !x.held) x.gone ? void save() : (x.timer = window.setTimeout(() => void save(), 400));
  };
  useEffect(() => {
    const x = r.current;
    x.gone = false;
    const look = async () => {
      if (x.mine !== null || x.busy || document.visibilityState === "hidden") return;
      try {
        const d = await read(x.m < 0 ? undefined : x.m);
        if (!d || x.mine !== null || x.busy) return;
        Object.assign(x, { m: d.m, base: d.text });
        take(d.text);
        setErr("");
      } catch (e) {
        setErr(String(e));
      }
    };
    void look();
    const t = setInterval(() => void look(), 1500);
    return () => (clearInterval(t), (x.gone = true), void save());
  }, [p]); // eslint-disable-line
  const choose = (mine: boolean) => {
    const x = r.current;
    Object.assign(x, { held: false, m: clash!.m, base: clash!.text, mine: mine ? x.mine : null });
    if (!mine) take(clash!.text);
    setClash(null);
    void save();
  };
  const tell = async () => {
    await go(copy(`Other terminals work on this project at the same time. Before you start, read ${file} in the project folder. After each step, add what you did and what comes next.`));
    toast("Copied. Paste it to an agent in one of the terminals.");
  };
  return (
    <aside className="linked-notes" aria-label="Shared notes">
      <header className="head"><strong>Notes</strong><span className="gap" /><B i="x" t="Close the notes" s={14} run={close} /></header>
      {clash && (
        <div className="hint">
          <p className="warn">Someone else changed the same lines in {file}.</p>
          <div className="acts"><button type="button" onClick={() => choose(false)}>Use their version</button><button type="button" onClick={() => choose(true)}>Keep mine</button></div>
        </div>
      )}
      {err && <p className="hint problem">{err}</p>}
      <textarea ref={box} dir="auto" aria-label="Notes the terminals share" placeholder="The goal, who does what, what is done" disabled={text === null} value={text ?? ""} onChange={(e) => {
        const x = r.current;
        x.mine = e.target.value;
        put(e.target.value);
        clearTimeout(x.timer);
        x.timer = window.setTimeout(() => void save(), 400);
      }} onBlur={() => void save()} />
      <footer className="hint">
        <small>Saved as {file} in the project folder. Agents that work there can read and change it.</small>
        <button type="button" onClick={() => void tell()}>Copy a message for agents</button>
      </footer>
    </aside>
  );
};
