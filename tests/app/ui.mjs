import { ok, until, S, vault, p } from "./kit.mjs";
import fs from "node:fs";
export const CTRL = 2,
  SHIFT = 8,
  ALT = 1;
export const onDisk = (f) => JSON.parse(fs.readFileSync(vault + "/" + f, "utf8"));
export const has = (s) => p.ev(`!!document.querySelector(${JSON.stringify(s)})`);
export const go = async (name) => {
  if (await has(".palette")) await p.key("Escape");
  await p.ev("document.activeElement?.blur()");
  await p.key("k", CTRL);
  await p.until(`document.querySelector(".palette input")`, 4000);
  await p.type(name);
  await p.until(`document.querySelector(".hits .on")?.textContent.startsWith(${JSON.stringify(name.replace(/^>/, "").slice(0, 60))})`, 6000);
  await p.key("Enter");
  await p.until(`!document.querySelector(".palette")`, 3000);
  await p.sleep(350);
};
export const page = (s = "") => `.page:not([hidden]) ${s}`;
export const drag = async (a, b, o = {}) => {
  await p.mouse("mouseMoved", ...a, { buttons: 0, button: "none" });
  await p.mouse("mousePressed", ...a, o);
  for (let i = 1; i <= 8; i++) await p.mouse("mouseMoved", a[0] + ((b[0] - a[0]) * i) / 8, a[1] + ((b[1] - a[1]) * i) / 8, o);
  await p.mouse("mouseReleased", ...b, o);
  await p.sleep(80);
};
export const wheel = (x, y, dx, dy, modifiers = 0) =>
  p.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: dx, deltaY: dy, modifiers });
export const rect = (s) =>
  p.ev(`(()=>{const r=document.querySelector(${JSON.stringify(s)})?.getBoundingClientRect();return r&&[r.x,r.y,r.width,r.height]})()`);
export const button = (t, root = page()) =>
  `[...document.querySelectorAll(${JSON.stringify(root + " button")})].find(b=>(b.getAttribute("aria-label")||b.title||b.textContent).trim().startsWith(${JSON.stringify(t)}))`;
export const menuItem = (t) => `[...document.querySelectorAll('[role^="menuitem"]')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(t)}))`;
export const shot = (n) => p.shot(`${S}/shots/${n}.png`);
export const mid = (r) => [r[0] + r[2] / 2, r[1] + r[3] / 2];
export const saved = (f, ms = 4000) =>
  until(
    async () => {
      try {
        return f();
      } catch {
        return false;
      }
    },
    ms,
    "the file to be saved",
  );
