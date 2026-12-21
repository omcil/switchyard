// One conversation: live state, messages, permission questions and the message box.
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { addItems, Crew, folded, Join, Speaking, Strip, Who } from "./group";
import { Diff, Md } from "./md";
import { busyKeys, ask, b64, confirm, dirOf, fail, feature, get, go, kindOf, media, menu, nameOf, on, open, remove, renameTo, rpc, toast, use, useOpt, type Any, type MenuItem } from "./store";
import { Near } from "./together";
import { B, copy, Icon, Lamp, num, Pick, secs, Text, useLoad, useTick, when } from "./ui";

// ---------------------------------------------------------------- live data

export class Chat {
  id = "";
  meta: Any = null;
  messages: Any[] = [];
  live: Any = { status: "idle", pending: [], queue: [], info: {} };
  cwd = "";
  err = "";
  v = 0;
  users = 0;
  private subs = new Set<() => void>();
  private frame = 0;
  private again = 0;
  /** `m` names one member of a group, whose answer is followed while it is written. */
  constructor(public p: string, public m = "") {}
  get key() {
    return keyOf(this.p, this.m);
  }
  get group() {
    return !!this.meta?.members;
  }
  sub = (f: () => void) => (this.subs.add(f), () => void this.subs.delete(f));
  ping = () => {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.v++;
      this.subs.forEach((f) => f());
    });
  };
  load = async () => {
    try {
      const d = await rpc("chat_open", { p: this.p, m: this.m });
      Object.assign(this, { id: d.id, meta: d.meta, messages: d.messages, live: d.live, cwd: d.cwd, err: "" });
    } catch (e) {
      this.err = String(e);
    }
    this.ping();
  };
  private resync() {
    clearTimeout(this.again);
    this.again = window.setTimeout(this.load, 60);
  }
  take(d: Any) {
    const l = this.live;
    if (d.t === "meta") {
      const moved = this.meta?.cwd !== d.meta.cwd;
      this.meta = d.meta;
      if (moved) void this.load();
    } else if (d.t === "reload") return this.resync();
    else if (d.t === "msg") {
      if (!this.messages.some((m) => m.id === d.m.id)) this.messages = [...this.messages, d.m];
      if (l.turn?.id === d.m.id) this.live = { ...l, turn: null };
    } else if (d.t === "live") {
      if (d.live.seq >= (l.seq ?? 0)) this.live = d.live;
    } else if (d.t === "delta" || d.t === "block") {
      if (d.seq <= l.seq) return;
      // A gap means an event was missed, so read the whole state again.
      if (d.seq !== l.seq + 1 || !l.turn) return this.resync();
      const blocks = [...l.turn.blocks];
      if (d.t === "block") blocks[d.i] = d.b;
      else blocks[d.i] = blocks[d.i] ? { ...blocks[d.i], s: blocks[d.i].s + d.s } : { t: d.k, s: d.s };
      this.live = { ...l, seq: d.seq, turn: { ...l.turn, blocks } };
    }
    this.ping();
  }
}
const keyOf = (p: string, m: string) => (m ? `${p}\n${m}` : p);
const all = new Map<string, Chat>();
on("chat", (d) => [...all.values()].find((c) => c.id === d.id)?.take(d));
on("moved", ({ from, to }) => {
  for (const c of [...all.values()]) {
    const p = c.p === from ? to : c.p.startsWith(from + "/") ? to + c.p.slice(from.length) : c.p;
    if (p !== c.p) (all.delete(c.key), (c.p = p), all.set(c.key, c));
  }
});
/** Every place that shows a chat shares this one object, so a session is never doubled. */
export const useChat = (p: string, m = "") => {
  let c = all.get(keyOf(p, m));
  if (!c) all.set(keyOf(p, m), (c = new Chat(p, m)));
  useSyncExternalStore(c.sub, () => c.v);
  useEffect(() => {
    if (c.users++ === 0) void c.load();
    return () => {
      c.users--;
      // Kept for a moment so switching tabs is instant, then released.
      setTimeout(() => c.users === 0 && all.get(c.key) === c && all.delete(c.key), 30_000);
    };
  }, [c]);
  return c;
};
export const addRef = (p: string, r: Any) => dispatchEvent(new CustomEvent("sy-ref", { detail: { p, r } }));

// ---------------------------------------------------------------- messages

