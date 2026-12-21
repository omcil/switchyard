// App state, the one call into Rust, and live updates from it.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useSyncExternalStore } from "react";

export type Any = any; // Shapes that come from JSON files the user can edit.
export const rpc = <T = Any>(method: string, params: Any = {}): Promise<T> => invoke<T>("rpc", { method, params });

export type Kind = "dir" | "chat" | "note" | "canvas" | "card" | "focus" | "flow" | "sketch" | "terms" | "web" | "image" | "file";
export type Item = { p: string; k: Kind; m: number; s?: number; cwd?: string };
export type Row = { p: string; id: string; provider: string; model: string; status: string; state?: string; peek?: string; pending: number; last?: number; started?: number; icon?: string; assistant?: boolean; members?: number | null };
export type Tab = { id: string; p: string };
export type Toast = { id: number; text: string; bad?: boolean; act?: [string, () => void]; about?: string };
export type MenuItem = { label: string; run?: () => void; icon?: string; keys?: string; danger?: boolean; off?: boolean; on?: boolean; sub?: MenuItem[] } | "-";
export type Ask = { title: string; text?: string; value?: string; ok?: string; danger?: boolean; input?: boolean; options?: [string, string][]; done: (v: string | null) => void };

type State = {
  boot: Any;
  settings: Any;
  tree: Item[];
  rows: Record<string, Row>;
  inbox: Any[];
  providers: Any[] | null;
  tabs: Tab[];
  active: string;
  closed: string[];
  side: { open: boolean; w: number };
  dock: { open: boolean; w: number; what: string };
  bare: boolean;
  palette: string | null;
  toasts: Toast[];
  menu: { x: number; y: number; items: MenuItem[] } | null;
  ask: Ask | null;
  remote: Any;
  loaded: boolean;
};
let state = { tree: [], rows: {}, inbox: [], providers: null, tabs: [], active: "", closed: [], side: { open: true, w: 258 }, dock: { open: false, w: 400, what: "assistant" }, bare: false, palette: null, toasts: [], menu: null, ask: null, remote: null, loaded: false, settings: {}, boot: {} } as State;
const subs = new Set<() => void>();
const sub = (f: () => void) => (subs.add(f), () => void subs.delete(f));
export const get = () => state;
export const set = (p: Partial<State>) => {
  state = { ...state, ...p };
  subs.forEach((f) => f());
};
export const use = <T>(sel: (s: State) => T): T => useSyncExternalStore(sub, () => sel(state));

// ---- small messages, menus and questions
let n = 0;
export const toast = (text: string, bad = false, act?: Toast["act"], about?: string) => {
  const t = { id: ++n, text, bad, act, about };
  // The same message again takes the place of the first one.
  set({ toasts: [...state.toasts.filter((x) => x.text !== text).slice(-3), t] });
  setTimeout(() => set({ toasts: state.toasts.filter((x) => x !== t) }), bad || act ? 8000 : 3200);
};
export const fail = (e: unknown) => toast(String(e instanceof Error ? e.message : e), true);
/** Runs something and shows the reason if it fails. */
export const go = async <T>(p: Promise<T>): Promise<T | undefined> => {
  try {
    return await p;
  } catch (e) {
    fail(e);
  }
};
export const ask = (a: Omit<Ask, "done">) => new Promise<string | null>((done) => set({ ask: { ...a, done: (v) => { set({ ask: null }); done(v); } } }));
/** The search, a question or a menu is open. The next key belongs there, so nothing else may take the focus. */
export const busyKeys = () => state.palette !== null || !!state.ask || !!state.menu;
export const confirm = async (title: string, text: string, ok: string, danger = true) => (await ask({ title, text, ok, danger })) !== null;
export const menu = (e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, items: MenuItem[]) => {
  e.preventDefault();
  e.stopPropagation();
  set({ menu: { x: e.clientX, y: e.clientY, items } });
};

