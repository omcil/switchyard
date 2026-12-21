// A pretend model server for real agent programs: OpenAI style and Anthropic style, on this computer only.
// A message says what the "model" does, see steps.mjs. It asks for one tool at a time and then answers with
// what the tools gave back.
import fs from "node:fs";
import http from "node:http";
import { gate, steps } from "./steps.mjs";

const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((x) => (x.type === "tool_result" ? "" : x.text || "")).join("\n") : "");
/** The steps of the last message that has some, and the results since then. */
const plan = (msgs) => {
  let at = -1, list = null;
  msgs.forEach((m, i) => { if (m.role === "user") { const s = steps(text(m.content)); if (s) (at = i), (list = s); } });
  const res = msgs.slice(at + 1).flatMap((m) => (m.role === "tool" ? [text(m.content)] : m.role === "user" && Array.isArray(m.content) ? m.content.filter((x) => x.type === "tool_result").map((x) => text(x.content)) : []));
  return { list: list || [], res };
};
export const model = (port, logFile) =>
  new Promise((up) => {
    const srv = http.createServer(async (q, r) => {
      let b = "";
      for await (const c of q) b += c;
      const j = b ? JSON.parse(b) : {};
      if (logFile && b) fs.appendFileSync(logFile, JSON.stringify({ url: q.url, j }) + "\n");
      if (/count_tokens/.test(q.url)) return r.end(JSON.stringify({ input_tokens: 10 }));
      if (/\/models/.test(q.url)) return r.setHeader("content-type", "application/json"), r.end(JSON.stringify({ object: "list", data: [{ id: "pretend", object: "model", display_name: "Pretend", type: "model", created_at: "2026-01-01T00:00:00Z" }] }));
      // What `ollama launch` asks before it starts a program.
      const own = { name: "pretend:latest", model: "pretend:latest", modified_at: "2026-01-01T00:00:00Z", size: 1, digest: "0".repeat(64), details: { format: "gguf", family: "qwen3", context_length: 40960 }, capabilities: ["completion", "tools"] };
      if (q.url === "/") return r.end("Ollama is running");
      if (q.url.startsWith("/api/")) {
        const a = { "/api/tags": { models: [own] }, "/api/ps": { models: [] }, "/api/version": { version: "0.40.0" }, "/api/show": { details: own.details, capabilities: own.capabilities, model_info: { "general.architecture": "qwen3", "qwen3.context_length": 40960 } } }[q.url];
        r.writeHead(a ? 200 : 404, { "content-type": "application/json" });
        return r.end(JSON.stringify(a || { error: "not found" }));
      }
      const { list, res } = plan(j.messages || []);
      const s = (j.tools || []).length ? list[res.length] : null;
      const say = s ? "" : list.length ? `RESULTS ${JSON.stringify(res)}` : "Hello.";
      if (s?.gate) await gate(s.gate);
      r.writeHead(200, { "content-type": j.stream ? "text/event-stream" : "application/json" });
      const id = "call_" + Math.random().toString(36).slice(2, 12);
      if (/\/messages/.test(q.url)) {
        const ev = (type, d) => r.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
        const block = s ? { type: "tool_use", id: "toolu_" + id, name: s.tool, input: {} } : { type: "text", text: "" };
        const msg = { id: "msg_" + id, type: "message", role: "assistant", model: j.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } };
        if (!j.stream) return r.end(JSON.stringify({ ...msg, content: [s ? { ...block, input: s.args } : { type: "text", text: say }], stop_reason: s ? "tool_use" : "end_turn" }));
        ev("message_start", { message: msg });
        ev("content_block_start", { index: 0, content_block: block });
        ev("content_block_delta", { index: 0, delta: s ? { type: "input_json_delta", partial_json: JSON.stringify(s.args) } : { type: "text_delta", text: say } });
        ev("content_block_stop", { index: 0 });
        ev("message_delta", { delta: { stop_reason: s ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
        ev("message_stop", {});
        return r.end();
      }
      const d = s ? { role: "assistant", tool_calls: [{ index: 0, id, type: "function", function: { name: s.tool, arguments: JSON.stringify(s.args) } }] } : { role: "assistant", content: say };
      const fin = s ? "tool_calls" : "stop";
      if (!j.stream) return r.end(JSON.stringify({ id, object: "chat.completion", choices: [{ index: 0, message: d, finish_reason: fin }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }));
      const ch = (delta, finish_reason = null) => r.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: j.model, choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
      ch(d);
      ch({}, fin);
      r.write(`data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: 1, model: j.model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } })}\n\n`);
      r.end("data: [DONE]\n\n");
    });
    srv.listen(port, "127.0.0.1", () => up(srv));
  });
if (process.argv[1]?.endsWith("model.mjs") && process.argv[2]) await model(+process.argv[2], process.argv[3]);