const CLASS_ICON: Any = { read: "eye", terminal: "eye", edit: "edit", exec: "term", net: "web", make: "plus", other: "bolt" };
const Tool = memo(({ b }: { b: Any }) => {
  const [show, put] = useState(false);
  return (
    <div className={`tool ${b.status}`}>
      <button type="button" aria-expanded={show} onClick={() => put(!show)}>
        <Icon n={CLASS_ICON[b.class] || "bolt"} s={14} />
        <span dir="auto">{b.title || b.name || "Tool"}</span>
        <i className={`lamp ${{ run: "running", ok: "done", err: "error", stop: "idle" }[b.status as string]}`} />
      </button>
      {show && (
        <div className="tool-in">
          {b.diff && (
            <>
              <small>{b.diff.path}</small>
              <Diff text={[...(b.diff.old || "").split("\n").filter(Boolean).map((l: string) => "-" + l), ...(b.diff.new || "").split("\n").map((l: string) => "+" + l)].join("\n")} />
            </>
          )}
          {b.in && !b.diff && <pre dir="ltr">{b.in}</pre>}
          {b.out && <pre dir="auto">{b.out}</pre>}
          {!b.in && !b.out && !b.diff && <small>Nothing to show</small>}
        </div>
      )}
    </div>
  );
});
export const Blocks = memo(({ bs, live }: { bs: Any[]; live?: boolean }) => {
  // Steps that follow each other fold into one line once the answer is done.
  const out: Any[] = [];
  for (const b of bs) {
    const g = out.at(-1);
    if (b.t === "tool" && g?.t === "tools") g.items.push(b);
    else out.push(b.t === "tool" ? { t: "tools", items: [b] } : b);
  }
  return out.map((b, i) =>
    b.t === "text" ? <Md key={i} text={b.s} /> : b.t === "think" ? <Think key={i} s={b.s} live={live && i === out.length - 1} /> : b.t === "note" ? <p key={i} className="aside" dir="auto">{b.s}</p> : <Tools key={i} items={b.items} live={live && i === out.length - 1} />,
  );
});
const Tools = ({ items, live }: { items: Any[]; live?: boolean }) => {
  const [show, put] = useState(false);
  if (items.length < 4 || show || live) return <div className="tools">{(live && !show ? items.slice(-5) : items).map((b) => <Tool key={b.id} b={b} />)}</div>;
  const bad = items.filter((x) => x.status === "err").length;
  return (
    <button type="button" className="fold" onClick={() => put(true)}>
      <Icon n="right" s={13} />
      {items.length} steps{bad ? `, ${bad} failed` : ""}
    </button>
  );
};
const Think = ({ s, live }: { s: string; live?: boolean }) => (
  <details className="think">
    <summary>{live ? "Thinking…" : "Thinking"}</summary>
    <p dir="auto">{s}</p>
  </details>
);
const Files = ({ c, m }: { c: Chat; m: Any }) => {
  const [diff, put] = useState<[string, string] | null>(null);
  const [undone, flip] = useState(false);
  const act = async (redo: boolean) => {
    const r = await go(rpc("chat_undo", { p: c.p, id: m.id, redo }));
    if (!r) return;
    flip(!redo);
    toast(r.kept.length ? `${r.done.length} put back. Left alone because they changed since: ${r.kept.join(", ")}` : `${r.done.length} ${r.done.length === 1 ? "file" : "files"} ${redo ? "changed again" : "put back"}`, r.kept.length > 0);
  };
  return (
    <div className="files">
      <header>
        <span>
          {m.files.length} {m.files.length === 1 ? "file" : "files"} changed
        </span>
        {m.files.some((f: Any) => !f.with) && (
          <button type="button" title={m.files.some((f: Any) => f.with) ? "Files that others changed at the same time are left alone" : undefined} onClick={() => void act(undone)}>
            <Icon n={undone ? "redo" : "undo"} s={14} />
            {undone ? "Redo" : "Undo"}
          </button>
        )}
      </header>
      {m.files.slice(0, 40).map((f: Any) => (
        <div key={f.p}>
          <button type="button" className="line" onClick={() => (diff?.[0] === f.p ? put(null) : void go(rpc("chat_diff", { p: c.p, id: m.id, path: f.p })).then((d) => d !== undefined && put([f.p, d])))}>
            <b>{f.x}</b>
            <span>{f.p}{f.with && <small> · also changed by {f.with.join(", ")}</small>}</span>
            <ins>+{f.add}</ins>
            <del>-{f.del}</del>
          </button>
          {diff?.[0] === f.p && <Diff text={diff![1]} />}
        </div>
      ))}
    </div>
  );
};
export const providerName = (id: string) => (id === "group" ? "Group" : "") || get().providers?.find((p) => p.id === id)?.name || id || "No provider";
const Message = memo(({ c, m, last, busy }: { c: Chat; m: Any; last: boolean; busy: boolean }) => {
  const text = () => (m.role === "user" ? m.text : (m.blocks || []).filter((b: Any) => b.t === "text").map((b: Any) => b.s).join("\n\n"));
  const redo = async () => {
    const i = c.messages.findIndex((x) => x.id === m.id);
    const u = m.role === "user" ? m : c.messages.slice(0, i).findLast((x) => x.role === "user");
    if (!u) return;
    if (i < c.messages.length - 1 && !(await confirm("Answer again from here?", "The messages after this one are removed from the chat. Files are not changed.", "Answer again"))) return;
    await go(rpc("chat_cut", { p: c.p, id: u.id }).then(() => rpc("chat_send", { p: c.p, text: u.text, files: u.files, refs: u.refs, skills: u.skills })));
  };
  const edit = async () => {
    const t = await ask({ title: "Edit and send again", value: m.text, input: true, ok: "Send", text: "Messages after this one are removed from the chat. Files are not changed." });
    if (t?.trim()) await go(rpc("chat_cut", { p: c.p, id: m.id }).then(() => rpc("chat_send", { p: c.p, text: t, files: m.files, refs: m.refs, skills: m.skills })));
  };
  const u = m.usage || {};
  if (m.role === "event")
    return (
      <div className="event">
        <p dir="auto">{m.names ? `${m.names.join(", ")} had nothing to add` : m.text}</p>
        {m.files?.length > 0 && <Files c={c} m={m} />}
      </div>
    );
  return (
    <article className={`msg ${m.role}`}>
      {m.from && <small className="from">{m.from}</small>}
      {m.by && <Who name={m.name} provider={m.provider} />}
      {m.role === "user" ? (
        <>
          <div className="bubble" dir="auto">{m.text}</div>
          {(m.files?.length > 0 || m.refs?.length > 0 || m.skills?.length > 0) && (
            <div className="chips">
              {m.files?.map((f: string) => <Chip key={f} file={f} />)}
              {m.refs?.map((r: Any) => <span key={r.path} className="chip">@{nameOf(r.path)}</span>)}
              {m.skills?.map((s: string) => <span key={s} className="chip">/{skillName(s)}</span>)}
            </div>
          )}
        </>
      ) : (
        <Blocks bs={m.blocks || []} />
      )}
      {m.error && !m.stopped && <p className="problem" role="alert" dir="auto">{m.error}</p>}
      {m.stopped && <p className="aside">Stopped</p>}
      {m.files?.length > 0 && m.role === "assistant" && <Files c={c} m={m} />}
      <footer>
        <B i="copy" s={15} t="Copy" run={() => void copy(text()).then(() => toast("Copied"))} />
        {!busy && m.role === "user" && <B i="edit" s={15} t="Edit and send again" run={() => void edit()} />}
        {!busy && m.role === "assistant" && <B i="retry" s={15} t="Answer again" run={() => void redo()} />}
        {m.role === "assistant" && <B i="note" s={15} t="Save as a note" run={() => void go(rpc("create", { dir: dirOf(c.p), name: `${nameOf(c.p)} answer`, ext: ".md", text: text() })).then((p) => p && open(p))} />}
        {m.role === "assistant" && (
          <span className={`meta ${last ? "show" : ""}`} title={when(m.ts)}>
            {m.ms > 0 && secs(m.ms)}
            {(u.in || u.out) > 0 && ` · ${num((u.in || 0) + (u.cached || 0))} in, ${num(u.out || 0)} out`}
            {u.cost > 0 && ` · $${u.cost.toFixed(u.cost < 0.1 ? 4 : 2)}`}
          </span>
        )}
      </footer>
    </article>
  );
});
const skillName = (p: string) => (/SKILL\.md$/i.test(p) ? p.replace(/\\/g, "/").split("/").at(-2)! : nameOf(p.replace(/\\/g, "/")));
const Chip = ({ file, drop }: { file: string; drop?: () => void }) => (
  <span className="chip" title={file}>
    {kindOf(file) === "image" ? <img src={media(file)} alt="" /> : <Icon n="file" s={13} />}
    <span dir="auto">{file.replace(/\\/g, "/").split("/").pop()}</span>
    {drop && <B i="x" s={12} t="Remove" run={drop} />}
  </span>
);

