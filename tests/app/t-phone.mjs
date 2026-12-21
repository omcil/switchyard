// Drives the phone page in a phone-sized view, against a second copy of the app on port 9444.
import fs from "node:fs";
import { spawn } from "node:child_process";
process.env.CDP = "9444";
const { main, attach } = await import("./cdp.mjs");
import { HERE, S, script } from "./env.mjs";
const D = S + "/run/life";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (f) => script(f, { CDP: "9444", DATA: D, ARGS: "--ignore-certificate-errors" });
const res = [];
const test = async (area, name, f) => {
  const t = Date.now();
  let r;
  try {
    r = { area, name, ok: true, note: (await f()) || "" };
  } catch (e) {
    r = { area, name, ok: false, note: String(e.message || e).slice(0, 400) };
  }
  r.ms = Date.now() - t;
  res.push(r);
  console.log(r.ok ? "ok  " : "FAIL", area, "|", name, "|", r.ms + "ms", r.note ? "| " + r.note : "");
};
const is = (v, w) => {
  if (!v) throw new Error("not true: " + w);
};
const until = async (f, ms, w) => {
  const t = Date.now();
  for (;;) {
    const v = await f().catch(() => 0);
    if (v) return v;
    if (Date.now() - t > ms) throw new Error("timed out: " + w);
    await sleep(60);
  }
};
sh("start.sh");
const p = await main();
const ok = async (m, a) => {
  const r = await p.rpc(m, a);
  if ("err" in r) throw new Error(m + ": " + r.err);
  return r.ok;
};
await ok("settings_set", { key: "providers", value: JSON.parse(fs.readFileSync(S + "/run/data/settings.json", "utf8")).providers });
await ok("settings", { patch: { general: { provider: "claude" }, remote: { port: 4748 } } });
await ok("providers");
fs.mkdirSync(D + "/proj", { recursive: true });
const r = await ok("remote_on", { on: true });
const code = await ok("remote_code");
fs.rmSync(S + "/run/edge", { recursive: true, force: true });
const edge = spawn(
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  [
    "--headless=new",
    "--user-data-dir=" + S + "/run/edge",
    "--remote-debugging-port=9445",
    "--ignore-certificate-errors",
    "--no-first-run",
    "--disable-background-networking",
    `https://127.0.0.1:4748/#pair=${code.code}`,
  ],
  { stdio: "ignore" },
);
const q = await until(async () => attach((t) => t.type === "page" && t.url.includes("127.0.0.1:4748"), 9445), 15000, "the phone page");
await q.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 2, mobile: true });
const shot = (n) => q.shot(S + "/shots/phone-" + n + ".png");
const btn = (t, s = "button") => `[...document.querySelectorAll(${JSON.stringify(s)})].find(b=>b.textContent.trim()===${JSON.stringify(t)})`;
const put = (s, v) =>
  q.ev(
    `(()=>{const e=document.querySelector(${JSON.stringify(s)});e.focus();e.value=${JSON.stringify(v)};e.dispatchEvent(new Event("input",{bubbles:true}))})()`,
  );
