// A linked project: its files, where they are, its Git changes, and who works on it.
import { useEffect, useMemo, useRef, useState } from "react";
import { newTerm } from "./actions";
import { addRef } from "./chat";
import { Diff, paint } from "./md";
import { ask, confirm, get, go, menu, nameOf, open, rpc, toast, useOn, type Any, type MenuItem } from "./store";
import Together, { wanted } from "./together";
import { B, Empty, Icon, Pick, size, useLoad } from "./ui";

const join = (a: string, b: string) => (a ? `${a}/${b}` : b);
const up = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");

export default function Project({ cwd }: { cwd: string }) {
  const [git, again] = useLoad<Any>(() => rpc("git_status", { cwd }), [cwd]);
  const [view, setView] = useState<"files" | "git" | "agents">(() => (wanted(cwd) ? "agents" : "files"));
  const [near, look] = useLoad<Any>(() => rpc("together", { cwd }), [cwd]);
  useOn("together", look, [cwd]);
  useEffect(() => {
    const f = () => wanted(cwd) && setView("agents");
    addEventListener("project-agents", f);
    return () => removeEventListener("project-agents", f);
  }, [cwd]);
  const busy = near?.who?.filter((w: Any) => w.on).length;
  const [file, setFile] = useState("");
  const [eds] = useLoad<Any[]>(() => rpc("editors"), []);
  useEffect(() => {
    addEventListener("focus", again);
    return () => removeEventListener("focus", again);
  }, []); // eslint-disable-line
  const chat = async () => {
    const dir = get().tree.find((t) => t.k === "dir" && t.cwd === cwd)?.p;
    const p = await go(rpc<string>("chat_new", { dir: dir || "", name: "", opts: dir === undefined ? { cwd } : {} }));
    if (p) open(p);
  };
  const branch = async (b: string) => {
    if (b === "\0new") {
      const name = (await ask({ title: "New branch", value: "", input: true, ok: "Create and switch" }))?.trim();
      if (name) await go(rpc("git_switch", { cwd, branch: name, create: true }));
    } else await go(rpc("git_switch", { cwd, branch: b, create: false }));
    again();
  };
  return (
    <div className="project">
      <header className="head">
        <strong dir="auto">{nameOf(`:project:${cwd}`)}</strong>
        <div className="seg" role="group" aria-label="View">
          <button type="button" aria-pressed={view === "files"} onClick={() => setView("files")}>Files</button>
          <button type="button" aria-pressed={view === "git"} onClick={() => (setView("git"), again())}>Changes{git?.files?.length ? ` ${git.files.length}` : ""}</button>
          <button type="button" aria-pressed={view === "agents"} onClick={() => setView("agents")}>Agents{busy ? ` ${busy}` : ""}</button>
        </div>
        {git?.repo && <Pick label="Branch" value={git.branch} options={[...(git.branches || []).map((b: string) => [b, b] as [string, string]), ["\0new", "New branch…"]]} set={(b) => void branch(b)} />}
        {git?.track && <small title="Compared with the remote">{git.track}</small>}
        <span className="gap" />
        <B i="chat" t="New chat in this project" run={() => void chat()} />
        <B i="term" t="Terminal here" run={() => void newTerm(cwd)} />
        <B i="ext" t="Open in an editor" run={(e) => menu(e, (eds || []).map((x) => ({ label: x.name, run: () => void go(rpc("open_in", { editor: x.id, path: cwd })) })))} />
      </header>
      {view === "agents" ? <Together cwd={cwd} /> : view === "git" ? <Git cwd={cwd} git={git} again={again} show={(f) => (setFile(f), setView("files"))} /> : (
        <div className="split">
          <Files cwd={cwd} file={file} pick={setFile} eds={eds || []} changed={git?.files || []} />
          {file ? <Editor key={file} cwd={cwd} path={file} eds={eds || []} saved={again} /> : <Empty t="Pick a file to read or edit it. Drag one onto a chat to give it to an agent." />}
        </div>
      )}
    </div>
  );
}
const Files = ({ cwd, file, pick, eds, changed }: { cwd: string; file: string; pick: (p: string) => void; eds: Any[]; changed: Any[] }) => {
  const [dirs, setDirs] = useState<Record<string, Any[] | undefined>>({});
  const [openDirs, setOpen] = useState<Set<string>>(new Set([""]));
  const [q, setQ] = useState("");
  const [hits, setHits] = useState<string[]>([]);
  const load = (d: string) => go(rpc<Any[]>("fs_list", { cwd, path: d })).then((l) => l && setDirs((o) => ({ ...o, [d]: l })));
  const all = () => [...openDirs].forEach((d) => void load(d));
  useEffect(() => {
    all();
    addEventListener("focus", all);
    return () => removeEventListener("focus", all);
  }, [cwd, openDirs]); // eslint-disable-line
  useEffect(() => {
    if (!q.trim()) return setHits([]);
    const t = setTimeout(() => void rpc<string[]>("fs_find", { cwd, q: q.trim() }).then(setHits, () => {}), 160);
    return () => clearTimeout(t);
  }, [q, cwd]);
  const marks = useMemo(() => new Map(changed.map((f) => [f.p, f.x])), [changed]);
  const flip = (d: string) => setOpen((o) => { const n = new Set(o); if (!n.delete(d)) n.add(d); return n; });
  const name = async (title: string, value = "") => (await ask({ title, value, input: true, ok: "OK" }))?.trim().replace(/[<>:"\\|?*]/g, "");
  const abs = (p: string) => `${cwd.replace(/\\/g, "/")}/${p}`;
  const ctx = (e: React.MouseEvent, p: string, dir: boolean) => {
    const d = dir ? p : up(p);
    menu(e, [
      { label: "New file", icon: "file", run: () => void name("Name of the new file").then(async (n) => { if (n && (await go(rpc("fs_new", { cwd, path: join(d, n), dir: false }).then(() => true)))) (void load(d), pick(join(d, n))); }) },
      { label: "New folder", icon: "dir", run: () => void name("Name of the new folder").then(async (n) => { if (n) (await go(rpc("fs_new", { cwd, path: join(d, n), dir: true })), void load(d)); }) },
      ...(p ? (["-",
        { label: "Give it to a new chat", icon: "chat", run: () => void go(rpc<string>("chat_new", { dir: get().tree.find((t) => t.k === "dir" && t.cwd === cwd)?.p || "", name: `About ${p.split("/").pop()}`, opts: { cwd } })).then((c) => c && (open(c), setTimeout(() => addRef(c, { kind: dir ? "dir" : "file", path: abs(p) }), 500))) },
        ...eds.map((x) => ({ label: `Open in ${x.name}`, icon: "ext", run: () => void go(rpc("open_in", { editor: x.id, path: abs(p) })) })),
        { label: "Copy the path", icon: "copy", run: () => void navigator.clipboard.writeText(abs(p).replace(/\//g, "\\")) },
        "-",
        { label: "Rename", icon: "edit", run: () => void name("New name", p.split("/").pop()).then(async (n) => { if (n && n !== p.split("/").pop()) (await go(rpc("fs_rename", { cwd, path: p, to: join(up(p), n) })), void load(up(p)), file === p && pick("")); }) },
        { label: "Delete", icon: "trash", danger: true, run: () => void confirm(`Move “${p.split("/").pop()}” to the Recycle Bin?`, "This is a file of your project, not a copy. You can restore it from the Recycle Bin.", "Move to Recycle Bin").then(async (y) => { if (y) (await go(rpc("fs_delete", { cwd, path: p })), void load(up(p)), file === p && pick("")); }) },
      ] as MenuItem[]) : []),
    ]);
  };
  const row = (p: string, dir: boolean, n: number, label: string) => (
    <button key={p} type="button" className={`item ${p === file ? "on" : ""}`} style={{ paddingInlineStart: 8 + n * 14 }} draggable onDragStart={(e) => e.dataTransfer.setData("sy/abs", abs(p))} onClick={() => (dir ? flip(p) : pick(p))} onContextMenu={(e) => ctx(e, p, dir)}>
      <Icon n={dir ? (openDirs.has(p) ? "open" : "dir") : "file"} s={15} />
      <span dir="auto">{label}</span>
      {marks.has(p) && <b className="mark">{marks.get(p)}</b>}
    </button>
  );
  const walk = (d: string, n: number): React.ReactNode[] => (dirs[d] || []).filter((x) => x.n !== ".git").flatMap((x) => [row(join(d, x.n), x.d, n, x.n), ...(x.d && openDirs.has(join(d, x.n)) ? walk(join(d, x.n), n + 1) : [])]);
  return (
    <div className="files-col" onContextMenu={(e) => ctx(e, "", true)}>
      <input className="seek" dir="auto" value={q} placeholder="Find a file" aria-label="Find a file" onChange={(e) => setQ(e.target.value)} />
      <div className="tree">{q.trim() ? hits.map((p) => row(p, false, 0, p)) : walk("", 0)}</div>
    </div>
  );
};
const Editor = ({ cwd, path, eds, saved }: { cwd: string; path: string; eds: Any[]; saved: () => void }) => {
  const [d, again, err] = useLoad<{ text: string; m: number; abs: string }>(() => rpc("fs_read", { cwd, path }), [cwd, path]);
  const [text, put] = useState<string | null>(null);
  const pre = useRef<HTMLPreElement>(null);
  const dirty = text !== null && d && text !== d.text;
  const now = text ?? d?.text ?? "";
  const save = async () => {
    if (!dirty) return;
    try {
      await rpc("fs_save", { cwd, path, text, base: d.m });
    } catch (e) {
      if (String(e) !== "CONFLICT") return toast(String(e), true);
      if (!(await confirm("This file changed on disk", "Something else, such as an agent or your editor, saved it after you opened it. Saving now replaces that version.", "Replace it"))) return;
      if ((await go(rpc("fs_save", { cwd, path, text }).then(() => true))) === undefined) return;
    }
    again();
    put(null);
    saved();
  };
  if (err) return <div className="empty"><p>{err}</p>{eds.map((x) => <button type="button" key={x.id} onClick={() => void go(rpc<string>("fs_abs", { cwd, path }).then((p) => rpc("open_in", { editor: x.id, path: p })))}>Open in {x.name}</button>)}</div>;
  if (!d) return <div className="empty" />;
  return (
    <div className="edit-col" onKeyDown={(e) => { if (e.ctrlKey && e.key === "s") (e.preventDefault(), void save()); }}>
      <header className="head">
        <span dir="ltr" className="path">{path}</span>
        <small>{size(now.length)}</small>
        <span className="gap" />
        {dirty && <button type="button" onClick={() => put(null)}>Discard</button>}
        <button type="button" className={dirty ? "main" : ""} disabled={!dirty} title="Ctrl+S" onClick={() => void save()}>Save</button>
      </header>
      <div className="source" dir="ltr">
        <pre ref={pre} aria-hidden="true">{now.length < 120_000 ? paint(now, path.split(".").pop()) : now}{"\n"}</pre>
        <textarea spellCheck={false} aria-label={path} value={now} onChange={(e) => put(e.target.value)} onScroll={(e) => void (pre.current!.style.transform = `translate(${-e.currentTarget.scrollLeft}px,${-e.currentTarget.scrollTop}px)`)} />
      </div>
    </div>
  );
};
const X: Record<string, string> = { M: "Changed", A: "Added", D: "Deleted", R: "Renamed", "??": "New", U: "Conflict", UU: "Conflict", AM: "Added", MM: "Changed" };
const Git = ({ cwd, git, again, show }: { cwd: string; git: Any; again: () => void; show: (p: string) => void }) => {
  const [off, setOff] = useState<string[]>([]);
  const [at, setAt] = useState("");
  const [msg, setMsg] = useState("");
  const [diff] = useLoad<string>(() => (at ? rpc("git_diff", { cwd, path: at }) : Promise.resolve("")), [cwd, at, git]);
  if (!git) return <div className="empty" />;
  if (!git.repo) return <Empty t="This folder is not in a Git repository." />;
  const files: Any[] = git.files;
  const on = files.filter((f) => !off.includes(f.p)).map((f) => f.p);
  const commit = async () => {
    if ((await go(rpc<string>("git_commit", { cwd, files: on, message: msg }))) === undefined) return;
    toast(`Committed ${on.length} ${on.length === 1 ? "file" : "files"} to ${git.branch}`);
    setMsg("");
    setAt("");
    again();
  };
  return (
    <div className="split">
      <div className="files-col">
        <div className="tree">
          {files.map((f) => (
            <div key={f.p} className={`item ${at === f.p ? "on" : ""}`}>
              <input type="checkbox" aria-label={`Include ${f.p}`} checked={!off.includes(f.p)} onChange={() => setOff(off.includes(f.p) ? off.filter((x) => x !== f.p) : [...off, f.p])} />
              <button type="button" title={f.p} onClick={() => setAt(f.p)} onDoubleClick={() => show(f.p)}><span dir="ltr">{f.p}</span><b className="mark" title={X[f.x]}>{f.x}</b></button>
            </div>
          ))}
          {!files.length && <p className="hint">No changes since the last commit.</p>}
        </div>
        {files.length > 0 && (
          <form className="commit" onSubmit={(e) => (e.preventDefault(), void commit())}>
            <textarea rows={2} dir="auto" value={msg} placeholder="What changed?" aria-label="Commit message" onChange={(e) => setMsg(e.target.value)} />
            <button type="submit" className="main" disabled={!msg.trim() || !on.length}>Commit {on.length} {on.length === 1 ? "file" : "files"}</button>
          </form>
        )}
      </div>
      {at ? <div className="edit-col"><header className="head"><span className="path" dir="ltr">{at}</span><span className="gap" /><button type="button" onClick={() => show(at)}>Open the file</button></header><div className="scroll">{diff ? <Diff text={diff} /> : <p className="hint">Nothing to compare.</p>}</div></div> : <Empty t="Pick a file to see what changed." />}
    </div>
  );
};
