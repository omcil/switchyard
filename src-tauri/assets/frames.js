(() => {
  // Runs in web pages shown inside the app, one level below it. Never in the app itself.
  if (window === top || parent !== top || !/^https?:$/.test(location.protocol)) return;
  const h = location.hostname;
  if (/^(card|media|ipc|tauri|asset)\.localhost$/.test(h)) return;
  const say = (t, d) => parent.postMessage({ sy: t, ...d }, "*");
  const nav = () => say("nav", { url: location.href, title: document.title });
  addEventListener("DOMContentLoaded", nav);
  addEventListener("load", nav);
  addEventListener("popstate", nav);
  addEventListener("hashchange", nav);
  const local = /^(localhost|127(\.\d+){3}|\[::1\]|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|[\w-]+\.(local|localhost|test))$/.test(h);
  let box = null, last = null;
  const path = (el) => {
    const out = [];
    for (let e = el; e && e.nodeType === 1 && out.length < 6; e = e.parentElement) {
      if (e.id) { out.unshift("#" + CSS.escape(e.id)); break; }
      let s = e.localName;
      const c = [...e.classList].slice(0, 2).map((x) => "." + CSS.escape(x)).join("");
      const same = e.parentElement ? [...e.parentElement.children].filter((x) => x.localName === e.localName) : [];
      s += c || (same.length > 1 ? `:nth-of-type(${same.indexOf(e) + 1})` : "");
      out.unshift(s);
    }
    return out.join(" > ");
  };
  const source = (el) => {
    // React development builds say which component and file an element came from.
    for (let e = el; e; e = e.parentElement) {
      const k = Object.keys(e).find((k) => k.startsWith("__reactFiber$"));
      for (let f = k && e[k], i = 0; f && i < 12; f = f.return, i++) {
        const s = f._debugSource, n = f.type && (f.type.displayName || f.type.name);
        if (s) return `${n || ""} ${s.fileName}:${s.lineNumber}`.trim();
        if (n && typeof f.type === "function") return n;
      }
      const a = e.getAttribute && (e.getAttribute("data-source") || e.getAttribute("data-inspector-relative-path"));
      if (a) return a;
    }
    return "";
  };
  const move = (e) => {
    last = e.target;
    const r = last.getBoundingClientRect();
    box.style.cssText = `position:fixed;z-index:2147483647;pointer-events:none;border:2px solid #f2a65a;background:#f2a65a26;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`;
  };
  const block = (e) => { e.preventDefault(); e.stopImmediatePropagation(); };
  const click = (e) => {
    block(e);
    const el = last || e.target, r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    const styles = {};
    for (const k of ["display", "position", "color", "background-color", "font-size", "font-weight", "padding", "margin", "border", "border-radius", "width", "height"]) styles[k] = cs.getPropertyValue(k);
    const copy = el.cloneNode(true);
    // Typed values never leave the page.
    for (const x of [copy, ...copy.querySelectorAll("input,textarea")]) if (x.removeAttribute) x.removeAttribute("value");
    say("picked", { url: location.href, selector: path(el), text: (el.innerText || "").slice(0, 300), html: copy.outerHTML.slice(0, 4000), styles, source: source(el), rect: [r.x, r.y, r.width, r.height].map(Math.round) });
    stop();
  };
  const key = (e) => { if (e.key === "Escape") { block(e); stop(); say("picked", { none: true }); } };
  const stop = () => {
    if (box) box.remove();
    box = null;
    removeEventListener("mousemove", move, true);
    for (const t of ["mousedown", "mouseup", "pointerdown", "pointerup"]) removeEventListener(t, block, true);
    removeEventListener("click", click, true);
    removeEventListener("keydown", key, true);
  };
  addEventListener("message", (e) => {
    if (e.source !== parent || !e.data) return;
    if (e.data.sy === "go") history.go(e.data.by);
    if (e.data.sy === "pick" && local) {
      stop();
      box = document.createElement("div");
      document.documentElement.append(box);
      addEventListener("mousemove", move, true);
      for (const t of ["mousedown", "mouseup", "pointerdown", "pointerup"]) addEventListener(t, block, true);
      addEventListener("click", click, true);
      addEventListener("keydown", key, true);
    }
  });
})();