await test("phone page", "pairs with the code from the link after a yes on the computer", async () => {
  await q.until(`document.querySelector("form.mid input")`);
  is((await q.ev(`document.querySelector("form.mid input").value`)) === code.code, "the code is filled in");
  is(await q.ev(`document.querySelector("#foot").offsetHeight===0`), "no message box while pairing");
  await shot("pair");
  await q.click(btn("Connect"));
  const a = await until(async () => (await ok("remote")).asks[0], 6000, "the request");
  await p.until(`document.querySelector("[role=alertdialog]")`);
  await p.shot(S + "/shots/phone-ask.png");
  await p.click(`[...document.querySelectorAll("[role=alertdialog] button")].at(-1)`);
  await q.until(`document.querySelector("#head h1")?.textContent==="Chats"`, 8000);
  is(!(await q.ev("location.hash")), "the code is gone from the address");
});
let c;
await test("phone page", "starts a chat, answers a permission question and sees the result live", async () => {
  await q.click(btn("New chat"));
  await q.until(`document.querySelector("form.mid textarea")`);
  await put("form.mid textarea", "write");
  await shot("new");
  await q.click(btn("Send", "form.mid button"));
  await q.until(`document.querySelector(".ask")`, 10000);
  await shot("ask");
  is(await q.ev(`document.querySelector("#main").scrollWidth<=document.querySelector("#main").clientWidth`), "nothing wider than the screen");
  const t = await q.ev(`[...document.querySelectorAll(".ask button")].map(b=>b.textContent).join(", ")`);
  await q.click(btn("Allow once", ".ask button")).catch(() => q.click(`[...document.querySelectorAll(".ask button")].at(-1)`));
  await q.until(`[...document.querySelectorAll(".msg.assistant")].at(-1)?.textContent.includes("done")`, 10000);
  await sleep(300);
  await shot("chat");
  const n = await q.ev(`document.querySelectorAll(".msg").length+" messages, "+document.querySelectorAll("header").length+" header"`);
  is(n === "2 messages, 1 header", n);
  return t;
});
await test("phone page", "a follow-up from the phone shows on the computer", async () => {
  await put("#text", "ping from the phone");
  await q.click("#send");
  await q.until(`[...document.querySelectorAll(".msg.assistant")].at(-1)?.textContent.includes("pong")`, 10000);
  c = (await ok("chats")).sort((a, b) => b.last - a.last)[0];
  const m = (await ok("chat_open", { p: c.p })).messages;
  is(
    m.some((x) => x.role === "user" && x.text.includes("ping from the phone")),
    "the message",
  );
});
await test("phone page", "a group shows who said what", async () => {
  const g = await ok("chat_new", { dir: "", name: "Phone group", opts: { members: ["Ada", "Bo"].map((name) => ({ name, provider: "claude", permission: "ask" })) } });
  await q.ev(`location.hash="c="+encodeURIComponent(${JSON.stringify(g)})`);
  await q.until(`document.querySelector("#head h1").textContent==="Phone group"`);
  await put("#text", "@Bo write");
  await q.click("#send");
  await q.until(`document.querySelector(".ask")?.textContent.includes("Bo asks")`, 10000);
  await shot("group");
  await q.click(btn("Deny", ".ask button"));
  await q.until(`document.querySelector(".msg.assistant b")?.textContent.startsWith("Bo")`, 10000);
});
await test("phone page", "writes a note", async () => {
  await q.ev(`location.hash="note"`);
  await q.until(`document.querySelector("form.mid input")`);
  await put("form.mid input", "From phone");
  await put("form.mid textarea", "שלום from the phone");
  await q.click(btn("Save"));
  await until(async () => fs.readdirSync(D + "/vault", { recursive: true }).some((f) => String(f).includes("From phone")), 5000, "the note");
  await q.until(`document.querySelector("#head h1").textContent==="Chats"`);
  await shot("list");
});
await test("phone page", "says so when the computer is away, and when access is removed", async () => {
  await ok("remote_on", { on: false });
  await q.until(`!document.querySelector("#off").hidden`, 35000);
  await shot("off");
  await ok("remote_on", { on: true });
  await q.until(`document.querySelector("#off").hidden`, 35000);
  const d = (await ok("remote")).devices[0];
  await ok("remote_revoke", { id: d.id });
  await q.until(`document.querySelector("#main").textContent.includes("no access any more")`, 35000);
});
await ok("remote_on", { on: false });
await q.send("Browser.close").catch(() => 0);
p.close();
q.close();
edge.kill();
sh("stop.sh");
fs.writeFileSync(S + "/run/t-phone.json", JSON.stringify(res, null, 1));
console.log(res.filter((r) => r.ok).length, "of", res.length, "passed");
process.exit(0);
