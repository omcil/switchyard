// Picks the right view for an item. Heavier views load the first time they are used.
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ChatView, { addRef } from "./chat";
import { useDoc } from "./doc";
import { Md, paint } from "./md";
import { ask, cardUrl, confirm, dirOf, get, go, kindOf, media, menu, nameOf, open, pluginUrl, rpc, toast, use, useOn, useOpt, type Any } from "./store";
import { B, Empty, Icon, size, useLoad } from "./ui";

const Canvas = lazy(() => import("./canvas"));
const Flow = lazy(() => import("./flow"));
const Sketch = lazy(() => import("./sketch"));
const Web = lazy(() => import("./web"));
const Focus = lazy(() => import("./focus"));
const Term = lazy(() => import("./term"));
const Linked = lazy(() => import("./linked"));
const Project = lazy(() => import("./project"));
const Settings = lazy(() => import("./settings"));
const Boards = lazy(() => import("./boards"));

/** One broken item shows its own problem instead of taking the window down. */
export class Guard extends Component<{ children?: ReactNode }, { err: string }> {
  state = { err: "" };
  static getDerivedStateFromError = (e: unknown) => ({ err: String(e) });
  render = () => (this.state.err ? <Empty t={`This could not be shown. ${this.state.err}`}><button type="button" onClick={() => this.setState({ err: "" })}>Try again</button></Empty> : this.props.children);
}
export const ItemView = (x: { p: string; small?: boolean; active?: boolean }) => (
  <Guard key={x.p}>
    <Suspense fallback={<div className="empty" />}>
      <One {...x} />
    </Suspense>
  </Guard>
);
const One = ({ p, small, active }: { p: string; small?: boolean; active?: boolean }) => {
  if (p.startsWith(":")) {
    const [, k, ...r] = p.split(":");
    const rest = r.join(":");
    if (k === "web") return <Web url={rest} small={small} active={active} tab={p} />;
    if (k === "term") return <Term id={rest} active={active} />;
    if (k === "focus") return <Focus p={p} />;
    if (k === "project") return <Project cwd={rest} />;
    if (k === "settings") return <Settings page={rest} />;
    if (k === "plugin") return <PluginPage id={rest.split("/")[0]!} file={rest.split("/").slice(1).join("/")} />;
    return <Boards what={k!} />;
  }
  const k = kindOf(p);
  if (k === "chat") return <ChatView p={p} small={small} focus={active} />;
  if (k === "note") return <Note p={p} small={small} active={active} />;
  if (k === "card") return <Card p={p} small={small} />;
  if (k === "image") return <Picture p={p} small={small} />;
  if (k === "web") return <WebFile p={p} small={small} active={active} />;
  if (small && (k === "canvas" || k === "focus")) return <Door p={p} />;
  if (k === "canvas") return <Canvas p={p} />;
  if (k === "flow") return <Flow p={p} small={small} />;
  if (k === "sketch") return <Sketch p={p} small={small} />;
  if (k === "focus") return <Focus p={p} />;
  if (k === "terms") return <Linked p={p} active={active} />;
  if (get().tree.find((t) => t.p === p)?.k === "dir") return <Door p={p} />;
  return <Other p={p} />;
};
const Door = ({ p }: { p: string }) => {
  const inside = use((s) => s.tree).filter((t) => t.p.startsWith(p + "/"));
  const dir = inside.length > 0 || !/\.\w+$/.test(p);
  return (
    <div className="empty">
      {dir ? inside.slice(0, 12).map((t) => <button type="button" key={t.p} className="line" onClick={() => open(t.p)}><Icon n={t.k} s={14} /> <span dir="auto">{nameOf(t.p)}</span></button>) : <button type="button" onClick={() => open(p)}>Open {nameOf(p)}</button>}
    </div>
  );
};
const WebFile = ({ p, small, active }: { p: string; small?: boolean; active?: boolean }) => {
  const d = useDoc(p);
  const url = d.text?.match(/^URL=(.+)$/m)?.[1]?.trim();
  if (d.err) return <Empty t={d.err} />;
  if (d.text === null) return <div className="empty" />;
  return url ? <Web url={url} small={small} active={active} tab={p} /> : <Empty t="This file has no web address in it." />;
};
const Picture = ({ p, small }: { p: string; small?: boolean }) => {
  const [real, put] = useState(false);
  return (
    <div className={`picture ${real ? "real" : ""}`}>
      <img src={media(p)} alt={nameOf(p)} draggable={false} onClick={() => !small && put(!real)} />
    </div>
  );
};
const Other = ({ p }: { p: string }) => {
  const t = use((s) => s.tree.find((t) => t.p === p));
  const d = useDoc(p);
  const [eds] = useLoad<Any[]>(() => rpc("editors"), []);
  const text = d.text !== null && !d.text.slice(0, 4000).includes("\0") && d.text.length < 1_000_000;
  return (
    <div className="plain">
      <header className="head">
        <strong dir="auto">{nameOf(p)}</strong>
        <small>{t?.s !== undefined && size(t.s)}</small>
        <span className="gap" />
        {eds?.map((e) => <button key={e.id} type="button" onClick={() => void go(rpc<string>("abs", { p }).then((path) => rpc("open_in", { editor: e.id, path })))}>{e.name}</button>)}
      </header>
      {text ? <textarea dir="auto" spellCheck={false} aria-label={nameOf(p)} value={d.text!} onChange={(e) => d.set(e.target.value)} /> : <Empty t={d.err || "This kind of file opens in another app."} />}
    </div>
  );
};

