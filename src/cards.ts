// Ready-made cards. Each is one HTML file that runs in the same sandbox as any other card.
// The page gets `card.get()`, `card.set(data)`, `card.onData(fn)`, `card.save(name, text)` and `card.refresh()`.
type Card = { id: string; name: string; w: number; h: number; html: string };
const page = (title: string, css: string, body: string, js: string) => `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
h1 { font-size: 16px; margin: 0 0 10px; font-weight: 600 }
.row { display: flex; gap: 8px; align-items: center }
.row > input { flex: 1; min-width: 0 }
.muted { color: var(--muted) }
.x { border: 0; padding: 2px 7px; color: var(--muted) }
.x:hover { color: var(--bad) }
${css}
</style>
</head>
<body>
${body}
<script>
const $ = (s) => document.querySelector(s);
const el = (t, p = {}, ...c) => { const e = Object.assign(document.createElement(t), p); e.append(...c); return e; };
${js}
</script>
</body>
</html>
`;

export const CARDS: Card[] = [
  {
    id: "check", name: "Checklist", w: 340, h: 380,
    html: page("Checklist", `li { display: flex; gap: 8px; align-items: center; padding: 4px 0 } ul { list-style: none; margin: 0 0 10px; padding: 0 } li span { flex: 1 } .done span { text-decoration: line-through; color: var(--muted) } progress { width: 100%; height: 6px; accent-color: var(--good) }`,
      `<progress id="bar" max="1" value="0" aria-label="Done"></progress><ul id="list"></ul><form class="row" id="add"><input id="text" dir="auto" placeholder="Add an item" aria-label="New item"><button>Add</button></form>`,
      `let d = { items: [] };
const save = () => (card.set(d), draw());
const draw = () => {
  $("#bar").value = d.items.length ? d.items.filter((i) => i.done).length / d.items.length : 0;
  $("#list").replaceChildren(...d.items.map((i, n) => {
    const box = el("input", { type: "checkbox", checked: !!i.done, onchange: () => { i.done = box.checked; save(); } });
    return el("li", { className: i.done ? "done" : "" }, box, el("span", { dir: "auto", textContent: i.text }), el("button", { className: "x", textContent: "×", ariaLabel: "Remove", onclick: () => { d.items.splice(n, 1); save(); } }));
  }));
};
$("#add").onsubmit = (e) => { e.preventDefault(); const t = $("#text").value.trim(); if (t) { d.items.push({ text: t }); $("#text").value = ""; save(); } };
const use = (x) => { d = { items: [], ...x }; draw(); };
card.onData(use); card.get().then(use);`),
  },
  {
    id: "track", name: "Habit tracker", w: 560, h: 320,
    html: page("Habit tracker", `td, th { padding: 3px 4px; border: 0; text-align: center; font-weight: 400 } td:first-child, th:first-child { text-align: start; width: 100% } .d { width: 24px; height: 24px; padding: 0; border-radius: 50% } .d[aria-pressed=true] { background: var(--good); border-color: var(--good) } th { color: var(--muted); font-size: 12px }`,
      `<table><thead id="head"></thead><tbody id="rows"></tbody></table><form class="row" id="add" style="margin-top:10px"><input id="text" dir="auto" placeholder="Add a habit" aria-label="New habit"><button>Add</button></form>`,
      `let d = { habits: [] };
const key = (t) => [t.getFullYear(), String(t.getMonth() + 1).padStart(2, "0"), String(t.getDate()).padStart(2, "0")].join("-");
const days = () => Array.from({ length: 10 }, (_, i) => { const t = new Date(); t.setDate(t.getDate() - 9 + i); return t; });
const save = () => (card.set(d), draw());
const streak = (h) => { let n = 0; const t = new Date(); if (!h.days[key(t)]) t.setDate(t.getDate() - 1); while (h.days[key(t)]) { n++; t.setDate(t.getDate() - 1); } return n; };
const draw = () => {
  $("#head").replaceChildren(el("tr", {}, el("th"), ...days().map((t) => el("th", { textContent: t.getDate() })), el("th", { textContent: "Streak" }), el("th")));
  $("#rows").replaceChildren(...d.habits.map((h, i) => el("tr", {}, el("td", { dir: "auto", textContent: h.name }), ...days().map((t) => { const k = key(t); return el("td", {}, Object.assign(el("button", { className: "d", title: k, onclick: () => { h.days[k] ? delete h.days[k] : (h.days[k] = 1); save(); } }), { ariaPressed: String(!!h.days[k]), ariaLabel: h.name + " " + k })); }), el("td", { textContent: streak(h) }), el("td", {}, el("button", { className: "x", textContent: "×", ariaLabel: "Remove", onclick: () => { d.habits.splice(i, 1); save(); } })))));
};
$("#add").onsubmit = (e) => { e.preventDefault(); const t = $("#text").value.trim(); if (t) { d.habits.push({ name: t, days: {} }); $("#text").value = ""; save(); } };
const use = (x) => { d = { habits: [], ...x }; draw(); };
card.onData(use); card.get().then(use);`),
  },
  {
    id: "calc", name: "Calculator", w: 290, h: 400,
    html: page("Calculator", `#out { width: 100%; font-size: 24px; text-align: end; margin-bottom: 8px } #keys { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px } #keys button { padding: 11px 0; font-size: 16px } .op { color: var(--accent) } #was { min-height: 20px; text-align: end }`,
      `<div id="was" class="muted"></div><input id="out" inputmode="decimal" aria-label="Sum" autocomplete="off"><div id="keys"></div>`,
      `// Reads the sum itself, so no text is ever run as code.
const sum = (s) => {
  const t = s.replace(/×/g, "*").replace(/÷/g, "/").replace(/−/g, "-").replace(/,/g, ".").match(/\\d+\\.?\\d*|\\.\\d+|[-+*/()%^]/g) || [];
  let i = 0;
  const atom = () => { const x = t[i++]; if (x === "(") { const v = add(); i++; return v; } if (x === "-") return -pow(); if (x === "+") return pow(); return parseFloat(x); };
  const pct = () => { let v = atom(); while (t[i] === "%") { i++; v /= 100; } return v; };
  const pow = () => { const v = pct(); return t[i] === "^" ? (i++, v ** pow()) : v; };
  const mul = () => { let v = pow(); while (t[i] === "*" || t[i] === "/") v = t[i++] === "*" ? v * pow() : v / pow(); return v; };
  const add = () => { let v = mul(); while (t[i] === "+" || t[i] === "-") v = t[i++] === "+" ? v + mul() : v - mul(); return v; };
  const v = add();
  return i >= t.length && Number.isFinite(v) ? String(+v.toPrecision(12)) : "";
};
const out = $("#out");
const go = () => { const r = sum(out.value); if (r === "") { $("#was").textContent = out.value ? "Can't work that out" : ""; return; } $("#was").textContent = out.value + " ="; out.value = r; card.set({ last: r }); };
const press = (k) => { if (k === "=") return go(); if (k === "C") { out.value = ""; $("#was").textContent = ""; return; } if (k === "⌫") out.value = out.value.slice(0, -1); else out.value += k; out.focus(); };
for (const k of "C()⌫789÷456×123−0.%+".match(/./gu)) $("#keys").append(el("button", { type: "button", textContent: k, className: /[\\d.]/.test(k) ? "" : "op", onclick: () => press(k) }));
$("#keys").append(Object.assign(el("button", { type: "button", textContent: "=", className: "op", onclick: go }), { style: "grid-column: span 4" }));
out.onkeydown = (e) => { if (e.key === "Enter" || e.key === "=") { e.preventDefault(); go(); } };
card.get().then((d) => { if (d.last) out.value = d.last; });`),
  },
  {
    id: "timer", name: "Timer", w: 300, h: 260,
    html: page("Timer", `body { text-align: center } #t { font-size: 52px; font-variant-numeric: tabular-nums; font-weight: 300; margin: 6px 0 } .row { justify-content: center; margin-bottom: 10px } #t.over { color: var(--accent) }`,
      `<div class="row" id="sets"></div><div id="t" role="timer">25:00</div><div class="row"><button id="go">Start</button><button id="reset">Reset</button></div>`,
      `let d = { total: 1500, left: 1500, end: 0 }, tick = 0;
const left = () => d.end ? Math.max(0, Math.round((d.end - Date.now()) / 1000)) : d.left;
const beep = () => { try { const a = new AudioContext(), o = a.createOscillator(), g = a.createGain(); o.connect(g).connect(a.destination); g.gain.value = .15; o.frequency.value = 660; o.start(); o.stop(a.currentTime + .5); } catch {} };
const draw = () => {
  const s = left();
  $("#t").textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  $("#t").className = s ? "" : "over";
  $("#go").textContent = d.end ? "Pause" : "Start";
  if (d.end && !s) { d = { ...d, end: 0, left: 0 }; card.set(d); beep(); }
  clearInterval(tick);
  if (d.end) tick = setInterval(draw, 500);
};
const put = (x) => { d = { ...d, ...x }; card.set(d); draw(); };
for (const m of [5, 15, 25, 50]) $("#sets").append(el("button", { textContent: m + " min", onclick: () => put({ total: m * 60, left: m * 60, end: 0 }) }));
$("#go").onclick = () => d.end ? put({ left: left(), end: 0 }) : put({ end: Date.now() + (left() || d.total) * 1000 });
$("#reset").onclick = () => put({ left: d.total, end: 0 });
card.get().then((x) => { d = { ...d, ...x }; draw(); });`),
  },
  {
    id: "chart", name: "Chart", w: 520, h: 380,
    html: page("Chart", `svg { width: 100%; height: auto; display: block } text { fill: var(--muted); font-size: 12px } .axis { stroke: var(--line) } .bar { fill: var(--accent) } .ln { fill: none; stroke: var(--accent); stroke-width: 2; stroke-linejoin: round } .dot { fill: var(--accent); stroke: var(--bg); stroke-width: 2 } g:hover .bar { opacity: .8 } textarea { width: 100%; height: 110px; resize: vertical } #tip { min-height: 20px } input#title { border: 0; padding: 0; font-size: 16px; font-weight: 600; width: 100% }`,
      `<input id="title" dir="auto" aria-label="Title" placeholder="Title"><div id="tip" class="muted" role="status"></div><div id="plot"></div><details id="edit"><summary>Data</summary><p class="muted">One line for each point: a name, a comma and a number.</p><textarea id="csv" aria-label="Data"></textarea><div class="row"><label><input type="radio" name="k" value="bar"> Columns</label><label><input type="radio" name="k" value="line"> Line</label></div></details>`,
      `let d = { title: "", kind: "bar", points: [["Mon", 3], ["Tue", 5], ["Wed", 2], ["Thu", 8], ["Fri", 6]] };
const ns = "http://www.w3.org/2000/svg";
const s = (t, a, ...c) => { const e = document.createElementNS(ns, t); for (const k in a) e.setAttribute(k, a[k]); e.append(...c); return e; };
const nice = (m) => { const p = 10 ** Math.floor(Math.log10(m || 1)); return [1, 2, 4, 5, 10].map((x) => x * p).find((x) => x >= m) || 1; };
const draw = (typing) => {
  const P = d.points, W = 480, H = 200, max = nice(Math.max(...P.map((p) => p[1]), 0)), min = Math.min(0, ...P.map((p) => p[1])), y = (v) => H - (v - min) / (max - min || 1) * H, b = W / (P.length || 1), w = Math.min(24, b * .66), skip = Math.ceil(P.length / 10);
  const svg = s("svg", { viewBox: "-44 -10 530 235", role: "img" });
  svg.setAttribute("aria-label", (d.title || "Chart") + ": " + P.map((p) => p.join(" ")).join(", "));
  for (const f of [0, .5, 1]) { const v = min + (max - min) * f; svg.append(s("line", { x1: 0, x2: W, y1: y(v), y2: y(v), class: "axis" }), s("text", { x: -8, y: y(v) + 4, "text-anchor": "end" }, String(+v.toPrecision(4)))); }
  if (d.kind === "line") svg.append(s("path", { class: "ln", d: P.map((p, i) => (i ? "L" : "M") + (i * b + b / 2) + " " + y(p[1])).join("") }));
  P.forEach((p, i) => {
    const x = i * b + b / 2, g = s("g", {}, s("rect", { x: i * b, y: 0, width: b, height: H, fill: "transparent" }));
    if (d.kind === "line") g.append(s("circle", { class: "dot", cx: x, cy: y(p[1]), r: 4.5 }));
    else { const h = Math.abs(y(p[1]) - y(0)), r = Math.min(4, h), up = p[1] >= 0 ? -1 : 1; g.append(s("path", { class: "bar", d: "M" + (x - w / 2) + " " + y(0) + "v" + up * (h - r) + "q0 " + up * r + " " + r + " " + up * r + "h" + (w - 2 * r) + "q" + r + " 0 " + r + " " + -up * r + "v" + -up * (h - r) + "z" })); }
    g.onpointerenter = () => { $("#tip").textContent = p[0] + ": " + p[1]; };
    svg.append(g);
    if (i % skip === 0) svg.append(s("text", { x, y: H + 18, "text-anchor": "middle" }, String(p[0]).slice(0, 12)));
  });
  svg.onpointerleave = () => { $("#tip").textContent = ""; };
  $("#plot").replaceChildren(svg);
  if (!typing) { $("#title").value = d.title; $("#csv").value = P.map((p) => p.join(", ")).join("\\n"); }
  document.querySelector("[name=k][value=" + (d.kind === "line" ? "line" : "bar") + "]").checked = true;
};
$("#csv").oninput = () => { d.points = $("#csv").value.split("\\n").map((l) => { const i = l.lastIndexOf(","); return [l.slice(0, i).trim(), parseFloat(l.slice(i + 1))]; }).filter((p) => p[0] && Number.isFinite(p[1])); card.set(d); draw(true); };
$("#title").oninput = () => { d.title = $("#title").value; card.set(d); };
document.querySelectorAll("[name=k]").forEach((r) => r.onchange = () => { d.kind = r.value; card.set(d); draw(); });
const use = (x) => { if (Array.isArray(x.points)) d = { ...d, ...x }; draw(); };
card.onData(use); card.get().then(use);`),
  },
  {
    id: "table", name: "Table", w: 600, h: 380,
    html: page("Table", `td input { border: 0; padding: 4px; width: 100%; min-width: 70px } th input { border: 0; font-weight: 600; width: 100%; min-width: 70px; padding: 4px } td, th { padding: 2px } .wrap { overflow: auto; max-height: calc(100vh - 80px) } tr:hover .x { visibility: visible } .x { visibility: hidden } .x:focus { visibility: visible }`,
      `<div class="row" style="margin-bottom:8px"><button id="r">Add a row</button><button id="c">Add a column</button><button id="s">Save as CSV</button></div><div class="wrap"><table><thead id="h"></thead><tbody id="b"></tbody></table></div>`,
      `let d = { cols: ["Name", "Value"], rows: [["", ""]] };
const save = () => card.set(d);
const cell = (v, f, l) => el("input", { value: v ?? "", dir: "auto", ariaLabel: l, oninput: (e) => { f(e.target.value); save(); } });
const draw = () => {
  $("#h").replaceChildren(el("tr", {}, ...d.cols.map((c, i) => { const t = el("th", {}, cell(c, (v) => d.cols[i] = v, "Column " + (i + 1))); t.ondblclick = () => { d.sort = i; d.rows.sort((a, b) => String(a[i]).localeCompare(String(b[i]), undefined, { numeric: true })); save(); draw(); }; t.title = "Double-click to sort"; return t; }), el("th")));
  $("#b").replaceChildren(...d.rows.map((r, n) => el("tr", {}, ...d.cols.map((c, i) => el("td", {}, cell(r[i], (v) => r[i] = v, c + " " + (n + 1)))), el("td", {}, el("button", { className: "x", textContent: "×", ariaLabel: "Remove row", onclick: () => { d.rows.splice(n, 1); save(); draw(); } })))));
};
$("#r").onclick = () => { d.rows.push(d.cols.map(() => "")); save(); draw(); $("#b").lastChild.querySelector("input").focus(); };
$("#c").onclick = () => { d.cols.push("Column " + (d.cols.length + 1)); d.rows.forEach((r) => r.push("")); save(); draw(); };
$("#s").onclick = () => card.save("table.csv", [d.cols, ...d.rows].map((r) => r.map((v) => /[",\\n]/.test(v) ? '"' + String(v).replace(/"/g, '""') + '"' : v).join(",")).join("\\r\\n"));
const use = (x) => { if (Array.isArray(x.cols) && Array.isArray(x.rows)) d = x; draw(); };
card.onData(use); card.get().then(use);`),
  },
  {
    id: "form", name: "Form", w: 420, h: 440,
    html: page("Form", `form { display: grid; gap: 10px } label { display: grid; gap: 4px } input, textarea, select { width: 100% } #list { margin-top: 14px } #list div { border-top: 1px solid var(--line); padding: 6px 0 }`,
      `<form id="f"></form><div id="list"></div>`,
      `// Change these fields, or ask an agent to, and the form follows.
const FIELDS = [
  { id: "name", label: "Name", type: "text" },
  { id: "kind", label: "Kind", type: "select", options: ["Idea", "Bug", "Question"] },
  { id: "text", label: "Details", type: "textarea" },
];
let d = { entries: [] };
const draw = () => $("#list").replaceChildren(el("p", { className: "muted", textContent: d.entries.length + (d.entries.length === 1 ? " entry" : " entries") }), ...d.entries.slice().reverse().slice(0, 50).map((e) => el("div", { dir: "auto" }, el("strong", { textContent: e.name || "Untitled" }), el("span", { className: "muted", textContent: "  " + e.kind }), el("br"), e.text || "")));
for (const f of FIELDS) {
  const i = f.type === "select" ? el("select", {}, ...f.options.map((o) => el("option", { textContent: o }))) : el(f.type === "textarea" ? "textarea" : "input", { dir: "auto", rows: 3 });
  i.name = f.id;
  $("#f").append(el("label", {}, f.label, i));
}
$("#f").append(el("div", { className: "row" }, el("button", { textContent: "Add" }), el("button", { type: "button", textContent: "Save all as JSON", onclick: () => card.save("entries.json", JSON.stringify(d.entries, null, 2)) })));
$("#f").onsubmit = (e) => { e.preventDefault(); d.entries.push({ ...Object.fromEntries(new FormData(e.target)), at: new Date().toISOString() }); card.set(d); e.target.reset(); draw(); };
const use = (x) => { d = { entries: [], ...x }; draw(); };
card.onData(use); card.get().then(use);`),
  },
  {
    id: "dash", name: "Dashboard", w: 560, h: 320,
    html: page("Dashboard", `#grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 18px 24px } dt { color: var(--muted); font-size: 13px } dd { margin: 0; font-size: 28px; font-weight: 300 } .note { font-size: 13px; color: var(--muted) } header { display: flex; justify-content: space-between; gap: 12px; align-items: start; padding-inline-end: 30px } #edit { margin-top: 14px } textarea { width: 100%; height: 130px; font-family: Consolas, monospace; font-size: 12px }`,
      `<header><h1 id="t" dir="auto"></h1><button id="go">Refresh</button></header><dl id="grid"></dl><p class="note" id="when"></p><details id="edit"><summary>Data</summary><textarea id="raw" spellcheck="false" aria-label="Data as JSON"></textarea></details>`,
      `// Data looks like { title, items: [{ name, value, note }], updated }. An agent or a workflow can fill it.
let d = { title: "Overview", items: [{ name: "Open tasks", value: 4, note: "2 due today" }, { name: "Build", value: "Passing" }, { name: "Coverage", value: "81%" }] };
const draw = () => {
  $("#t").textContent = d.title || "Overview";
  $("#grid").replaceChildren(...(d.items || []).map((i) => el("div", {}, el("dt", { dir: "auto", textContent: i.name }), el("dd", { dir: "auto", textContent: i.value }), el("span", { className: "note", dir: "auto", textContent: i.note || "" }))));
  $("#when").textContent = d.text || (d.updated ? "Updated " + new Date(d.updated).toLocaleString() : "");
  if (document.activeElement !== $("#raw")) $("#raw").value = JSON.stringify(d, null, 2);
};
$("#raw").onchange = () => { try { d = JSON.parse($("#raw").value); card.set(d); draw(); } catch { $("#when").textContent = "That is not valid JSON"; } };
$("#go").onclick = () => card.refresh();
const use = (x) => { if (Object.keys(x).length) d = { ...d, ...x }; draw(); };
card.onData(use); card.get().then(use);`),
  },
  {
    id: "blank", name: "Empty card", w: 420, h: 360,
    html: page("Card", ``, `<h1>New card</h1><p class="muted">Use the card's menu to edit its code, or ask an agent to build something here.</p>`, `card.get().then((d) => {\n  // d is what this card saved earlier. card.set({ ... }) saves again.\n});`),
  },
];