// ---- paths
export const nameOf = (p: string) => {
  if (p.startsWith(":")) return special(p);
  const f = p.split("/").pop() || p;
  return kindOf(p) === "file" || kindOf(p) === "image" ? f : f.replace(/\.[^.]+$/, "");
};
export const dirOf = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
export const join = (d: string, f: string) => (d ? `${d}/${f}` : f);
const EXT: Record<string, Kind> = { chat: "chat", md: "note", canvas: "canvas", html: "card", htm: "card", focus: "focus", flow: "flow", sketch: "sketch", terms: "terms", url: "web", png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", svg: "image", avif: "image" };
export const kindOf = (p: string): Kind => EXT[(p.split(".").pop() || "").toLowerCase()] || "file";
const special = (p: string) => {
  const [, k, ...r] = p.split(":");
  const rest = r.join(":");
  return { settings: "Settings", inbox: "Inbox", agents: "Agents", stats: "Statistics", trash: "Trash", schedules: "Schedules", plugins: "Plugins", term: "Terminal", project: rest.split("/").pop() || "Project", web: rest.replace(/^https?:\/\//, "").split("/")[0] || "Browser", focus: "Focus", plugin: rest.slice(0, 1).toUpperCase() + rest.split("/")[0]!.slice(1) }[k!] ?? k!;
};
const enc = (p: string) => p.replace(/\\/g, "/").split("/").map(encodeURIComponent).join("/");
const base = (s: string) => (state.boot.windows === false ? `${s}://localhost` : `http://${s}.localhost`);
export const media = (p: string) => `${base("media")}/${state.boot.media}/${/^([a-z]:|\/)/i.test(p) ? "a" : "v"}/${enc(p)}`;
export const cardUrl = (p: string, v = 0) => `${base("card")}/${state.boot.cards}/c/${enc(p)}?v=${v}`;
export const pluginUrl = (id: string, f: string) => `${base("card")}/${state.boot.cards}/p/${id}/${enc(f)}`;
export const b64 = async (b: Blob) => new Promise<string>((ok) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1] || ""); r.readAsDataURL(b); });

// ---- tabs
let saving = 0;
const keepLayout = () => {
  clearTimeout(saving);
  saving = window.setTimeout(() => rpc("layout", { v: { tabs: state.tabs.map((t) => t.p), active: state.tabs.findIndex((t) => t.id === state.active), side: state.side, dock: state.dock } }).catch(() => {}), 500);
};
const tab = (p: string): Tab => ({ id: Math.random().toString(36).slice(2, 9), p });
/** Opens an item, or brings its tab to the front. */
export const open = (p: string, how: "front" | "back" | "window" = "front") => {
  // A message that this keeps running without its tab is out of date now, and it would cover the buttons here.
  if (state.toasts.some((x) => x.about === p)) set({ toasts: state.toasts.filter((x) => x.about !== p) });
  if (how === "window") return void go(rpc("window", { open: encodeURIComponent(p) }));
  let t = state.tabs.find((t) => t.p === p);
  const tabs = t ? state.tabs : [...state.tabs, (t = tab(p))];
  set({ tabs, active: how === "back" ? state.active : t!.id, palette: null });
  keepLayout();
};
export const close = (id = state.active) => {
  const i = state.tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const tabs = state.tabs.filter((t) => t.id !== id);
  const p = state.tabs[i]!.p;
  set({ tabs, active: state.active === id ? (tabs[i] || tabs[i - 1])?.id || "" : state.active, closed: [...state.closed, p].slice(-20) });
  keepLayout();
  // A terminal outlives its tab. Say so, and offer to end it.
  const term = p.startsWith(":term:") && p.slice(6);
  const gone = () => !state.tabs.some((t) => t.p === p);
  if (term) void rpc<Any[]>("terms").then((l) => l.some((t) => t.id === term) && gone() && toast("The terminal keeps running. Find it under Agents.", false, ["End it", () => void go(rpc("term_close", { id: term }))], p));
  if (kindOf(p) === "terms") void rpc<Any[]>("linked_all").then((l) => l.some((s) => s.p === p && s.live) && gone() && toast(`The terminals in “${nameOf(p)}” keep running. Find them under Agents.`, false, ["End them", () => void go(rpc("linked_end", { p }))], p));
};
export const reopen = () => {
  const p = state.closed.at(-1);
  if (p) (set({ closed: state.closed.slice(0, -1) }), open(p));
};
export const cycle = (d: number) => {
  const i = state.tabs.findIndex((t) => t.id === state.active);
  const t = state.tabs[(i + d + state.tabs.length) % state.tabs.length];
  if (t) (set({ active: t.id }), keepLayout());
};
export const moveTab = (id: string, before: string) => {
  const t = state.tabs.find((x) => x.id === id);
  if (!t || id === before) return;
  const rest = state.tabs.filter((x) => x.id !== id);
  const i = rest.findIndex((x) => x.id === before);
  rest.splice(i < 0 ? rest.length : i, 0, t);
  set({ tabs: rest });
  keepLayout();
};
export const layout = (p: Partial<Pick<State, "side" | "dock">>) => (set(p), keepLayout());
export const activePath = () => state.tabs.find((t) => t.id === state.active)?.p || "";

