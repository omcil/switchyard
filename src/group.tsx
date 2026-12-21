// What a chat with several agents adds: who is in it, who is speaking, and what it has used so far.
import { useMemo, useState } from "react";
import { addRef, Blocks, MODES, ModelPick, providerName, useChat, useModels, type Chat } from "./chat";
import { confirm, get, go, menu, open, rpc, use, type Any, type MenuItem } from "./store";
import { B, Icon, Lamp, num, Pick, secs, Switch, Text, useTick } from "./ui";

/** Agents that can join. Adding one to an ordinary chat turns it into a group. */
export const addItems = (c: Chat): MenuItem[] => {
  const l = (get().providers || []).filter((p) => p.ready);
  return l.length ? l.map((p) => ({ label: p.name, icon: "plus", run: () => void add(c, p.id) })) : [{ label: "Connect an AI first", icon: "gear", run: () => open(":settings:providers") }];
};
const add = (c: Chat, provider: string) => go(rpc("group_add", { p: c.p, opts: { provider } }));
const stateOf = (c: Chat, id: string) => c.live.info?.now?.find((x: Any) => x.id === id)?.status || "idle";

export const Who = ({ name, provider }: { name: string; provider: string }) => {
  const ai = use((s) => s.providers)?.find((p) => p.id === provider)?.name;
  return (
    <p className="who">
      <b dir="auto">{name}</b>
      {ai && ai !== name && <small>{ai}</small>}
    </p>
  );
};
/** Members in the order they take turns, and what the conversation has used. */
export const Strip = ({ c, small, panel }: { c: Chat; small?: boolean; panel: () => void }) => {
  const used = useMemo(() => {
    const t = { turns: 0, in: 0, out: 0, cost: 0 };
    for (const { usage: u } of c.messages) if (u) (t.turns++, (t.in += (u.in || 0) + (u.cached || 0)), (t.out += u.out || 0), (t.cost += u.cost || 0));
    return t;
  }, [c.messages]);
  return (
    <div className="crew" role="group" aria-label="Agents in this group">
      {c.meta.members.map((m: Any) => (
        <button key={m.id} type="button" title={`Ask ${m.name}: ${providerName(m.provider)}, ${MODES.find((x) => x[0] === m.permission)?.[1]}`} onClick={() => addRef(c.p, { kind: "mention", path: m.name })}>
          <Lamp s={c.live.pending.some((p: Any) => p.by === m.id) ? "waiting" : stateOf(c, m.id)} state={m.state} />
          <span dir="auto">{m.name}</span>
        </button>
      ))}
      <B i="plus" s={15} t="Add an agent" run={(e) => menu(e, addItems(c))} />
      <B i="people" s={15} t="Members" run={panel} />
      {used.turns > 0 && (
        <span className="used" title={`${used.turns} turns. ${num(used.in)} tokens read, ${num(used.out)} written. A group has no limit, so press Stop when you have enough.`}>
          {num(used.in + used.out)} tokens{!small && ` in ${used.turns} ${used.turns === 1 ? "turn" : "turns"}`}{used.cost > 0 && `, $${used.cost.toFixed(2)}`}
        </span>
      )}
    </div>
  );
};
export const Crew = ({ c, close }: { c: Chat; close: () => void }) => (
  <div className="panel">
    <header><strong>Members</strong><B i="x" t="Close" s={14} run={close} /></header>
    {c.meta.members.map((m: Any) => <Member key={m.id} c={c} m={m} />)}
    <Join c={c} />
  </div>
);
/** One button for each agent that can join. */
export const Join = ({ c }: { c: Chat }) => {
  const ready = (use((s) => s.providers) || []).filter((p) => p.ready);
  return (
    <div className="chips">
      {ready.map((p) => <button key={p.id} type="button" onClick={() => void add(c, p.id)}><Icon n="plus" s={14} />{p.name}</button>)}
      {!ready.length && <button type="button" onClick={() => open(":settings:providers")}>Connect an AI first</button>}
    </div>
  );
};
const Member = ({ c, m }: { c: Chat; m: Any }) => {
  const providers = use((s) => s.providers) || [];
  const [models] = useModels(m.provider);
  const [more, show] = useState(false);
  const put = (patch: Any) => void go(rpc("chat_set", { p: c.p, m: m.id, patch }));
  const mode = async (permission: string) => {
    if (permission === "full" && !(await confirm(`Give ${m.name} full access?`, `It can change any file and run any command in ${c.cwd} and beyond, without asking you. The other agents can talk to it.`, "Give full access"))) return;
    put({ permission });
  };
  return (
    <div className="member" role="group" aria-label={m.name}>
      <div className="member-row">
        <Text value={m.name} aria-label={`Name of ${m.name}`} maxLength={40} set={(name) => void go(rpc("group_name", { p: c.p, m: m.id, name }))} />
        <Pick label="Provider" value={m.provider} options={providers.filter((p) => p.ready || p.id === m.provider).map((p) => [p.id, p.name])} set={(provider) => put({ provider })} />
        <ModelPick provider={m.provider} value={m.model} set={(model) => put({ model })} />
        {models?.efforts?.length > 0 && <Pick label="Thinking effort" value={m.effort || ""} options={[["", "Default effort"], ...models.efforts.map((e: Any) => [e.id, e.name] as [string, string])]} set={(effort) => put({ effort })} />}
        <Pick label="Permission" cls={`mode ${m.permission}`} value={m.permission} options={MODES.map((x) => [x[0], x[1]])} set={(v) => void mode(v)} />
        <B i="gear" s={15} t={`More about ${m.name}`} on={more} run={() => show(!more)} />
        {stateOf(c, m.id) !== "idle" && <B i="stop" s={15} t={`Stop ${m.name} only`} run={() => void go(rpc("chat_stop", { p: c.p, m: m.id }))} />}
        <B i="x" s={15} t={`Take ${m.name} out of the group`} run={() => void go(rpc("group_drop", { p: c.p, m: m.id }))} />
      </div>
      {more && (
        <>
          <label className="field"><span>Instructions for {m.name} only</span><Text rows={3} value={m.instructions || ""} set={(instructions) => put({ instructions })} /></label>
          <Switch label="Workspace tools" hint="Lets this agent make notes, cards and canvases" on={m.tools ?? providers.find((p) => p.id === m.provider)?.kind !== "http"} set={(tools) => put({ tools })} />
        </>
      )}
    </div>
  );
};
/** An answer while it is being written. */
export const Speaking = ({ c, id }: { c: Chat; id: string }) => {
  const x = useChat(c.p, id);
  const m = c.meta.members.find((m: Any) => m.id === id);
  const l = x.live;
  useTick(1000, l.status === "running");
  if (!m || x.err || !x.meta || l.status === "idle" || (l.turn && c.messages.some((y) => y.id === l.turn.id)) || (l.status === "waiting" && !l.turn?.blocks.length)) return null;
  if (l.status === "queued") return <p className="now"><Lamp s="queued" /><span dir="auto">{m.name}</span> waits for a free place. The limit is in Settings.</p>;
  return (
    <article className="msg assistant" aria-busy="true">
      <Who name={m.name} provider={m.provider} />
      <Blocks bs={l.turn?.blocks || []} live />
      {l.status === "running" && <p className="now"><Lamp s="running" /> {l.turn?.blocks.length ? "Working" : `Waiting for ${providerName(m.provider)}`} · {secs(Math.floor((Date.now() - l.started) / 1000) * 1000)}</p>}
    </article>
  );
};
/** Puts “had nothing to add” lines that follow each other on one line. */
export const folded = (l: Any[]) => {
  const out: Any[] = [];
  for (const m of l) {
    const b = out.at(-1);
    if (m.k === "pass" && b?.k === "pass") out[out.length - 1] = { ...b, id: m.id, names: [...new Set([...b.names, m.name])] };
    else out.push(m.k === "pass" ? { ...m, names: [m.name] } : m);
  }
  return out;
};
