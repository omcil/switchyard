// Settings. Everything saves as you change it.
import { useEffect, useState } from "react";
import { ACTIONS, keyFor, pressed } from "./actions";
import { backup, openVault } from "./app";
import { MODES, ModelPick, useModels } from "./chat";
import { ACCENTS, SKINS } from "./look";
import { confirm, create, get, go, loadProviders, open, rpc, setOpt, toast, use, useOpt, type Any } from "./store";
import { ago, B, copy, Empty, Field, Icon, Lamp, Pick, size, Switch, Text, useLoad, useTick, when } from "./ui";

const PAGES: [string, string][] = [["general", "General"], ["appearance", "Appearance"], ["providers", "AI providers"], ["agents", "Agents and workflows"], ["canvas", "Canvas"], ["terminal", "Terminal"], ["notifications", "Notifications"], ["shortcuts", "Shortcuts"], ["voice", "Voice"], ["storage", "Storage and vault"], ["plugins", "Plugins"], ["remote", "Phone access"], ["features", "Features"], ["about", "About"]];
export default function Settings({ page }: { page: string }) {
  const [at, setAt] = useState(page || "general");
  useEffect(() => void (page && setAt(page)), [page]);
  const X = ({ general: General, appearance: Appearance, providers: Providers, agents: Agents, canvas: CanvasPage, terminal: Terminal, notifications: Notes, shortcuts: Shortcuts, voice: VoicePage, storage: Storage, plugins: Plugins, remote: Remote, features: Features, about: About } as Any)[at];
  return (
    <div className="settings">
      <nav aria-label="Settings pages">
        {PAGES.map(([k, l]) => <button key={k} type="button" aria-current={at === k ? "page" : undefined} onClick={() => setAt(k)}>{l}</button>)}
      </nav>
      <div className="settings-in">
        <h1>{PAGES.find((x) => x[0] === at)?.[1]}</h1>
        {X && <X />}
      </div>
    </div>
  );
}
const Toggle = ({ path, label, hint, d = true }: { path: string; label: string; hint?: React.ReactNode; d?: boolean }) => <Switch label={label} hint={hint} on={useOpt<boolean>(path) ?? d} set={(v) => void setOpt(path, v)} />;
const Num = ({ path, label, hint, min, max, step }: { path: string; label: string; hint?: React.ReactNode; min: number; max: number; step?: number }) => {
  const v = useOpt<number>(path);
  return <Field label={label} hint={hint}><Text type="number" min={min} max={max} step={step} aria-label={label} value={String(v ?? "")} set={(x) => void setOpt(path, Math.max(min, Math.min(max, +x || min)))} /></Field>;
};
const pickFolder = async (title = "") => (await go(rpc<string[]>("pick", { what: "folder", title })))?.[0];

