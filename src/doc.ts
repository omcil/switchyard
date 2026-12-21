// Opens one text file, saves it as you work and never silently overwrites someone else's change.
import { useCallback, useEffect, useRef, useState } from "react";
import { dirOf, fail, nameOf, on, rpc, toast } from "./store";

type Ref = { p: string; m: number; base: string; mine: string | null; timer: number; busy: boolean; gone: boolean };
const fresh = (p: string): Ref => ({ p, m: 0, base: "", mine: null, timer: 0, busy: false, gone: false });

/** `merge` joins two versions when both changed; without it your version is kept next to the other one. */
export function useDoc(p: string, merge?: (base: string, mine: string, theirs: string) => string) {
  const [text, put] = useState<string | null>(null);
  const [err, setErr] = useState("");
  const [state, setState] = useState<"saved" | "dirty">("saved");
  const r = useRef<Ref>(fresh(p));
  const load = useCallback(async (x = r.current) => {
    try {
      const d = await rpc<{ text: string; m: number }>("read", { p: x.p });
      if (x.mine !== null) return;
      Object.assign(x, { m: d.m, base: d.text });
      if (!x.gone) (put(d.text), setErr(""));
    } catch (e) {
      if (!x.gone) setErr(String(e));
    }
  }, []);
  const flush = useCallback(async (x = r.current) => {
    clearTimeout(x.timer);
    if (x.mine === null || x.busy) return;
    const mine = x.mine;
    x.mine = null;
    x.busy = true;
    try {
      x.m = await rpc<number>("save", { p: x.p, text: mine, base: x.m });
      x.base = mine;
    } catch (e) {
      if (String(e) !== "CONFLICT") {
        // Keep the text in memory, so the next change tries again.
        x.mine ??= mine;
        if (!x.gone) fail(e);
        x.busy = false;
        return;
      }
      const d = await rpc<{ text: string; m: number }>("read", { p: x.p });
      if (d.text === mine) x.m = d.m;
      else if (merge) {
        const both = merge(x.base, x.mine ?? mine, d.text);
        Object.assign(x, { m: d.m, base: d.text, mine: both });
        if (!x.gone) put(both);
      } else {
        const copy = await rpc<string>("create", { dir: dirOf(x.p), name: `${nameOf(x.p)} (my version)`, ext: x.p.slice(x.p.lastIndexOf(".")), text: x.mine ?? mine });
        toast(`This file was changed somewhere else. Your version was saved as “${nameOf(copy)}”.`, true);
        Object.assign(x, { m: d.m, base: d.text, mine: null });
        if (!x.gone) put(d.text);
      }
    }
    x.busy = false;
    if (x.mine !== null) {
      if (x.gone) void flush(x);
      else x.timer = window.setTimeout(() => void flush(x), 300);
    } else if (!x.gone) setState("saved");
  }, [merge]);
  const set = useCallback((t: string) => {
    const x = r.current;
    x.mine = t;
    put(t);
    setState("dirty");
    clearTimeout(x.timer);
    x.timer = window.setTimeout(() => void flush(x), 450);
  }, [flush]);
  useEffect(() => {
    const x = (r.current = fresh(p));
    void load(x);
    const off = [
      on("vault", (d) => {
        if (x.mine !== null || x.busy) return;
        if ((d.why === "write" && d.p === x.p && d.m !== x.m) || d.why === "restore") void load(x);
      }),
      on("moved", ({ from, to }) => {
        if (x.p === from) x.p = to;
        else if (x.p.startsWith(from + "/")) x.p = to + x.p.slice(from.length);
      }),
    ];
    const bye = () => void flush(x);
    addEventListener("blur", bye);
    addEventListener("beforeunload", bye);
    return () => {
      off.forEach((f) => f());
      removeEventListener("blur", bye);
      removeEventListener("beforeunload", bye);
      x.gone = true;
      void flush(x);
    };
  }, [p, load, flush]);
  return { text, set, err, state, flush, load };
}
