// The window: sidebar, tabs, the open item, the side panel and everything that floats above them.
import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { ACTIONS, here, keyFor, linkProject, newCard, newFlow, newTerm, newWeb, nextChat, onKey, toggleDock } from "./actions";
import { MODES } from "./chat";
import { askAbout, Guard, ItemView } from "./items";
import { useLook } from "./look";
import { activePath, b64, close, create, dirOf, feature, get, go, kindOf, layout, loadProviders, loadTree, menu, moveTab, nameOf, open, remove, renameItem, rpc, set, setOpt, toast, use, useOpt, type Any, type Item, type MenuItem, type Row } from "./store";
import { ago, B, Grip, Icon, iconFor, Lamp, Menu, Pick, Question, stamp, Toasts } from "./ui";

const Palette = lazy(() => import("./palette"));

export function App() {
  const side = use((s) => s.side);
  const dock = use((s) => s.dock);
  const bare = use((s) => s.bare);
  const palette = use((s) => s.palette);
  const animated = useOpt("appearance.animated");
  const ready = useOpt("general.onboarded");
  useLook();
  useEffect(() => {
    addEventListener("keydown", onKey);
    // Files dropped outside a drop target must not replace the app with the file.
    const stop = (e: DragEvent) => e.preventDefault();
    addEventListener("dragover", stop);
    addEventListener("drop", stop);
    void loadProviders();
    return () => (removeEventListener("keydown", onKey), removeEventListener("dragover", stop), removeEventListener("drop", stop));
  }, []);
  return (
    <div className={`app ${bare ? "bare" : ""}`}>
      <div className={`wall ${animated ? "moving" : ""}`} aria-hidden="true" />
      {side.open && !bare && (
        <aside className="side" style={{ width: side.w }}>
          <Guard><Side /></Guard>
          <Grip w={side.w} side="r" set={(w) => layout({ side: { ...side, w: Math.max(190, Math.min(520, w)) } })} />
        </aside>
      )}
      <main className="mid-col">
        {!bare && <Guard><Tabs /></Guard>}
        <Guard><Stage /></Guard>
      </main>
      {dock.open && !bare && (
        <aside className="dock" style={{ width: dock.w }} aria-label="Side panel">
          <Grip w={dock.w} side="l" set={(w) => layout({ dock: { ...dock, w: Math.max(280, Math.min(innerWidth * 0.65, w)) } })} />
          <Guard><Dock what={dock.what} /></Guard>
        </aside>
      )}
      {palette !== null && <Guard><Suspense><Palette key={palette} first={palette} /></Suspense></Guard>}
      {ready === false && <Guard><Welcome /></Guard>}
      <PhoneAsk />
      <Question />
      <Menu />
      <Toasts />
    </div>
  );
}

// ---------------------------------------------------------------- tabs and the open item