const General = () => {
  const g = useOpt<Any>("general") || {};
  const providers = use((s) => s.providers) || [];
  const [eds] = useLoad<Any[]>(() => rpc("editors"), [g.editorCmd]);
  const [auto, look] = useLoad<boolean>(() => rpc("autostart"), []);
  return (
    <>
      <h2>New chats</h2>
      <Field label="Provider"><Pick label="Provider" value={g.provider || ""} options={[["", "The first one that is ready"], ...providers.filter((p) => p.ready || p.id === g.provider).map((p) => [p.id, p.name] as [string, string])]} set={(provider) => void setOpt("general", { provider, model: "" })} /></Field>
      {g.provider && <Field label="Model"><ModelPick provider={g.provider} value={g.model || ""} set={(v) => void setOpt("general.model", v)} /></Field>}
      <Field label="Permission" hint={MODES.find((m) => m[0] === g.permission)?.[2]}><Pick label="Permission" value={g.permission || "ask"} options={MODES.map((m) => [m[0], m[1]])} set={(v) => void (v === "full" ? confirm("Give every new chat full access?", "They can change any file and run any command without asking you.", "Use full access").then((y) => y && setOpt("general.permission", v)) : setOpt("general.permission", v))} /></Field>
      <Field label="Standing instructions" hint="Every agent gets these at the start of a session"><Text rows={5} value={g.instructions || ""} aria-label="Standing instructions" set={(v) => void setOpt("general.instructions", v)} /></Field>
      <h2>Window</h2>
      <Toggle path="general.closeToTray" d={false} label="Keep running in the tray when the window closes" hint="Agents, workflows and schedules go on. The window's memory is freed." />
      <Switch label="Start when you sign in to Windows" hint="Opens in the tray only, so schedules can run" on={!!auto} set={(on) => void go(rpc("autostart", { on })).then(look)} />
      <h2>Editor</h2>
      <p className="lead">Found here: {(eds || []).map((e) => e.name).join(", ") || "none"}</p>
      <Field label="Another editor" hint="A program name or full path, in quotes if it has spaces. {file} is replaced by the file."><Text value={g.editorCmd || ""} placeholder="notepad++ {file}" aria-label="Editor command" set={(v) => void setOpt("general.editorCmd", v)} /></Field>
    </>
  );
};
const Appearance = () => {
  const a = useOpt<Any>("appearance") || {};
  const images = use((s) => s.tree).filter((t) => t.k === "image");
  const [plugins] = useLoad<Any[]>(() => rpc("plugins"), []);
  const set = (k: string, v: Any) => void setOpt(`appearance.${k}`, v);
  const skins: [string, string][] = [...SKINS, ...(plugins || []).filter((p) => p.on).flatMap((p) => (p.skins || []).map((s: Any) => [`plugin:${p.id}/${s.name}`, `${s.name} (${p.name})`] as [string, string]))];
  return (
    <>
      <Field label="Theme"><Pick label="Theme" value={a.theme || "system"} options={[["system", "Like Windows"], ["light", "Light"], ["dark", "Dark"]]} set={(v) => set("theme", v)} /></Field>
      <Field label="Skin"><Pick label="Skin" value={a.skin || ""} options={skins} set={(v) => set("skin", v)} /></Field>
      <div className="field" role="group" aria-label="Accent colour"><span>Accent colour</span><span className="swatches">{ACCENTS.map(([k, l]) => <button key={k} type="button" data-accent={k} className="swatch" title={l} aria-label={l} aria-pressed={(a.accent || "amber") === k} onClick={() => set("accent", k)} />)}</span></div>
      <Num path="appearance.font" label="Text size" min={11} max={22} />
      <Num path="appearance.scale" label="Scale of the whole window (%)" min={70} max={200} step={10} />
      <h2>Background</h2>
      <Field label="Wallpaper" hint="Any picture in the workspace"><span className="row"><Pick label="Wallpaper" value={a.wallpaper || ""} options={[["", "None"], ...images.map((t) => [t.p, t.p] as [string, string])]} set={(v) => set("wallpaper", v)} /><button type="button" onClick={() => void go(rpc<string[]>("pick", { what: "files", title: "Wallpaper", ext: ["png", "jpg", "jpeg", "webp", "gif", "avif"] })).then((f) => f?.[0] && set("wallpaper", f[0]))}>Choose a file</button></span></Field>
      <Toggle path="appearance.animated" d={false} label="Moving background" hint="Slow signal lines behind the panels. Uses some graphics power." />
      {(a.wallpaper || a.animated) && <Field label={`Panels are ${a.opacity ?? 100}% solid`}><input type="range" min={55} max={100} value={a.opacity ?? 100} onChange={(e) => set("opacity", +e.target.value)} /></Field>}
      <h2>Comfort</h2>
      <Field label="Motion"><Pick label="Motion" value={a.motion || "system"} options={[["system", "Like Windows"], ["off", "Off"]]} set={(v) => set("motion", v)} /></Field>
      <Toggle path="appearance.contrast" d={false} label="Stronger contrast" />
      <Toggle path="appearance.mascot" label="Signal lamp companion" hint="A small lamp in the sidebar that shows whether agents are quiet, busy or waiting" />
    </>
  );
};

// ---------------------------------------------------------------- providers

