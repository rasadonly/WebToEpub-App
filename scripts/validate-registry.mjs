#!/usr/bin/env node
/**
 * validate-registry.mjs — Step 3 of the parser-registry refactor (26 Dec 2026).
 *
 * Fails (exit 1, naming the exact domain/file that drifted) if
 * server/src/sites/registry.json disagrees with reality. Facts are
 * RE-DERIVED here from the source files — this is not "re-run the seed
 * and diff"; each system is checked field by field so a failure says
 * which domain/file/list drifted and in which direction.
 *
 * Run before every deploy (like the design guard):
 *   node scripts/validate-registry.mjs
 * Optional Step 1 baseline completeness check:
 *   node scripts/validate-registry.mjs --baseline ~/workspace/proactivity/parser-registry-26dec/baseline.json
 *
 * Tooling only: reads files, writes nothing, app does not import it.
 */
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { extractCustomHandlers } from "./lib/custom-handlers.mjs";
import { extractPluginSpec, renderWrapper, GENERATED_MARKER } from "./lib/plugin-spec.mjs";
import { loadPluginClasses, configPluginOverlap, duplicateClass, extractLocalWorker } from "./lib/plugin-overlap.mjs";
import { deriveLiveReader, pacedHostsFromSource, sequentialTocLoops, TOC_MODES } from "./lib/live-reader.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const readJson = (p) => JSON.parse(read(p));
const sorted = (a) => [...a].sort();
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const errors = [];
const fail = (check, detail) => errors.push(`[${check}] ${detail}`);
/** Compare two sets; report exact missing/extra members. */
function checkSet(check, label, expected, actual) {
  const exp = new Set(expected), act = new Set(actual);
  for (const x of sorted(exp)) if (!act.has(x)) fail(check, `${label}: missing ${x}`);
  for (const x of sorted(act)) if (!exp.has(x)) fail(check, `${label}: unexpected ${x}`);
}
function checkCount(check, label, expected, actual) {
  if (expected !== actual) fail(check, `${label}: registry says ${expected}, reality is ${actual}`);
}

// ---- extraction helpers (same source markers as build-registry.mjs) ----
function quotedStrings(slice) {
  return [...slice.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)].map((m) => m[1] ?? m[2]);
}
function arraySlice(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) { fail("extract", `marker not found: ${marker}`); return "[]"; }
  const m = src.slice(i).match(/(?:=|return)\s*(?:new Set\()?\[/);
  if (!m) { fail("extract", `array literal not found after: ${marker}`); return "[]"; }
  const open = i + m.index + m[0].length - 1;
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "[") depth++;
    else if (src[j] === "]" && --depth === 0) return src.slice(open, j + 1);
  }
  fail("extract", `unterminated array after: ${marker}`);
  return "[]";
}
const domainList = (src, marker) =>
  quotedStrings(arraySlice(src, marker)).filter((s) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s));

// ---- re-derive reality from sources ----
const registry = readJson("server/src/sites/registry.json");
const sites = registry.sites ?? {};
const siteConfigs = readJson("server/src/siteConfigs.json");
const proxyServer = readJson("server/src/proxyMap.json");
const proxyFrontend = readJson("src/utils/proxyMap.json");
// Steps 7-9: plumbing in fetch/, custom parsers in parsers/, searches in
// search/, dispatch in
// fetcher.js (last, so dispatch-table slices are unchanged). Extraction
// reads all so derived facts are identical to the pre-split monolith.
const parserFileSrcs = existsSync(join(ROOT, "server/src/parsers"))
  ? readdirSync(join(ROOT, "server/src/parsers")).filter((f) => f.endsWith(".js")).sort()
      .map((f) => ({ name: f, src: read(`server/src/parsers/${f}`) }))
  : [];
const parserModules = parserFileSrcs.map((f) => f.src).join("\n");
// CI ban: sequential TOC page loops must use tocPaginated (Phase 2).
for (const hit of sequentialTocLoops(parserFileSrcs))
  fail("liveReader", `${hit.file} ${hit.fn}: sequential TOC page loop — use tocPaginated (server/src/fetch/http.js) or allowlist in scripts/lib/live-reader.mjs with a reason`);
const searchModules = existsSync(join(ROOT, "server/src/search"))
  ? readdirSync(join(ROOT, "server/src/search")).filter((f) => f.endsWith(".js")).sort()
      .map((f) => read(`server/src/search/${f}`)).join("\n")
  : "";