// ---------------------------------------------------------------- permission questions

const Request = ({ c, r }: { c: Chat; r: Any }) => {
  const [ans, put] = useState<Any>({});
  const [why, setWhy] = useState("");
  const send = (x: Any) => void go(rpc("chat_answer", { p: c.p, id: r.id, ans: { class: r.class, ...x } }));
  if (r.kind === "question")
    return (
      <form className="request" onSubmit={(e) => (e.preventDefault(), send({ ok: true, answers: ans }))}>
        {r.name && <small dir="auto">{r.name} asks</small>}
        {r.questions?.map((q: Any) => (
          <fieldset key={q.question}>
            <legend dir="auto">{q.question}</legend>
            {q.options?.map((o: Any) => {
              const now: string[] = (ans[q.question] || "").split(", ").filter(Boolean);
              const on = now.includes(o.label);
              return (
                <label key={o.label} className="option">
                  <input type={q.multiSelect ? "checkbox" : "radio"} name={q.question} checked={on} onChange={() => put({ ...ans, [q.question]: q.multiSelect ? (on ? now.filter((x) => x !== o.label) : [...now, o.label]).join(", ") : o.label })} />
                  <span dir="auto">
                    {o.label}
                    <small>{o.description}</small>
                  </span>
                </label>
              );
            })}
            <input dir="auto" placeholder="Or write your own answer" onChange={(e) => put({ ...ans, [q.question]: e.target.value })} />
          </fieldset>
        ))}
        <div className="acts">
          <button type="button" onClick={() => send({ ok: false })}>Skip</button>
          <button type="submit" className="main" disabled={!r.questions?.every((q: Any) => ans[q.question])}>Answer</button>
        </div>
      </form>
    );
  const plan = r.kind === "plan";
  return (
    <div className="request" role="group" aria-label={r.name ? `${r.name}: ${r.title}` : r.title}>
      {r.name && <small dir="auto">{r.name} asks</small>}
      <strong dir="auto">{r.title}</strong>
      {r.detail && (plan ? <Md text={r.detail} /> : <pre dir="auto">{r.detail}</pre>)}
      <input dir="auto" value={why} placeholder={plan ? "What should change in the plan?" : "Say why not, or what to do instead"} onChange={(e) => setWhy(e.target.value)} />
      <div className="acts">
        <button type="button" onClick={() => send({ ok: false, text: why })}>{plan ? "Keep planning" : "Deny"}</button>
        {!plan && r.class !== "other" && <button type="button" title="Until this chat's provider or folder changes, or the app closes" onClick={() => send({ ok: true, always: true })}>Allow from now on</button>}
        <button type="button" className="main" onClick={() => send({ ok: true })}>{plan ? "Approve the plan" : "Allow once"}</button>
      </div>
    </div>
  );
};

// ---------------------------------------------------------------- message box

const drafts = new Map<string, { text: string; files: string[]; refs: Any[]; skills: string[] }>();
const blank = () => ({ text: "", files: [] as string[], refs: [] as Any[], skills: [] as string[] });
const load = (p: string) => drafts.get(p) || (() => { try { return { ...blank(), ...JSON.parse(localStorage.getItem("draft:" + p) || "{}") }; } catch { return blank(); } })();
type Sug = { icon: string; label: string; about?: string; take: () => void };

