#!/usr/bin/env node
/**
 * generate-superset-configs.mjs — S1 (26 Dec 2026).
 * Regenerates siteConfigs.json fallback entries for custom-superset
 * domains from plugin parser selectors + custom bodySelector, unioned
 * with existing config selectors (never removes a selector).
 * Usage: node scripts/generate-superset-configs.mjs domain1 domain2 ...
 * Then: node scripts/build-registry.mjs && node scripts/sync-registry.mjs
 *       && node scripts/validate-registry.mjs
 * Supported set is separate (supportedDomains.json): adding a config
 * entry here does NOT promote a domain to supported.
 * webnovel.com is refused: premium site removed 22 Dec 2026 by user rule.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadPluginSelectorIndex, selectorsForDomain } from "./lib/plugin-selectors.mjs";
import { extractCustomHandlers } from "./lib/custom-handlers.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const domains = process.argv.slice(2);
if (!domains.length) { console.error("usage: generate-superset-configs.mjs <domain...>"); process.exit(2); }
if (domains.includes("webnovel.com")) {
  console.error("refusing webnovel.com: premium site, removed by user rule 22 Dec 2026");
  process.exit(2);
}

const cfgPath = join(ROOT, "server/src/siteConfigs.json");
const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
// Steps 7-8 split: fetch/ + parsers/ + fetcher.js dispatch (last).
const parserModules = existsSync(join(ROOT, "server/src/parsers"))
  ? readdirSync(join(ROOT, "server/src/parsers")).filter((f) => f.endsWith(".js")).sort()
      .map((f) => readFileSync(join(ROOT, "server/src/parsers", f), "utf8")).join("\n")
  : "";
const fetcher = readFileSync(join(ROOT, "server/src/fetch/generic.js"), "utf8") + "\n" + readFileSync(join(ROOT, "server/src/fetch/http.js"), "utf8") + "\n" + parserModules + "\n" + readFileSync(join(ROOT, "server/src/fetcher.js"), "utf8");
const custom = extractCustomHandlers(fetcher);
const idx = loadPluginSelectorIndex(ROOT);

const GENERIC = new Set(["article", "main", "body", "section", "div"]);
const JUNK_TOC = /^(option|ul a|span\.|strong)\b|jsx-[0-9a-f]+/i;
const splitCommas = (s) => s.split(",").map((x) => x.trim()).filter(Boolean);
function cleanToc(list) {
  const out = [];
  for (let s of list) {
    for (let part of splitCommas(s)) {
      part = part.replace(/\s+a\s+a$/, " a")
        .replace(/a:not\(\[title\]\) a$/, "a:not([title])").trim();
      // Plugin container selector (querySelector + hyperlinks) -> anchor form.
      if (/^[.#]/.test(part) && !/(^|\s)a(\b|:|\[)/.test(part)) part = `${part} a`;
      if (JUNK_TOC.test(part)) continue;
      // Existing/plugin toc selectors are kept verbatim (plugin extraction
      // already derives container+" a" forms); never append blindly.
      out.push(part);
    }
  }
  return [...new Set(out)];
}
function cleanContent(list) {
  const out = [];
  for (const s of list) for (const part of splitCommas(s)) {
    if (/toplink|bottomlink/i.test(part)) continue;
    out.push(part);
  }
  // Specific selectors first, generic containers last (fallback order).
  return [...new Set(out)].sort((a, b) =>
    (GENERIC.has(a) ? 1 : 0) - (GENERIC.has(b) ? 1 : 0));
}

let changed = 0;
for (const domain of domains) {
  const existing = cfg[domain] || null;
  const plugin = selectorsForDomain(idx, domain);
  const rec = custom.customForDomain(domain);
  const bodySels = rec?.bodySelector ? splitCommas(rec.bodySelector) : [];
  const toc = cleanToc([
    ...(existing?.toc || []),
    ...(plugin?.toc || []),
  ]).slice(0, 8);
  const content = cleanContent([
    ...(plugin?.content || []),
    ...bodySels,
    ...(existing?.content || []),
  ]).slice(0, 8);
  if (!toc.length && !content.length) {
    console.log(`${domain}: DEFERRED no selectors (plugin=${plugin?.parser || "none"} apiOnly=${plugin?.apiOnly ?? "?"})`);
    continue;
  }
  const entry = {
    parser: existing?.parser || plugin?.parser || "GenericParser",
    toc, content,
  };
  const before = JSON.stringify(existing);
  if (before === JSON.stringify(entry)) {
    console.log(`${domain}: unchanged toc=${JSON.stringify(toc)} content=${JSON.stringify(content)}`);
    continue;
  }
  cfg[domain] = entry;
  changed++;
  console.log(`${domain}: ${existing ? "updated" : "added"} parser=${entry.parser} toc=${JSON.stringify(toc)} content=${JSON.stringify(content)}`);
}
// Preserve existing key order; new keys append (JSON object order).
writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n");
console.log(`siteConfigs.json: ${Object.keys(cfg).length} entries, ${changed} changed`);