const NEW: () => MenuItem[] = () => [
  { label: "Chat", icon: "chat", keys: "Ctrl+N", run: () => void create("chat", here()) },
  { label: "Group chat", icon: "people", run: () => void create("group", here()) },
  { label: "Note", icon: "note", keys: "Ctrl+Alt+N", run: () => void create("note", here()) },
  { label: "Canvas", icon: "canvas", run: () => void create("canvas", here()) },
  { label: "Card", icon: "card", run: () => void newCard() },
  { label: "Focus view", icon: "focus", run: () => void create("focus", here()) },
  ...(feature("flow") ? [{ label: "Workflow", icon: "flow", run: () => void newFlow() }] : []),
  ...(feature("sketch") ? [{ label: "Sketch", icon: "sketch", run: () => void create("sketch", here()) }] : []),
  "-",
  ...(feature("web") ? [{ label: "Web page", icon: "web", keys: "Ctrl+L", run: () => void newWeb() }] : []),
  ...(feature("term") ? [{ label: "Terminal", icon: "term", keys: "Ctrl+`", run: () => void newTerm() }, { label: "Linked terminals", icon: "terms", run: () => void create("terms", here()) }] : []),
  { label: "Folder", icon: "dir", run: () => void create("dir", here()).then((p) => void (p && renameItem(p))) },
  { label: "Project folder", icon: "link", run: () => void linkProject() },
];
const TabView = memo(({ id, p, on }: { id: string; p: string; on: boolean }) => {
  const row = use((s) => s.rows[p]);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (on) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [on]);
  const ctx = (e: React.MouseEvent) => {
    const tabs = get().tabs;
    const file = !p.startsWith(":");
    menu(e, [
      { label: "Close", icon: "x", keys: "Ctrl+W", run: () => close(id) },
      { label: "Close the others", off: tabs.length < 2, run: () => tabs.filter((t) => t.id !== id).forEach((t) => close(t.id)) },
      "-",
      { label: "Open in the side panel", icon: "dock", run: () => (close(id), layout({ dock: { ...get().dock, open: true, what: p } })) },
      { label: "Open in a new window", icon: "win", run: () => open(p, "window") },
      { label: "Focus on all open tabs", icon: "focus", off: tabs.length < 2, run: () => open(`:focus:tiles|${tabs.map((t) => t.p).filter((x) => !x.startsWith(":") || x.startsWith(":web") || x.startsWith(":term")).join("|")}`) },
      ...(file ? (["-", { label: "Rename", icon: "edit", run: () => void renameItem(p) }, { label: "Move to trash", icon: "trash", danger: true, run: () => void remove(p) }] as MenuItem[]) : []),
    ]);
  };
  return (
    <div
      ref={ref}
      className={`tab ${on ? "on" : ""}`}
      draggable
      onDragStart={(e) => (e.dataTransfer.setData("sy/tab", id), e.dataTransfer.setData("sy/path", p))}
      onDragOver={(e) => e.dataTransfer.types.includes("sy/tab") && e.preventDefault()}
      onDrop={(e) => { const t = e.dataTransfer.getData("sy/tab"); if (t) (e.preventDefault(), moveTab(t, id)); }}
      onAuxClick={(e) => e.button === 1 && close(id)}
      onContextMenu={ctx}
    >
      <button type="button" role="tab" aria-selected={on} title={p.startsWith(":") ? nameOf(p) : p} onClick={() => set({ active: id })}>
        {row ? <Lamp s={row.status} state={row.state} /> : <Icon n={iconFor(p)} s={15} />}
        <span dir="auto">{nameOf(p)}</span>
      </button>
      <B i="x" t={`Close ${nameOf(p)}`} s={12} run={() => close(id)} />
    </div>
  );
});
const Tabs = () => {
  const tabs = use((s) => s.tabs);
  const active = use((s) => s.active);
  const side = use((s) => s.side);
  const dock = use((s) => s.dock);
  return (
    <div className="tabs">
      {!side.open && <B i="side" t="Show the sidebar" keys="Ctrl+B" run={() => layout({ side: { ...side, open: true } })} />}
      <div className="tab-row" role="tablist" onWheel={(e) => void (e.currentTarget.scrollLeft += e.deltaY + e.deltaX)}>
        {tabs.map((t) => <TabView key={t.id} id={t.id} p={t.p} on={t.id === active} />)}
        <B i="plus" t="New" run={(e) => menu(e, NEW())} />
      </div>
      <B i="star" t="Workspace assistant" keys="Ctrl+Shift+A" on={dock.open && dock.what === "assistant"} run={() => toggleDock("assistant")} />
      <B i="dock" t="Side panel" keys="Ctrl+Shift+B" on={dock.open} run={() => toggleDock()} />
    </div>
  );
};
/** Pages and cards stay loaded for a few tab switches, so they don't lose their place. */
const stays = (p: string) => /^:(web|plugin|focus)/.test(p) || (!p.startsWith(":") && ["web", "card", "focus"].includes(kindOf(p)));
const Stage = () => {
  const tabs = use((s) => s.tabs);
  const active = use((s) => s.active);
  const recent = useRef<string[]>([]);
  const now = tabs.find((t) => t.id === active);
  if (active) recent.current = [active, ...recent.current.filter((x) => x !== active)].slice(0, 5);
  useEffect(() => {
    void rpc("title", { t: now ? nameOf(now.p) : "" });
    const read = () => now && document.hasFocus() && get().inbox.some((i) => !i.read && i.target === now.p) && void rpc("inbox_read", { target: now.p });
    read();
    addEventListener("focus", read);
    return () => removeEventListener("focus", read);
  }, [now?.p]); // eslint-disable-line
  const shown = tabs.filter((t) => t.id === active || (stays(t.p) && recent.current.includes(t.id)));
  if (!now) return <Blank />;
  return (
    <div className="stage">
      {shown.map((t) => (
        <div key={t.id} className="page" role="tabpanel" hidden={t.id !== active} aria-label={nameOf(t.p)}>
          <ItemView p={t.p} active={t.id === active} />
        </div>
      ))}
    </div>
  );
};
const Blank = () => (
  <div className="blank">
    {(["chat", "note", "canvas", "search"] as const).map((id) => {
      const a = ACTIONS.find((a) => a.id === id)!;
      return (
        <button key={id} type="button" onClick={a.run}>
          <Icon n={a.icon} />
          <span>{a.name}</span>
          <kbd>{keyFor(a)}</kbd>
        </button>
      );
    })}
  </div>
);

