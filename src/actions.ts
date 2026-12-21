// Everything the app can do from the keyboard and the search box, in one list.
import { activePath, ask, close, create, cycle, feature, get, go, kindOf, layout, opt, open, reopen, rpc, set, setOpt, toast, type Any } from "./store";

export type Action = { id: string; name: string; icon: string; key?: string; run: () => void; when?: () => boolean };
/** New things go in the folder of the item you are looking at. */
export const here = () => {
  const p = activePath();
  return p && !p.startsWith(":") && p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
};
export const newTerm = async (cwd = "") => {
  const t = await go(rpc("term_open", { cwd: cwd || (await rpc("cwd", { p: activePath().startsWith(":") ? "" : activePath() })) || "", shell: opt("terminal.shell") || "", title: "" }));
  if (t) open(`:term:${t.id}`);
};
export const newWeb = async () => {
  const u = (await ask({ title: "Open a web page", value: "http://localhost:3000", input: true, ok: "Open" }))?.trim();
  if (u) open(`:web:${/^[a-z]+:\/\//i.test(u) ? u : `http${/^(localhost|127\.|192\.168\.|10\.|\[)/.test(u) ? "" : "s"}://${u}`}`);
};
export const newCard = async (dir = here()) => {
  const { CARDS } = await import("./cards");
  const v = await ask({ title: "New card", options: CARDS.map((c) => [c.id, c.name]), value: CARDS[0]!.id, ok: "Create" });
  const c = CARDS.find((c) => c.id === v);
  if (c) await create("card", dir, c.name, c.html);
};
export const newFlow = async (dir = here()) => {
  const { FLOWS } = await import("./templates");
  const v = await ask({ title: "New workflow", options: FLOWS.map((f) => [f.id, f.name]), value: FLOWS[0]!.id, ok: "Create" });
  const f = FLOWS.find((f) => f.id === v);
  if (f) await create("flow", dir, f.id === "blank" ? "New workflow" : f.name, JSON.stringify({ v: 1, nodes: f.nodes, edges: f.edges }, null, 1));
};
export const linkProject = async (dir?: string) => {
  const f = (await go(rpc<string[]>("pick", { what: "folder", title: "Project folder" })))?.[0];
  if (!f) return;
  const p = dir ?? (await create("dir", "", f.split("/").pop()!));
  if (!p) return;
  await go(rpc("link", { p, cwd: f }));
  toast(`Linked to ${f}. The project stays where it is.`);
};
/** The chat that needs you most: one that asks, then one that just finished. */
export const nextChat = () => {
  const rows = Object.values(get().rows);
  const seen = activePath();
  const pick = rows.find((r) => r.status === "waiting" && r.p !== seen) || rows.filter((r) => r.p !== seen && (r.state === "done" || r.state === "error" || r.status === "running")).sort((a, b) => (b.last || 0) - (a.last || 0))[0];
  pick ? open(pick.p) : toast("No chat needs you right now");
};
export const toggleDock = (what?: string) => {
  const d = get().dock;
  layout({ dock: { ...d, open: what && what !== d.what ? true : !d.open, what: what || d.what } });
};
export const themeNext = () => setOpt("appearance.theme", document.documentElement.dataset.theme === "dark" ? "light" : "dark");

export const ACTIONS: Action[] = [
  { id: "search", name: "Search and commands", icon: "search", key: "Ctrl+K", run: () => set({ palette: get().palette === null ? "" : null }) },
  { id: "commands", name: "Show commands", icon: "bolt", key: "Ctrl+Shift+P", run: () => set({ palette: ">" }) },
  { id: "chat", name: "New chat", icon: "chat", key: "Ctrl+N", run: () => void create("chat", here()) },
  { id: "group", name: "New group chat", icon: "people", run: () => void create("group", here()) },
  { id: "note", name: "New note", icon: "note", key: "Ctrl+Alt+N", run: () => void create("note", here()) },
  { id: "canvas", name: "New canvas", icon: "canvas", run: () => void create("canvas", here()) },
  { id: "card", name: "New card", icon: "card", run: () => void newCard() },
  { id: "focus", name: "New focus view", icon: "focus", run: () => void create("focus", here()) },
  { id: "flow", name: "New workflow", icon: "flow", run: () => void newFlow(), when: () => feature("flow") },
  { id: "sketch", name: "New sketch", icon: "sketch", run: () => void create("sketch", here()), when: () => feature("sketch") },
  { id: "web", name: "Open a web page", icon: "web", key: "Ctrl+L", run: () => void newWeb(), when: () => feature("web") },
  { id: "term", name: "New terminal", icon: "term", key: "Ctrl+`", run: () => void newTerm(), when: () => feature("term") },
  { id: "terms", name: "New linked terminals", icon: "terms", run: () => void create("terms", here()), when: () => feature("term") },
  { id: "project", name: "Link a project folder", icon: "dir", run: () => void linkProject() },
  { id: "next", name: "Go to the chat that needs you", icon: "bolt", key: "Ctrl+J", run: nextChat },
  { id: "assistant", name: "Workspace assistant", icon: "star", key: "Ctrl+Shift+A", run: () => toggleDock("assistant") },
  { id: "side", name: "Show or hide the sidebar", icon: "side", key: "Ctrl+B", run: () => layout({ side: { ...get().side, open: !get().side.open } }) },
  { id: "dock", name: "Show or hide the side panel", icon: "dock", key: "Ctrl+Shift+B", run: () => toggleDock() },
  { id: "bare", name: "Minimal mode", icon: "max", key: "F11", run: () => (set({ bare: !get().bare }), void go(rpc("fullscreen"))) },
  { id: "close", name: "Close tab", icon: "x", key: "Ctrl+W", run: () => close() },
  { id: "reopen", name: "Reopen closed tab", icon: "undo", key: "Ctrl+Shift+T", run: reopen },
  { id: "tabnext", name: "Next tab", icon: "right", key: "Ctrl+Tab", run: () => cycle(1) },
  { id: "tabprev", name: "Previous tab", icon: "left", key: "Ctrl+Shift+Tab", run: () => cycle(-1) },
  { id: "window", name: "New window", icon: "win", key: "Ctrl+Shift+N", run: () => open(activePath() || "Home.canvas", "window") },
  { id: "inbox", name: "Inbox", icon: "inbox", run: () => open(":inbox") },
  { id: "agents", name: "Agents", icon: "agents", run: () => open(":agents") },
  { id: "schedules", name: "Schedules", icon: "clock", run: () => open(":schedules"), when: () => feature("flow") },
  { id: "stats", name: "Statistics", icon: "stats", run: () => open(":stats") },
  { id: "trash", name: "Trash", icon: "trash", run: () => open(":trash") },
  { id: "theme", name: "Switch between light and dark", icon: "sun", run: () => void themeNext() },
  { id: "settings", name: "Settings", icon: "gear", key: "Ctrl+,", run: () => open(":settings") },
  { id: "devtools", name: "Developer tools", icon: "term", key: "F12", run: () => void go(rpc("devtools", { label: "" })) },
];
export const keyFor = (a: Action) => (opt("shortcuts") as Any)?.[a.id] ?? a.key ?? "";
/** Reads a key press as text such as "Ctrl+Shift+T". */
export const pressed = (e: KeyboardEvent | React.KeyboardEvent) => {
  const k = e.code === "Backquote" ? "`" : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key;
  return [e.ctrlKey || e.metaKey ? "Ctrl" : "", e.altKey ? "Alt" : "", e.shiftKey ? "Shift" : "", ["Control", "Shift", "Alt", "Meta"].includes(k) ? "" : k].filter(Boolean).join("+");
};
export const onKey = (e: KeyboardEvent) => {
  const s = pressed(e);
  if (!s || get().ask || get().menu) return;
  const n = /^Ctrl\+([1-9])$/.exec(s);
  if (n) {
    const t = get().tabs[n[1] === "9" ? get().tabs.length - 1 : +n[1]! - 1];
    if (t) (e.preventDefault(), set({ active: t.id }));
    return;
  }
  const a = ACTIONS.find((a) => keyFor(a) === s && (!a.when || a.when()));
  if (!a) return;
  e.preventDefault();
  e.stopPropagation();
  a.run();
};
export const isCanvas = (p: string) => !p.startsWith(":") && kindOf(p) === "canvas";
