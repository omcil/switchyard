(() => {
  // The only way out of the sandbox: messages to the window that shows this card.
  let n = 0;
  const wait = new Map(), listeners = [];
  const call = (method, args) => new Promise((ok, no) => {
    const id = ++n;
    wait.set(id, [ok, no]);
    parent.postMessage({ sy: "card", id, method, args }, "*");
  });
  addEventListener("message", (e) => {
    if (e.source !== parent || !e.data) return;
    const d = e.data;
    if (d.sy === "reply" && wait.has(d.id)) {
      const [ok, no] = wait.get(d.id);
      wait.delete(d.id);
      d.error ? no(new Error(d.error)) : ok(d.value);
    }
    if (d.sy === "data") for (const f of listeners) f(d.data);
    if (d.sy === "theme") for (const k in d.vars) document.documentElement.style.setProperty(k, d.vars[k]);
  });
  const api = {
    get: () => call("get"),
    set: (data) => call("set", data),
    onData: (f) => void listeners.push(f),
    save: (name, text) => call("save", { name, text }),
    refresh: () => call("refresh"),
    call,
  };
  Object.defineProperty(window, "card", { value: Object.freeze(api) });
  const s = document.createElement("style");
  s.textContent = ":root{--bg:#fff;--fg:#17201d;--muted:#66736d;--line:#d3dcd5;--accent:#b4631a;--good:#2f7d5b;--bad:#b3402f;color-scheme:light dark}html,body{margin:0}body{background:var(--bg);color:var(--fg);font:14px/1.5 'Segoe UI Variable Text','Segoe UI',system-ui,sans-serif;padding:14px;box-sizing:border-box}*,*::before,*::after{box-sizing:inherit}button,input,select,textarea{font:inherit;color:inherit}button{background:transparent;border:1px solid var(--line);border-radius:6px;padding:5px 11px;cursor:pointer}button:hover{border-color:var(--accent)}input,select,textarea{background:transparent;border:1px solid var(--line);border-radius:6px;padding:5px 8px}a{color:var(--accent)}table{border-collapse:collapse}td,th{border-bottom:1px solid var(--line);padding:5px 8px;text-align:start}";
  (document.head || document.documentElement).prepend(s);
  addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); parent.postMessage({ sy: "key", key: "k" }, "*"); } });
  parent.postMessage({ sy: "ready" }, "*");
})();
