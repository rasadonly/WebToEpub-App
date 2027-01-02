#!/usr/bin/env node
/**
 * build-registry.mjs — Step 2 of the parser-registry refactor (26 Dec 2026).
 *
 * Seeds server/src/sites/registry.json MECHANICALLY from the existing
 * sources of truth. No hand-typed domain lists: every entry below is
 * extracted from code/config already in the repo.
 *
 * The app does NOT read registry.json yet (Step 2 = schema + seed only,
 * zero behavior change). Later steps generate lists from it and validate
 * against the Step 1 baseline.
 *
 * Re-run:  node scripts/build-registry.mjs
 * Output is deterministic (sorted keys) — re-running is idempotent.
 */
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import { extractCustomHandlers } from "./lib/custom-handlers.mjs";
import { extractPluginSpec, GENERATED_MARKER } from "./lib/plugin-spec.mjs";
import { loadPluginClasses, configPluginOverlap, duplicateClass, extractLocalWorker } from "./lib/plugin-overlap.mjs";
import { deriveLiveReader, pacedHostsFromSource } from "./lib/live-reader.mjs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const readJson = (p) => JSON.parse(read(p));
const sorted = (a) => [...a].sort();

/** Extract quoted strings from a source slice. */
function quotedStrings(slice) {
  return [...slice.matchAll(/"([^"\n]+)"|'([^'\n]+)'/g)].map((m) => m[1] ?? m[2]);
}
/** Slice from a marker to the closing bracket of the array/set after it. */
function arraySlice(src, marker) {
  const i = src.indexOf(marker);
  if (i < 0) throw new Error(`marker not found: ${marker}`);
  // skip type annotations like `string[]`: the array literal follows `= [`
  // or `new Set([`.
  const m = src.slice(i).match(/(?:=|return)\s*(?:new Set\()?\[/);
  if (!m) throw new Error(`array literal not found after: ${marker}`);
  const open = i + m.index + m[0].length - 1;
  let depth = 0;
  for (let j = open; j < src.length; j++) {
    if (src[j] === "[") depth++;
    else if (src[j] === "]" && --depth === 0) return src.slice(open, j + 1);
  }
  throw new Error(`unterminated array after: ${marker}`);
}
const domainList = (src, marker) =>
  quotedStrings(arraySlice(src, marker)).filter((s) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s));

// ---------- sources ----------
const siteConfigs = readJson("server/src/siteConfigs.json");
const proxyServer = readJson("server/src/proxyMap.json");
const proxyFrontend = readJson("src/utils/proxyMap.json");
// Steps 7-9: plumbing in fetch/, custom parsers in parsers/, searches in
// search/, dispatch in
// fetcher.js (last, so dispatch-table slices are unchanged). Extraction
// reads all so derived facts are identical to the pre-split monolith.
const parserModules = existsSync(join(ROOT, "server/src/parsers"))
  ? readdirSync(join(ROOT, "server/src/parsers")).filter((f) => f.endsWith(".js")).sort()
      .map((f) => read(`server/src/parsers/${f}`)).join("\n")
  : "";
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

// supportedDomains(): hardcoded head list + MAJOR_DOMAINS + siteConfigs keys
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
const frontendConfigDomains = [
  ...frontendSiteConfigsTs.matchAll(/domain:\s*'([^']+)'/g),
].map((m) => m[1]);

// plugin parsers: files + every registration form
const parsersDir = "public/webtoepub/plugin/js/parsers";
const parserFiles = sorted(readdirSync(join(ROOT, parsersDir)));
const pluginByDomain = new Map(); // domain -> {files:Set, dead:bool}
const manualSelect = [];
const patternParsers = []; // registerRule / registerUrlRule (no fixed domain)
const filesWithRegistration = new Set();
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
    filesWithRegistration.add(file);
    manualSelect.push({ name: m[1], file });
  }
  for (const m of src.matchAll(/parserFactory\.(registerRule|registerUrlRule)\(/g)) {
    filesWithRegistration.add(file);
    patternParsers.push({ file, kind: m[1] });
  }
}
const popupScripts = [...popupHtml.matchAll(/parsers\/([A-Za-z0-9_.-]+\.js)/g)].map((m) => m[1]);
const liveReaderScripts = [...liveReaderHtml.matchAll(/js\/parsers\/([A-Za-z0-9_.-]+\.js)/g)].map((m) => m[1]);

// server search fns (search/*.js) + routes (search/index.js) + wrappers (backend.ts)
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
// map a search fn to domains whose literal hostname appears in its body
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

// localWorker: siteKey() rules (Batch 2a fix — partial patterns
// "novelfire."/"novgo." resolve via frontendConfig domains; 12 -> 14).
const localWorker = extractLocalWorker(localWorkerTs, frontendConfigDomains);
const localWorkerHostPatterns = localWorker.hostPatterns;
const localWorkerDomains = localWorker.domains;