// ---------------------------------------------------------------- notes

function Note({ p, small, active }: { p: string; small?: boolean; active?: boolean }) {
  const d = useDoc(p);
  const [mode, setMode] = useState<"read" | "write" | "both">(() => (localStorage.getItem("note-mode") as "read") || "read");
  const [writing, setWriting] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const scroll = useRef(0);
  const tree = use((s) => s.tree);
  const text = d.text || "";
  const edit = small ? writing && active !== false : mode !== "read";
  const tick = useMemo(() => (line: number) => {
    const l = (ref2.current ?? "").split("\n");
    l[line] = l[line]!.replace(/\[([ xX])\]/, (_, x) => (x === " " ? "[x]" : "[ ]"));
    d.set(l.join("\n"));
  }, [d.set]); // eslint-disable-line
  const ref2 = useRef(text);
  ref2.current = text;
  const pick = (m: typeof mode) => (setMode(m), localStorage.setItem("note-mode", m));
  const [back] = useLoad<Any[]>(() => (small ? Promise.resolve([]) : rpc("search", { q: `[[${nameOf(p)}` })), [p, tree.length]);
  useEffect(() => {
    if (d.text === "" && !small) pick("write");
  }, [d.text === ""]); // eslint-disable-line
  const wrap = (a: string, b = a) => {
    const t = ref.current!;
    const [s, e] = [t.selectionStart, t.selectionEnd];
    t.setRangeText(a + t.value.slice(s, e) + b, s, e, "end");
    t.setSelectionRange(s + a.length, e + a.length);
    d.set(t.value);
  };
  const line = (mark: string) => {
    const t = ref.current!;
    const s = t.value.lastIndexOf("\n", t.selectionStart - 1) + 1;
    const has = t.value.slice(s).startsWith(mark);
    t.setRangeText(has ? "" : mark, s, has ? s + mark.length : s, "end");
    d.set(t.value);
    t.focus();
  };
  if (d.err) return <Empty t={d.err} />;
  if (d.text === null) return <div className="empty" />;
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  const editor = (
    <textarea
      ref={ref}
      dir="auto"
      className="write"
      aria-label={`Text of ${nameOf(p)}`}
      value={text}
      autoFocus={active !== false}
      onChange={(e) => d.set(e.target.value)}
      onBlur={() => small && setWriting(false)}
      onScroll={(e) => void (scroll.current = e.currentTarget.scrollTop)}
      onKeyDown={(e) => {
        const c = e.ctrlKey && !e.altKey;
        const t = e.currentTarget;
        if (c && e.key === "b") (e.preventDefault(), e.stopPropagation(), wrap("**"));
        if (c && e.key === "i") (e.preventDefault(), wrap("*"));
        if (e.key === "Escape" && small) setWriting(false);
        if (e.key === "Tab") {
          e.preventDefault();
          const s = t.value.lastIndexOf("\n", t.selectionStart - 1) + 1;
          if (e.shiftKey) t.value.slice(s).startsWith("  ") && t.setRangeText("", s, s + 2, "preserve");
          else t.setRangeText("  ", s, s, "preserve");
          d.set(t.value);
        }
        if (e.key === "Enter" && !e.shiftKey) {
          // Lists continue on the next line, and an empty item ends the list.
          const s = t.value.lastIndexOf("\n", t.selectionStart - 1) + 1;
          const m = t.value.slice(s, t.selectionStart).match(/^(\s*)([-*+]|(\d+)[.)])(\s+)(\[[ xX]\]\s+)?(.*)$/);
          if (!m) return;
          e.preventDefault();
          if (!m[6]) t.setRangeText("", s, t.selectionStart, "end");
          else t.setRangeText(`\n${m[1]}${m[3] ? `${+m[3] + 1}${m[2]!.slice(-1)}` : m[2]}${m[4]}${m[5] ? "[ ] " : ""}`, t.selectionStart, t.selectionEnd, "end");
          d.set(t.value);
        }
      }}
    />
  );
  if (small) return edit ? editor : <div className="note-read" onDoubleClick={() => setWriting(true)}><Md text={text || "*Double-click to write*"} dir={dirOf(p)} tick={tick} /></div>;
  return (
    <div className={`note ${mode}`}>
      <header className="head">
        {edit && (
          <span className="row">
            <B t="Bold" keys="Ctrl+B" label={<b>B</b>} run={() => wrap("**")} />
            <B t="Italic" keys="Ctrl+I" label={<i>I</i>} run={() => wrap("*")} />
            <B t="Heading" label="H" run={() => line("## ")} />
            <B t="List" label="•" run={() => line("- ")} />
            <B t="To-do" i="check" run={() => line("- [ ] ")} />
            <B t="Code" label="{ }" run={() => wrap("`")} />
            <B t="Link to an item" i="link" run={() => wrap("[[", "]]")} />
          </span>
        )}
        <span className="gap" />
        <small>{words} {words === 1 ? "word" : "words"}{d.state === "dirty" ? " · saving" : ""}</small>
        <div className="seg" role="group" aria-label="View">
          {([["read", "Read"], ["both", "Side by side"], ["write", "Write"]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={mode === k} onClick={() => pick(k)}>{l}</button>)}
        </div>
        <B i="more" t="More" run={(e) => menu(e, [{ label: "Ask an agent about this", icon: "chat", run: () => void askAbout(p) }, { label: "Save a copy as…", icon: "save", run: () => void go(rpc("save_as", { name: `${nameOf(p)}.md`, text })) }, { label: "Open in a new window", icon: "win", run: () => open(p, "window") }])} />
      </header>
      <div className="note-in">
        {edit && editor}
        {mode !== "write" && (
          <div className="note-read" onDoubleClick={(e) => mode === "read" && !(e.target as HTMLElement).closest("a,input,figure") && pick("write")}>
            <Md text={text} dir={dirOf(p)} tick={tick} />
            {back && back.filter((b) => b.p !== p && b.x).length > 0 && (
              <footer className="links">
                <strong>Mentioned in</strong>
                {back.filter((b) => b.p !== p && b.x).map((b) => <button type="button" key={b.p} onClick={() => open(b.p)}><Icon n={b.k} s={14} /> {nameOf(b.p)}</button>)}
              </footer>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
/** Starts a chat that already points at an item. */
export const askAbout = async (p: string, extra?: Any) => {
  const c = await go(rpc<string>("chat_new", { dir: dirOf(p), name: `About ${nameOf(p)}`, opts: {} }));
  if (!c) return;
  open(c);
  setTimeout(() => addRef(c, extra || { kind: get().tree.find((t) => t.p === p)?.k || kindOf(p), path: p }), 500);
};

// ---------------------------------------------------------------- cards

const VARS: [string, string][] = [["--bg", "--panel"], ["--fg", "--fg"], ["--muted", "--muted"], ["--line", "--line"], ["--accent", "--accent"], ["--good", "--good"], ["--bad", "--bad"]];
export const themeVars = () => {
  const s = getComputedStyle(document.documentElement);
  return Object.fromEntries(VARS.map(([k, v]) => [k, s.getPropertyValue(v).trim()]));
};
/** A sandboxed page and its messages. The frame has no origin of its own, so it can reach nothing else. */
const Frame = ({ src, title, handle, data }: { src: string; title: string; handle: (method: string, args: Any) => Promise<Any>; data?: Any }) => {
  const ref = useRef<HTMLIFrameElement>(null);
  const theme = useOpt("appearance");
  const say = (m: Any) => ref.current?.contentWindow?.postMessage(m, "*");
  const h = useRef(handle);
  h.current = handle;
  useEffect(() => {
    const f = async (e: MessageEvent) => {
      if (e.source !== ref.current?.contentWindow || !e.data) return;
      const d = e.data;
      if (d.sy === "ready") say({ sy: "theme", vars: themeVars() });
      if (d.sy === "key") dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }));
      if (d.sy !== "card" || typeof d.method !== "string") return;
      try {
        say({ sy: "reply", id: d.id, value: await h.current(d.method, d.args) });
      } catch (x) {
        say({ sy: "reply", id: d.id, error: String(x instanceof Error ? x.message : x) });
      }
    };
    addEventListener("message", f);
    return () => removeEventListener("message", f);
  }, []);
  useEffect(() => void setTimeout(() => say({ sy: "theme", vars: themeVars() }), 30), [theme]);
  useEffect(() => void (data && say({ sy: "data", data })), [data]);
  return <iframe ref={ref} src={src} title={title} sandbox="allow-scripts allow-forms allow-modals allow-popups" referrerPolicy="no-referrer" />;
};
function Card({ p, small }: { p: string; small?: boolean }) {
  const [v, bump] = useState(0);
  const [data, put] = useState<Any>();
  const [src, setSrc] = useState(false);
  const [info, again] = useLoad<Any>(() => rpc("card_info", { p }), [p, v]);
  const mine = useRef("");
  useOn("card", (d) => d.p === p && JSON.stringify(d.data) !== mine.current && put(d.data), [p]);
  useOn("vault", (d) => d.why === "write" && d.p === p && bump((x) => x + 1), [p]);
  const handle = async (m: string, a: Any) => {
    if (m === "save") return rpc("save_as", { name: String(a?.name || "data.txt").replace(/[\\/:*?"<>|]/g, " "), text: String(a?.text ?? "") });
    if (m === "refresh") return refresh();
    if (m === "set") mine.current = JSON.stringify(a);
    return rpc("card_call", { p, plugin: "", method: m, args: a });
  };
  // A card can be kept up to date by an agent, with a request the user wrote.
  const key = "refresh:" + p;
  const refresh = async (change = false) => {
    let q = localStorage.getItem(key);
    if (!q || change) {
      q = await ask({ title: "Keep this card up to date", text: "Say what an agent should find out. It gets the card's current data and saves the new data.", value: q || "", input: true, ok: "Refresh" });
      if (!q?.trim()) return null;
      localStorage.setItem(key, q);
    }
    const dir = dirOf(p);
    const name = `Refresh ${nameOf(p)}`;
    const path = (dir ? dir + "/" : "") + name + ".chat";
    const c = get().tree.some((t) => t.p === path) ? path : await rpc<string>("chat_new", { dir, name, opts: {} });
    await rpc("chat_set", { p: c, patch: { tools: true } });
    await rpc("chat_send", { p: c, text: `${q}\n\nThen save the result for the card “${p}” with the card_data tool. Read its current data first and keep the same shape.`, refs: [{ kind: "card", path: p }] });
    toast(`An agent is refreshing “${nameOf(p)}”`, false, ["Show", () => open(c)]);
    return null;
  };
  const net = async () => {
    if (!info?.net && !(await confirm("Let this card use the internet?", "It can then load from and send to any website, including the data you type into it. This holds until the card's code changes.", "Allow"))) return;
    await go(rpc("card_grant", { p, on: !info?.net }));
    bump((x) => x + 1);
  };
  const more = (e: React.MouseEvent) => menu(e, [
    { label: "Reload", icon: "retry", run: () => bump((x) => x + 1) },
    { label: "Refresh with an agent", icon: "bolt", run: () => void go(refresh(true)) },
    { label: "Change it with an agent", icon: "chat", run: () => void askAbout(p) },
    { label: src ? "Show the card" : "Edit the code", icon: "edit", run: () => setSrc(!src) },
    "-",
    { label: "Internet access", icon: "web", on: !!info?.net, run: () => void net() },
    { label: "Save its data as…", icon: "save", run: () => void go(rpc("card_info", { p }).then((i) => rpc("save_as", { name: `${nameOf(p)}.json`, text: JSON.stringify(i.data, null, 2) }))) },
    { label: "Clear its data", icon: "trash", danger: true, run: () => void confirm("Clear this card's data?", "What you typed into it is lost. The card itself stays.", "Clear").then((y) => void (y && go(rpc("card_call", { p, method: "set", args: {} })).then(() => (bump((x) => x + 1), again())))) },
  ]);
  return (
    <div className={small ? "card-view" : "card-view whole"}>
      <div className="card-tools">
        {info && !info.net && info.wants && <button type="button" className="b" onClick={() => void net()}><Icon n="web" s={14} />Allow internet</button>}
        <B i="more" t="Card options" run={more} />
      </div>
      {src && !small ? <Source p={p} /> : <Frame key={v} src={cardUrl(p, v)} title={nameOf(p)} handle={handle} data={data} />}
    </div>
  );
}
const Source = ({ p }: { p: string }) => {
  const d = useDoc(p);
  const pre = useRef<HTMLPreElement>(null);
  if (d.text === null) return <Empty t={d.err} />;
  return (
    <div className="source" dir="ltr">
      <pre ref={pre} aria-hidden="true">{paint(d.text, "html")}{"\n"}</pre>
      <textarea spellCheck={false} aria-label={`Code of ${nameOf(p)}`} value={d.text} onChange={(e) => d.set(e.target.value)} onScroll={(e) => void (pre.current!.style.transform = `translate(${-e.currentTarget.scrollLeft}px,${-e.currentTarget.scrollTop}px)`)} />
    </div>
  );
};
export const PluginPage = ({ id, file }: { id: string; file: string }) => {
  const on = use((s) => s.settings.plugins?.[id]?.on);
  if (!on) return <Empty t="This plugin is switched off."><button type="button" onClick={() => open(":settings:plugins")}>Open plugin settings</button></Empty>;
  return <Frame src={pluginUrl(id, file)} title={file} handle={(method, args) => (method === "save" ? rpc("save_as", { name: String(args?.name || "data.txt"), text: String(args?.text ?? "") }) : rpc("card_call", { plugin: id, method, args }))} />;
};