const Providers = () => {
  const list = use((s) => s.providers);
  const [open2, setOpen] = useState("");
  const [busy, setBusy] = useState(false);
  const [add, setAdd] = useState<Any>(null);
  const look = async () => (setBusy(true), await loadProviders(), setBusy(false));
  const custom: Any[] = useOpt("custom") || [];
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const id = `my-${add.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || Date.now()}`;
    if (custom.some((c) => c.id === id) || list?.some((p) => p.id === id)) return toast("There is already a provider with that name", true);
    await go(rpc("settings_set", { key: "custom", value: [...custom, { id, name: add.name, kind: add.kind, target: add.target.trim(), args: add.args || "", env: {} }] }));
    if (add.key) await go(rpc("key_set", { id, key: add.key }));
    setAdd(null);
    await look();
  };
  return (
    <>
      <p className="lead">Agents run with their own programs and your own sign-ins. Keys are kept in Windows Credential Manager, never in a file.</p>
      <div className="acts start-acts">
        <button type="button" onClick={() => void look()} disabled={busy}>{busy ? "Looking…" : "Look again"}</button>
        <button type="button" onClick={() => setAdd({ name: "", kind: "http", target: "", key: "", args: "" })}>Add a provider</button>
      </div>
      {add && (
        <form className="panel" onSubmit={(e) => void save(e)}>
          <Field label="Name"><input autoFocus required dir="auto" value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></Field>
          <Field label="Kind"><Pick label="Kind" value={add.kind} options={[["http", "Server with an OpenAI-style API"], ["acp", "Agent program that speaks ACP"], ["plain", "Any command that prints an answer"]]} set={(kind) => setAdd({ ...add, kind })} /></Field>
          <Field label={add.kind === "http" ? "Base address" : "Program"} hint={add.kind === "http" ? "For most servers it ends in /v1" : ""}><input required dir="ltr" placeholder={add.kind === "http" ? "http://127.0.0.1:8080/v1" : "my-agent"} value={add.target} onChange={(e) => setAdd({ ...add, target: e.target.value })} /></Field>
          {add.kind === "http" ? <Field label="API key" hint="Leave empty if the server needs none"><input type="password" autoComplete="off" value={add.key} onChange={(e) => setAdd({ ...add, key: e.target.value })} /></Field> : <Field label="Arguments" hint={add.kind === "plain" ? "{prompt} is replaced by the message" : ""}><input dir="ltr" value={add.args} placeholder={add.kind === "plain" ? "-p {prompt}" : "acp"} onChange={(e) => setAdd({ ...add, args: e.target.value })} /></Field>}
          <div className="acts"><button type="button" onClick={() => setAdd(null)}>Cancel</button><button type="submit" className="main">Add</button></div>
        </form>
      )}
      {!list && <p className="lead">Looking for agents on this computer…</p>}
      {list?.map((p) => (
        <section key={p.id} className="provider">
          <button type="button" className="note-row" aria-expanded={open2 === p.id} onClick={() => setOpen(open2 === p.id ? "" : p.id)}>
            <Lamp s={p.ready ? "done" : "idle"} />
            <span><strong>{p.name}</strong><small>{p.note}{p.ready && p.kind !== "http" ? ` at ${p.at}` : ""}</small></span>
            <Icon n={open2 === p.id ? "down" : "right"} s={14} />
          </button>
          {open2 === p.id && <Provider p={p} custom={custom} look={look} />}
        </section>
      ))}
    </>
  );
};
const Provider = ({ p, custom, look }: { p: Any; custom: Any[]; look: () => Promise<void> }) => {
  const mine = custom.find((c) => c.id === p.id);
  const over = useOpt<Any>("providers") || {};
  const o = mine || over[p.id] || {};
  const [has, again] = useLoad<boolean>(() => rpc("key_has", { id: p.id }), [p.id]);
  const [key, setKey] = useState("");
  const [env, setEnv] = useState(Object.entries(o.env || {}).map(([k, v]) => `${k}=${v}`).join("\n"));
  const [m, refresh] = useModels(p.ready ? p.id : "");
  const set = async (x: Any) => {
    if (mine) await go(rpc("settings_set", { key: "custom", value: custom.map((c) => (c.id === p.id ? { ...c, ...x } : c)) }));
    else await go(rpc("settings_set", { key: "providers", value: { ...over, [p.id]: { ...o, ...x } } }));
    await look();
  };
  const saveEnv = (t: string) => {
    const v: Any = {};
    for (const l of t.split("\n")) {
      const i = l.indexOf("=");
      if (i > 0) v[l.slice(0, i).trim()] = l.slice(i + 1).trim();
    }
    const secret = Object.keys(v).find((k) => /KEY|TOKEN|SECRET|PASSWORD/i.test(k));
    if (secret) return toast(`${secret} looks like a secret. Put it in the key field, so it is not written to a file.`, true);
    void set({ env: v });
  };
  const http = p.kind === "http";
  return (
    <div className="panel">
      {!p.ready && <p className="lead">{http ? p.install : <>To install it, run <code dir="ltr">{p.install}</code> {!/^See/.test(p.install) && <button type="button" onClick={() => void copy(p.install).then(() => toast("Copied"))}>Copy</button>}</>}</p>}
      <Field label={http ? "Base address" : "Program"} hint={http ? "" : "A name on PATH, or a full path"}><Text dir="ltr" value={o.target || (mine ? p.target : "")} placeholder={p.target} aria-label="Address or program" set={(target) => void set({ target })} /></Field>
      {!http && <Field label="Arguments"><Text dir="ltr" value={o.args || ""} placeholder={p.args} aria-label="Arguments" set={(args) => void set({ args })} /></Field>}
      <Field label="API key" hint={has ? "A key is saved in Windows Credential Manager" : http ? "Saved in Windows Credential Manager" : "Only if the program should use a key instead of its own sign-in"}>
        <span className="row">
          <input type="password" autoComplete="off" aria-label="API key" value={key} placeholder={has ? "••••••••" : ""} onChange={(e) => setKey(e.target.value)} />
          <button type="button" disabled={!key} onClick={() => void go(rpc("key_set", { id: p.id, key })).then(() => (setKey(""), again(), look()))}>Save</button>
          {has && <button type="button" onClick={() => void go(rpc("key_set", { id: p.id, key: "" })).then(() => (again(), look()))}>Forget</button>}
        </span>
      </Field>
      {!http && <Field label="Environment" hint="One NAME=value on each line. Not for secrets."><textarea rows={3} dir="ltr" aria-label="Environment" value={env} onChange={(e) => setEnv(e.target.value)} onBlur={() => saveEnv(env)} /></Field>}
      {p.ready && <p className="lead">{m ? (m.models.length ? `${m.models.length} models` : "This provider gives no list of models") : "Asking for its models…"} <button type="button" onClick={() => void refresh()}>Ask again</button></p>}
      {mine && <button type="button" className="danger" onClick={() => void confirm(`Remove “${p.name}”?`, "Chats that use it stay, but can't answer until you pick another provider.", "Remove").then(async (y) => { if (!y) return; await go(rpc("key_set", { id: p.id, key: "" })); await go(rpc("settings_set", { key: "custom", value: custom.filter((c) => c.id !== p.id) })); await look(); })}>Remove this provider</button>}
    </div>
  );
};

