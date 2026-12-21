// Stand-in for an agent that speaks the Agent Client Protocol over stdio.
import { createInterface } from "node:readline";
import fs from "node:fs";
import path from "node:path";
import { gate, steps } from "./steps.mjs";
if (process.argv.includes("--version")) {
  console.log("acp 0.0 (stand-in)");
  process.exit(0);
}
const out = (v) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...v }) + "\n");
const wait = new Map();
let later = [];
let n = 100,
  cwd = ".",
  stop = false;
const up = (update) => out({ method: "session/update", params: { sessionId: "s1", update } });
const call = (method, params) =>
  new Promise((ok) => {
    const id = ++n;
    wait.set(id, ok);
    out({ id, method, params });
  });
createInterface({ input: process.stdin })
  .on("line", async (l) => {
    const m = JSON.parse(l);
    if (!m.method) {
      wait.get(m.id)?.(m.result);
      return;
    }
    if (m.method === "initialize")
      return out({
        id: m.id,
        result: {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, promptCapabilities: { image: true, embeddedContext: true } },
          authMethods: [],
        },
      });
    // --no-tools: refuses tools from outside, in the words OpenClaw 2026.11 uses. --broken: fails for another reason.
    if (/^session\/(new|load)$/.test(m.method) && process.argv.some((a) => /^--(no-tools|broken|takes-tools)$/.test(a))) {
      const tools = m.params.mcpServers.length;
      fs.appendFileSync(new URL("./acp-calls.txt", import.meta.url), `${m.method} ${tools}\n`);
      const no = (details) => out({ id: m.id, error: { code: -32603, message: "Internal error", data: { details } } });
      if (process.argv.includes("--broken")) return no("The gateway is not running");
      if (tools && process.argv.includes("--no-tools")) return no("ACP bridge mode does not support per-session MCP servers. Configure MCP on the OpenClaw gateway or agent instead.");
      if (m.method === "session/load") return (cwd = m.params.cwd), out({ id: m.id, result: {} });
    }
    if (m.method === "session/new") {
      cwd = m.params.cwd;
      return out({
        id: m.id,
        result: {
          sessionId: "s1",
          modes: {
            currentModeId: "default",
            availableModes: [
              { id: "default", name: "Default" },
              { id: "plan", name: "Plan" },
            ],
          },
        },
      });
    }
    if (m.method === "session/cancel") {
      stop = true;
      return;
    }
    if (m.method === "session/prompt") {
      stop = false;
      const t = m.params.prompt.map((b) => b.text || "").join(" ");
      // What the app says when it stopped something. Does the steps marked `told`, and repeats what it heard.
      const heard = /^This is from Switchyard/.test(t);
      const all = heard ? later : steps(t);
      if (!heard) later = (all || []).filter((s) => s.told);
      else later = [];
      const list = all?.filter((s) => heard || !s.told);
      if (heard && !list.length) return up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "TOLD " + t } }), out({ id: m.id, result: { stopReason: "end_turn" } });
      if (list) {
        for (const s of list) {
          if (s.gate) await gate(s.gate);
          if (!s.tool) continue;
          const toolCallId = "s" + ++n;
          const f = path.join(cwd, s.args.path);
          const old = fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null;
          const reads = s.tool === "read";
          if (reads && s.hidden) continue;
          const content = reads ? [] : [{ type: "diff", path: f, oldText: s.args.old ?? old, newText: s.args.content }];
          const toolCall = { toolCallId, title: s.tool + " " + s.args.path, kind: reads ? "read" : "edit", locations: [{ path: f }], content };
          up({ sessionUpdate: "tool_call", status: "pending", ...toolCall });
          let yes = reads || s.quiet;
          if (!yes) {
            const options = [{ optionId: "y", name: "Allow", kind: "allow_once" }, { optionId: "n", name: "Reject", kind: "reject_once" }];
            yes = (await call("session/request_permission", { sessionId: "s1", toolCall, options }))?.outcome?.optionId === "y";
          }
          if (yes && !reads) fs.writeFileSync(f, s.args.old ? old.replace(s.args.old, s.args.content) : s.args.content);
          up({ sessionUpdate: "tool_call_update", toolCallId, status: yes ? "completed" : "failed" });
        }
        up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: (heard ? "TOLD " + t : "steps done") + " " } });
        return out({ id: m.id, result: { stopReason: "end_turn" } });
      }
      up({ sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "thinking" } });
      up({ sessionUpdate: "plan", entries: [{ content: "Write it", status: "in_progress", priority: "high" }] });
      if (/slow/.test(t)) {
        for (let i = 0; i < 400 && !stop; i++) {
          up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "w" + i + " " } });
          await new Promise((r) => setTimeout(r, 40));
        }
        return out({ id: m.id, result: { stopReason: stop ? "cancelled" : "end_turn" } });
      }
      up({
        sessionUpdate: "tool_call",
        toolCallId: "c1",
        title: "Write acp.txt",
        kind: "edit",
        status: "pending",
        locations: [{ path: path.join(cwd, "acp.txt") }],
        rawInput: { path: "acp.txt" },
      });
      const r = await call("session/request_permission", {
        sessionId: "s1",
        toolCall: { toolCallId: "c1", title: "Write acp.txt", kind: "edit" },
        options: [
          { optionId: "y", name: "Allow", kind: "allow_once" },
          { optionId: "n", name: "Reject", kind: "reject_once" },
        ],
      });
      const yes = r?.outcome?.optionId === "y";
      if (yes) fs.writeFileSync(path.join(cwd, "acp.txt"), "ready");
      up({
        sessionUpdate: "tool_call_update",
        toolCallId: "c1",
        status: yes ? "completed" : "failed",
        content: [{ type: "content", content: { type: "text", text: yes ? "ok" : "no" } }],
      });
      up({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: yes ? "done" : "refused" } });
      return out({ id: m.id, result: { stopReason: "end_turn" } });
    }
    if (m.id != null) out({ id: m.id, error: { code: -32601, message: "Method not found" } });
  })
  .on("close", () => process.exit(0));