const fetcher = read("server/src/fetch/generic.js") + "\n" + read("server/src/fetch/http.js") + "\n" + parserModules + "\n" + searchModules + "\n" + read("server/src/fetcher.js");
const indexJs = read("server/src/index.js");
const backendTs = read("src/utils/backend.ts");
const supportedHostsTs = read("src/utils/supportedHosts.ts");
const frontendSiteConfigsTs = read("src/utils/siteConfigs.ts");
const localWorkerTs = read("src/utils/localWorker.ts");
const siteSearchEngine = read("public/webtoepub/plugin/js/SiteSearchEngine.js");
const firecrawlSession = read("server/src/firecrawlSession.js");
const popupHtml = read("public/webtoepub/plugin/popup.html");
const liveReaderHtml = read("public/webtoepub/plugin/live-reader.html");

const supportedHead = domainList(fetcher, "const SUPPORTED_HEAD = [");
const majorDomains = domainList(fetcher, "const MAJOR_DOMAINS = [");
// S1: supported set separated from siteConfigs keys; generated file is truth.
const supportedDomains = sorted(readJson("server/src/sites/supportedDomains.json").domains);
const supportedHosts = domainList(supportedHostsTs, "export const SUPPORTED_HOSTS");
const backendSupported = domainList(backendTs, "export const BACKEND_SUPPORTED_HOSTS");
const herokuOnly = domainList(backendTs, "export const HEROKU_ONLY_HOSTS");
const engineSearchHosts = domainList(siteSearchEngine, "static WORKING_HOSTS");
const firecrawlHosts = domainList(firecrawlSession, "const DEFAULT_HOSTS = [");
const altareProxyHosts = (() => {
  const m = indexJs.match(/ALTARE_PROXY_HOSTS \|\|\s*\n?\s*"([^"]+)"/);
  return m ? m[1].split(",").map((s) => s.trim()).filter(Boolean) : [];
})();
const frontendConfigDomains = [...frontendSiteConfigsTs.matchAll(/domain:\s*'([^']+)'/g)].map((m) => m[1]);

