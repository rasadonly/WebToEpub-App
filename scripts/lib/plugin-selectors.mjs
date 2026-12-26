/**
 * plugin-selectors.mjs — S1 (26 Dec 2026): extract declarative toc/content
 * selectors from a vendored plugin parser file, base-class aware.
 * Adapted from scripts/extract-site-configs.mjs (which had a dead
 * /dev-server path and a HANDLED exclusion list that caused the 55
 * custom-superset domains to miss config fallbacks).
 * API/JSON parsers (fetchJson, __NEXT_DATA__, constructed content)
 * legitimately yield few/no selectors — callers must defer those,
 * never invent selectors.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PARSERS_DIR = "public/webtoepub/plugin/js/parsers";

export function loadPluginSelectorIndex(root) {
  const files = readdirSync(join(root, PARSERS_DIR)).filter((f) => f.endsWith(".js"));
  const classes = new Map(); // name -> {body, ext, file}
  const domains = new Map(); // domain -> className
  for (const f of files) {
    const src = readFileSync(join(root, PARSERS_DIR, f), "utf8");
    for (const m of src.matchAll(
      /parserFactory\.register(?:DeadSite)?\(\s*["']([^"']+)["']\s*,\s*\(\)\s*=>\s*new\s+(\w+)\s*\(/g
    )) domains.set(m[1].toLowerCase(), m[2]);
    for (const m of src.matchAll(/class\s+(\w+)(?:\s+extends\s+(\w+))?\s*\{/g)) {
      const start = m.index + m[0].length - 1;
      let depth = 0, end = start;
      for (let i = start; i < src.length; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}" && --depth === 0) { end = i; break; }
      }
      if (!classes.has(m[1]))
        classes.set(m[1], { body: src.slice(start, end), ext: m[2] || null, file: f });
    }
  }
  // Root Parser + WordpressBase live outside parsers/ or as family files.
  try {
    const src = readFileSync(join(root, "public/webtoepub/plugin/js/Parser.js"), "utf8");
    for (const m of src.matchAll(/class\s+(\w+)(?:\s+extends\s+(\w+))?\s*\{/g)) {
      const start = m.index + m[0].length - 1;
      let depth = 0, end = start;
      for (let i = start; i < src.length; i++) {
        if (src[i] === "{") depth++;
        else if (src[i] === "}" && --depth === 0) { end = i; break; }
      }
      if (!classes.has(m[1]))
        classes.set(m[1], { body: src.slice(start, end), ext: m[2] || null, file: "../Parser.js" });
    }
  } catch { /* Parser.js optional */ }
  return { classes, domains };
}

function method(body, names) {
  for (const name of names) {
    const re = new RegExp(`(?:static\\s+)?(?:async\\s+)?${name}\\s*\\(([^)]*)\\)\\s*\\{`, "g");
    const m = re.exec(body);
    if (!m) continue;
    const start = m.index + m[0].length - 1;
    let depth = 0;
    for (let i = start; i < body.length; i++) {
      if (body[i] === "{") depth++;
      else if (body[i] === "}" && --depth === 0) return body.slice(start + 1, i);
    }
  }
  return "";
}

function utilGetElement(src) {
  const out = [];
  for (const m of src.matchAll(
    /util\.getElement\(\s*\w+\s*,\s*["']([\w-]+)["']\s*(?:,\s*[^)]*?(?:className|id)\s*(?:===?|\.includes\(|\.startsWith\()\s*["']([^"']+)["'])?/g
  )) {
    const [, tag, val] = m;
    if (!val) out.push(tag);
    else if (/className/.test(m[0])) out.push(`${tag}.${val.trim().split(/\s+/).join(".")}`);
    else out.push(`${tag}#${val}`);
  }
  return out;
}

function selectorsFrom(src, all) {
  const out = [];
  const re = all
    ? /querySelectorAll\(\s*["']([^"']+)["']\s*\)/g
    : /querySelector\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of src.matchAll(re)) out.push(m[1]);
  out.push(...utilGetElement(src));
  return out;
}

const BAD = /^(body|html|head|script|style|a|input|form|meta|title|img|iframe)$/i;
// Selectors that are clearly not chapter/content containers.
const JUNK = /^(h1|h2|h3|title|meta|img|a|button|input|script|style|link)\b/i;

export function selectorsForClass(index, className, seen = new Set()) {
  if (!className || seen.has(className)) return { toc: [], content: [], apiOnly: false };
  seen.add(className);
  const cls = index.classes.get(className);
  if (!cls) return { toc: [], content: [], apiOnly: false };
  const inherited = cls.ext ? selectorsForClass(index, cls.ext, seen)
    : { toc: [], content: [], apiOnly: false };

  let contentSrc = method(cls.body, ["findContent", "findContentElement"]);
  const constructed = /findConstrutedContent|makeEmptyDocForContent/.test(cls.body);
  if (/findContentElement/.test(contentSrc) && !/querySelector/.test(contentSrc)) {
    const owner = /(\w+)\.findContentElement/.exec(contentSrc)?.[1];
    if (owner && owner !== className)
      contentSrc = method(index.classes.get(owner)?.body || "", ["findContentElement"]) || contentSrc;
    else
      contentSrc = method(cls.body, ["findContentElement"]) || contentSrc;
  }
  const content = selectorsFrom(contentSrc, false)
    .filter((s) => !BAD.test(s) && !JUNK.test(s));

  const tocSrc = method(cls.body,
    ["extractPartialChapterList", "getChapterUrls", "getChapterUrlsFromDom"]) || "";
  const toc = [];
  for (const s of selectorsFrom(tocSrc, true))
    if (!BAD.test(s) && !JUNK.test(s)) toc.push(s.endsWith(" a") || /a$/.test(s) ? s : `${s} a`);
  for (const m of tocSrc.matchAll(
    /hyperlinksToChapterList\(\s*(?:\w+\.)?querySelector\(\s*["']([^"']+)["']/g))
    if (!BAD.test(m[1])) toc.push(`${m[1]} a`);
  for (const s of selectorsFrom(tocSrc, false))
    if (!BAD.test(s) && !JUNK.test(s) &&
        /hyperlinksToChapterList|chapterList|\.map\(/.test(tocSrc))
      toc.push(s.endsWith(" a") ? s : `${s} a`);

  const apiOnly = constructed ||
    /fetchJson|__NEXT_DATA__|fetchChapter/.test(cls.body);
  const uniq = (a) => [...new Set(a.map((s) => s.trim()).filter(Boolean))];
  return {
    toc: uniq([...toc, ...inherited.toc]).slice(0, 6),
    content: uniq([...content, ...inherited.content]).slice(0, 6),
    apiOnly,
  };
}

export function selectorsForDomain(index, domain) {
  const className = index.domains.get(domain.toLowerCase()) ||
    index.domains.get(domain.toLowerCase().replace(/^www\./, ""));
  if (!className) return null;
  return { parser: className, ...selectorsForClass(index, className) };
}
