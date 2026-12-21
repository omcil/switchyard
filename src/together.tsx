// Who works on a project, what each of them changed, and earlier versions to put back.
import { useEffect, useState } from "react";
import { Diff } from "./md";
import { confirm, go, nameOf, open, rpc, toast, useOn, type Any } from "./store";
import { ago, B, Empty, Icon, Lamp, useLoad, useTick } from "./ui";

type Who = { id: string; name: string; via: string; task: string; on: boolean; at: number; open: string; term: boolean; copy: boolean };
type Event = { seq: number; ts: number; t: "change" | "stopped" | "lost"; id: string; name: string; task: string; f: string; p: string; x: string; add: number; del: number; whose: string; why: string; hasA: boolean; hasB: boolean };

const visit = (w: Who) => open(w.term ? `:${w.open}` : w.open);

/** The list itself. It stands in the project view and next to linked terminals. */
export default function Together({ cwd }: { cwd: string }) {
  const [v, again, err] = useLoad<{ on: boolean; who: Who[]; log: Event[] }>(() => rpc("together", { cwd }), [cwd]);
  const [at, setAt] = useState(0);
  const [diff, setDiff] = useState<{ seq: number; text: string } | null>(null);
  useOn("together", again, [cwd]);
  useEffect(() => {
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, []); // eslint-disable-line
  useTick(30000, true);
  if (!v) return <div className="empty">{err && <p>{err}</p>}</div>;
  if (!v.on) return <Empty t="Switchyard does not follow what agents change here."><button type="button" className="main" onClick={() => open(":settings")}>Open Settings</button></Empty>;
  if (!v.who.length && !v.log.length) return <Empty t="No agent has worked here yet. Start one in a chat, or run Claude Code or OpenCode in a terminal of this app, and you see here what it changes." />;
  const look = async (e: Event) => {
    if (at === e.seq) return setAt(0);
    setAt(e.seq);
    const text = await rpc<string>("together_diff", { cwd, seq: e.seq }).catch((x) => `@@ ${String(x)}`);
    setDiff({ seq: e.seq, text });
  };
  const put = async (e: Event, before: boolean) => {
    const file = e.p.split("/").pop();
    const last = v.log.find((x) => x.p === e.p && x.t === "change");
    const later = last && last.seq > e.seq ? "Later changes to this file are taken out with it. " : "";
    if (!(await confirm(`Put back this version of “${file}”?`, `${later}The version that is there now is kept, so you can return to it.`, "Put it back", false))) return;
    if ((await go(rpc("together_restore", { cwd, seq: e.seq, before }).then(() => true))) !== undefined) toast(`“${file}” was put back`);
  };
  const free = async (w: Who) => {
    if (await confirm(`Treat “${w.name}” as finished?`, "Use this when it has stopped without saying so. Others may then change the lines it wrote.", "Treat as finished", false)) await go(rpc("together_free", { id: w.id }));
  };
  // The newest state of a file is already in place, so there is nothing to put back.
  const newest = new Set<number>();
  const seen = new Set<string>();
  for (const e of v.log) if (e.t === "change" && !seen.has(e.p)) (seen.add(e.p), newest.add(e.seq));
  const on = v.who.filter((w) => w.on);
  const off = v.who.filter((w) => !w.on);
  const row = (w: Who) => (
    <li key={w.id} className={w.on ? "" : "off"}>
      <Lamp s={w.on ? "running" : "idle"} />
      <div>
        <button type="button" className="link" dir="auto" onClick={() => visit(w)}>{w.name}</button> <small>{w.via}{w.copy ? ", in its own copy" : ""} · {w.on ? "started" : "finished"} {ago(w.at)}</small>
        {w.task && <p dir="auto">{w.task}</p>}
      </div>
      {w.on && w.term && <B i="check" s={15} t="Treat this agent as finished" run={() => void free(w)} />}
    </li>
  );
  return (
    <div className="together">
      <section aria-label="Agents">
        <h3>{on.length ? `Working now: ${on.length}` : "Nobody is working here now"}</h3>
        <ul>{[...on, ...off.slice(0, 6)].map(row)}</ul>
      </section>
      <section aria-label="What they changed">
        {v.log.length > 0 && <h3>Changes</h3>}
        {v.log.map((e) => (
          <div key={e.seq} className={`entry ${e.t}`}>
            <button type="button" className="line" aria-expanded={at === e.seq} onClick={() => (e.t === "stopped" ? open(`:project:${cwd}`) : void look(e))} disabled={e.t === "stopped"}>
              {e.t === "change" ? <b title={{ A: "New", D: "Deleted" }[e.x] || "Changed"}>{e.x}</b> : <Icon n={e.t === "lost" ? "undo" : "shield"} s={14} />}
              <span className="what">
                <span className="path" dir="ltr">{e.p}</span>
                <small dir="auto">{e.t === "change" ? e.name : e.t === "lost" ? `${e.name} took out ${e.del} ${e.del === 1 ? "line" : "lines"} of “${e.whose}”` : `${e.name} was stopped. ${e.why}`}</small>
              </span>
              {e.t === "change" && e.add + e.del > 0 && <><ins>+{e.add}</ins><del>-{e.del}</del></>}
              <small className="time">{ago(e.ts)}</small>
            </button>
            {at === e.seq && (
              <div className="entry-in">
                {diff?.seq === e.seq ? diff.text ? <Diff text={diff.text} /> : <p className="hint">Only blank space or line ends differ.</p> : <p className="hint">Loading…</p>}
                <div className="row">
                  {e.hasA && <button type="button" onClick={() => void put(e, true)}>Put back the version before this</button>}
                  {e.hasB && !newest.has(e.seq) && e.t === "change" && <button type="button" onClick={() => void put(e, false)}>Put back this version</button>}
                </div>
              </div>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- in a chat

let want = "";
/** Opens the project with its agents in front. */
export const showAgents = (cwd: string) => {
  want = cwd;
  open(`:project:${cwd}`);
  dispatchEvent(new Event("project-agents"));
};
export const wanted = (cwd: string) => want === cwd && ((want = ""), true);

/** Says in the header of a chat that others work on the same project. */
export const Near = ({ c }: { c: { p: string; live: Any } }) => {
  const [v, again] = useLoad<{ cwd: string; who: Who[] }>(() => rpc("together_here", { p: c.p }), [c.p, c.live.status]);
  useOn("together", again, [c.p]);
  const n = v?.who.length || 0;
  if (!v || !n) return null;
  return <B i="agents" s={15} t={`Also working on ${nameOf(`:project:${v.cwd}`)}: ${v.who.map((w) => w.name).join(", ")}`} label={`${n} ${n === 1 ? "other" : "others"} here`} run={() => showAgents(v.cwd)} />;
};