// ---------------------------------------------------------------- side panel

const Dock = ({ what }: { what: string }) => {
  const rows = use((s) => s.rows);
  const bot = useMemo(() => Object.values(rows).find((r) => r.assistant), [rows]);
  const p = what === "assistant" ? bot?.p : what;
  const recent = Object.values(rows).filter((r) => !r.assistant).sort((a, b) => (b.last || 0) - (a.last || 0)).slice(0, 8);
  const go2 = (w: string) => layout({ dock: { ...get().dock, what: w } });
  const pick = (e: React.MouseEvent) => menu(e, [
    { label: "Workspace assistant", icon: "star", on: what === "assistant", run: () => go2("assistant") },
    ...(activePath() ? [{ label: `This tab: ${nameOf(activePath())}`, icon: iconFor(activePath()), run: () => go2(activePath()) }] : []),
    ...(recent.length ? (["-", ...recent.map((r) => ({ label: nameOf(r.p), icon: "chat", on: what === r.p, run: () => go2(r.p) }))] as MenuItem[]) : []),
  ]);
  const start = () => void go(rpc<string>("chat_new", { dir: "", name: "Assistant", opts: { assistant: true, permission: "ask" } }));
  return (
    <>
      <header className="dock-head">
        <button type="button" className="b" onClick={pick}>
          <Icon n={what === "assistant" ? "star" : iconFor(what)} s={15} />
          <span dir="auto">{what === "assistant" ? "Assistant" : nameOf(what)}</span>
          <Icon n="down" s={12} />
        </button>
        <span className="gap" />
        {p && <B i="open" t="Open in a tab" s={15} run={() => open(p)} />}
        <B i="x" t="Close the side panel" s={15} run={() => toggleDock()} />
      </header>
      {p ? <div className="page"><ItemView p={p} small active /></div> : <div className="empty"><p>The assistant can make notes, cards, canvases and workflows here, and start other agents for you.</p><button type="button" className="main" onClick={start}>Start the assistant</button></div>}
    </>
  );
};

// ---------------------------------------------------------------- sidebar