function Box({ c, small }: { c: Chat; small?: boolean }) {
  const [d, setD] = useState(() => load(c.p));
  const [pop, setPop] = useState<{ ch: string; q: string; from: number } | null>(null);
  const [sugs, setSugs] = useState<Sug[]>([]);
  const [sel, setSel] = useState(0);
  const [over, setOver] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const tree = use((s) => s.tree);
  const voice = useOpt("voice");
  const busy = c.live.status !== "idle";
  const put = (x: Partial<typeof d>) => setD((o: Any) => ({ ...o, ...x }));
  useEffect(() => {
    drafts.set(c.p, d);
    const t = setTimeout(() => (d.text || d.files.length ? localStorage.setItem("draft:" + c.p, JSON.stringify(d)) : localStorage.removeItem("draft:" + c.p)), 400);
    return () => clearTimeout(t);
  }, [d, c.p]);
  useEffect(() => {
    const f = (e: Event) => {
      const x = (e as CustomEvent).detail;
      if (x.p !== c.p) return;
      setD((o: Any) => (x.r.kind === "mention" ? { ...o, text: `${o.text}${!o.text || /\s$/.test(o.text) ? "" : " "}@${x.r.path} ` } : x.r.kind === "file!" ? { ...o, files: [...o.files, x.r.path] } : x.r.kind === "text" ? { ...o, text: (o.text ? o.text + "\n\n" : "") + x.r.text } : { ...o, refs: [...o.refs.filter((r: Any) => r.path !== x.r.path), x.r] }));
      ref.current?.focus();
    };
    addEventListener("sy-ref", f);
    return () => removeEventListener("sy-ref", f);
  }, [c.p]);
  useLayoutEffect(() => {
    const t = ref.current!;
    t.style.height = "0";
    t.style.height = `${Math.min(t.scrollHeight, small ? 130 : 260)}px`;
  }, [d.text, small]);

  // @ finds things in the workspace and project, / finds skills and actions.
  useEffect(() => {
    if (!pop) return setSugs([]);
    let on = true;
    const cut = (x: Partial<typeof d>) => {
      const t = ref.current!;
      put({ text: d.text.slice(0, pop.from) + d.text.slice(t.selectionStart), ...x });
      setPop(null);
      t.focus();
    };
    const q = pop.q.toLowerCase();
    void (async () => {
      let out: Sug[] = [];
      if (pop.ch === "@") {
        const name = (n: string, about: string): Sug => ({ icon: n === "all" ? "people" : "chat", label: n, about, take: () => { const at = pop.from + n.length + 2; cut({ text: `${d.text.slice(0, pop.from)}@${n} ${d.text.slice(ref.current!.selectionStart).trimStart()}` }); setTimeout(() => ref.current?.setSelectionRange(at, at)); } });
        if (c.group) out.push(...c.meta.members.map((m: Any) => name(m.name, `Asks this agent. ${providerName(m.provider)}`)), ...(c.meta.members.length > 1 ? [name("all", "Asks everyone once")] : []));
        out = out.filter((s) => s.label.toLowerCase().includes(q));
        if (/^https?:\/\/\S+$/.test(pop.q)) out.push({ icon: "web", label: pop.q, about: "Read this web page", take: () => cut({ refs: [...d.refs, { kind: "web", path: pop.q }] }) });
        out.push(...tree.filter((t) => t.p !== c.p && t.p.toLowerCase().includes(q)).slice(0, 12).map((t) => ({ icon: t.k, label: nameOf(t.p), about: dirOf(t.p), take: () => cut({ refs: [...d.refs.filter((r: Any) => r.path !== t.p), { kind: t.k, path: t.p }] }) })));
        if (c.cwd && q) {
          const f = await rpc<string[]>("fs_find", { cwd: c.cwd, q }).catch(() => []);
          out.push(...f.slice(0, 14).map((x) => ({ icon: "file", label: x.split("/").pop()!, about: dirOf(x), take: () => cut({ refs: [...d.refs, { kind: "file", path: `${c.cwd.replace(/\\/g, "/")}/${x}` }] }) })));
        }
      } else {
        const act: [string, string, () => void][] = [
          ["clear", "Start over in this chat. The old messages are kept on disk.", () => void go(rpc("chat_clear", { p: c.p }))],
          ["stop", "Stop the answer", () => void go(rpc("chat_stop", { p: c.p }))],
          ...(c.group ? [] : [["terminal", "Open this chat in its own terminal app", () => void openTerm(c)] as [string, string, () => void]]),
          ["export", "Save this chat as Markdown", () => void exportChat(c)],
        ];
        out = act.filter((a) => a[0].includes(q)).map(([l, a, f]) => ({ icon: "bolt", label: l, about: a, take: () => (cut({}), f()) }));
        const sk = await rpc<Any[]>("skills", { cwd: c.cwd }).catch(() => []);
        out.push(...sk.filter((s) => `${s.name} ${s.about}`.toLowerCase().includes(q)).sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q))).slice(0, 30).map((s) => ({ icon: "book", label: s.name, about: s.about || s.source, take: () => cut({ skills: [...d.skills.filter((x: string) => x !== s.path), s.path] }) })));
      }
      if (on) (setSugs(out), setSel(0));
    })();
    return () => void (on = false);
  }, [pop]); // eslint-disable-line

  const type = (t: HTMLTextAreaElement) => {
    put({ text: t.value });
    const before = t.value.slice(0, t.selectionStart);
    const m = before.match(/(^|\s)([@/])([^\s@]*)$/);
    const ok = m && (m[2] === "@" || before.trimStart() === m[2] + m[3]);
    setPop(ok ? { ch: m![2]!, q: m![3]!, from: before.length - m![3]!.length - 1 } : null);
  };
  const addFiles = async (fs: Iterable<File>) => {
    for (const f of fs) {
      if (f.size > 25e6) { toast(`${f.name} is larger than 25 MB`, true); continue; }
      const r = await go(rpc("put", { dir: "Attachments", name: f.name || `Pasted ${Date.now()}.png`, b64: await b64(f) }));
      if (r) setD((o: Any) => ({ ...o, files: [...o.files, r.abs] }));
    }
  };
  const send = () => {
    if (!d.text.trim() && !d.files.length && !d.refs.length) return;
    const x = d;
    setD(blank());
    setPop(null);
    rpc("chat_send", { p: c.p, text: x.text.trim() || "See the attached items.", files: x.files, refs: x.refs, skills: x.skills }).catch((e) => (setD(x), fail(e)));
  };
  return (
    <form
      className={`box ${over ? "over" : ""}`}
      onSubmit={(e) => (e.preventDefault(), send())}
      onDragOver={(e) => (e.preventDefault(), e.stopPropagation(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        setOver(false);
        const p = e.dataTransfer.getData("sy/path");
        const a = e.dataTransfer.getData("sy/abs");
        if (p) put({ refs: [...d.refs.filter((r: Any) => r.path !== p), { kind: get().tree.find((t) => t.p === p)?.k || kindOf(p), path: p }] });
        else if (a) put({ refs: [...d.refs, { kind: "file", path: a }] });
        else void addFiles(e.dataTransfer.files);
      }}
    >
      {sugs.length > 0 && (
        <div className="sugs" role="listbox">
          {sugs.map((s, i) => (
            <button key={i} type="button" role="option" aria-selected={i === sel} className={i === sel ? "on" : ""} ref={(e) => { if (i === sel) e?.scrollIntoView({ block: "nearest" }); }} onMouseDown={(e) => (e.preventDefault(), s.take())}>
              <Icon n={s.icon} s={15} />
              <span dir="auto">{s.label}</span>
              <small dir="auto">{s.about}</small>
            </button>
          ))}
        </div>
      )}
      {d.files.length + d.refs.length + d.skills.length > 0 && (
        <div className="chips">
          {d.files.map((f: string) => <Chip key={f} file={f} drop={() => put({ files: d.files.filter((x: string) => x !== f) })} />)}
          {d.refs.map((r: Any) => <span key={r.path} className="chip" title={r.path}>@{r.kind === "web" ? r.path : nameOf(r.path)}<B i="x" s={12} t="Remove" run={() => put({ refs: d.refs.filter((x: Any) => x !== r) })} /></span>)}
          {d.skills.map((s: string) => <span key={s} className="chip">/{skillName(s)}<B i="x" s={12} t="Remove" run={() => put({ skills: d.skills.filter((x: string) => x !== s) })} /></span>)}
        </div>
      )}
      <textarea
        ref={ref}
        dir="auto"
        rows={1}
        value={d.text}
        aria-label="Message"
        placeholder={c.group ? (busy ? "Say something. They see it on their next turn." : "Write to the group. @name asks one agent, @all asks everyone.") : busy ? "Add a follow-up. It is sent when this answer is done." : "Ask for something. @ adds context, / runs a skill."}
        onChange={(e) => type(e.target)}
        onBlur={() => setTimeout(() => setPop(null), 150)}
        onPaste={(e) => {
          if (e.clipboardData.files.length) (e.preventDefault(), void addFiles(e.clipboardData.files));
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (sugs.length) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") return e.preventDefault(), setSel((sel + (e.key === "ArrowDown" ? 1 : -1) + sugs.length) % sugs.length);
            if (e.key === "Enter" || e.key === "Tab") return e.preventDefault(), sugs[sel]!.take();
            if (e.key === "Escape") return e.preventDefault(), e.stopPropagation(), setPop(null);
          }
          if (e.key === "Enter" && !e.shiftKey) (e.preventDefault(), send());
          if (e.key === "Escape" && busy) void go(rpc("chat_stop", { p: c.p }));
        }}
      />
      <div className="bar">
        <B i="clip" t="Attach files" run={() => void go(rpc<string[]>("pick", { what: "files" })).then((f) => f?.length && put({ files: [...d.files, ...f] }))} />
        {feature("voice") && <Voice mode={voice?.mode} say={(t) => put({ text: (d.text ? d.text + " " : "") + t })} focus={() => ref.current?.focus()} />}
        <Selectors c={c} small={small} />
        <span className="gap" />
        {busy && <B i="stop" t={c.group ? "Stop the whole group" : "Stop"} label={c.group && "Stop"} keys="Esc" cls="stop" run={() => void go(rpc("chat_stop", { p: c.p }))} />}
        <button type="submit" className="send" aria-label={busy && !c.group ? "Send after this answer" : "Send"} title={busy && !c.group ? "Send after this answer" : "Send  Enter"} disabled={!d.text.trim() && !d.files.length && !d.refs.length}>
          <Icon n="send" />
        </button>
      </div>
    </form>
  );
}
/** Windows voice typing, or a recording handed to a speech program the user chose. */
export const Voice = ({ mode, say, focus }: { mode?: string; say: (t: string) => void; focus: () => void }) => {
  const rec = useRef<(() => void) | null>(null);
  const [on, put] = useState(false);
  const record = async () => {
    if (rec.current) return rec.current();
    const s = await go(navigator.mediaDevices.getUserMedia({ audio: true }));
    if (!s) return;
    const r = new MediaRecorder(s);
    const parts: Blob[] = [];
    r.ondataavailable = (e) => parts.push(e.data);
    r.onstop = async () => {
      s.getTracks().forEach((t) => t.stop());
      rec.current = null;
      put(false);
      const wav = await toWav(new Blob(parts));
      const t = await go(rpc<string>("transcribe", { b64: await b64(wav) }));
      if (t) say(t);
    };
    r.start();
    put(true);
    rec.current = () => r.stop();
  };
  return <B i="mic" t={on ? "Stop recording" : "Speak"} on={on} run={() => (mode === "command" ? void record() : (focus(), setTimeout(() => void go(rpc("voice")), 60)))} />;
};
export async function toWav(b: Blob) {
  const a = await new AudioContext({ sampleRate: 16000 }).decodeAudioData(await b.arrayBuffer());
  const x = a.getChannelData(0);
  const v = new DataView(new ArrayBuffer(44 + x.length * 2));
  const s = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  (s(0, "RIFF"), v.setUint32(4, 36 + x.length * 2, true), s(8, "WAVEfmt "), v.setUint32(16, 16, true), v.setUint16(20, 1, true), v.setUint16(22, 1, true), v.setUint32(24, 16000, true), v.setUint32(28, 32000, true), v.setUint16(32, 2, true), v.setUint16(34, 16, true), s(36, "data"), v.setUint32(40, x.length * 2, true));
  x.forEach((f, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, f)) * 32767, true));
  return new Blob([v.buffer], { type: "audio/wav" });
}