// ---- settings
export const opt = (path: string) => path.split(".").reduce((v: Any, k) => v?.[k], state.settings);
export const useOpt = <T = Any>(path: string): T => use((s) => path.split(".").reduce((v: Any, k) => v?.[k], s.settings)) as T;
export const setOpt = (path: string, v: Any) => {
  const patch = path.split(".").reduceRight((a: Any, k) => ({ [k]: a }), v);
  return go(rpc("settings", { patch }));
};
export const feature = (id: string) => state.settings.features?.[id] !== false;

// ---- making things
export const create = async (k: string, dir = "", name = "", text = "", front = true): Promise<string | undefined> => {
  const d: Record<string, [string, string, string]> = { note: ["New note", ".md", ""], canvas: ["New canvas", ".canvas", '{"nodes":[],"edges":[]}'], sketch: ["New sketch", ".sketch", '{"v":1,"shapes":[]}'], flow: ["New workflow", ".flow", '{"v":1,"nodes":[{"id":"in","type":"input","title":"Input","x":80,"y":120}],"edges":[]}'], focus: ["New focus view", ".focus", '{"v":1,"mode":"tiles","items":[]}'], card: ["New card", ".html", ""], dir: ["New folder", "", ""] };
  // A group is a chat with a list of members. It starts empty, and the first screen asks who joins.
  const p = k === "terms" ? await go(rpc<string>("linked_new", { dir, name, ids: [] })) : k === "chat" || k === "group" ? await go(rpc<string>("chat_new", { dir, name, opts: k === "group" ? { members: [] } : {} })) : await go(rpc<string>("create", { dir, name: name || d[k]![0], ext: d[k]![1], text: text || d[k]![2] }));
  if (p) await Promise.all([loadTree(), p.endsWith(".chat") && loadRows()]);
  if (p && front && k !== "dir") open(p);
  return p;
};
export const remove = async (p: string) => {
  const id = await go(rpc<string>("trash", { p }));
  if (!id) return;
  for (const t of state.tabs.filter((t) => t.p === p || t.p.startsWith(p + "/"))) close(t.id);
  toast(`Moved “${nameOf(p)}” to the trash`, false, ["Undo", () => void go(rpc("restore", { id }))]);
};
export const renameItem = async (p: string) => {
  const k = state.tree.find((t) => t.p === p)?.k;
  const ext = k === "dir" ? "" : p.slice(p.lastIndexOf("."));
  const v = await ask({ title: "Rename", value: ext ? p.split("/").pop()!.slice(0, -ext.length) : p.split("/").pop()!, input: true, ok: "Rename" });
  if (v?.trim()) await renameTo(p, v, ext);
};
export const renameTo = (p: string, name: string, ext = p.slice(p.lastIndexOf("."))) => {
  const clean = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  const to = join(dirOf(p), clean + ext);
  return !clean || to === p ? Promise.resolve(undefined) : go(rpc<string>("rename", { from: p, to }));
};