const Side = () => {
  const vault: string = useOpt("vault") || "";
  const inbox = use((s) => s.inbox).filter((i) => !i.read).length;
  const mascot = useOpt("appearance.mascot");
  const active = use((s) => s.tabs.find((t) => t.id === s.active)?.p || "");
  const name = vault.replace(/\\/g, "/").split("/").pop() || "Workspace";
  const top = (e: React.MouseEvent) => menu(e, [
    { label: "Open another vault", icon: "dir", run: () => void openVault() },
    { label: "Show in File Explorer", icon: "ext", run: () => void go(rpc("open_in", { editor: "explorer", path: vault })) },
    { label: "Export a backup", icon: "save", run: () => void backup() },
    { label: "Storage", icon: "stats", run: () => open(":settings:storage") },
  ]);
  const nav: [string, string, string, number?][] = [[":inbox", "inbox", "Inbox", inbox], [":agents", "agents", "Agents"], ...(feature("flow") ? [[":schedules", "clock", "Schedules"] as [string, string, string]] : []), [":stats", "stats", "Statistics"], [":trash", "trash", "Trash"], [":settings", "gear", "Settings"]];
  return (
    <>
      <header className="side-head">
        <button type="button" className="b vault" title={vault} onClick={top}>
          <span dir="auto">{name}</span>
          <Icon n="down" s={12} />
        </button>
        <span className="gap" />
        <B i="search" t="Search" keys="Ctrl+K" run={() => set({ palette: "" })} />
        <B i="plus" t="New" run={(e) => menu(e, NEW())} />
      </header>
      <Working />
      <Tree />
      <nav className="side-foot" aria-label="Workspace">
        {mascot !== false && <Mascot />}
        {nav.map(([p, i, t, n]) => (
          <B key={p} i={i} t={n ? `${t}, ${n} new` : t} on={active === p || active.startsWith(p + ":")} label={n ? <em>{n > 99 ? "99+" : n}</em> : undefined} cls="nav" run={() => open(p)} />
        ))}
      </nav>
    </>
  );
};
export const openVault = async () => {
  const f = (await go(rpc<string[]>("pick", { what: "folder", title: "Folder for the vault" })))?.[0];
  if (f && (await go(rpc("vault_open", { path: f }).then(() => true)))) (open("Home.canvas"), toast("Vault opened"));
};
export const backup = async () => {
  const f = (await go(rpc<string[]>("pick", { what: "save", title: "Save the backup", name: `Switchyard backup ${stamp(Date.now()).slice(0, 10)}.zip`, ext: ["zip"] })))?.[0];
  if (!f) return;
  toast("Making the backup…");
  const n = await go(rpc<number>("vault_export", { to: f, chats: true }));
  if (n !== undefined) toast(`Backup saved with ${n} files`);
};
/** Agents that are busy or need an answer, always in sight. */
const Working = () => {
  const rows = use((s) => s.rows);
  const busy = Object.values(rows).filter((r) => r.status !== "idle");
  if (!busy.length) return null;
  const rank = (r: Row) => (r.status === "waiting" ? 0 : r.status === "running" ? 1 : 2);
  return (
    <section className="working" aria-label="Agents at work">
      {busy.sort((a, b) => rank(a) - rank(b)).slice(0, 8).map((r) => (
        <button key={r.p} type="button" className="line" onClick={() => open(r.p)}>
          <Lamp s={r.status} />
          <span dir="auto">{nameOf(r.p)}</span>
          <small>{r.status === "waiting" ? "needs you" : r.status === "queued" ? "in line" : ago(r.started)}</small>
        </button>
      ))}
    </section>
  );
};
const Mascot = () => {
  const rows = use((s) => s.rows);
  const all = Object.values(rows);
  const s = all.some((r) => r.status === "waiting") ? "waiting" : all.some((r) => r.status === "running") ? "running" : "idle";
  const say = { waiting: "Someone needs you", running: "Agents are at work", idle: "All quiet" }[s];
  return (
    <button type="button" className={`mascot ${s}`} title={say} aria-label={say} onClick={nextChat}>
      <svg viewBox="0 0 20 30" width="16" height="24" aria-hidden="true">
        <path d="M10 22v6M5 28.500h10" />
        <rect x="3" y="2" width="14" height="20" rx="7" />
        <circle className="l1" cx="10" cy="8.500" r="3" />
        <circle className="l2" cx="10" cy="16" r="3" />
      </svg>
    </button>
  );
};

// ---------------------------------------------------------------- the tree of items

