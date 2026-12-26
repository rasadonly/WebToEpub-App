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
 *
 * Run after any registry change, then validate:
 *   node scripts/sync-registry.mjs && node scripts/validate-registry.mjs
 *
 * Idempotent: re-running with an unchanged registry writes identical files.
 * Tooling only; the app never imports this script.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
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
console.log(`sync-registry: done (${count} supported sites)`);