// ---- loading and events
export const loadTree = async () => set({ tree: (await rpc<Item[]>("tree")).sort((a, b) => a.p.localeCompare(b.p, undefined, { numeric: true, sensitivity: "base" })) });
const loadRows = async () => set({ rows: Object.fromEntries((await rpc<Row[]>("chats")).map((r) => [r.p, r])) });
export const loadProviders = async () => {
  const p = await go(rpc<Any[]>("providers"));
  if (p) set({ providers: p });
  return p || [];
};
type Handler = (d: Any) => void;
const hooks = new Map<string, Set<Handler>>();
/** Subscribes to one kind of event from Rust. */
export const on = (ev: string, f: Handler) => {
  if (!hooks.has(ev)) {
    hooks.set(ev, new Set());
    void listen(ev, (e) => hooks.get(ev)!.forEach((f) => f(e.payload)));
  }
  hooks.get(ev)!.add(f);
  return () => void hooks.get(ev)!.delete(f);
};
export const useOn = (ev: string, f: Handler, deps: Any[]) => useEffect(() => on(ev, f), deps); // eslint-disable-line
let treeTimer = 0;

export async function start() {
  const boot = await rpc("boot");
  const l = boot.layout || {};
  set({ boot, settings: boot.settings });
  on("settings", (settings) => set({ settings }));
  on("vault", (d) => {
    if (d.why === "write") return;
    clearTimeout(treeTimer);
    treeTimer = window.setTimeout(() => void Promise.all([loadTree(), loadRows()]).catch(fail), 60);
    if (d.why === "vault") set({ tabs: [], active: "" });
  });
  on("moved", ({ from, to }) => {
    const m = (p: string) => (p === from ? to : p.startsWith(from + "/") ? to + p.slice(from.length) : p);
    set({ tabs: state.tabs.map((t) => ({ ...t, p: m(t.p) })), rows: Object.fromEntries(Object.entries(state.rows).map(([k, r]) => [m(k), { ...r, p: m(k) }])) });
    keepLayout();
  });
  on("chat", (d) => {
    const r = state.rows[d.path];
    if (!r || (d.t !== "live" && d.t !== "meta")) return;
    const x = d.t === "live" ? { status: d.live.status, pending: d.live.pending.length, started: d.live.started } : { provider: d.meta.provider, model: d.meta.model, icon: d.meta.icon, state: d.meta.state, peek: d.meta.peek, last: d.meta.last, members: d.meta.members?.length ?? null };
    if (Object.entries(x).some(([k, v]) => (r as Any)[k] !== v)) set({ rows: { ...state.rows, [d.path]: { ...r, ...x } } });
  });
  on("inbox", () => void rpc("inbox").then((inbox) => set({ inbox })));
  on("open", (d) => (d.at ? d.at === boot.label : document.hasFocus()) && open(d.p));
  on("remote", () => void rpc("remote").then((remote) => set({ remote })));
  on("closing", async () => {
    if (await confirm("Agents are still working", "Closing now stops them. Their conversations are saved and can be continued later.", "Stop them and quit")) void rpc("quit");
  });
  await Promise.all([loadTree(), loadRows(), rpc("inbox").then((inbox) => set({ inbox })), rpc("remote").then((remote) => set({ remote }))]);
  const there = new Set(state.tree.map((t) => t.p));
  const hash = decodeURIComponent(location.hash.slice(1));
  const want: string[] = hash ? [hash] : (l.tabs || []).filter((p: string) => (p.startsWith(":") ? !p.startsWith(":term") : there.has(p)));
  if (!want.length && there.has("Home.canvas")) want.push("Home.canvas");
  const tabs = want.map(tab);
  set({ tabs, active: (tabs[hash ? 0 : l.active] || tabs[0])?.id || "", side: l.side || state.side, dock: l.dock || state.dock, loaded: true });
  history.replaceState(null, "", "#");
  if (boot.go) open(boot.go);
}
