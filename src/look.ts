// Applies the appearance settings to the page.
import { useEffect } from "react";
import { media, rpc, useOpt, type Any } from "./store";

export const ACCENTS: [string, string][] = [["amber", "Amber"], ["green", "Green"], ["blue", "Blue"], ["rose", "Rose"], ["violet", "Violet"]];
export const SKINS: [string, string][] = [["", "Signal"], ["paper", "Paper"], ["harbour", "Harbour"], ["ink", "Ink"]];
/** What a skin from a plugin may change: colours only. */
const VARS = ["bg", "panel", "raise", "line", "fg", "muted", "accent", "good", "bad", "info"];
const COLOR = /^(#[0-9a-f]{3,8}|(rgb|hsl|oklch)a?\([\d\s.,%/a-z]+\))$/i;

export const useLook = () => {
  const a = useOpt<Any>("appearance") || {};
  const plugins = useOpt<Any>("plugins");
  useEffect(() => {
    const el = document.documentElement;
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const paint = () => (el.dataset.theme = a.theme === "system" || !a.theme ? (dark.matches ? "dark" : "light") : a.theme);
    paint();
    dark.addEventListener("change", paint);
    el.dataset.accent = a.accent || "amber";
    el.dataset.motion = a.motion === "off" ? "off" : "";
    el.dataset.contrast = a.contrast ? "more" : "";
    el.dataset.wall = a.wallpaper ? "on" : "";
    el.style.setProperty("--font", `${a.font || 14}px`);
    el.style.setProperty("--solid", `${a.wallpaper || a.animated ? (a.opacity ?? 100) : 100}%`);
    el.style.setProperty("--wall", a.wallpaper ? `url("${media(a.wallpaper).replace(/"/g, "%22")}")` : "none");
    return () => dark.removeEventListener("change", paint);
  }, [a]);
  useEffect(() => {
    const el = document.documentElement;
    const skin: string = a.skin || "";
    VARS.forEach((v) => el.style.removeProperty(`--${v}`));
    el.dataset.skin = skin.startsWith("plugin:") ? "" : skin;
    if (!skin.startsWith("plugin:")) return;
    const [id, name] = skin.slice(7).split("/");
    let watch: MutationObserver | null = null;
    let live = true;
    void rpc<Any[]>("plugins").then((l) => {
      const s = live && l.find((x) => x.id === id && x.on)?.skins?.find((x: Any) => x.name === name);
      if (!s) return;
      // A skin is one set of colours, or a set for dark and one for light.
      const paint = () => {
        const c = s.colors?.[el.dataset.theme || "dark"] || s.colors || {};
        for (const v of VARS) COLOR.test(c[v] || "") ? el.style.setProperty(`--${v}`, c[v]) : el.style.removeProperty(`--${v}`);
      };
      paint();
      watch = new MutationObserver(paint);
      watch.observe(el, { attributeFilter: ["data-theme"] });
    });
    return () => ((live = false), watch?.disconnect());
  }, [a.skin, plugins]);
};