const openDirs = new Set<string>(JSON.parse(localStorage.getItem("dirs") || "[]"));
const itemMenu = (e: React.MouseEvent, t: Item, many: string[], again: () => void) => {
  const dir = t.k === "dir";
  if (many.length > 1) {
    return menu(e, [
      { label: "Focus", icon: "focus", run: () => open(`:focus:tiles|${many.join("|")}`) },
      { label: `Move ${many.length} items to trash`, icon: "trash", danger: true, run: () => void (async () => { for (const p of many) await remove(p); })() },
    ]);
  }
  const into = dir ? t.p : dirOf(t.p);
  menu(e, [
    ...(dir ? [] : ([{ label: "Open", icon: "open", run: () => open(t.p) }, { label: "Open in a new window", icon: "win", run: () => open(t.p, "window") }, { label: "Open in the side panel", icon: "dock", run: () => layout({ dock: { ...get().dock, open: true, what: t.p } }) }, { label: "Place on the open canvas", icon: "canvas", run: () => void import("./canvas").then((m) => m.placeItem(t.p)) }, ...(t.k !== "chat" ? [{ label: "Ask an agent about this", icon: "chat", run: () => void askAbout(t.p) }] : []), "-"] as MenuItem[])),
    { label: "New here", icon: "plus", sub: [["chat", "Chat"], ["group", "Group chat"], ["note", "Note"], ["canvas", "Canvas"], ["card", "Card"], ["focus", "Focus view"], ["flow", "Workflow"], ["sketch", "Sketch"], ["terms", "Linked terminals"], ["dir", "Folder"]].filter(([k]) => feature(k === "terms" ? "term" : k!)).map(([k, l]) => ({ label: l!, icon: k === "group" ? "people" : k!, run: () => { openDirs.add(into); again(); void (k === "card" ? newCard(into) : k === "flow" ? newFlow(into) : create(k!, into)); } })) },
    ...(dir && t.cwd ? ([{ label: "Project files and Git", icon: "branch", run: () => open(`:project:${t.cwd}`) }, { label: "Terminal here", icon: "term", run: () => void newTerm(t.cwd) }, { label: "Unlink the project", icon: "x", run: () => void go(rpc("link", { p: t.p, cwd: "" })) }] as MenuItem[]) : dir ? [{ label: "Link to a project folder", icon: "link", run: () => void linkProject(t.p) }] : []),
    "-",
    { label: "Rename", icon: "edit", keys: "F2", run: () => void renameItem(t.p) },
    ...(dir ? [] : [{ label: "Duplicate", icon: "copy", run: () => void go(rpc<string>("duplicate", { p: t.p })).then((p) => p && open(p)) }]),
    { label: "Show in File Explorer", icon: "ext", run: () => void go(rpc<string>("abs", { p: t.p }).then((path) => rpc("open_in", { editor: "explorer", path }))) },
    "-",
    { label: "Move to trash", icon: "trash", keys: "Del", danger: true, run: () => void remove(t.p) },
  ]);
};
export const moveInto = async (from: string, dir: string) => {
  if (dirOf(from) === dir || from === dir || dir.startsWith(from + "/")) return;
  await go(rpc("rename", { from, to: (dir ? dir + "/" : "") + from.split("/").pop() }));
};
export const addFiles = async (fs: Iterable<File>, dir: string) => {
  for (const f of fs) await go(rpc("put", { dir, name: f.name, b64: await b64(f) }));
};
const Tree = () => {
  const tree = use((s) => s.tree);
  const active = use((s) => s.tabs.find((t) => t.id === s.active)?.p || "");
  const [, bump] = useState(0);
  const [many, setMany] = useState<string[]>([]);
  const [over, setOver] = useState<string | null>(null);
  const again = () => (localStorage.setItem("dirs", JSON.stringify([...openDirs])), bump((x) => x + 1));
  const box = useRef<HTMLDivElement>(null);
  const kids = useMemo(() => {
    const m = new Map<string, Item[]>();
    for (const t of tree) (m.get(dirOf(t.p)) || m.set(dirOf(t.p), []).get(dirOf(t.p))!).push(t);
    for (const l of m.values()) l.sort((a, b) => Number(b.k === "dir") - Number(a.k === "dir"));
    return m;
  }, [tree]);
  // Folders open by themselves when the item in front is inside them.
  useEffect(() => {
    if (!active || active.startsWith(":")) return;
    let d = dirOf(active);
    let n = 0;
    while (d) {
      if (!openDirs.has(d)) (openDirs.add(d), n++);
      d = dirOf(d);
    }
    if (n) again();
  }, [active]); // eslint-disable-line
  const rows: [Item, number][] = [];
  const walk = (d: string, n: number) => {
    for (const t of kids.get(d) || []) {
      rows.push([t, n]);
      if (t.k === "dir" && openDirs.has(t.p)) walk(t.p, n + 1);
    }
  };
  walk("", 0);
  const flip = (p: string) => (openDirs.has(p) ? openDirs.delete(p) : openDirs.add(p), again());
  const drop = async (e: React.DragEvent, dir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setOver(null);
    const p = e.dataTransfer.getData("sy/path");
    if (p && !p.startsWith(":")) await moveInto(p, dir);
    else if (e.dataTransfer.files.length) await addFiles(e.dataTransfer.files, dir);
  };
  const key = (e: React.KeyboardEvent, t: Item) => {
    const all = [...box.current!.querySelectorAll<HTMLElement>(".item")];
    const i = all.indexOf(e.currentTarget as HTMLElement);
    if (e.key === "ArrowDown") all[i + 1]?.focus();
    else if (e.key === "ArrowUp") all[i - 1]?.focus();
    else if (e.key === "ArrowRight" && t.k === "dir" && !openDirs.has(t.p)) flip(t.p);
    else if (e.key === "ArrowLeft" && t.k === "dir" && openDirs.has(t.p)) flip(t.p);
    else if (e.key === "F2") void renameItem(t.p);
    else if (e.key === "Delete") void remove(t.p);
    else return;
    e.preventDefault();
  };
  return (
    <div className={`tree ${over === "" ? "over" : ""}`} ref={box} role="tree" aria-label="Items" onDragOver={(e) => (e.preventDefault(), setOver(""))} onDragLeave={() => setOver(null)} onDrop={(e) => void drop(e, "")} onContextMenu={(e) => menu(e, NEW())}>
      {rows.map(([t, n]) => (
        <TreeRow
          key={t.p}
          t={t}
          n={n}
          on={t.p === active}
          many={many.includes(t.p)}
          opened={t.k === "dir" && openDirs.has(t.p)}
          over={over === t.p}
          run={(e) => {
            if (e.ctrlKey) return setMany(many.includes(t.p) ? many.filter((x) => x !== t.p) : [...(many.length || t.p === active || !active || active.startsWith(":") ? many : [active]), t.p]);
            setMany([]);
            t.k === "dir" ? flip(t.p) : open(t.p);
          }}
          ctx={(e) => itemMenu(e, t, many.includes(t.p) ? many : [], again)}
          key2={(e) => key(e, t)}
          enter={() => t.k === "dir" && setOver(t.p)}
          drop={(e) => void drop(e, t.k === "dir" ? t.p : dirOf(t.p))}
        />
      ))}
      {!tree.length && <p className="hint">Nothing here yet. Press + to make something.</p>}
    </div>
  );
};
const TreeRow = ({ t, n, on, many, opened, over, run, ctx, key2, enter, drop }: { t: Item; n: number; on: boolean; many: boolean; opened: boolean; over: boolean; run: (e: React.MouseEvent) => void; ctx: (e: React.MouseEvent) => void; key2: (e: React.KeyboardEvent) => void; enter: () => void; drop: (e: React.DragEvent) => void }) => {
  const row = use((s) => s.rows[t.p]);
  const busy = row && (row.status !== "idle" || row.state === "error");
  return (
    <button
      type="button"
      role="treeitem"
      aria-selected={on || many}
      aria-expanded={t.k === "dir" ? opened : undefined}
      aria-level={n + 1}
      className={`item ${on ? "on" : ""} ${many ? "many" : ""} ${over ? "over" : ""}`}
      style={{ paddingInlineStart: 8 + n * 14 }}
      title={t.cwd ? `Linked to ${t.cwd}` : undefined}
      draggable
      onDragStart={(e) => e.dataTransfer.setData("sy/path", t.p)}
      onDragOver={(e) => (e.preventDefault(), e.stopPropagation(), enter())}
      onDrop={drop}
      onClick={run}
      onAuxClick={(e) => e.button === 1 && t.k !== "dir" && open(t.p, "back")}
      onContextMenu={ctx}
      onKeyDown={key2}
    >
      {busy ? <Lamp s={row.status} state={row.state} /> : <Icon n={t.k === "dir" && opened ? "open" : row?.members != null ? "people" : t.k} s={15} />}
      <span dir="auto">{nameOf(t.p)}</span>
      {t.cwd && <Icon n="link" s={12} />}
    </button>
  );
};