// ---------------------------------------------------------------- the rest

const Agents = () => {
  const folders: string[] = useOpt("skillFolders") || [];
  const [skills] = useLoad<Any[]>(() => rpc("skills", { cwd: "" }), [folders.length]);
  const put = (value: string[]) => void go(rpc("settings_set", { key: "skillFolders", value }));
  return (
    <>
      <Num path="agents.max" label="Agents at the same time" hint="Others wait in line" min={1} max={16} />
      <Num path="agents.idleMinutes" label="Close an idle agent program after (minutes)" hint="Frees its memory. The chat goes on where it was." min={1} max={240} />
      <Toggle path="agents.undo" label="Keep an undo point for each answer" hint="Remembers the files before and after, so one answer can be taken back" />
      <Toggle path="agents.together" label="Keep agents in the same project from overwriting each other" hint="Each one also hears what the others change. This includes Claude Code and OpenCode in terminals that you open from now on." />
      <h2>Limits for workflows</h2>
      <Num path="workflows.maxSteps" label="Steps in one run" min={1} max={500} />
      <Num path="workflows.maxMinutes" label="Minutes for one run" min={1} max={1440} />
      <Num path="workflows.maxTokens" label="Tokens in one run" min={1000} max={100000000} step={1000} />
      <Num path="workflows.parallel" label="Steps at the same time" min={1} max={8} />
      <Num path="schedule.runMissedHours" label="Run a missed schedule if it is at most this old (hours)" hint="0 skips missed ones" min={0} max={168} />
      <h2>Skills</h2>
      <p className="lead">{skills ? `${skills.length} found` : "Looking"} in your vault's Skills folder, Claude Code and OpenCode. Type / in a chat to use one.</p>
      {folders.map((f) => <div key={f} className="note-row"><code dir="ltr">{f}</code><span className="gap" /><B i="x" s={14} t="Remove" run={() => put(folders.filter((x) => x !== f))} /></div>)}
      <button type="button" onClick={() => void pickFolder("Folder with skills").then((f) => f && put([...folders, f]))}>Add a skills folder</button>
    </>
  );
};
const CanvasPage = () => (
  <>
    <Toggle path="canvas.snap" label="Snap to a grid" hint="Hold Ctrl while dragging to move freely" />
    <Toggle path="canvas.guides" label="Line up with other items" />
    <Toggle path="canvas.minimap" label="Show a small map" />
  </>
);
const Terminal = () => {
  const [shells] = useLoad<Any[]>(() => rpc("shells"), [useOpt("terminal.custom")]);
  const t = useOpt<Any>("terminal") || {};
  return (
    <>
      <Field label="Shell"><Pick label="Shell" value={t.shell || ""} options={[["", "The first one found"], ...(shells || []).map((s) => [s.id, s.name] as [string, string])]} set={(v) => void setOpt("terminal.shell", v)} /></Field>
      <Field label="Another shell" hint="Full path to a program"><Text dir="ltr" value={t.custom || ""} aria-label="Another shell" set={(v) => void setOpt("terminal.custom", v)} /></Field>
      <Num path="terminal.font" label="Text size" min={9} max={24} />
      <Num path="terminal.scrollback" label="Lines to keep" hint="More lines use more memory" min={200} max={20000} />
    </>
  );
};
const Notes = () => (
  <>
    <Toggle path="notifications.native" label="Windows notifications" hint="Shown only when Switchyard is not in front" />
    <h2>Tell me when</h2>
    <Toggle path="notifications.ask" label="an agent or workflow needs an answer" />
    <Toggle path="notifications.done" label="an agent or workflow finishes" />
    <Toggle path="notifications.error" label="something goes wrong" />
    <Toggle path="notifications.schedule" label="a schedule could not run" />
    <p className="lead">The inbox keeps all of these, whatever you choose here. A single chat can be muted in its own settings.</p>
  </>
);
const Shortcuts = () => {
  const mine = useOpt<Any>("shortcuts") || {};
  const [rec, setRec] = useState("");
  const put = (value: Any) => void go(rpc("settings_set", { key: "shortcuts", value }));
  const used = (k: string, id: string) => k && ACTIONS.find((a) => a.id !== id && keyFor(a) === k);
  return (
    <>
      <p className="lead">Click a shortcut, then press the new keys. Backspace removes it, Esc cancels.</p>
      <table className="grid-table keys">
        <tbody>
          {ACTIONS.map((a) => {
            const k = keyFor(a);
            const twin = used(k, a.id);
            return (
              <tr key={a.id}>
                <td>{a.name}{twin && <small className="warn">Also used for “{twin.name}”</small>}</td>
                <td>
                  <button type="button" className={rec === a.id ? "main" : ""} onClick={() => setRec(a.id)} onBlur={() => setRec("")} onKeyDown={(e) => {
                    if (rec !== a.id) return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === "Escape") return setRec("");
                    const s = pressed(e);
                    if (e.key === "Backspace") (put({ ...mine, [a.id]: "" }), setRec(""));
                    else if (/^(Ctrl|Alt|F\d)/.test(s) && !/(Ctrl|Alt|Shift)$/.test(s)) (put({ ...mine, [a.id]: s }), setRec(""));
                  }}>{rec === a.id ? "Press keys" : k || "None"}</button>
                </td>
                <td>{mine[a.id] !== undefined && <B i="undo" s={14} t="Back to the original" run={() => { const { [a.id]: _, ...r } = mine; put(r); }} />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <h2>On a canvas</h2>
      <table className="grid-table keys"><tbody>{[["New chat", "Double-click"], ["Pan", "Scroll, Space + drag, middle button"], ["Zoom", "Ctrl + scroll, Ctrl+= and Ctrl+-"], ["100%", "Ctrl+0"], ["Show everything", "Shift+1"], ["Show the selection", "Shift+2"], ["Group", "Ctrl+G"], ["Duplicate", "Ctrl+D, or Alt + drag"], ["Find", "Ctrl+F"], ["Undo and redo", "Ctrl+Z, Ctrl+Y"], ["Nudge", "Arrow keys, with Shift for more"]].map(([a, b]) => <tr key={a}><td>{a}</td><td><kbd>{b}</kbd></td><td /></tr>)}</tbody></table>
    </>
  );
};
const VoicePage = () => {
  const v = useOpt<Any>("voice") || {};
  return (
    <>
      <Field label="The microphone button uses"><Pick label="Voice" value={v.mode || "windows"} options={[["windows", "Windows voice typing"], ["command", "A speech program on this computer"]]} set={(m) => void setOpt("voice.mode", m)} /></Field>
      {v.mode === "command" ? (
        <Field label="Command" hint="It gets a 16 kHz WAV file as {file} and must print the text. Put a path with spaces in quotes. whisper.cpp works well. Switchyard never downloads a speech model."><Text dir="ltr" value={v.command || ""} placeholder="C:\whisper\whisper-cli.exe -m C:\whisper\ggml-base.bin -nt -f {file}" aria-label="Speech command" set={(c) => void setOpt("voice.command", c)} /></Field>
      ) : <p className="lead">Opens the same panel as Win+H. Windows may send the speech to Microsoft, depending on your Windows settings.</p>}
    </>
  );
};
const Storage = () => {
  const vault: string = useOpt("vault") || "";
  const [s, again] = useLoad<Any>(() => rpc("sizes"), []);
  const clean = async (what: string, title: string, text: string) => {
    if (!(await confirm(title, text, "Delete"))) return;
    if ((await go(rpc("clean", { what }).then(() => true))) !== undefined) (toast("Deleted"), again());
  };
  const restore = async () => {
    const zip = (await go(rpc<string[]>("pick", { what: "files", title: "Backup to open", ext: ["zip"] })))?.[0];
    const into = zip && (await pickFolder("Empty folder to restore into"));
    if (!into) return;
    if ((await go(rpc("vault_import", { zip, into }).then(() => true))) === undefined) return;
    if (await confirm("Open the restored vault now?", into, "Open it", false)) (await go(rpc("vault_open", { path: into })), open("Home.canvas"));
  };
  const rows: [string, string, (() => void)?][] = [
    ["vault", "Your items"], ["chats", "Chat messages"], ["trash", "Trash", () => open(":trash")],
    ["undo", "Undo points", () => void clean("undo", "Delete all undo points?", "Earlier answers can't be taken back any more. Your files stay as they are.")],
    ["together", "What agents changed", () => void clean("together", "Delete the record of what agents changed?", "Overwritten work can't be put back any more. Your files stay as they are.")],
    ["runs", "Workflow runs", () => void clean("runs", "Delete the history of all workflow runs?", "The workflows and what they wrote stay.")],
    ["worktrees", "Project copies of chats"],
    ["webview", "Browser data", () => void clean("pages", "Delete the browser data?", "Signs you out of sites you opened in their own window.")],
    ["logs", "Log", () => void clean("logs", "Delete the log?", "It only helps to find problems.")],
    ["plugins", "Plugins"], ["program", "The program"],
  ];
  return (
    <>
      <Field label="Vault" hint="Notes, canvases and chats are ordinary files here"><span className="row"><code dir="ltr">{vault}</code><button type="button" onClick={() => void openVault()}>Open another</button></span></Field>
      <div className="acts start-acts"><button type="button" onClick={() => void backup()}>Export a backup</button><button type="button" onClick={() => void restore()}>Restore a backup</button></div>
      <Num path="storage.trashDays" label="Empty the trash after (days)" hint="0 keeps everything" min={0} max={365} />
      <h2>Space used</h2>
      <table className="grid-table"><tbody>{rows.map(([k, l, f]) => <tr key={k}><td>{l}</td><td>{s ? size(s[k] || 0) : ""}</td><td>{f && <button type="button" onClick={f}>{k === "trash" ? "Open" : "Delete"}</button>}</td></tr>)}</tbody></table>
      <p className="lead">Your projects are never copied here, except when a chat gets its own Git copy. Agent programs keep their own data in their own folders.</p>
    </>
  );
};
const PERM: Any = { network: "Use the internet", "notes:read": "Read your notes", "notes:write": "Make new notes", notify: "Show notifications" };
const Plugins = () => {
  const [l, again] = useLoad<Any[]>(() => rpc("plugins"), [useOpt("plugins")]);
  const install = async () => {
    const f = await pickFolder("Folder of the plugin");
    if (!f) return;
    const m = await go(rpc("plugin_install", { path: f }));
    if (m) (toast(`Installed “${m.name}”. It is off until you turn it on.`), again());
  };
  const flip = async (p: Any, on: boolean) => {
    const wants: string[] = p.permissions || [];
    if (on && wants.length && !(await confirm(`Turn on “${p.name}”?`, `It will be able to: ${wants.map((w) => PERM[w].toLowerCase()).join(", ")}. It can't reach your files, agents or the shell.`, "Turn on", false))) return;
    await go(rpc("plugin_set", { id: p.id, patch: { on, grants: on ? wants : [] } }));
    again();
  };
  const addCard = async (p: Any, c: Any) => {
    const t = await go(rpc<string>("plugin_file", { id: p.id, file: c.file }));
    if (t) await create("card", "", c.name, t);
  };
  const addFlow = async (p: Any, c: Any) => {
    const t = await go(rpc<string>("plugin_file", { id: p.id, file: c.file }));
    if (t) await create("flow", "", c.name, t);
  };
  return (
    <>
      <p className="lead">A plugin is a folder with a plugin.json. Its pages run in the same sandbox as cards, with only the rights you allow. Nothing is installed from the internet.</p>
      <div className="acts start-acts"><button type="button" onClick={() => void install()}>Install from a folder</button></div>
      {(l || []).map((p) => (
        <section key={p.id} className="panel">
          <Switch label={p.name} hint={`${p.about || ""}${p.version ? ` Version ${p.version}.` : ""}`} on={p.on} set={(v) => void flip(p, v)} />
          {(p.permissions || []).length > 0 && <p className="lead">Asks to: {p.permissions.map((x: string) => PERM[x].toLowerCase()).join(", ")}</p>}
          {p.on && (
            <div className="chips">
              {(p.tabs || []).map((t: Any) => <button key={t.file} type="button" onClick={() => open(`:plugin:${p.id}/${t.file}`)}><Icon n="open" s={14} />{t.name}</button>)}
              {(p.cards || []).map((c: Any) => <button key={c.file} type="button" onClick={() => void addCard(p, c)}><Icon n="card" s={14} />Add “{c.name}”</button>)}
              {(p.workflows || []).map((c: Any) => <button key={c.file} type="button" onClick={() => void addFlow(p, c)}><Icon n="flow" s={14} />Add “{c.name}”</button>)}
              {(p.skins || []).map((s: Any) => <button key={s.name} type="button" onClick={() => void setOpt("appearance.skin", `plugin:${p.id}/${s.name}`)}><Icon n="sun" s={14} />Use “{s.name}”</button>)}
            </div>
          )}
          {p.on && (p.settings || []).map((c: Any) => <Field key={c.id} label={c.label}>{c.options ? <Pick label={c.label} value={p.config?.[c.id] ?? c.default ?? ""} options={c.options.map((o: string) => [o, o])} set={(v) => void go(rpc("plugin_set", { id: p.id, patch: { config: { [c.id]: v } } })).then(again)} /> : <Text value={p.config?.[c.id] ?? c.default ?? ""} aria-label={c.label} set={(v) => void go(rpc("plugin_set", { id: p.id, patch: { config: { [c.id]: v } } })).then(again)} />}</Field>)}
          <button type="button" onClick={() => void confirm(`Remove “${p.name}”?`, "Its files are deleted from Switchyard. Cards you made from it stay.", "Remove").then(async (y) => { if (y) (await go(rpc("plugin_remove", { id: p.id })), again()); })}>Remove</button>
        </section>
      ))}
      {l && !l.length && <Empty t="No plugins are installed." />}
    </>
  );
};
const Remote = () => {
  const r = use((s) => s.remote) || {};
  const [code, setCode] = useState<Any>(null);
  useTick(1000, !!code);
  const left = code ? Math.max(0, Math.round((code.until - Date.now()) / 1000)) : 0;
  const flip = async (on: boolean) => {
    if (on && !(await confirm("Let phones on your network connect?", "Switchyard will listen on your local network. A phone needs a one-time code, and you allow each one here. Nothing goes through the internet.", "Turn on", false))) return;
    setCode(null);
    await go(rpc("remote_on", { on }));
  };
  return (
    <>
      <Switch label="Phone access" hint="Read chats, send messages and answer permission questions from a phone on the same Wi-Fi. No terminals, files or settings." on={!!r.on} set={(v) => void flip(v)} />
      <Num path="remote.port" label="Port" hint="Used the next time you turn it on" min={1024} max={65535} />
      {r.on && (
        <div className="panel">
          <p>Open at <code dir="ltr">{r.address}</code></p>
          {!code || !left ? <button type="button" className="main" onClick={() => void go(rpc("remote_code")).then((c) => c && setCode(c))}>Pair a phone</button> : (
            <div className="pair">
              <img alt={`QR code for ${code.url}`} src={`data:image/svg+xml;utf8,${encodeURIComponent(code.svg)}`} />
              <div>
                <p>Scan this with the phone's camera, or open the address above and type the code.</p>
                <p className="code">{code.code}</p>
                <p className="lead">Works once, for {Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</p>
              </div>
            </div>
          )}
          <p className="lead">The connection is encrypted with a certificate made on this computer, so the phone's browser warns you the first time. Check that the fingerprint it shows starts with <code dir="ltr">{String(r.print || "").slice(0, 23)}</code></p>
        </div>
      )}
      <h2>Phones</h2>
      {(r.devices || []).map((d: Any) => <div key={d.id} className="note-row"><Icon n="phone" s={16} /><span dir="auto"><strong>{d.name}</strong><small>Added {when(d.added)}, last seen {ago(d.seen)}</small></span><button type="button" onClick={() => void go(rpc("remote_revoke", { id: d.id }))}>Remove access</button></div>)}
      {!r.devices?.length && <p className="lead">No phone has access.</p>}
    </>
  );
};
const FEATS: [string, string, string][] = [["web", "Web pages", "Pages in tabs and on canvases"], ["term", "Terminals", ""], ["flow", "Workflows and schedules", "Schedules that are on keep running"], ["sketch", "Sketches", ""], ["voice", "Voice input", ""]];
const Features = () => {
  const f = useOpt<Any>("features") || {};
  return (
    <>
      <p className="lead">Parts you turn off are hidden and never loaded. Items you already made stay.</p>
      {FEATS.map(([k, l, h]) => <Switch key={k} label={l} hint={h} on={f[k] !== false} set={(v) => void go(rpc("settings_set", { key: "features", value: { ...f, [k]: v } }))} />)}
    </>
  );
};
const About = () => {
  const [log] = useLoad<string>(() => rpc("logs"), []);
  const b = get().boot;
  return (
    <>
      <p>Switchyard {b.version}. A local workspace for AI agents.</p>
      <p className="lead">It has no account, no telemetry and no server of its own. Data is kept in <code dir="ltr">{b.data}</code> and your vault.</p>
      <button type="button" onClick={() => void go(rpc("open_in", { editor: "explorer", path: b.data }))}>Show the data folder</button>
      <details><summary>Log</summary><pre className="log-text" dir="ltr">{log || "Empty"}</pre></details>
    </>
  );
};

