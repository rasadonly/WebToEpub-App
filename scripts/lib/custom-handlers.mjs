/**
 * custom-handlers.mjs — extract EVERY custom-handler form from fetcher.js
 * (Batch 1 Phase A, 26 Dec 2026).
 *
 * Before this, the registry only knew customFetcher from three domain
 * lists (supportedDomains head, MAJOR_DOMAINS, BACKEND_SUPPORTED), which
 * undercounted badly: alicesw.com / shanghaifantasy.com looked config-only
 * while fetcher.js has dedicated toc/body handlers for them. Any deletion
 * batch based on that flag would have broken those sites.
 *
 * Forms enumerated here, all mechanically from source:
 *   1. siteKey() host conditionals (includes / === / endsWith -> key),
 *      evaluated in source order exactly as the runtime does.
 *   2. MAJOR_SITES regex table (-> key), evaluated after siteKey rules.
 *   3. fetchChapterLinksInner switch: key -> tocX() handler.
 *   4. fetchChapterContent switch: key -> bodyX() handler or
 *      bodyGeneric(chapterUrl, "<selector>") inline selector.
 *   5. MAJOR_BODY_SELECTORS table: key -> chapter-body selector.
 *   6. fetchBookMeta host conditionals -> *Meta() handler.
 *   7. HOST_THROTTLE / CF_PROTECTED regex tables (per-host pacing /
 *      proxies-first flags — custom handling, recorded but not "owner").
 *
 * Used by build-registry.mjs (seed) and validate-registry.mjs (re-derive
 * and compare). Tooling only; the app never imports this.
 */

function sliceBetween(src, startMarker, endMarker) {
  const i = src.indexOf(startMarker);
  if (i < 0) throw new Error(`marker not found: ${startMarker}`);
  const j = endMarker ? src.indexOf(endMarker, i + startMarker.length) : src.length;
  if (j < 0) throw new Error(`end marker not found: ${endMarker}`);
  return src.slice(i, j);
}

/** Parse a JS regex literal list like [/a\.com$/i, 2000], ... -> RegExp[] */
function regexList(slice) {
  const out = [];
  for (const m of slice.matchAll(/\/((?:\\.|[^/\\\n])+)\/([a-z]*)/g)) {
    try { out.push(new RegExp(m[1], m[2].replace("g", ""))); } catch { /* skip */ }
  }
  return out;
}