export const MODES: [string, string, string][] = [
  ["read", "Read only", "Looks, plans and answers. Changes nothing."],
  ["ask", "Ask first", "Asks before it edits files or runs commands."],
  ["edits", "Edits", "Edits files in the project on its own. Asks before commands."],
  ["full", "Full access", "Edits and runs commands without asking."],
];
const modelCache = new Map<string, Any>();
export const useModels = (provider: string) => {
  const [m, put] = useState<Any>(modelCache.get(provider));
  useEffect(() => {
    put(modelCache.get(provider));
    if (!provider || modelCache.has(provider)) return;
    let on = true;
    rpc("models", { id: provider }).then((x) => (modelCache.set(provider, x), on && put(x)), () => {});
    return () => void (on = false);
  }, [provider]);
  return [m, async () => { const x = await go(rpc("models", { id: provider, refresh: true })); if (x) (modelCache.set(provider, x), put(x)); }] as const;
};
/** Chooses a model from a long list by typing. */
export const ModelPick = ({ provider, value, set }: { provider: string; value: string; set: (v: string) => void }) => {
  const [m, refresh] = useModels(provider);
  const [open, put] = useState(false);
  const [q, setQ] = useState("");
  const list: Any[] = m?.models || [];
  const words = q.toLowerCase().split(/\s+/);
  const hits = list.filter((x) => words.every((w) => `${x.id} ${x.name}`.toLowerCase().includes(w))).slice(0, 120);
  const label = value ? list.find((x) => x.id === value)?.name || value : "Default model";
  return (
    <div className="pop-wrap" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && put(false)}>
      <button type="button" className="pick" aria-haspopup="listbox" aria-expanded={open} onClick={() => (put(!open), setQ(""))} title={label}>
        <span>{label}</span>
        <Icon n="down" s={12} />
      </button>
      {open && (
        <div className="pop models" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), put(false))}>
          <div className="pop-top">
            <input autoFocus value={q} placeholder="Find or type a model" aria-label="Find a model" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") (e.preventDefault(), set(hits[0]?.id || q), put(false)); }} />
            <B i="retry" s={15} t="Ask the provider again" run={() => void refresh()} />
          </div>
          <div className="pop-list" role="listbox">
            {!q && <button type="button" role="option" aria-selected={!value} onClick={() => (set(""), put(false))}>Default model</button>}
            {hits.map((x) => (
              <button type="button" role="option" aria-selected={x.id === value} className={x.id === value ? "on" : ""} key={x.id} onClick={() => (set(x.id), put(false))}>
                <span>{x.name || x.id}</span>
                {x.name && x.name !== x.id && <small>{x.id}</small>}
              </button>
            ))}
            {!m && <p>Asking {providerName(provider)}…</p>}
            {m && !hits.length && <p>{q ? "Press Enter to use this name" : "This provider gave no list. Type a model name."}</p>}
          </div>
        </div>
      )}
    </div>
  );
};
const Selectors = ({ c, small }: { c: Chat; small?: boolean }) => {
  const providers = use((s) => s.providers);
  const [m] = useModels(c.meta?.provider || "");
  if (!c.meta || c.group) return null;
  const put = (patch: Any) => void go(rpc("chat_set", { p: c.p, patch }));
  const efforts: Any[] = c.live.info?.efforts || m?.efforts || [];
  const provs = (providers || []).filter((p) => p.ready || p.id === c.meta.provider).map((p) => [p.id, p.name] as [string, string]);
  const mode = async (v: string) => {
    if (v === "full" && !(await confirm("Give this chat full access?", `It can change any file and run any command in ${c.cwd} and beyond, without asking you.`, "Give full access"))) return;
    put({ permission: v });
  };
  return (
    <div className="picks">
      <Pick label="Provider" value={c.meta.provider} options={provs} set={(provider) => put({ provider })} />
      <ModelPick provider={c.meta.provider} value={c.meta.model} set={(model) => put({ model })} />
      {!small && efforts.length > 0 && <Pick label="Thinking effort" value={c.meta.effort || ""} options={[["", "Default effort"], ...efforts.map((e) => [e.id, e.name] as [string, string])]} set={(effort) => put({ effort })} />}
      <Pick cls={`mode ${c.meta.permission}`} label={MODES.find((x) => x[0] === c.meta.permission)?.[2] || "Permission"} value={c.meta.permission} options={MODES.map((x) => [x[0], x[1]])} set={(v) => void mode(v)} />
    </div>
  );
};