// ---------- build one entry per domain (union of every system) ----------
const allDomains = new Set([
  ...Object.keys(siteConfigs),
  ...supportedDomains,
  ...supportedHosts,
  ...backendSupported,
  ...herokuOnly,
  ...engineSearchHosts,
  ...firecrawlHosts,
  ...altareProxyHosts,
  ...frontendConfigDomains,
  ...localWorkerDomains,
  ...Object.keys(proxyServer),
  ...Object.keys(proxyFrontend),
  ...pluginByDomain.keys(),
]);

const inSet = (arr) => new Set(arr);
const S = {
  supported: inSet(supportedDomains),
  supportedHosts: inSet(supportedHosts),
  major: inSet(majorDomains),
  head: inSet(supportedHead),
  backend: inSet(backendSupported),
  herokuOnly: inSet(herokuOnly),
  engineSearch: inSet(engineSearchHosts),
  firecrawl: inSet(firecrawlHosts),
  altare: inSet(altareProxyHosts),
  frontendConfig: inSet(frontendConfigDomains),
  localWorker: inSet(localWorkerDomains),
  popup: inSet(popupScripts),
  liveReader: inSet(liveReaderScripts),
};

// Batch 1 Phase A: full custom-handler extraction (siteKey dispatch,
// toc/body switches, body selectors, meta handlers, throttle/CF tables).
// The old flag (head/major/backend lists only) missed e.g. alicesw.com.
const customHandlers = extractCustomHandlers(fetcher);
// Batch 2a: base-class-aware config/plugin overlap + duplicate class.
const { classes: pluginClasses, sources: pluginSources } = loadPluginClasses(ROOT);

// Batch 1 Phase B: exact-duplicate candidates = config + plugin, NO custom
// handler, single-domain plugin file, every config selector verbatim in the
// plugin file. For those, extract a declarative pluginSpec (null + reasons
// when the hand parser has non-simple logic — deferred, file stays).
// Generated wrappers (GENERATED header) keep their spec from the existing
// registry; sync-registry renders them, validate checks the rendering.
const existingRegistry = existsSync(join(ROOT, "server/src/sites/registry.json"))
  ? readJson("server/src/sites/registry.json") : { sites: {} };
const fileDomainCount = new Map();
for (const e of pluginByDomain.values())
  for (const f of e.files) fileDomainCount.set(f, (fileDomainCount.get(f) ?? 0) + 1);
function pluginSpecFor(domain, pluginFiles, customRecord, custom, overlap) {
  const config = siteConfigs[domain];
  // A generated wrapper keeps its spec even after a custom server handler
  // is added (fimfiction API TOC) — dropping it breaks validate/sync.
  const prevSpec = existingRegistry.sites?.[domain]?.conversion?.pluginSpec;
  if (prevSpec && pluginFiles.length === 1
      && read(join(parsersDir, pluginFiles[0])).includes(GENERATED_MARKER))
    return { pluginSpec: prevSpec, generatedWrapper: true };
  if (!config || custom || pluginFiles.length !== 1) return {};
  const file = pluginFiles[0];
  const src = read(join(parsersDir, file));
  // Alias domains sharing one generated wrapper (indowebnovel .com/.id):
  // keep each domain's spec; sync renders one file registering both.
  if (fileDomainCount.get(file) !== 1 && !src.includes(GENERATED_MARKER)) return {};
  // Exact batch: candidate = single-domain file + full config/plugin
  // overlap (verbatim, derived container+anchor, base-class, or
  // server-fallback forms — see plugin-overlap.mjs). Hand-vs-generated
  // fixture proof gates replacement, not selector spelling.
  if (overlap?.overall !== "full") return {};
  if (src.includes(GENERATED_MARKER)) {
    const prev = existingRegistry.sites?.[domain]?.conversion?.pluginSpec;
    if (!prev) throw new Error(`${domain}: generated wrapper but no pluginSpec in existing registry`);
    return { pluginSpec: prev, generatedWrapper: true };
  }
  const { spec, reasons } = extractPluginSpec(src, domain);
  return spec ? { pluginSpec: spec, generatedWrapper: true }
              : { pluginSpec: null, pluginSpecDeferred: reasons };
}