export function extractCustomHandlers(fetcher) {
  // ---- 1. siteKey() conditionals, in order ----
  const siteKeySrc = sliceBetween(fetcher, "export function siteKey(", "function cleanJonaxxToc");
  const siteKeyRules = []; // {tests:[{kind,value}], key}
  for (const line of siteKeySrc.split("\n")) {
    const ret = line.match(/return "([^"]+)";/);
    if (!ret || !line.includes("host")) continue;
    const tests = [];
    for (const m of line.matchAll(/host\.includes\("([^"]+)"\)/g)) tests.push({ kind: "includes", value: m[1] });
    for (const m of line.matchAll(/host === "([^"]+)"/g)) tests.push({ kind: "equals", value: m[1] });
    for (const m of line.matchAll(/host\.endsWith\("([^"]+)"\)/g)) tests.push({ kind: "endsWith", value: m[1] });
    if (tests.length) siteKeyRules.push({ tests, key: ret[1] });
  }

  // ---- 2. MAJOR_SITES regex table ----
  const majorSitesSrc = sliceBetween(fetcher, "const MAJOR_SITES = [", "export function siteKey(");
  const majorSiteRules = []; // {re, key}
  for (const m of majorSitesSrc.matchAll(/\[\s*\/((?:\\.|[^/\\\n])+)\/([a-z]*)\s*,\s*"([^"]+)"/g)) {
    majorSiteRules.push({ re: new RegExp(m[1], m[2].replace("g", "")), key: m[3] });
  }

  /** Runtime-identical key resolution for a domain (www. stripped first). */
  function keyForDomain(domain) {
    const host = String(domain).toLowerCase().replace(/^www\./, "");
    for (const rule of siteKeyRules) {
      for (const t of rule.tests) {
        if (t.kind === "includes" && host.includes(t.value)) return rule.key;
        if (t.kind === "equals" && host === t.value) return rule.key;
        if (t.kind === "endsWith" && host.endsWith(t.value)) return rule.key;
      }
    }
    for (const rule of majorSiteRules) if (rule.re.test(host)) return rule.key;
    return "generic";
  }

  // ---- 3+4. toc/body dispatch switches ----
  function parseSwitch(src, startMarker, endMarker) {
    const body = sliceBetween(src, startMarker, endMarker);
    const map = new Map(); // key -> {fn} | {fn:"bodyGeneric", selector}
    let pendingCases = [];
    for (const line of body.split("\n")) {
      const caseM = line.match(/case "([^"]+)":/);
      if (caseM) { pendingCases.push(caseM[1]); continue; }
      const retM = line.match(/return (toc\w+|body\w+)\(/);
      if (retM && pendingCases.length) {
        let entry = { fn: retM[1] };
        if (retM[1] === "bodyGeneric") {
          const selM = line.match(/bodyGeneric\(chapterUrl,\s*(?:"([^"]*)"|'([^']*)')\)/);
          entry = { fn: "bodyGeneric", selector: selM ? (selM[1] ?? selM[2]) : null };
        }
        for (const k of pendingCases) map.set(k, entry);
        pendingCases = [];
      }
    }
    return map;
  }
  const tocHandlers = parseSwitch(fetcher, "async function fetchChapterLinksInner", "export async function fetchWholePage");
  const bodyHandlers = parseSwitch(fetcher, "export async function fetchChapterContent", "export function cleanBookTitle");

  // ---- 5. MAJOR_BODY_SELECTORS ----
  const bodySelectorsSrc = sliceBetween(fetcher, "const MAJOR_BODY_SELECTORS = {", "const MAJOR_SITES = [");
  const majorBodySelectors = {};
  for (const m of bodySelectorsSrc.matchAll(/^\s*(?:"([^"]+)"|(\w+)):\s*"([^"]*)",/gm)) {
    majorBodySelectors[m[1] ?? m[2]] = m[3];
  }

  // ---- 6. fetchBookMeta host conditionals -> meta fn ----
  const metaSrc = sliceBetween(fetcher, "export async function fetchBookMeta", null) // Step 7: fetchPagesComplete moved to fetch/http.js; fetcher is last in concat;
  const metaRules = []; // {pattern, fn}
  {
    const lines = metaSrc.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const hostM = lines[i].match(/hostname\.includes\("([^"]+)"\)|host\.includes\("([^"]+)"\)/);
      if (!hostM) continue;
      const pattern = hostM[1] ?? hostM[2];
      // meta fn is called within the next ~12 lines of the conditional block
      const window = lines.slice(i, i + 13).join("\n");
      const fnM = window.match(/\b(\w+Meta)\(/);
      if (fnM) metaRules.push({ pattern, fn: fnM[1] });
    }
  }

  // ---- 7. throttle / CF regex tables ----
  const throttleRes = regexList(sliceBetween(fetcher, "const HOST_THROTTLE = [", "const DEFAULT_GAP_MS"));
  const cfRes = regexList(sliceBetween(fetcher, "const CF_PROTECTED = [", "function isCfProtected"));

  /** Full custom-handler record for one domain, or null if truly generic. */
  function customForDomain(domain) {
    const host = String(domain).toLowerCase().replace(/^www\./, "");
    const key = keyForDomain(domain);
    const toc = tocHandlers.get(key) ?? null;
    const body = bodyHandlers.get(key) ?? null;
    const bodySelector = majorBodySelectors[key] ?? null;
    const meta = metaRules.find((r) => host.includes(r.pattern))?.fn ?? null;
    const throttled = throttleRes.some((re) => re.test(host));
    const cfProtected = cfRes.some((re) => re.test(host));
    if (key === "generic" && !meta && !throttled && !cfProtected) return null;
    return {
      key,
      tocFn: toc?.fn ?? null,
      bodyFn: body?.fn ?? null,
      bodySelector: body?.selector ?? bodySelector,
      metaFn: meta,
      throttled,
      cfProtected,
    };
  }

  return {
    siteKeyRules, majorSiteRules, tocHandlers, bodyHandlers,
    majorBodySelectors, metaRules, throttleRes, cfRes,
    keyForDomain, customForDomain,
    inventory: {
      siteKeyRules: siteKeyRules.length,
      majorSiteRules: majorSiteRules.length,
      tocHandlerKeys: tocHandlers.size,
      bodyHandlerKeys: bodyHandlers.size,
      majorBodySelectorKeys: Object.keys(majorBodySelectors).length,
      metaRules: metaRules.length,
      throttlePatterns: throttleRes.length,
      cfProtectedPatterns: cfRes.length,
    },
  };
}