// ---------------------------------------------------------------- the whole chat

const openTerm = async (c: Chat) => {
  const t = await go(rpc("chat_term", { p: c.p }));
  if (t) open(`:term:${t.id}`);
};
const asText = (c: Chat) => `# ${nameOf(c.p)}\n\n` + c.messages.map((m) => m.role === "event" ? `*${m.text}*` : `**${m.role === "user" ? "You" : m.name || providerName(m.provider)}** (${when(m.ts)})\n\n${m.role === "user" ? m.text : (m.blocks || []).filter((b: Any) => b.t === "text").map((b: Any) => b.s).join("\n\n")}`).join("\n\n---\n\n");
const exportChat = async (c: Chat) => {
  const p = await go(rpc("save_as", { name: `${nameOf(c.p)}.md`, text: asText(c) }));
  if (p) toast("Saved");
};
export const chatMenu = (c: Chat, panel: (p: string) => void): MenuItem[] => [
  { label: "Instructions and folder", icon: "gear", run: () => panel("info") },
  { label: "Own copy of the project", icon: "branch", run: () => panel("iso") },
  ...(c.meta?.assistant ? [] : [{ label: "Add an agent", icon: "people", sub: addItems(c) }]),
  ...(c.group ? [{ label: "Members", icon: "people", run: () => panel("crew") }] : [{ label: "Open in its terminal app", icon: "term", run: () => void openTerm(c) }]),
  { label: "Open in a new window", icon: "win", run: () => open(c.p, "window") },
  "-",
  { label: "Duplicate settings", icon: "copy", run: () => void go(rpc<string>("duplicate", { p: c.p })).then((p) => p && open(p)) },
  { label: "Save as Markdown", icon: "save", run: () => void exportChat(c) },
  { label: "Start over", icon: "retry", run: () => void confirm("Start over in this chat?", "The chat becomes empty. The old messages stay on disk in the vault's .switchyard/chats/earlier folder.", "Start over").then((y) => y && go(rpc("chat_clear", { p: c.p }))) },
  { label: "Move to trash", icon: "trash", danger: true, run: () => void remove(c.p) },
];
export default function ChatView({ p, small, focus }: { p: string; small?: boolean; focus?: boolean }) {
  const c = useChat(p);
  const [count, more] = useState(small ? 12 : 40);
  const [panel, setPanel] = useState("");
  const [find, setFind] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const busy = c.live.status !== "idle";
  useTick(1000, c.live.status === "running");
  useLayoutEffect(() => {
    const el = list.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  });
  useEffect(() => {
    const el = list.current;
    if (!el) return;
    const o = new ResizeObserver(() => stick.current && (el.scrollTop = el.scrollHeight));
    o.observe(el);
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    if (focus) setTimeout(() => busyKeys() || list.current?.parentElement?.querySelector("textarea")?.focus(), 80);
  }, [focus, p]);
  const shown = useMemo(() => {
    const q = find?.trim().toLowerCase();
    return folded(q ? c.messages.filter((m) => JSON.stringify([m.name, m.text, m.blocks?.map((b: Any) => b.s)]).toLowerCase().includes(q)) : c.messages.slice(-count));
  }, [c.messages, count, find]);
  if (c.err) return <div className="empty"><p>{c.err}</p></div>;
  if (!c.meta) return <div className="empty" />;
  const info = c.live.info || {};
  const lastU = c.messages.findLast((m) => m.usage?.ctx)?.usage;
  const full = lastU?.max && !c.group ? Math.min(100, (lastU.ctx / lastU.max) * 100) : 0;
  return (
    <section className={`chat ${small ? "small" : ""}`} aria-label={`Chat ${nameOf(p)}`} onKeyDown={(e) => { if (e.ctrlKey && e.key === "f" && !small) (e.preventDefault(), setFind("")); }}>
      <header className="head">
        <Lamp s={c.live.status} state={c.meta.state} />
        <Title p={p} />
        {full > 0 && (
          <span className="ctx" title={`${num(lastU.ctx)} of ${num(lastU.max)} tokens of context used`}>
            <i style={{ width: `${full}%` }} className={full > 85 ? "hot" : ""} />
          </span>
        )}
        {info.limit?.status && info.limit.status !== "allowed" && <span className="warn" title={info.limit.resets ? `Resets ${when(info.limit.resets)}` : ""}>Near the usage limit</span>}
        {c.meta.iso && <B i="branch" s={15} t={`Works in its own copy on ${c.meta.iso.branch}`} label="Own copy" run={() => setPanel(panel === "iso" ? "" : "iso")} />}
        <Near c={c} />
        {!small && <B i="search" t="Find in this chat" keys="Ctrl+F" run={() => setFind(find === null ? "" : null)} />}
        <B i="more" t="More" run={(e) => menu(e, chatMenu(c, setPanel))} />
      </header>
      {find !== null && (
        <div className="find">
          <input autoFocus dir="auto" value={find} placeholder="Find in this chat" aria-label="Find in this chat" onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setFind(null)} />
          <small>{find ? `${shown.length} found` : ""}</small>
          <B i="x" t="Close" s={14} run={() => setFind(null)} />
        </div>
      )}
      {c.group && <Strip c={c} small={small} panel={() => setPanel(panel === "crew" ? "" : "crew")} />}
      {panel === "crew" && c.group && <Crew c={c} close={() => setPanel("")} />}
      {panel === "info" && <Info c={c} close={() => setPanel("")} />}
      {panel === "iso" && <Iso c={c} close={() => setPanel("")} />}
      <div className="list" ref={list} tabIndex={-1} onScroll={(e) => { const t = e.currentTarget; stick.current = t.scrollHeight - t.scrollTop - t.clientHeight < 60; }}>
        {!find && c.messages.length > count && (
          <button type="button" className="fold mid" onClick={() => ((stick.current = false), more(count + 60))}>
            Show {Math.min(60, c.messages.length - count)} earlier messages
          </button>
        )}
        {shown.map((m, i) => <Message key={m.id} c={c} m={m} last={i === shown.length - 1} busy={busy} />)}
        {c.messages.every((m) => m.role === "event") && !busy && <Start c={c} small={small} />}
        {c.live.turn && (
          <article className="msg assistant" aria-busy="true">
            <Blocks bs={c.live.turn.blocks} live />
            {!c.live.pending.length && <p className="now"><Lamp s="running" /> {c.live.turn.blocks.length ? "Working" : `Waiting for ${providerName(c.meta.provider)}`} · {secs(Math.floor((Date.now() - c.live.started) / 1000) * 1000)}</p>}
          </article>
        )}
        {c.group && info.now?.map((x: Any) => <Speaking key={x.id} c={c} id={x.id} />)}
        {c.group && c.live.status === "running" && !info.now?.length && <p className="now"><Lamp s="running" /> Working</p>}
        {c.live.status === "queued" && !c.group && <p className="now"><Lamp s="queued" /> Waiting for a free place. The limit is in Settings.</p>}
        {c.live.pending.map((r: Any) => <Request key={r.id} c={c} r={r} />)}
        {c.live.queue.map((q: Any) => <div key={q.id} className="queued"><span dir="auto">{q.text}</span><B i="x" s={14} t="Don't send" run={() => void go(rpc("chat_unqueue", { p: c.p, id: q.id }))} /></div>)}
      </div>
      <Box key={c.id} c={c} small={small} />
    </section>
  );
}
export const Title = ({ p }: { p: string }) => {
  const [v, put] = useState<string | null>(null);
  if (v === null) return <button type="button" className="title" dir="auto" title="Rename" onDoubleClick={() => put(nameOf(p))} onKeyDown={(e) => e.key === "Enter" && put(nameOf(p))}>{nameOf(p)}</button>;
  const save = () => (put(null), void (v.trim() && renameTo(p, v)));
  return <input className="title" dir="auto" autoFocus value={v} aria-label="Name" onFocus={(e) => e.target.select()} onChange={(e) => put(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === "Enter") save(); if (e.key === "Escape") (e.stopPropagation(), put(null)); }} />;
};
const Start = ({ c, small }: { c: Chat; small?: boolean }) => {
  const ready = use((s) => s.providers)?.find((p) => p.id === c.meta.provider);
  if (c.group && !c.meta.members.length)
    return (
      <div className="start">
        <p>Choose who joins. You can add and remove agents at any time, and pick the same one twice.</p>
        <Join c={c} />
      </div>
    );
  return (
    <div className="start">
      {c.group && <p>@name asks one agent and @all asks everyone once. Without a name they take turns until nobody has anything to add. There is no limit on turns or tokens, so press Stop when you have enough.</p>}
      <p>{c.meta.assistant ? "Ask for anything in this workspace: make notes, cards, canvases or workflows, or start other agents." : `${c.group ? "They all work" : `${providerName(c.meta.provider)} works`} in`}</p>
      {!c.meta.assistant && <code dir="ltr">{c.cwd}</code>}
      {ready && !ready.ready && <p className="problem">{ready.name} isn't ready: {ready.note.toLowerCase()}. <button type="button" onClick={() => open(":settings:providers")}>Open provider settings</button></p>}
      {!small && !c.meta.assistant && <button type="button" onClick={() => void go(rpc<string[]>("pick", { what: "folder", title: "Folder to work in" })).then((f) => f?.[0] && go(rpc("chat_set", { p: c.p, patch: { cwd: f[0] } })))}>Use another folder</button>}
    </div>
  );
};
const Info = ({ c, close }: { c: Chat; close: () => void }) => {
  const [skills] = useLoad<Any[]>(() => rpc("skills", { cwd: c.cwd }), [c.cwd]);
  const put = (patch: Any) => void go(rpc("chat_set", { p: c.p, patch }));
  const on: string[] = c.meta.skills || [];
  return (
    <div className="panel">
      <header><strong>Chat settings</strong><B i="x" t="Close" s={14} run={close} /></header>
      <label className="field"><span>Standing instructions<small>{c.group ? "Every member gets these" : "Sent with every new session of this chat"}</small></span><Text rows={4} value={c.meta.instructions || ""} set={(instructions) => put({ instructions })} /></label>
      <label className="field"><span>Works in</span><span className="row"><Text value={c.meta.cwd || ""} placeholder={c.cwd} set={(cwd) => put({ cwd })} /><button type="button" onClick={() => void go(rpc<string[]>("pick", { what: "folder" })).then((f) => f?.[0] && put({ cwd: f[0] }))}>Choose</button></span></label>
      {!c.group && <label className="field row"><span>Workspace tools<small>{c.meta.noTools && c.meta.noTools === c.meta.provider ? "This agent does not take them, so this chat works without them" : "Lets this agent make notes, cards and canvases, and start other agents"}</small></span><input type="checkbox" className="switch" checked={c.meta.tools ?? (c.meta.assistant || get().providers?.find((p) => p.id === c.meta.provider)?.kind !== "http")} onChange={(e) => put({ tools: e.target.checked })} /></label>}
      <label className="field row"><span>Mute notifications</span><input type="checkbox" className="switch" checked={!!c.meta.mute} onChange={(e) => put({ mute: e.target.checked })} /></label>
      {skills && skills.length > 0 && <details><summary>Always-on skills ({on.length})</summary><div className="checks">{skills.map((s) => <label key={s.path} title={s.about}><input type="checkbox" checked={on.includes(s.path)} onChange={() => put({ skills: on.includes(s.path) ? on.filter((x) => x !== s.path) : [...on, s.path] })} /> {s.name} <small>{s.source}</small></label>)}</div></details>}
    </div>
  );
};
/** The chat's own Git worktree: see what changed there and bring chosen files back. */
const Iso = ({ c, close }: { c: Chat; close: () => void }) => {
  const iso = c.meta.iso;
  const [r, again, err] = useLoad<Any>(() => (iso ? rpc("iso_review", { p: c.p }) : Promise.resolve(null)), [!!iso, c.messages.length, iso?.applied]);
  const [off, setOff] = useState<string[]>([]);
  const [diff, put] = useState<[string, string] | null>(null);
  const files: Any[] = r?.files || [];
  const chosen = files.filter((f) => !off.includes(f.p)).map((f) => f.p);
  const end = async () => {
    try {
      await rpc("iso_end", { p: c.p });
    } catch (e) {
      if (String(e) !== "DIRTY") return fail(e);
      if (await confirm("Throw away the changes in this copy?", "Some changes were neither brought in nor committed. They will be lost.", "Throw them away")) await go(rpc("iso_end", { p: c.p, discard: true }));
    }
  };
  return (
    <div className="panel">
      <header><strong>Own copy of the project</strong>{iso && <B i="retry" s={14} t="Refresh" run={again} />}<B i="x" t="Close" s={14} run={close} /></header>
      {!iso ? (
        <>
          <p>The agent works in a Git worktree on its own branch, so your folder stays as it is. You look at the changes and bring in the files you want.</p>
          <button type="button" className="main" onClick={() => void go(rpc("chat_isolate", { p: c.p }))}>Make a copy</button>
        </>
      ) : (
        <>
          <p><code>{iso.branch}</code> from <code>{iso.repo}</code></p>
          {err && <p className="problem">{err}</p>}
          {files.length === 0 ? <p>No new changes.</p> : files.map((f) => (
            <div key={f.p}>
              <div className="line">
                <input type="checkbox" aria-label={`Include ${f.p}`} checked={!off.includes(f.p)} onChange={() => setOff(off.includes(f.p) ? off.filter((x) => x !== f.p) : [...off, f.p])} />
                <button type="button" onClick={() => (diff?.[0] === f.p ? put(null) : void go(rpc("iso_diff", { p: c.p, path: f.p })).then((d) => d !== undefined && put([f.p, d])))}><b>{f.x}</b> <span>{f.p}</span> <ins>+{f.add}</ins> <del>-{f.del}</del></button>
              </div>
              {diff?.[0] === f.p && <Diff text={diff![1]} />}
            </div>
          ))}
          <div className="acts">
            <button type="button" onClick={() => void end()}>Remove the copy</button>
            <button type="button" disabled={!files.length} onClick={() => void ask({ title: "Commit in the copy", input: true, value: nameOf(c.p), ok: "Commit" }).then((message) => message && go(rpc("iso_commit", { p: c.p, message })).then((t) => t && (toast("Committed on " + iso.branch), again())))}>Commit on its branch</button>
            <button type="button" className="main" disabled={!chosen.length} onClick={() => void go(rpc("iso_apply", { p: c.p, files: chosen }).then(() => (toast(`Brought in ${chosen.length} ${chosen.length === 1 ? "file" : "files"}`), again())))}>Bring in {chosen.length || ""} {chosen.length === 1 ? "file" : "files"}</button>
          </div>
        </>
      )}
    </div>
  );
};
