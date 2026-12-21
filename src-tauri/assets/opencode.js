// Written by Switchyard. Tells it what this agent reads and writes, and brings back what others did.
// When Switchyard does not answer, everything goes on as without it.
import net from "node:net";

const { SY_PORT, SY_TOKEN } = process.env;
const ask = (hook) =>
  new Promise((done) => {
    if (!SY_PORT || !SY_TOKEN) return done({});
    let text = "";
    const end = () => {
      clearTimeout(late);
      s.destroy();
      let r;
      try {
        r = JSON.parse(text);
      } catch {}
      done(r || {});
    };
    const late = setTimeout(() => end(), 20000);
    const s = net.connect(+SY_PORT, "127.0.0.1", () => s.write(JSON.stringify({ token: SY_TOKEN, hook: { from: "opencode", ...hook } }) + "\n"));
    s.setEncoding("utf8");
    s.on("data", (d) => ((text += d), d.endsWith("\n") && end()));
    s.on("error", end);
    s.on("close", end);
  });
const TOOLS = ["read", "write", "edit", "patch", "apply_patch", "shell", "bash", "execute"];

export default {
  id: "switchyard",
  async setup(ctx) {
    // A helper has a session of its own, which names the one that started it.
    const known = new Map();
    const where = async (session) => {
      let w = known.get(session);
      if (w) return w;
      w = { session, root: session, cwd: ctx.location?.directory || process.cwd() };
      try {
        for (let id = session, i = 0; id && i < 8; i++) {
          const s = await ctx.session.get({ sessionID: id });
          if (i === 0 && s?.location?.directory) w.cwd = s.location.directory;
          w.root = id;
          id = s?.parentID;
        }
      } catch {}
      known.set(session, w);
      return w;
    };
    await ctx.tool.hook("execute.before", async (e) => {
      if (!TOOLS.includes(e.tool)) return;
      const r = await ask({ at: "before", ...(await where(e.sessionID)), tool: e.tool, call: e.id, input: e.input });
      if (r.deny) throw new Error(r.deny);
    });
    await ctx.tool.hook("execute.after", async (e) => {
      if (!TOOLS.includes(e.tool)) return;
      const to = e.result?.content;
      const r = await ask({ at: "after", ...(await where(e.sessionID)), tool: e.tool, call: e.id, input: e.input, ok: e.status === "completed", hears: Array.isArray(to) });
      if (r.text && Array.isArray(to)) to.push({ type: "text", text: r.text });
    });
    const news = new Map();
    await ctx.session.hook("prompt", async (e) => {
      const w = await where(e.sessionID);
      if (w.session !== w.root) return;
      const r = await ask({ at: "prompt", ...w, text: String(e.prompt?.text || "").slice(0, 2000) });
      if (r.text) news.set(w.root, r.text);
      else news.delete(w.root);
    });
    await ctx.session.hook("context", (e) => {
      const text = news.get(e.sessionID);
      if (text && Array.isArray(e.system)) e.system.push({ type: "text", text });
    });
    // The turn is over when the agent and all its helpers have stopped.
    const busy = new Map();
    (async () => {
      for await (const e of ctx.event.subscribe()) {
        const what = /^session\.execution\.(\w+)$/.exec(e.type)?.[1];
        if (!what || !e.data?.sessionID) continue;
        const w = await where(e.data.sessionID);
        const l = busy.get(w.root) || new Set();
        busy.set(w.root, l);
        if (what === "started") l.add(w.session);
        else if (l.delete(w.session) && !l.size) {
          busy.delete(w.root);
          void ask({ at: "idle", ...w });
        }
      }
    })().catch(() => {});
  },
};