const sites = {};
for (const domain of sorted(allDomains)) {
  const plugin = pluginByDomain.get(domain);
  const pluginFiles = plugin ? sorted(plugin.files) : [];
  const customRecord = customHandlers.customForDomain(domain);
  const custom = (customRecord !== null && customRecord.key !== "generic") ||
    S.major.has(domain) || S.head.has(domain) || S.backend.has(domain);
  const config = domain in siteConfigs;
  // conversion owner precedence mirrors runtime: server custom -> server
  // selector config -> browser plugin parser -> localWorker -> generic.
  const owner = custom
    ? "custom-fetcher"
    : config
      ? "site-config"
      : pluginFiles.length
        ? "plugin"
        : S.localWorker.has(domain)
          ? "local-worker"
          : "generic-fallback";
  const overlap = configPluginOverlap(pluginClasses, pluginSources, pluginFiles, config ? siteConfigs[domain] : null);
  sites[domain] = {
    domain,
    supported: S.supported.has(domain),
    conversion: {
      owner,
      customFetcher: custom,
      custom: customRecord,
      ...pluginSpecFor(domain, pluginFiles, customRecord, custom, overlap),
      siteConfig: config ? siteConfigs[domain] : null,
      pluginParserFiles: pluginFiles,
      pluginDeadSite: plugin?.dead ?? false,
      localWorker: S.localWorker.has(domain),
      localWorkerKey: localWorker.keyByDomain.get(domain) ?? null,
      // localWorker with no plugin parser = sole browser fallback
      // (hako.vn, tianyabooks.com) — never delete (research 26 Dec).
      soleBrowserFallback: S.localWorker.has(domain) && pluginFiles.length === 0,
      neverDelete: S.localWorker.has(domain) && pluginFiles.length === 0,
      frontendSiteConfig: S.frontendConfig.has(domain),
      configPluginOverlap: overlap,
      duplicateClass: duplicateClass({
        custom, config, plugin: pluginFiles.length > 0,
        localWorker: S.localWorker.has(domain),
        overlap,
      }),
    },
    search: {
      engine: S.engineSearch.has(domain),
      serverFns: searchFns.filter((f) => searchFnBodies.get(f).includes(domain)),
    },
    liveReader: {
      // LiveReaderModal is server-first, plugin-engine fallback; the
      // standalone live-reader.html loads plugin parsers by list.
      // tocMode/readerBudgetMs/paced: reader auto-adapt Phase 3 gate —
      // a supported server-first site must declare its TOC shape.
      serverFirst: S.supported.has(domain),
      ...deriveLiveReader({
        domain, supported: S.supported.has(domain), customRecord, owner,
        parserModules, pacedHosts: pacedHostsFromSource(read("server/src/fetch/paced.js")),
      }),
      pluginInPopupList: pluginFiles.some((f) => S.popup.has(f)),
      pluginInLiveReaderList: pluginFiles.some((f) => S.liveReader.has(f)),
    },
    proxies: {
      server: proxyServer[domain] ?? null,
      frontend: proxyFrontend[domain] ?? null,
    },
    flags: {
      firecrawl: S.firecrawl.has(domain),
      herokuOnly: S.herokuOnly.has(domain),
      altareProxy: S.altare.has(domain),
      backendSupported: S.backend.has(domain),
      inSupportedHostsTs: S.supportedHosts.has(domain),
    },
  };
}

const registry = {
  _meta: {
    generatedBy: "scripts/build-registry.mjs",
    note: "Step 2 seed (26 Dec 2026). App does NOT read this yet. Regenerate mechanically; do not hand-edit.",
    schemaVersion: 1,
    counts: {
      domains: Object.keys(sites).length,
      supported: supportedDomains.length,
      siteConfigs: Object.keys(siteConfigs).length,
      pluginParserFiles: parserFiles.length,
      pluginRegisteredDomains: [...pluginByDomain.values()].filter((e) => !e.dead).length,
      pluginDeadSiteDomains: [...pluginByDomain.values()].filter((e) => e.dead).length,
      engineSearchHosts: engineSearchHosts.length,
      serverSearchFns: searchFns.length,
      searchRoutes: searchRoutes.length,
      searchWrappers: searchWrappers.length,
      proxyMapServerKeys: Object.keys(proxyServer).length,
      proxyMapFrontendKeys: Object.keys(proxyFrontend).length,
      popupParserScripts: popupScripts.length,
      liveReaderParserScripts: liveReaderScripts.length,
      firecrawlHosts: firecrawlHosts.length,
      localWorkerDomains: localWorkerDomains.length,
      localWorkerKeys: localWorker.keys.length,
      duplicateCounts: Object.values(sites).reduce((acc, s) => {
        acc[s.conversion.duplicateClass] = (acc[s.conversion.duplicateClass] ?? 0) + 1;
        return acc;
      }, {}),
      customHandlerDomains: Object.values(sites).filter((s) => s.conversion.customFetcher).length,
      generatedWrappers: Object.values(sites).filter((s) => s.conversion.generatedWrapper).length,
      customInventory: customHandlers.inventory,
    },
  },
  fallbackLayers: {
    aiParser: "server/src/aiParser.js (AI selector fallback)",
    generic: "DefaultParser.js + fetcher generic extraction",
    localWorker: "src/utils/localWorker.ts (browser direct parsers)",
    localWorkerHostPatterns,
    localWorkerKeys: localWorker.keys,
    localWorkerRules: localWorker.rules,
    patternParsers,
    manualSelect: manualSelect.sort((a, b) => a.name.localeCompare(b.name)),
    parserFilesWithoutDomainRegistration: parserFiles.filter(
      (f) => !filesWithRegistration.has(f)
    ),
  },
  search: { serverFns: searchFns, routes: searchRoutes, wrappers: searchWrappers, sites: searchSites },
  pluginParserFiles: parserFiles,
  sites,
};

mkdirSync(join(ROOT, "server/src/sites"), { recursive: true });
writeFileSync(
  join(ROOT, "server/src/sites/registry.json"),
  JSON.stringify(registry, null, 1) + "\n"
);
console.log(JSON.stringify(registry._meta.counts, null, 1));
