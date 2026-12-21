// Stand-in for Claude Code: speaks its stream-json protocol, calls no model.
import { createInterface } from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { gate, steps } from "./steps.mjs";
if (process.argv.includes("--version")) {
  console.log("2.1.317 (stand-in)");
  process.exit(0);
}
const out = (v) => process.stdout.write(JSON.stringify(v) + "\n");
const wait = new Map();
let n = 0,
  stopped = false;
const a = process.argv;
const sid = a[a.indexOf("--resume") + 1] && a.includes("--resume") ? a[a.indexOf("--resume") + 1] : "fake-" + process.pid;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = async (t, ms = 5) => {
  for (const w of t.match(/\S+\s*/g) || []) {
    if (stopped) return;
    out({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: w } } });
    await sleep(ms);
  }
  out({ type: "assistant", message: { content: [{ type: "text", text: t }], usage: { input_tokens: 100, cache_read_input_tokens: 900 } } });
};
const ask = (tool_name, input, tool_use_id) =>
  new Promise((ok) => {
    const id = "r" + ++n;
    wait.set(id, ok);
    out({ type: "control_request", request_id: id, request: { subtype: "can_use_tool", tool_name, input, tool_use_id } });
  });
// Plugins that the environment names, and their hooks, run the way Claude Code runs them.
// STANDIN_OLD=1 behaves like a version from before that.
const plugins = process.env.STANDIN_OLD ? [] : (process.env.CLAUDE_CODE_PLUGIN_DIRS || "").split(";").filter(Boolean);
const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : {});
const hooks = plugins.map((d) => read(d + "/hooks/hooks.json").hooks || {});
const hook = async (hook_event_name, x = {}) => {
  const all = hooks.flatMap((h) => h[hook_event_name] || []).filter((m) => !m.matcher || new RegExp(`^(?:${m.matcher})$`).test(x.tool_name));
  const got = [];
  for (const h of all.flatMap((m) => m.hooks)) {
    const c = spawn(h.command, h.args, { windowsHide: true });
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.stdin.end(JSON.stringify({ session_id: sid, transcript_path: "t", cwd: process.cwd(), hook_event_name, ...x }));
    await new Promise((r) => c.on("close", r));
    if (o.trim()) got.push(JSON.parse(o).hookSpecificOutput);
  }
  return { deny: got.find((g) => g.permissionDecision === "deny")?.permissionDecisionReason, text: got.map((g) => g.additionalContext || "").join("") };
};
const act = {
  Read: (i) => fs.readFileSync(i.file_path, "utf8"),
  Write: (i) => (fs.writeFileSync(i.file_path, i.content), "File written"),
  Edit: (i) => {
    const t = fs.readFileSync(i.file_path, "utf8");
    if (!t.includes(i.old_string)) throw new Error("String to replace not found in file");
    fs.writeFileSync(i.file_path, t.replace(i.old_string, () => i.new_string));
    return "File edited";
  },
  Bash: (i) => spawnSync(i.command, { shell: true, encoding: "utf8" }).stdout,
  mcp__plugin_tools_switchyard__project_work: (i) => mcp(plugins.map((d) => read(d + "/.mcp.json").mcpServers?.switchyard).find(Boolean), { name: "project_work", arguments: i }).then((r) => r.content?.[0].text || JSON.stringify(r)),
};
/** Does what the message says, one tool after the other, and returns what each of them gave back. */
async function work(list, mode) {
  const res = [];
  for (const s of list) {
    if (s.gate) await gate(s.gate);
    if (!s.tool) continue;
    const id = "toolu_" + process.pid + "_" + ++n;
    const i = { ...s.args };
    if (i.file_path) i.file_path = path.resolve(i.file_path);
    const x = { tool_name: s.tool, tool_input: i, tool_use_id: id };
    if (mode) out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: s.tool, input: i }], usage: { input_tokens: 10 } } });
    let { deny: no, text } = await hook("PreToolUse", x),
      r = "";
    const asks = mode && s.tool !== "Read" && !(mode === "acceptEdits" && /Write|Edit/.test(s.tool));
    if (!no && asks) {
      const a = await ask(s.tool, i, id);
      if (a.behavior !== "allow") no = a.message;
    }
    let bad = !!no;
    if (!no) {
      try {
        r = await act[s.tool](i);
      } catch (e) {
        (r = e.message), (bad = true);
      }
      text += (await hook(bad ? "PostToolUseFailure" : "PostToolUse", { ...x, tool_response: {} })).text;
    }
    if (mode) out({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: bad, content: no || r }] } });
    res.push((no || r) + (text ? "\n" + text : ""));
  }
  return res;
}
/** One call to the workspace tools of the app. */
async function mcp(s, q) {
  const c = spawn(s.command, s.args, { env: { ...process.env, ...s.env }, windowsHide: true });
  let id = 0;
  const w = new Map();
  createInterface({ input: c.stdout }).on("line", (l) => {
    const v = JSON.parse(l);
    w.get(v.id)?.(v);
  });
  const go = (method, params) =>
    new Promise((k) => {
      w.set(++id, k);
      c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const i = await go("initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  const l = await go("tools/list", {});
  const r = await go("tools/call", q);
  c.stdin.end();
  return { ...(r.result || { error: r.error }), server: i.result.serverInfo.name, tools: l.result.tools.map((x) => x.name) };
}
const result = (x = {}) =>
  out({
    type: "result",
    subtype: "success",
    is_error: false,
    result: "",
    session_id: sid,
    total_cost_usd: 0.0123,
    usage: { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 42 },
    modelUsage: { m: { contextWindow: 200000 } },
    ...x,
  });
// In a group chat the newest message from the user says what every member does.
let task = "",
  times = 0;
async function group(t) {
  stopped = false;
  out({ type: "system", subtype: "init", session_id: sid, model: "stand-in" });
  const you = /you="([^"]*)"/.exec(t)[1];
  const msgs = [...t.matchAll(/<message from="([^"]*)">\n([\s\S]*?)\n<\/message>/g)].map((m) => [m[1], m[2]]);
  const why = t.trim().split("\n").at(-1);
  const user = msgs.findLast((m) => m[0] === "User");
  if (user) [task, times] = [user[1], 0];
  const say2 = async (s, ms) => (await say(s, ms), result(stopped ? { subtype: "error_during_execution", is_error: true } : { result: s }));
  times++;
  const hand = /hand to (\w+)/.exec(task);
  if (/break/.test(task) && you === "Bo") process.exit(3);
  if (/write/.test(task)) {
    if (times > 1) return say2("[pass]");
    const r = await ask("Write", { file_path: path.join(process.cwd(), `by-${you}.txt`), content: "x" });
    if (r.behavior === "allow") fs.writeFileSync(path.join(process.cwd(), `by-${you}.txt`), you + "\n");
    return say2(r.behavior === "allow" ? "wrote it" : "may not");
  }
  if (/slow/.test(task)) return say2(Array.from({ length: 400 }, (_, i) => "word" + i).join(" "), 40);
  // "forever 1000" waits that many milliseconds before each word.
  if (/forever/.test(task)) return say2(`${you} ${times}`, +(/forever (\d+)/.exec(task)?.[1] || 30));
  if (/rounds (\d+)/.test(task)) return say2(times <= +/rounds (\d+)/.exec(task)[1] ? `${you} ${times}` : "[pass]", 0);
  if (hand && you !== hand[1] && times === 1) return say2(`@${hand[1]} what do you think?`);
  if (/quiet/.test(task) && you !== "Ada") return say2("Nothing from me. [pass]");
  return say2(times > 1 ? "[pass]" : "SAW " + JSON.stringify({ you, msgs, why, sid, members: /members="([^"]*)"/.exec(t)[1] }).replaceAll("@", "\\u0040"), 0);
}
async function turn(t) {
  stopped = false;
  out({ type: "system", subtype: "init", session_id: sid, model: "stand-in" });
  const call = /^mcp (\{[\s\S]*\})/.exec(t);
  if (call) {
    const f = a[a.indexOf("--mcp-config") + 1];
    const { server, tools, ...r } = await mcp(read(f).mcpServers.switchyard, JSON.parse(call[1]));
    await say(JSON.stringify({ server, tools, r: r.error || r }));
    return result();
  }
  if (/ping/.test(t)) {
    await say("pong " + sid);
    return result({ result: "pong " + sid });
  }
  if (/crash/.test(t)) {
    await say("about to fail");
    process.stderr.write("boom: something broke\n");
    process.exit(3);
  }
  if (/limit/.test(t)) {
    out({
      type: "rate_limit_event",
      rate_limit_info: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600, rateLimitType: "five_hour" },
    });
    return result({ subtype: "error_during_execution_x", is_error: true, result: "Usage limit reached" });
  }
  if (/slow/.test(t)) {
    await say(Array.from({ length: 400 }, (_, i) => "word" + i).join(" "), 40);
    return result(stopped ? { subtype: "error_during_execution", is_error: true } : {});
  }
  if (/question/.test(t)) {
    const r = await ask("AskUserQuestion", {
      questions: [
        {
          question: "Which colour?",
          header: "Colour",
          options: [
            { label: "Red", description: "warm" },
            { label: "Blue", description: "cold" },
          ],
          multiSelect: false,
        },
      ],
    });
    const s = "You chose " + JSON.stringify(r.updatedInput?.answers || r.message);
    await say(s);
    return result({ result: s });
  }
  if (/plan/.test(t)) {
    const r = await ask("ExitPlanMode", { plan: "1. Look\n2. Change" });
    await say(r.behavior);
    return result({ result: r.behavior });
  }
  const id = "t" + ++n,
    input = { file_path: path.join(process.cwd(), "claude.txt"), content: "ready" };
  out({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Write", input }], usage: { input_tokens: 10 } } });
  const r = await ask("Write", input);
  if (r.behavior === "allow") fs.writeFileSync(input.file_path, input.content);
  out({
    type: "user",
    message: {
      content: [
        { type: "tool_result", tool_use_id: id, is_error: r.behavior !== "allow", content: r.behavior === "allow" ? "File written" : r.message },
      ],
    },
  });
  await say(r.behavior === "allow" ? "done" : "refused");
  result({ result: r.behavior === "allow" ? "done" : "refused" });
}
let first = true;
/** A message with steps. Says what it heard about others, and what each tool gave back. */
async function script(t, list) {
  stopped = false;
  out({ type: "system", subtype: "init", session_id: sid, model: "stand-in" });
  if (first) await hook("SessionStart", { source: "startup" });
  first = false;
  const { text } = await hook("UserPromptSubmit", { prompt: t });
  const heard = (/<others_in_this_project>[\s\S]*<\/others_in_this_project>/.exec(t)?.[0] || "") + text;
  const res = await work(list, a[a.indexOf("--permission-mode") + 1]);
  const s = "RESULTS " + JSON.stringify({ heard, res });
  await say(s, 0);
  await hook("Stop");
  result({ result: s });
}
// In a terminal: `claude "what to do"` does it and ends, like `claude -p`.
if (!a.includes("--input-format")) {
  const t = a.at(-1);
  await hook("SessionStart", { source: "startup" });
  const { text } = await hook("UserPromptSubmit", { prompt: t });
  const res = await work(steps(t) || [], "");
  await hook("Stop");
  fs.writeFileSync(`${process.env.SWITCHYARD_TESTS}/run/said-${/SAY(\w+)/.exec(t)?.[1]}.json`, JSON.stringify({ heard: text, res }));
  console.log("finished " + t.slice(0, 20));
  await gate(/UNTIL(\w+)/.exec(t)?.[1] || "open");
  await hook("SessionEnd", { reason: "other" });
  process.exit(0);
}
createInterface({ input: process.stdin })
  .on("line", (l) => {
    const v = JSON.parse(l);
    if (v.type === "user") {
      const t = v.message.content
        .filter((c) => c.text)
        .map((c) => c.text)
        .join("\n");
      const list = steps(t);
      void (list ? script(t, list) : t.includes("<group_chat ") ? group(t) : turn(t.split("\n").at(-1)));
    }
    else if (v.type === "control_response") {
      const r = v.response;
      wait.get(r.request_id)?.(r.response);
      wait.delete(r.request_id);
    } else if (v.type === "control_request") {
      if (v.request.subtype === "interrupt") stopped = true;
      out({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: v.request_id,
          response:
            v.request.subtype === "initialize"
              ? { models: [{ value: "haiku", displayName: "Haiku", description: "small", supportedEffortLevels: ["low", "high"] }] }
              : {},
        },
      });
    }
  })
  .on("close", () => process.exit(0));
