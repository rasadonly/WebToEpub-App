#!/usr/bin/env node
/**
 * sync-registry.mjs — Step 4 of the parser-registry refactor (26 Dec 2026).
 *
 * Generates frontend lists FROM server/src/sites/registry.json (the single
 * source of truth seeded in Step 2):
 *   - src/utils/supportedHosts.ts   (239 supported hosts + count constant)
 *   - public/sites.html             (site list between SITES-LIST markers
 *                                    + supported-site count text)
 *   - supported-site count text (e.g. "240 sites" -> "239 sites") in the
 *     frontend pages / static HTML listed in COUNT_FILES below.
 *   - plugin parser script lists in public/webtoepub/plugin/popup.html and
 *     live-reader.html (Step 5), from the parsers/ directory on disk.
 *   - search wrappers in src/utils/backend.ts (between SEARCH-WRAPPERS
 *     markers) + src/utils/serverSearches.ts table (Step 9), from
 *     registry search.sites (seeded from server/src/search/index.js).
 *
 * Run after any registry change, then validate:
 *   node scripts/sync-registry.mjs && node scripts/validate-registry.mjs
 *
 * Idempotent: re-running with an unchanged registry writes identical files.
 * Tooling only; the app never imports this script.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { renderWrapper } from "./lib/plugin-spec.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const write = (p, s) => writeFileSync(join(ROOT, p), s);

const registry = JSON.parse(read("server/src/sites/registry.json"));
const supported = Object.entries(registry.sites)
  .filter(([, v]) => v.supported)
  .map(([domain]) => domain)
  .sort((a, b) => a.localeCompare(b));
const count = supported.length;
if (!count) throw new Error("registry has no supported sites — refusing to generate");

// ---- 1. src/utils/supportedHosts.ts ----
const hostsTs = `// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs
// — do not edit by hand. Change the registry, then re-run:
//   node scripts/sync-registry.mjs && node scripts/validate-registry.mjs
// The verified-working supported hosts (backend supportedDomains() set,
// ${count} hosts; webnovel.com excluded as premium).
export const SUPPORTED_SITE_COUNT = ${count};

export const SUPPORTED_HOSTS: string[] = [
${supported.map((d) => `  ${JSON.stringify(d)},`).join("\n")}
];

export const SUPPORTED_HOST_SET = new Set(
  SUPPORTED_HOSTS.map((d) => d.replace(/^www\\./, "")),
);
`;
write("src/utils/supportedHosts.ts", hostsTs);
console.log(`supportedHosts.ts: wrote ${count} hosts`);

// ---- 1b. server/src/sites/supportedDomains.json (S1 separation) ----
// Backend supported set, generated from registry supported flags so that
// adding siteConfigs fallback entries never promotes a domain.
write("server/src/sites/supportedDomains.json", JSON.stringify({
  _generated: "from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit",
  count,
  domains: supported,
}, null, 1) + "\n");
console.log(`supportedDomains.json: wrote ${count} domains`);

// ---- 2. public/sites.html list + count text ----
const items = supported
  .map((d) => {
    const href = existsSync(join(ROOT, "public", "convert", d, "index.html"))
      ? `/convert/${d}/`
      : `/convert?site=${encodeURIComponent(d)}`;
    return `      <li><a href="${href}">${d}</a></li>`;
  })
  .join("\n");
let sitesHtml = read("public/sites.html");
const start = "<!-- SITES-LIST-START -->";
const end = "<!-- SITES-LIST-END -->";
const i = sitesHtml.indexOf(start);
const j = sitesHtml.indexOf(end);
if (i < 0 || j < 0 || j < i) throw new Error("sites.html list markers not found");
sitesHtml =
  sitesHtml.slice(0, i + start.length) +
  "\n    <ul class=\"site-list\">\n" + items + "\n    </ul>\n    " +
  sitesHtml.slice(j);
write("public/sites.html", sitesHtml);
console.log(`sites.html: wrote ${count} sites`);

// ---- 3. supported-site count text in frontend pages / static HTML ----
// Only "<number> site(s)/platform(s)/parser(s)"-style claims are rewritten,
// and only when the number differs from the registry count. CSS values,
// entity codes (&#8240;) etc. never match these patterns.
const COUNT_FILES = [
  "public/alternatives.html",
  "public/convert.html",
  "public/converter.html",
  "public/guide.html",
  "public/sites.html",
  "public/web-to-epub.html",
  "src/pages/AlternativesPage.tsx",
  "src/pages/ConverterPage.tsx",
  "src/pages/WebToEpubPage.tsx",
  "src/utils/backend.ts",
];
const COUNT_PATTERNS = [
  /(\b)\d{3}(-site\b)/g,                       // 240-site parser engine
  // 240 [supported|major|novel|serial|pre-configured|web]* sites/platforms/parsers
  // (adjectives may stack: "240 supported novel sites"). Deliberately does
  // NOT match bare "over 650 novel platforms" style claims about the wider
  // parser universe — only counts directly attached to site/platform words
  // in COUNT_FILES, which all state the supported-site count.
  /(?<!over )(\b)\d{3}(\s+(?:(?:supported|major|novel|serial|pre-configured|web)\s+)*(?:sites?|platforms?|parsers?)\b)/gi,
  /(\b)\d{3}(\s+list\b)/g,                     // "the 240 list"
  /(\()\d{3}(\s+Sites?\))/g,                   // (240 Sites)
  /(\/api\/sites \()\d{3}( entries\))/g,
  /(\()\d{3}( site parsers\b)/g,
];
for (const file of COUNT_FILES) {
  const before = read(file);
  let after = before;
  for (const re of COUNT_PATTERNS) {
    after = after.replace(re, (m, pre, post) => `${pre}${count}${post}`);
  }
  if (after !== before) {
    write(file, after);
    console.log(`${file}: count text -> ${count}`);
  }
}
// ---- 4. plugin parser script lists (popup.html + live-reader.html) ----
// Canonical set = *.js files actually on disk in parsers/ (a stray non-JS
// file there is ignored; Step 6 deletes dead files). Canonical ORDER =
// popup.html's existing order (base parsers WordpressBase/Madara first —
// other parsers extend them, and live-reader executes with async=false),
// restricted to on-disk files; any on-disk parser not yet listed is
// appended alphabetically at the end. live-reader's existing entries are
// a subsequence of popup's order, so both lists end up identical and no
// existing relative order changes. References to files not on disk
// (WebNovelFreeParser.js, removed in Step 5) are dropped, never invented.
const parsersDir = "public/webtoepub/plugin/js/parsers";
const onDisk = readdirSync(join(ROOT, parsersDir)).filter((f) => f.endsWith(".js"));
const popupPath = "public/webtoepub/plugin/popup.html";
const livePath = "public/webtoepub/plugin/live-reader.html";
let popupHtml = read(popupPath);
let liveHtml = read(livePath);
const listedIn = (html) =>
  [...html.matchAll(/js\/parsers\/([A-Za-z0-9_.-]+\.js)/g)].map((m) => m[1]);
const popupListed = listedIn(popupHtml);
const liveListed = listedIn(liveHtml);
// Preserve cache-busting query strings already present in either list.
const queryOf = new Map();
for (const html of [popupHtml, liveHtml])
  for (const m of html.matchAll(/js\/parsers\/([A-Za-z0-9_.-]+\.js)(\?[^"']*)?/g))
    if (m[2] && !queryOf.has(m[1])) queryOf.set(m[1], m[2]);
const ordered = [
  ...popupListed.filter((f) => onDisk.includes(f)),
  ...onDisk.filter((f) => !popupListed.includes(f)).sort((a, b) => a.localeCompare(b)),
];
if (ordered.length !== onDisk.length || new Set(ordered).size !== ordered.length)
  throw new Error("parser list generation produced duplicates/loss — refusing");
const dropped = [...new Set([...popupListed, ...liveListed])].filter((f) => !onDisk.includes(f));
const gainedLive = ordered.filter((f) => !liveListed.includes(f));

// popup.html: script tags between markers (first run: replace the whole
// contiguous parser-tag span, including the old base-parser comments).
const P_START = "<!-- PARSER-SCRIPTS-START: GENERATED by scripts/sync-registry.mjs — do not edit by hand -->";
const P_END = "<!-- PARSER-SCRIPTS-END -->";
// Non-parser lines inside the generated span (zip.js, dompurify,
// EpubItemSupplier, CoverImageUI + their comment) are preserved verbatim
// at their original position relative to the parser tags. On re-runs they
// are read back out of the marked span the same way.
function popupBlockWithPreserved(spanLines) {
  const preserved = []; // { after: <parser tags before it>, line }
  let seen = 0;
  for (const line of spanLines) {
    if (/js\/parsers\/[A-Za-z0-9_.-]+\.js/.test(line)) { seen++; continue; }
    if (!line.trim() || line.includes("PARSER-SCRIPTS-")) continue;
    if (/used as base|Not used as base/.test(line)) continue; // superseded by generator docs
    preserved.push({ after: seen, line });
  }
  const out = ["        " + P_START];
  ordered.forEach((f, i) => {
    out.push(`        <script src="js/parsers/${f}${queryOf.get(f) ?? ""}"></script>`);
    for (const p of preserved.filter((p) => p.after === i + 1)) out.push(p.line);
  });
  for (const p of preserved.filter((p) => p.after === 0)) out.splice(1, 0, p.line);
  out.push("        " + P_END);
  return out;
}
{
  const lines = popupHtml.split("\n");
  let first, last;
  if (popupHtml.includes(P_START) && popupHtml.includes(P_END)) {
    first = lines.findIndex((l) => l.includes(P_START));
    last = lines.findIndex((l) => l.includes(P_END));
  } else {
    const tagIdx = lines.map((l, i) => (/js\/parsers\/[A-Za-z0-9_.-]+\.js/.test(l) ? i : -1)).filter((i) => i >= 0);
    if (!tagIdx.length) throw new Error("popup.html parser tags not found");
    first = tagIdx[0];
    while (first > 0 && /^\s*<!--.*-->\s*$/.test(lines[first - 1])) first--;
    last = tagIdx.at(-1);
  }
  popupHtml = [...lines.slice(0, first),
    ...popupBlockWithPreserved(lines.slice(first, last + 1)),
    ...lines.slice(last + 1)].join("\n");
}
write(popupPath, popupHtml);
console.log(`popup.html: wrote ${ordered.length} parser scripts`);

// live-reader.html: JS array between markers (first run: replace the
// existing one-line `const parsers = [...]` literal).
const L_START = "// PARSER-SCRIPTS-START: GENERATED by scripts/sync-registry.mjs — do not edit by hand";
const L_END = "// PARSER-SCRIPTS-END";
const liveBlock =
  "                " + L_START + "\n" +
  "                const parsers = [\n" +
  ordered.map((f) => `                    "js/parsers/${f}${queryOf.get(f) ?? ""}",`).join("\n") +
  "\n                ];\n                " + L_END;
if (liveHtml.includes(L_START) && liveHtml.includes(L_END)) {
  liveHtml = liveHtml.slice(0, liveHtml.indexOf(L_START) - 16) + liveBlock +
    liveHtml.slice(liveHtml.indexOf(L_END) + L_END.length);
} else {
  const re = /^[ \t]*const parsers = \[.*\];[ \t]*$/m;
  if (!re.test(liveHtml)) throw new Error("live-reader.html parsers array not found");
  liveHtml = liveHtml.replace(re, liveBlock);
}
write(livePath, liveHtml);
console.log(`live-reader.html: wrote ${ordered.length} parser scripts` +
  (gainedLive.length ? ` (gained: ${gainedLive.join(", ")})` : "") +
  (dropped.length ? `; dropped not-on-disk: ${dropped.join(", ")}` : ""));

// ---- 5. generated plugin wrappers (Batch 1 Phase B) ----
// Exact-duplicate sites: registry pluginSpec is the single ultimate parser;
// the browser plugin file is rendered from it, replacing the hand duplicate.
let wrappers = 0;
for (const [domain, entry] of Object.entries(registry.sites)) {
  const spec = entry.conversion?.pluginSpec;
  if (!spec || !entry.conversion.generatedWrapper) continue;
  const file = entry.conversion.pluginParserFiles?.[0];
  if (!file) throw new Error(`${domain}: pluginSpec but no plugin parser file`);
  const path = `public/webtoepub/plugin/js/parsers/${file}`;
  const rendered = renderWrapper(spec);
  if (!existsSync(join(ROOT, path)) || read(path) !== rendered) {
    write(path, rendered);
    console.log(`${path}: generated wrapper for ${domain}`);
  }
  wrappers++;
}
console.log(`generated plugin wrappers: ${wrappers}`);

// ---- 6. search wiring (Step 9) ----
// Backend wrappers + frontend merge table generated from registry
// search.sites. Adding a search site = module + one line in
// server/src/search/index.js, then build + sync + validate.
const searchSites = registry.search?.sites ?? [];
if (!searchSites.length) throw new Error("registry search.sites empty — re-run build-registry");
const wrapperBlock = searchSites.map(({ slug, domain, wrapper }) => {
  const type = slug === "lncrawl" ? "LncrawlSearchResult" : "NoveliSearchResult";
  return `/** Search ${domain} catalogue on the server (generated, Step 9). */