const parsersDir = "public/webtoepub/plugin/js/parsers";
const parserFiles = sorted(readdirSync(join(ROOT, parsersDir)));
const pluginByDomain = new Map();
const manualSelect = [], patternParsers = [], filesWithRegistration = new Set();
for (const file of parserFiles) {
  if (!file.endsWith(".js")) continue;
  const src = read(join(parsersDir, file));
  for (const m of src.matchAll(/parserFactory\.(register|registerDeadSite)\(\s*"([^"]+)"/g)) {
    filesWithRegistration.add(file);
    const e = pluginByDomain.get(m[2]) ?? { files: new Set(), dead: false };
    e.files.add(file);
    if (m[1] === "registerDeadSite") e.dead = true;
    pluginByDomain.set(m[2], e);
  }
  for (const m of src.matchAll(/parserFactory\.registerManualSelect\(\s*"([^"]+)"/g)) {
    filesWithRegistration.add(file); manualSelect.push({ name: m[1], file });
  }
  for (const m of src.matchAll(/parserFactory\.(registerRule|registerUrlRule)\(/g)) {
    filesWithRegistration.add(file); patternParsers.push({ file, kind: m[1] });
  }
}
const popupScripts = [...popupHtml.matchAll(/parsers\/([A-Za-z0-9_.-]+\.js)/g)].map((m) => m[1]);
const liveReaderScripts = [...liveReaderHtml.matchAll(/js\/parsers\/([A-Za-z0-9_.-]+\.js)/g)].map((m) => m[1]);
const searchFns = [...fetcher.matchAll(/export async function (search\w+)\(/g)].map((m) => m[1]);
// Step 9: routes + wiring derive from server/src/search/index.js table.
const searchIndexJs = existsSync(join(ROOT, "server/src/search/index.js"))
  ? read("server/src/search/index.js") : "";
const searchSites = [...searchIndexJs.matchAll(
  /\{ slug: "([\w-]+)", domain: "([^"]+)", fn: (search\w+) \}/g
)].map((m) => ({
  slug: m[1], domain: m[2], fn: m[3],
  wrapper: `${m[3]}Books`, route: `/api/${m[1]}/search`,
}));
const searchRoutes = sorted(searchSites.map((x) => x.route));
const searchWrappers = [...backendTs.matchAll(/export async function (search\w+)\(/g)].map((m) => m[1]);
function fnBody(src, name) {
  // Step 7: brace-matched body (file split broke next-export slicing).
  const i = src.indexOf(`function ${name}(`);
  if (i < 0) return "";
  let depth = 0, started = false;
  for (let j = i; j < src.length; j++) {
    if (src[j] === "{") { depth++; started = true; }
    else if (src[j] === "}" && started && --depth === 0) return src.slice(i, j + 1);
  }
  return src.slice(i);
}
const searchFnBodies = new Map(searchFns.map((f) => [f, fnBody(fetcher, f)]));
// Batch 2a: siteKey() rules; partial patterns resolve via frontendConfig.
const localWorker = extractLocalWorker(localWorkerTs, frontendConfigDomains);
const localWorkerHostPatterns = localWorker.hostPatterns;
const localWorkerDomains = localWorker.domains;
const { classes: pluginClasses, sources: pluginSources } = loadPluginClasses(ROOT);

// ---- check 1: domain universe (union of every system) ----
const universe = new Set([
  ...Object.keys(siteConfigs), ...supportedDomains, ...supportedHosts,
  ...backendSupported, ...herokuOnly, ...engineSearchHosts, ...firecrawlHosts,
  ...altareProxyHosts, ...frontendConfigDomains, ...localWorkerDomains,
  ...Object.keys(proxyServer), ...Object.keys(proxyFrontend), ...pluginByDomain.keys(),
]);
checkSet("domains", "registry sites vs re-derived union", universe, Object.keys(sites));
for (const [domain, entry] of Object.entries(sites))
  if (entry.domain !== domain) fail("domains", `${domain}: entry.domain is ${entry.domain}`);

// ---- check 2: headline lists, exact sets ----
const regSupported = Object.values(sites).filter((s) => s.supported).map((s) => s.domain);
checkSet("supported", "supportedDomains() vs registry supported", supportedDomains, regSupported);
checkSet("supported", "supportedHosts.ts vs supportedDomains()", supportedDomains, supportedHosts);
// S1 separation: config keys must never promote a domain to supported.
if (/\.\.\.Object\.keys\(SITE_CONFIGS\)/.test(fetcher))
  fail("supported", "fetcher supportedDomains() spreads SITE_CONFIGS keys (S1 separation broken)");
if (!fetcher.includes("sites/supportedDomains.json"))
  fail("supported", "fetcher does not load generated supportedDomains.json");
checkSet("supported", "registry flags.inSupportedHostsTs vs supportedHosts.ts",
  supportedHosts, Object.values(sites).filter((s) => s.flags?.inSupportedHostsTs).map((s) => s.domain));
checkSet("siteConfigs", "siteConfigs.json keys vs registry siteConfig entries",
  Object.keys(siteConfigs),
  Object.values(sites).filter((s) => s.conversion?.siteConfig).map((s) => s.domain));
checkSet("search", "engine WORKING_HOSTS vs registry search.engine", engineSearchHosts,
  Object.values(sites).filter((s) => s.search?.engine).map((s) => s.domain));
checkSet("flags", "Firecrawl DEFAULT_HOSTS vs registry flags.firecrawl", firecrawlHosts,
  Object.values(sites).filter((s) => s.flags?.firecrawl).map((s) => s.domain));
checkSet("flags", "HEROKU_ONLY vs registry flags.herokuOnly", herokuOnly,
  Object.values(sites).filter((s) => s.flags?.herokuOnly).map((s) => s.domain));
checkSet("flags", "BACKEND_SUPPORTED vs registry flags.backendSupported", backendSupported,
  Object.values(sites).filter((s) => s.flags?.backendSupported).map((s) => s.domain));
checkSet("flags", "ALTARE_PROXY vs registry flags.altareProxy", altareProxyHosts,
  Object.values(sites).filter((s) => s.flags?.altareProxy).map((s) => s.domain));

// ---- check 3: plugin parser files + registrations ----
checkSet("plugin", "parser files on disk vs registry pluginParserFiles",
  parserFiles, registry.pluginParserFiles ?? []);
const regPluginDomains = Object.values(sites)
  .filter((s) => s.conversion?.pluginParserFiles?.length).map((s) => s.domain);
checkSet("plugin", "registered domains vs registry pluginParserFiles entries",
  [...pluginByDomain.keys()], regPluginDomains);
// Step 5: both lists are GENERATED by scripts/sync-registry.mjs from the
// parsers/ directory — each must equal the on-disk *.js set exactly
// (no missing-file references, e.g. the old WebNovelFreeParser.js), carry
// the GENERATED markers, and agree on load order.
const diskJs = parserFiles.filter((f) => f.endsWith(".js"));
checkSet("plugin", "popup.html scripts vs parser files on disk", diskJs, popupScripts);
checkSet("plugin", "live-reader.html scripts vs parser files on disk", diskJs, liveReaderScripts);
if (!eq(popupScripts, liveReaderScripts))
  fail("plugin", "popup.html and live-reader.html parser load order differ");
for (const [name, html] of [["popup.html", popupHtml], ["live-reader.html", liveReaderHtml]])
  if (!html.includes("PARSER-SCRIPTS-START: GENERATED") || !html.includes("PARSER-SCRIPTS-END"))
    fail("plugin", `${name}: GENERATED parser-list markers missing — run node scripts/sync-registry.mjs`);
if (!eq(sorted(registry.fallbackLayers?.parserFilesWithoutDomainRegistration ?? []),
        parserFiles.filter((f) => !filesWithRegistration.has(f))))
  fail("plugin", "fallbackLayers.parserFilesWithoutDomainRegistration drifted");
checkCount("plugin", "patternParsers", registry.fallbackLayers?.patternParsers?.length, patternParsers.length);
checkCount("plugin", "manualSelect", registry.fallbackLayers?.manualSelect?.length, manualSelect.length);

// ---- check 4: search inventories 35/35/35 ----
checkSet("search", "search/*.js fns vs registry search.serverFns", searchFns, registry.search?.serverFns ?? []);
checkSet("search", "search/index.js routes vs registry search.routes", searchRoutes, registry.search?.routes ?? []);
checkSet("search", "backend search wrappers vs registry search.wrappers", searchWrappers, registry.search?.wrappers ?? []);
if (!eq(registry.search?.sites ?? [], searchSites))
  fail("search", "registry search.sites drifted from server/src/search/index.js — re-run build+sync");

// ---- check 5: proxyMap keys + values, both maps ----
checkSet("proxy", "server proxyMap keys vs registry proxies.server",
  Object.keys(proxyServer),
  Object.values(sites).filter((s) => s.proxies?.server).map((s) => s.domain));
checkSet("proxy", "frontend proxyMap keys vs registry proxies.frontend",
  Object.keys(proxyFrontend),
  Object.values(sites).filter((s) => s.proxies?.frontend).map((s) => s.domain));

// ---- check 6: per-domain fields (owner, config, plugin, search, live, proxies) ----
// Batch 1 Phase A: full custom-handler re-derivation (siteKey dispatch,
// toc/body switches, body selectors, meta, throttle/CF) — the old
// head/major/backend-only flag missed alicesw/shanghaifantasy customs.
const customHandlers = extractCustomHandlers(fetcher);
const S = {
  supported: new Set(supportedDomains), major: new Set(majorDomains),
  head: new Set(supportedHead), backend: new Set(backendSupported),
  engine: new Set(engineSearchHosts), frontendConfig: new Set(frontendConfigDomains),
  localWorker: new Set(localWorkerDomains), popup: new Set(popupScripts),
  liveReader: new Set(liveReaderScripts),
};
for (const domain of sorted(universe)) {
  const e = sites[domain];
  if (!e) continue; // already reported in check 1
  const plugin = pluginByDomain.get(domain);
  const pluginFiles = plugin ? sorted(plugin.files) : [];
  const customRecord = customHandlers.customForDomain(domain);
  const custom = (customRecord !== null && customRecord.key !== "generic") ||
    S.major.has(domain) || S.head.has(domain) || S.backend.has(domain);
  const config = domain in siteConfigs;
  const owner = custom ? "custom-fetcher" : config ? "site-config"
    : pluginFiles.length ? "plugin" : S.localWorker.has(domain) ? "local-worker" : "generic-fallback";
  const want = {
    supported: S.supported.has(domain),
    "conversion.owner": owner,
    "conversion.customFetcher": custom,
    "conversion.pluginDeadSite": plugin?.dead ?? false,
    "conversion.localWorker": S.localWorker.has(domain),
    "conversion.localWorkerKey": localWorker.keyByDomain.get(domain) ?? null,
    "conversion.soleBrowserFallback": S.localWorker.has(domain) && pluginFiles.length === 0,
    "conversion.neverDelete": S.localWorker.has(domain) && pluginFiles.length === 0,
    "conversion.frontendSiteConfig": S.frontendConfig.has(domain),
    "search.engine": S.engine.has(domain),
    "liveReader.serverFirst": S.supported.has(domain),
    "liveReader.pluginInPopupList": pluginFiles.some((f) => S.popup.has(f)),
    "liveReader.pluginInLiveReaderList": pluginFiles.some((f) => S.liveReader.has(f)),
  };
  for (const [path, value] of Object.entries(want)) {
    const got = path.split(".").reduce((o, k) => o?.[k], e);
    if (got !== value) fail("domain", `${domain}: ${path} registry=${got} reality=${value}`);
  }
  // Reader auto-adapt Phase 3 gate: supported + server-first must declare
  // tocMode/readerBudgetMs/paced; sequential TOC needs an allowlist reason.
  {
    const wantReader = deriveLiveReader({
      domain, supported: S.supported.has(domain), customRecord, owner,
      parserModules, pacedHosts: pacedHostsFromSource(read("server/src/fetch/paced.js")),
    });
    const lr = e.liveReader ?? {};
    if (S.supported.has(domain) && lr.serverFirst) {
      if (!TOC_MODES.includes(lr.tocMode))
        fail("liveReader", `${domain}: supported server-first site must declare liveReader.tocMode (${TOC_MODES.join("|")}), got ${lr.tocMode}`);
      if (!(Number(lr.readerBudgetMs) > 0))
        fail("liveReader", `${domain}: liveReader.readerBudgetMs must be a positive first-batch budget, got ${lr.readerBudgetMs}`);
      if (typeof lr.paced !== "boolean")
        fail("liveReader", `${domain}: liveReader.paced must be boolean, got ${lr.paced}`);
      if (lr.tocMode === "sequential-allowlisted" && !lr.sequentialReason)
        fail("liveReader", `${domain}: sequential TOC without allowlist reason — parallelise it or allowlist in scripts/lib/live-reader.mjs with a reason`);
    }
    for (const k of ["tocMode", "readerBudgetMs", "paced", "sequentialReason"]) {
      if ((lr[k] ?? null) !== (wantReader[k] ?? null))
        fail("liveReader", `${domain}: liveReader.${k} registry=${lr[k] ?? null} reality=${wantReader[k] ?? null} — re-run build-registry`);
    }
  }
  if (!eq(e.conversion?.custom ?? null, customRecord))
    fail("custom", `${domain}: conversion.custom registry=${JSON.stringify(e.conversion?.custom)} reality=${JSON.stringify(customRecord)}`);
  const wantOverlap = configPluginOverlap(pluginClasses, pluginSources, pluginFiles,
    config ? siteConfigs[domain] : null);
  if (!eq(e.conversion?.configPluginOverlap ?? null, wantOverlap))
    fail("overlap", `${domain}: configPluginOverlap registry=${JSON.stringify(e.conversion?.configPluginOverlap)} reality=${JSON.stringify(wantOverlap)}`);
  const wantClass = duplicateClass({ custom, config, plugin: pluginFiles.length > 0,
    localWorker: S.localWorker.has(domain), overlap: wantOverlap });
  if (e.conversion?.duplicateClass !== wantClass)
    fail("overlap", `${domain}: duplicateClass registry=${e.conversion?.duplicateClass} reality=${wantClass}`);
  if (!eq(e.conversion?.siteConfig ?? null, siteConfigs[domain] ?? null))
    fail("domain", `${domain}: conversion.siteConfig differs from siteConfigs.json`);
  if (!eq(sorted(e.conversion?.pluginParserFiles ?? []), pluginFiles))
    fail("domain", `${domain}: pluginParserFiles registry=${e.conversion?.pluginParserFiles} reality=${pluginFiles}`);
  const wantFns = searchFns.filter((f) => searchFnBodies.get(f).includes(domain));
  if (!eq(e.search?.serverFns ?? [], wantFns))
    fail("domain", `${domain}: search.serverFns registry=${e.search?.serverFns} reality=${wantFns}`);
  if (!eq(e.proxies?.server ?? null, proxyServer[domain] ?? null))
    fail("domain", `${domain}: proxies.server differs from server proxyMap.json`);
  if (!eq(e.proxies?.frontend ?? null, proxyFrontend[domain] ?? null))
    fail("domain", `${domain}: proxies.frontend differs from frontend proxyMap.json`);
}

// ---- check 7: _meta counts ----
const counts = {
  domains: universe.size, supported: supportedDomains.length,
  siteConfigs: Object.keys(siteConfigs).length, pluginParserFiles: parserFiles.length,
  pluginRegisteredDomains: [...pluginByDomain.values()].filter((e) => !e.dead).length,
  pluginDeadSiteDomains: [...pluginByDomain.values()].filter((e) => e.dead).length,
  engineSearchHosts: engineSearchHosts.length, serverSearchFns: searchFns.length,
  searchRoutes: searchRoutes.length, searchWrappers: searchWrappers.length,
  proxyMapServerKeys: Object.keys(proxyServer).length,
  proxyMapFrontendKeys: Object.keys(proxyFrontend).length,
  popupParserScripts: popupScripts.length, liveReaderParserScripts: liveReaderScripts.length,
  firecrawlHosts: firecrawlHosts.length, localWorkerDomains: localWorkerDomains.length,
  localWorkerKeys: localWorker.keys.length,
  customHandlerDomains: Object.values(sites).filter((s) => s.conversion?.customFetcher).length,
};
if (!eq(registry._meta?.counts?.customInventory ?? null, customHandlers.inventory))
  fail("custom", `_meta.counts.customInventory registry=${JSON.stringify(registry._meta?.counts?.customInventory)} reality=${JSON.stringify(customHandlers.inventory)}`);
{
  const wantDup = {};
  for (const e of Object.values(sites)) {
    const k = e.conversion?.duplicateClass;
    wantDup[k] = (wantDup[k] ?? 0) + 1;
  }
  if (!eq(registry._meta?.counts?.duplicateCounts ?? null, wantDup))
    fail("overlap", `_meta.counts.duplicateCounts registry=${JSON.stringify(registry._meta?.counts?.duplicateCounts)} reality=${JSON.stringify(wantDup)}`);
  if (!eq(registry.fallbackLayers?.localWorkerKeys ?? null, localWorker.keys))
    fail("localWorker", "fallbackLayers.localWorkerKeys drifted");
  if (!eq(registry.fallbackLayers?.localWorkerRules ?? null, localWorker.rules))
    fail("localWorker", "fallbackLayers.localWorkerRules drifted");
  if (!eq(registry.fallbackLayers?.localWorkerHostPatterns ?? null, localWorkerHostPatterns))
    fail("localWorker", "fallbackLayers.localWorkerHostPatterns drifted");
  // Batch 2a spot assertions: base-class false divergents resolved,
  // indowebnovel sole divergent, localWorker 14 incl. novelfire/novgo,
  // hako/tianya sole browser fallback.
  // Batch 2b: indowebnovel.id was the sole divergent domain; both copies
  // fixed to live-verified selectors (div#content / ul.series-chapterlists),
  // so the divergent set is now empty.
  const divergent = Object.values(sites)
    .filter((e) => e.conversion?.duplicateClass === "divergent").map((e) => e.domain);
  if (!eq(divergent, []))
    fail("overlap", `divergent set must be empty after Batch 2b, got ${JSON.stringify(divergent)}`);
  const indo = sites["indowebnovel.id"]?.conversion;
  if (indo?.configPluginOverlap?.contentOverall === "none" ||
      !indo?.siteConfig?.content?.includes("div#content"))
    fail("overlap", `indowebnovel.id: expected div#content config + content overlap, got ${JSON.stringify(indo?.configPluginOverlap)}`);
  for (const d of ["cclawtranslations.home.blog", "dasuitl.com", "nyantl.wordpress.com",
                   "unlimitednovelfailures.mangamatters.com"]) {
    const o = sites[d]?.conversion?.configPluginOverlap;
    if (!o?.inheritedClasses?.includes("WordpressBaseParser") || o.contentOverall !== "full")
      fail("overlap", `${d}: expected WordpressBaseParser inheritance + full content overlap, got ${JSON.stringify(o)}`);
  }
  for (const [d, key] of [["novelfire.net", "novelfire"], ["novgo.net", "novgo"],
                          ["hako.vn", "hako"], ["tianyabooks.com", "tianya"]]) {
    if (sites[d]?.conversion?.localWorkerKey !== key)
      fail("localWorker", `${d}: localWorkerKey must be ${key}, registry=${sites[d]?.conversion?.localWorkerKey}`);
  }
  for (const d of ["hako.vn", "tianyabooks.com"])
    if (!sites[d]?.conversion?.soleBrowserFallback || !sites[d]?.conversion?.neverDelete)
      fail("localWorker", `${d}: must be soleBrowserFallback + neverDelete`);
}
// Independent spot assertions (guard against shared extraction bugs):
for (const [domain, key, tocFn, bodyFn] of [
  ["alicesw.com", "alicesw", "tocAlicesw", "bodyAlicesw"],
  ["shanghaifantasy.com", "shanghaifantasy", "tocShanghaiFantasy", "bodyShanghaiFantasy"],
  ["www.fanfiction.net", "fanfiction", "tocFanFiction", null],
]) {
  const c = sites[domain]?.conversion?.custom;
  if (!c || c.key !== key || c.tocFn !== tocFn || c.bodyFn !== bodyFn)
    fail("custom", `${domain}: expected custom key=${key} toc=${tocFn} body=${bodyFn}, registry=${JSON.stringify(c)}`);
  if (sites[domain]?.conversion?.owner !== "custom-fetcher")
    fail("custom", `${domain}: owner must be custom-fetcher, registry=${sites[domain]?.conversion?.owner}`);
}
if (sites["novelib.com"]?.conversion?.custom !== null)
  fail("custom", "novelib.com: must have no custom handler (config-only)");
for (const [k, v] of Object.entries(counts)) checkCount("counts", `_meta.counts.${k}`, registry._meta?.counts?.[k], v);

// ---- check 9: Step 4 generated frontend lists match registry ----
// scripts/sync-registry.mjs generates these from registry.json; any hand
// edit or stale count must fail here. Fix: node scripts/sync-registry.mjs
{
  const registrySupported = sorted(
    Object.values(sites).filter((s) => s.supported).map((s) => s.domain));
  if (!supportedHostsTs.startsWith("// GENERATED from server/src/sites/registry.json"))
    fail("generated", "supportedHosts.ts: missing GENERATED header (hand-edited?)");
  const countConst = supportedHostsTs.match(/export const SUPPORTED_SITE_COUNT = (\d+);/);
  if (!countConst) fail("generated", "supportedHosts.ts: SUPPORTED_SITE_COUNT constant missing");
  else checkCount("generated", "SUPPORTED_SITE_COUNT vs registry supported",
    Number(countConst[1]), registrySupported.length);
  if (!eq(supportedHosts, registrySupported))
    fail("generated", "supportedHosts.ts: host list/order differs from registry supported set (sorted)");
  const sitesHtml = read("public/sites.html");
  const listed = [...sitesHtml.matchAll(/(?:\/convert\?site=|\/convert\/)([^"/]+)/g)].map((m) => m[1]);
  checkSet("generated", "sites.html list vs registry supported", registrySupported, listed);
  const COUNT_FILES = [
    "index.html", "public/llms.txt", "public/alternatives.html", "public/convert.html", "public/converter.html",
    "public/guide.html", "public/sites.html", "public/web-to-epub.html",
    "src/pages/AlternativesPage.tsx", "src/pages/ConverterPage.tsx",
    "src/pages/WebToEpubPage.tsx", "src/utils/backend.ts",
  ];
  const claimRe = /(?<!over )\b(\d{3})(?:-site\b|\s+(?:(?:supported|major|novel|serial|pre-configured|web)\s+)*(?:sites?|platforms?|parsers?)\b|\s+list\b)/gi;
  for (const file of COUNT_FILES) {
    for (const m of read(file).matchAll(claimRe)) {
      if (Number(m[1]) !== registrySupported.length)
        fail("generated", `${file}: stale supported-site count "${m[0]}" (registry: ${registrySupported.length})`);
    }
  }
}

// ---- check 8 (optional): Step 1 baseline completeness ----
const bIdx = process.argv.indexOf("--baseline");
if (bIdx >= 0) {
  const path = process.argv[bIdx + 1]?.replace(/^~/, process.env.HOME);
  if (!path || !existsSync(path)) fail("baseline", `baseline file not found: ${path}`);
  else {
    const baseline = JSON.parse(readFileSync(path, "utf8"));
    for (const d of baseline._union_domains ?? [])
      if (!sites[d]) fail("baseline", `baseline union domain missing from registry: ${d}`);
    // Step 6 intentional removal: junk non-JS file, never a parser.
    const INTENTIONALLY_REMOVED = new Set(["# list_network_requests response"]);
    for (const f of baseline.plugin_parser_files ?? [])
      if (!parserFiles.includes(f) && !INTENTIONALLY_REMOVED.has(f))
        fail("baseline", `baseline parser file missing on disk: ${f}`);
    checkSet("baseline", "baseline supported_domains vs reality", baseline.supported_domains ?? [], supportedDomains);
  }
}

// ---- check 11: Batch 1 generated plugin wrappers ----
// Exact-duplicate candidates (config+plugin, no custom, single-domain file,
// config selectors verbatim in plugin file) must carry a pluginSpec
// (eligible) or pluginSpecDeferred reasons; generated files must equal
// renderWrapper(spec) byte-for-byte; no other file may carry the marker.
{
  const fileDomainCount = new Map();
  for (const e of pluginByDomain.values())
    for (const f of e.files) fileDomainCount.set(f, (fileDomainCount.get(f) ?? 0) + 1);
  let wrapperCount = 0;
  for (const [domain, entry] of Object.entries(sites)) {
    const c = entry.conversion ?? {};
    const file = c.pluginParserFiles?.[0];
    const src = file && parserFiles.includes(file) ? read(join(parsersDir, file)) : "";
    const isGenerated = src.includes(GENERATED_MARKER);
    // Generated wrapper + custom server handler is valid (fimfiction API
    // TOC server-side, generated plugin parser browser-side).
    const candidate = !!c.siteConfig && (!c.customFetcher || isGenerated) &&
      c.pluginParserFiles?.length === 1 && (fileDomainCount.get(file) === 1 || c.generatedWrapper) &&
      c.configPluginOverlap?.overall === "full";
    if (c.generatedWrapper) wrapperCount++;
    if (candidate && !("pluginSpec" in c))
      fail("wrapper", `${domain}: exact-duplicate candidate without pluginSpec/pluginSpecDeferred`);
    if (!candidate && ("pluginSpec" in c || c.generatedWrapper))
      fail("wrapper", `${domain}: pluginSpec present but not an exact-duplicate candidate`);
    if (c.pluginSpec) {
      if (!c.generatedWrapper) fail("wrapper", `${domain}: pluginSpec without generatedWrapper flag`);
      if (isGenerated && src !== renderWrapper(c.pluginSpec))
        fail("wrapper", `${domain}: ${file} differs from renderWrapper(pluginSpec) — run node scripts/sync-registry.mjs`);
      if (!isGenerated) {
        const { spec, reasons } = extractPluginSpec(src, domain);
        if (!eq(spec, c.pluginSpec))
          fail("wrapper", `${domain}: pluginSpec differs from hand-file extraction (${reasons.join("; ")})`);
      }
    }
    if (isGenerated && !c.pluginSpec)
      fail("wrapper", `${domain}: ${file} has GENERATED marker but no pluginSpec`);
  }
  checkCount("wrapper", "_meta.counts.generatedWrappers",
    registry._meta?.counts?.generatedWrappers, wrapperCount);
}

if (errors.length) {
  console.error(`REGISTRY VALIDATION FAILED — ${errors.length} drift(s):`);
  for (const e of errors.slice(0, 100)) console.error("  " + e);
  if (errors.length > 100) console.error(`  …and ${errors.length - 100} more`);
  console.error("Fix the source system or re-run: node scripts/build-registry.mjs");
  process.exit(1);
}
console.log(`Registry OK: ${counts.domains} domains, ${counts.supported} supported, ` +
  `${counts.pluginParserFiles} plugin files, ${counts.siteConfigs} configs, ` +
  `search ${counts.engineSearchHosts} engine + ${counts.serverSearchFns}/${counts.searchRoutes}/${counts.searchWrappers} server, ` +
  `proxyMap ${counts.proxyMapServerKeys}/${counts.proxyMapFrontendKeys}, ` +
  `popup ${counts.popupParserScripts} / live-reader ${counts.liveReaderParserScripts}, firecrawl ${counts.firecrawlHosts}. No drift.`);