// ---------------------------------------------------------------- first start, and phones that knock

const Welcome = () => {
  const providers = use((s) => s.providers);
  const vault: string = useOpt("vault") || "";
  const general = useOpt<Any>("general") || {};
  const ready = providers?.filter((p) => p.ready) || [];
  const provider = general.provider || ready[0]?.id || "";
  const pick = async () => {
    const f = (await go(rpc<string[]>("pick", { what: "folder", title: "Folder for your items" })))?.[0];
    if (f) await go(rpc("vault_open", { path: f }));
  };
  const done = async () => {
    await setOpt("general", { provider, onboarded: true });
    await loadTree();
    if (get().tree.some((t) => t.p === "Home.canvas")) open("Home.canvas");
  };
  return (
    <div className="veil">
      <form className="dialog welcome" role="dialog" aria-modal="true" aria-label="Set up Switchyard" onSubmit={(e) => (e.preventDefault(), void done())}>
        <h2>Set up Switchyard</h2>
        <label className="field">
          <span>Your items are saved here, as ordinary files</span>
          <span className="row">
            <code dir="ltr">{vault}</code>
            <button type="button" onClick={() => void pick()}>Change</button>
          </span>
        </label>
        <label className="field">
          <span>New chats use<small>{!providers ? "Looking for agents on this computer" : ready.length ? "Found on this computer. You can change this in every chat." : "No agents were found. You can add one later in Settings."}</small></span>
          {ready.length > 0 && <Pick label="Agent for new chats" value={provider} options={ready.map((p) => [p.id, p.name])} set={(v) => void setOpt("general.provider", v)} />}
        </label>
        <label className="field">
          <span>What agents may do<small>{MODES.find((m) => m[0] === general.permission)?.[2]}</small></span>
          <Pick label="Permission for new chats" value={general.permission} options={MODES.map((m) => [m[0], m[1]])} set={(v) => void setOpt("general.permission", v)} />
        </label>
        <div className="acts">
          <button type="submit" className="main" autoFocus disabled={!providers}>Start</button>
        </div>
      </form>
    </div>
  );
};
const PhoneAsk = () => {
  const asks: Any[] = use((s) => s.remote)?.asks || [];
  const a = asks[0];
  if (!a) return null;
  const say = (ok: boolean) => void go(rpc("remote_allow", { id: a.id, ok }));
  return (
    <div className="veil">
      <div className="dialog" role="alertdialog" aria-modal="true" aria-label="A phone wants to connect">
        <h2>Let this phone in?</h2>
        <p>“{a.name}” used your pairing code. It will be able to read your chats, send messages and answer permission questions.</p>
        <div className="acts">
          <button type="button" autoFocus onClick={() => say(false)}>Don't allow</button>
          <button type="button" className="main" onClick={() => say(true)}>Allow</button>
        </div>
      </div>
    </div>
  );
};

