// Starting points for workflows. Agent steps begin with read-only rights.
import type { Any } from "./store";

type Flow = { id: string; name: string; nodes: Any[]; edges: Any[] };
const e = (from: string, to: string, when = "always") => ({ id: `${from}-${to}-${when}`, from, to, when });
export const FLOWS: Flow[] = [
  { id: "blank", name: "Empty", nodes: [{ id: "in", type: "input", title: "Input", x: 80, y: 120 }, { id: "a", type: "agent", title: "Agent", prompt: "{{input}}", x: 380, y: 120 }, { id: "out", type: "output", title: "Output", x: 680, y: 120 }], edges: [e("in", "a"), e("a", "out")] },
  {
    id: "review",
    name: "Two reviewers, one summary",
    nodes: [
      { id: "in", type: "input", title: "What to review", text: "", x: 60, y: 200 },
      { id: "bugs", type: "agent", title: "Bugs", prompt: "Look for real bugs in the following. List each with its file and line. Change nothing.\n\n{{input}}", x: 360, y: 80 },
      { id: "clear", type: "agent", title: "Clarity", prompt: "Say what is hard to understand in the following and how to simplify it. Change nothing.\n\n{{input}}", x: 360, y: 320 },
      { id: "sum", type: "agent", title: "Summary", prompt: "Merge these two reviews into one short list, most important first.\n\nBugs:\n{{bugs}}\n\nClarity:\n{{clarity}}", x: 680, y: 200 },
      { id: "note", type: "note", title: "Save", path: "Review {{date}}", mode: "new", x: 980, y: 200 },
    ],
    edges: [e("in", "bugs"), e("in", "clear"), e("bugs", "sum"), e("clear", "sum"), e("sum", "note")],
  },
  {
    id: "draft",
    name: "Draft, check, approve",
    nodes: [
      { id: "in", type: "input", title: "Task", text: "", x: 60, y: 160 },
      { id: "draft", type: "agent", title: "Draft", prompt: "{{input}}\n\nIf there are notes on an earlier try, follow them:\n{{prev}}", retries: 1, x: 340, y: 160 },
      { id: "check", type: "agent", title: "Check", prompt: "Task:\n{{input}}\n\nAnswer:\n{{draft}}\n\nIf the answer is good, reply with only: OK. If not, say what to fix.", x: 640, y: 160 },
      { id: "ok", type: "decision", title: "Good enough?", of: "{{check}}", test: "starts", value: "OK", maxVisits: 3, x: 940, y: 160 },
      { id: "you", type: "approval", title: "Your approval", text: "{{draft}}", x: 1220, y: 80 },
      { id: "note", type: "note", title: "Save", path: "Draft {{date}}", text: "{{draft}}", mode: "new", x: 1500, y: 80 },
    ],
    edges: [e("in", "draft"), e("draft", "check"), e("check", "ok"), e("ok", "you", "pass"), e("ok", "draft", "fail"), e("you", "note", "pass")],
  },
  {
    id: "daily",
    name: "Daily report into a note",
    nodes: [
      { id: "when", type: "schedule", title: "Every morning", on: false, rule: { every: "weekdays", time: "09:00" }, x: 60, y: 120 },
      { id: "a", type: "agent", title: "Report", prompt: "Summarise what changed in this project since yesterday, from its Git history. Change nothing.", minutes: 10, x: 360, y: 120 },
      { id: "note", type: "note", title: "Add to the log", path: "Daily report", text: "## {{date}}\n\n{{report}}", mode: "append", x: 660, y: 120 },
    ],
    edges: [e("when", "a"), e("a", "note")],
  },
];