export async function ${wrapper}(
  query: string,
  limit = 10
): Promise<${type}[]> {
  const data = await api<{ results: ${type}[] }>(
    \`/api/${slug}/search?q=\${encodeURIComponent(query)}&limit=\${limit}\`
  );
  return data?.results || [];
}`;
}).join("\n\n");
{
  const backendPath = "src/utils/backend.ts";
  const backend = read(backendPath);
  const S = "// SEARCH-WRAPPERS-START", E = "// SEARCH-WRAPPERS-END";
  const i = backend.indexOf(S), j = backend.indexOf(E);
  if (i < 0 || j < 0 || j < i) throw new Error("backend.ts SEARCH-WRAPPERS markers not found");
  const markerEnd = backend.indexOf("\n", backend.indexOf("build + sync + validate.", i)) + 1;
  write(backendPath, backend.slice(0, markerEnd) + wrapperBlock + "\n" + backend.slice(j));
  console.log(`backend.ts: generated ${searchSites.length} search wrappers`);
}
write("src/utils/serverSearches.ts",
`// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs
// — do not edit by hand (Step 9). Source table: server/src/search/index.js.
import {
${searchSites.map((x) => `  ${x.wrapper},`).join("\n")}
  type NoveliSearchResult,
} from "./backend";

export interface ServerSearch {
  domain: string;
  search: (query: string, limit?: number) => Promise<NoveliSearchResult[]>;
}

/** Server catalogue searches merged alongside engine search (35 sites). */
export const SERVER_SEARCHES: ServerSearch[] = [
${searchSites.map((x) => `  { domain: ${JSON.stringify(x.domain)}, search: ${x.wrapper} },`).join("\n")}
];
`);
console.log(`serverSearches.ts: wrote ${searchSites.length} server searches`);

console.log(`sync-registry: done (${count} supported sites)`);
