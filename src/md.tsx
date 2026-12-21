// A small Markdown renderer. It builds React elements, so raw HTML in a message is only ever text.
import { memo, useState, type ReactNode } from "react";
import { get, go, kindOf, media, open, rpc, set, toast } from "./store";
import { copy, Icon } from "./ui";

type Block = { k: string; s: string; n?: number; lang?: string; items?: Li[]; rows?: string[][]; align?: string[]; at: number };
type Li = { s: string; ord: boolean; task?: boolean; done?: boolean; kids: Li[]; line: number; start?: number };

/** Splits text into blocks. Finished blocks keep the same text while a reply streams in, so they are not drawn again. */
export function blocks(src: string): Block[] {
  const L = src.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  const special = (l: string) => /^\s*(```|~~~|#{1,6}\s|>|([-*_])(\s*\2){2,}\s*$|[-*+]\s|\d{1,9}[.)]\s)/.test(l);
  while (i < L.length) {
    const l = L[i]!;
    const at = i;
    let m: RegExpMatchArray | null;
    if (!l.trim()) i++;
    else if ((m = l.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/))) {
      const end = m[1]!;
      const b: string[] = [];
      for (i++; i < L.length && !L[i]!.trim().startsWith(end); i++) b.push(L[i]!);
      i++;
      out.push({ k: "code", s: b.join("\n"), lang: m[2]!.toLowerCase(), at });
    } else if ((m = l.match(/^(#{1,6})\s+(.*?)\s*#*$/))) (out.push({ k: "h", n: m[1]!.length, s: m[2]!, at }), i++);
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) (out.push({ k: "hr", s: "", at }), i++);
    else if (/^\s*>/.test(l)) {
      const b: string[] = [];
      for (; i < L.length && L[i]!.trim() && (/^\s*>/.test(L[i]!) || !special(L[i]!)); i++) b.push(L[i]!.replace(/^\s*>\s?/, ""));
      out.push({ k: "quote", s: b.join("\n"), at });
    } else if (l.includes("|") && /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(L[i + 1] || "") && (L[i + 1] || "").includes("-")) {
      const cells = (r: string) => r.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
      const align = cells(L[i + 1]!).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "end" : "start"));
      const rows = [cells(l)];
      for (i += 2; i < L.length && L[i]!.includes("|") && L[i]!.trim(); i++) rows.push(cells(L[i]!));
      out.push({ k: "table", s: rows.map((r) => r.join("|")).join("\n"), rows, align, at });
    } else if (/^\s*([-*+]|\d{1,9}[.)])\s/.test(l)) {
      const root: Li[] = [];
      const stack: { d: number; items: Li[] }[] = [{ d: -1, items: root }];
      const from = i;
      for (; i < L.length; i++) {
        const x = L[i]!;
        const mm = x.match(/^(\s*)([-*+]|\d{1,9}[.)])\s+(\[[ xX]\]\s+)?(.*)$/);
        if (mm) {
          const d = mm[1]!.replace(/\t/g, "    ").length;
          while (stack.length > 1 && d < stack.at(-1)!.d) stack.pop();
          const it: Li = { s: mm[4]!, ord: /\d/.test(mm[2]!), task: !!mm[3], done: /x/i.test(mm[3] || ""), kids: [], line: i, start: parseInt(mm[2]!) };
          if (d > stack.at(-1)!.d && stack.at(-1)!.items.length) stack.push({ d, items: stack.at(-1)!.items.at(-1)!.kids });
          else if (stack.at(-1)!.d < 0) stack[0]!.d = d;
          stack.at(-1)!.items.push(it);
        } else if (!x.trim()) {
          if (!/^\s*([-*+]|\d{1,9}[.)])\s|^\s{2,}\S/.test(L[i + 1] || "")) break;
        } else if (/^\s{2,}/.test(x) || !special(x)) stack.at(-1)!.items.at(-1)!.s += "\n" + x.trim();
        else break;
      }
      out.push({ k: "list", s: L.slice(from, i).join("\n"), items: root, at });
    } else {
      const b = [l];
      for (i++; i < L.length && L[i]!.trim() && !special(L[i]!); i++) b.push(L[i]!);
      out.push({ k: "p", s: b.join("\n"), at });
    }
  }
  return out;
}

const INLINE = /(`+)([\s\S]*?[^`])\1(?!`)|!\[([^\]]*)\]\(([^)\s]+)[^)]*\)|\[\[([^\]|]+)(?:\|([^\]]+))?\]\]|\[([^\]]+)\]\(([^)\s]+)[^)]*\)|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|~~([\s\S]+?)~~|\*([^*\s](?:[^*]*[^*\s])?)\*|(?<![\w])_([^_\s](?:[^_]*[^_\s])?)_(?![\w])|(https?:\/\/[^\s<>"')\]]+[^\s<>"')\].,;:!?])|(?<![\w&/])#([\p{L}][\p{L}\w/-]*)/gu;
export function inline(s: string, dir = ""): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    at = m.index + m[0].length;
    const k = m.index;
    const sub = (t: string) => inline(t, dir);
    if (m[2] !== undefined) out.push(<code key={k}>{m[2]}</code>);
    else if (m[4] !== undefined) out.push(<Pic key={k} src={m[4]} alt={m[3] || ""} dir={dir} />);
    else if (m[5] !== undefined) out.push(<a key={k} href="#" className="wiki" onClick={(e) => (e.preventDefault(), wiki(m[5]!))}>{m[6] || m[5]}</a>);
    else if (m[7] !== undefined) out.push(<Link key={k} to={m[8]!} dir={dir}>{sub(m[7])}</Link>);
    else if (m[9] ?? m[10]) out.push(<strong key={k}>{sub((m[9] ?? m[10])!)}</strong>);
    else if (m[11]) out.push(<del key={k}>{sub(m[11])}</del>);
    else if (m[12] ?? m[13]) out.push(<em key={k}>{sub((m[12] ?? m[13])!)}</em>);
    else if (m[14]) out.push(<Link key={k} to={m[14]} dir={dir}>{m[14]}</Link>);
    else if (m[15]) out.push(<a key={k} href="#" className="tag" title="Find this tag" onClick={(e) => (e.preventDefault(), e.stopPropagation(), set({ palette: "#" + m[15] }))}>#{m[15]}</a>);
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}
const wiki = (name: string) => {
  const t = name.split("#")[0]!.trim().toLowerCase();
  const hit = get().tree.find((i) => i.k !== "dir" && (i.p.toLowerCase() === t || i.p.toLowerCase() === t + ".md" || i.p.split("/").pop()!.replace(/\.[^.]+$/, "").toLowerCase() === t));
  if (hit) open(hit.p);
  else toast(`There is no item called “${name}” yet`);
};
const inside = (to: string, dir: string) => {
  if (/^[a-z][\w+.-]*:/i.test(to) || to.startsWith("#") || to.startsWith("/")) return "";
  const parts: string[] = dir ? dir.split("/") : [];
  for (const x of decodeURIComponent(to).split("/")) x === ".." ? parts.pop() : x !== "." && parts.push(x);
  return parts.join("/");
};
const Link = ({ to, dir, children }: { to: string; dir: string; children: ReactNode }) => (
  <a
    href={to}
    title={to}
    onClick={(e) => {
      e.preventDefault();
      const p = inside(to, dir);
      if (/^(https?|mailto):/i.test(to)) e.ctrlKey ? open(":web:" + to) : void go(rpc("url", { url: to }));
      else if (p && get().tree.some((t) => t.p === p)) open(p);
    }}
  >
    {children}
  </a>
);
const Pic = ({ src, alt, dir }: { src: string; alt: string; dir: string }) => {
  // Remote pictures are not loaded on their own: that would tell the other side you read this.
  const p = inside(src, dir);
  if (/^data:image\//.test(src)) return <img src={src} alt={alt} loading="lazy" />;
  if (p && kindOf(p) === "image") return <img src={media(p)} alt={alt} loading="lazy" onClick={() => open(p)} />;
  return <Link to={src} dir={dir}>{alt || src}</Link>;
};

const KW = new Set("abstract alias and as assert async await begin bool boolean break byte case catch char class const constructor continue debugger declare def default defer del delete do done double elif else elsif end enum esac except export extends extern false fi final finally float fn for foreach from func function get global go goto if impl implements import in include inline instanceof int interface is lambda let local long loop match mod module mut namespace new nil none not null number object of or override package pass private protected pub public raise readonly ref require return select self short signed sizeof static string struct super switch template then this throw trait true try type typedef typeof undefined union unless unsafe unsigned until use using val var virtual void volatile when where while with yield".split(" "));
const HASH = new Set(["py", "python", "sh", "bash", "shell", "zsh", "yaml", "yml", "toml", "ruby", "rb", "powershell", "ps1", "r", "dockerfile", "make", "ini"]);
/** Colours code by simple shapes: comments, strings, numbers and common keywords. */
export function paint(code: string, lang = ""): ReactNode {
  if (code.length > 60_000 || ["text", "txt", "plain"].includes(lang)) return code;
  if (lang === "diff" || lang === "patch") return <Diff text={code} />;
  const sql = lang === "sql";
  const com = HASH.has(lang) ? "#[^\\n]*" : sql || lang === "lua" ? "--[^\\n]*" : lang === "html" || lang === "xml" || lang === "svg" ? "<!--[\\s\\S]*?-->" : "\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/";
  const re = new RegExp(`(${com})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(\\b(?:0x[\\da-fA-F]+|\\d+(?:\\.\\d+)?)\\b)|([A-Za-z_$][\\w$]*)(?=(\\s*\\()?)`, "g");
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of code.matchAll(re)) {
    const c = m[1] ? "c" : m[2] ? "s" : m[3] ? "n" : KW.has(sql ? m[4]!.toLowerCase() : m[4]!) ? "k" : m[5] ? "f" : "";
    if (!c) continue;
    if (m.index > at) out.push(code.slice(at, m.index));
    out.push(<span key={m.index} className={`t-${c}`}>{m[0]}</span>);
    at = m.index + m[0].length;
  }
  out.push(code.slice(at));
  return out;
}
export const Diff = memo(({ text }: { text: string }) => (
  <div className="diff">
    {text.split("\n").slice(0, 4000).map((l, i) => (
      <div key={i} className={/^(diff |index |---|\+\+\+|new file|deleted file|similarity|rename )/.test(l) ? "m" : l[0] === "+" ? "a" : l[0] === "-" ? "d" : l.startsWith("@@") ? "h" : ""}>
        {l || " "}
      </div>
    ))}
  </div>
));
export const Code = memo(({ code, lang }: { code: string; lang?: string }) => {
  const [ok, put] = useState(false);
  return (
    <figure className="code" dir="ltr">
      <figcaption>
        <span>{lang || "text"}</span>
        <button type="button" onClick={() => void copy(code).then(() => (put(true), setTimeout(() => put(false), 1400)))}>
          <Icon n={ok ? "check" : "copy"} s={14} />
          {ok ? "Copied" : "Copy"}
        </button>
      </figcaption>
      <pre>
        <code>{paint(code, lang)}</code>
      </pre>
    </figure>
  );
});

const List = ({ items, dir, tick }: { items: Li[]; dir: string; tick?: (line: number) => void }) => {
  const ord = items[0]?.ord;
  const li = items.map((x) => (
    <li key={x.line} className={x.task ? "task" : ""} dir="auto">
      {x.task && <input type="checkbox" checked={!!x.done} disabled={!tick} aria-label={x.s} onChange={() => tick?.(x.line)} />}
      {inline(x.s, dir)}
      {x.kids.length > 0 && <List items={x.kids} dir={dir} tick={tick} />}
    </li>
  ));
  return ord ? <ol start={items[0]!.start}>{li}</ol> : <ul>{li}</ul>;
};
const One = memo(
  ({ b, dir, tick }: { b: Block; dir: string; tick?: (line: number) => void }) => {
    if (b.k === "code") return <Code code={b.s} lang={b.lang} />;
    if (b.k === "hr") return <hr />;
    if (b.k === "quote") return <blockquote dir="auto"><Md text={b.s} dir={dir} /></blockquote>;
    if (b.k === "list") return <List items={b.items!} dir={dir} tick={tick} />;
    if (b.k === "h") {
      const H = `h${Math.min(6, b.n!)}` as "h1";
      return <H dir="auto">{inline(b.s, dir)}</H>;
    }
    if (b.k === "table")
      return (
        <div className="scroll-x">
          <table>
            <thead><tr>{b.rows![0]!.map((c, i) => <th key={i} dir="auto" style={{ textAlign: b.align![i] as "start" }}>{inline(c, dir)}</th>)}</tr></thead>
            <tbody>{b.rows!.slice(1).map((r, j) => <tr key={j}>{r.map((c, i) => <td key={i} dir="auto" style={{ textAlign: b.align![i] as "start" }}>{inline(c, dir)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    return <p dir="auto">{inline(b.s, dir)}</p>;
  },
  (a, b) => a.b.s === b.b.s && a.b.k === b.b.k && a.b.at === b.b.at && a.tick === b.tick && a.dir === b.dir,
);
export const Md = memo(({ text, dir = "", tick }: { text: string; dir?: string; tick?: (line: number) => void }) => (
  <div className="md">
    {blocks(text).map((b, i) => (
      <One key={i} b={b} dir={dir} tick={tick} />
    ))}
  </div>
));
