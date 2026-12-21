// Stand-in for `codex exec --json`.
import fs from "node:fs";
import path from "node:path";
import { gate, steps } from "./steps.mjs";
if (process.argv.includes("--version")) {
  console.log("codex-cli 0.0 (stand-in)");
  process.exit(0);
}
const out = (v) => console.log(JSON.stringify(v));
let t = "";
for await (const c of process.stdin) t += c;
const arg = process.argv.slice(2);
fs.writeFileSync(new URL("./codex-args.json", import.meta.url), JSON.stringify(arg));
out({ type: "thread.started", thread_id: "th-1" });
out({ type: "turn.started" });
for (const [i, s] of (steps(t) || []).entries()) {
  if (s.gate) await gate(s.gate);
  if (!s.tool) continue;
  const item = { id: "s" + i, type: "file_change", changes: [{ path: path.resolve(s.args.path), kind: "update" }] };
  out({ type: "item.started", item: { ...item, status: "in_progress" } });
  fs.writeFileSync(s.args.path, s.args.content);
  out({ type: "item.completed", item: { ...item, status: "completed" } });
}
out({ type: "item.started", item: { id: "i1", type: "command_execution", command: "dir", status: "in_progress" } });
out({
  type: "item.completed",
  item: { id: "i1", type: "command_execution", command: "dir", aggregated_output: "README.md", exit_code: 0, status: "completed" },
});
out({ type: "item.completed", item: { id: "i2", type: "agent_message", text: "codex says " + (arg.includes("resume") ? "again" : "hello") } });
out({ type: "turn.completed", usage: { input_tokens: 50, cached_input_tokens: 10, output_tokens: 7 } });
