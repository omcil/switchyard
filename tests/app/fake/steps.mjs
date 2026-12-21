// What the stand-ins do is written in the message: STEPS[{"tool":"write","args":{...}}, ...]END, or the same list in base64.
// A step with "gate":"x" waits until the test opens that gate, so that the order of things is certain.
import fs from "node:fs";
export const steps = (t) => {
  const m = [...t.matchAll(/STEPS(\[[\s\S]*?\]|[\w+/=]+)END/g)].at(-1)?.[1];
  try {
    return m ? JSON.parse(m[0] === "[" ? m : Buffer.from(m, "base64").toString("utf8")) : null;
  } catch {
    return null;
  }
};
export const b64 = (list) => `STEPS${Buffer.from(JSON.stringify(list)).toString("base64")}END`;
const file = (name) => `${process.env.SWITCHYARD_TESTS}/run/gate-${name}`;
export const open = (name) => fs.writeFileSync(file(name), "");
export const gate = async (name) => {
  for (let i = 0; i < 1200 && !fs.existsSync(file(name)); i++) await new Promise((r) => setTimeout(r, 50));
};
