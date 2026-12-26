/**
 * plugin-overlap.mjs — Batch 2a (26 Dec 2026): base-class-aware overlap
 * between server siteConfig selectors and plugin parser files, plus
 * localWorker siteKey extraction. Shared by build-registry.mjs and
 * validate-registry.mjs so both derive identical facts.
 *
 * Why: the first overlap test searched only the subclass file, so the
 * four WordPress-base domains (cclawtranslations, dasuitl, nyantl,
 * unlimitednovelfailures) looked "divergent" while their config
 * selectors are verbatim WordpressBaseParser.findContentElement().
 * Inheritance here = `extends` chain + static references to known
 * parser classes (e.g. UnlimitedNovelFailuresParser extends Parser but
 * calls WordpressBaseParser.findContentElement(dom)).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PARSERS_DIR = "public/webtoepub/plugin/js/parsers";

/**
 * Build class -> {file, base, src} for every plugin parser class plus
 * the root Parser class (public/webtoepub/plugin/js/Parser.js).
 */
export function loadPluginClasses(root) {
  const read = (p) => readFileSync(join(root, p), "utf8");
  const classes = new Map();
  const files = readdirSync(join(root, PARSERS_DIR)).filter((f) => f.endsWith(".js"));
  const sources = new Map(files.map((f) => [f, read(join(PARSERS_DIR, f))]));
  sources.set("../Parser.js", read("public/webtoepub/plugin/js/Parser.js"));
  for (const [file, src] of sources) {
    for (const m of src.matchAll(/class\s+(\w+)(?:\s+extends\s+(\w+))?\s*\{/g)) {
      // First definition wins; generated wrappers define one class each.
      if (!classes.has(m[1])) classes.set(m[1], { file, base: m[2] ?? null, src });
    }
  }
  return { classes, sources };
}

/** Classes a parser file depends on: its own classes' extends chain
 *  plus static references (KnownClass.method) anywhere in the file,
 *  transitively. Returns sorted class names excluding the file's own. */
export function inheritedClasses(classes, fileSrc) {
  const own = new Set(
    [...fileSrc.matchAll(/class\s+(\w+)(?:\s+extends\s+(\w+))?\s*\{/g)].map((m) => m[1])
  );
  const queue = [];
  for (const m of fileSrc.matchAll(/class\s+\w+\s+extends\s+(\w+)\s*\{/g)) queue.push(m[1]);
  for (const m of fileSrc.matchAll(/\b([A-Z]\w*Parser)\s*\./g)) queue.push(m[1]);
  const seen = new Set();
  while (queue.length) {
    const name = queue.pop();
    if (own.has(name) || seen.has(name) || !classes.has(name)) continue;
    seen.add(name);
    const entry = classes.get(name);
    if (entry.base) queue.push(entry.base);
    for (const m of entry.src.matchAll(/\b([A-Z]\w*Parser)\s*\./g)) queue.push(m[1]);
  }
  return [...seen].sort();
}

/**
 * Classify config-selector overlap against plugin source incl. bases.
 * Per selector: "subclass" (verbatim in own file), "base" (verbatim in
 * an inherited class file), "derived-base" (toc form "<base content
 * selector> a" where the base builds chapter lists from content
 * hyperlinks, e.g. WordpressBaseParser.getChapterUrls), or "none".
 * Overall: full | partial | none | null (no config or no plugin).
 */
export function configPluginOverlap(classes, sources, pluginFiles, config) {
  if (!config || !pluginFiles.length) return null;
  const ownSrc = pluginFiles.map((f) => sources.get(f) ?? "").join("\n");
  return overlapFromSources(classes, ownSrc, config);
}

export function overlapFromSources(classes, ownSrc, config) {
  if (!config) return null;
  const inherited = inheritedClasses(classes, ownSrc);
  const baseSrc = inherited.map((n) => classes.get(n).src).join("\n");
  const baseBuildsTocFromContent = baseSrc.includes("hyperlinksToChapterList");
  // Partial-overlap batch A (26 Dec 2026): WordPress-family server configs
  // carry one extra toc selector, "#content a" — a deliberate server-side
  // fallback superset (broader container, tried only in the staged config
  // pass; live-verified present on sampled WP sites). The plugin copy is
  // authoritative for browser/live-reader, the config for server; the
  // registry entry is the single ultimate record for both. That is
  // alignment, not partial duplication, when content selectors agree.
  const isWordpressFamily = ownSrc.includes("WordpressBaseParser") ||
    inherited.includes("WordpressBaseParser");
  // Partial batch B: japtem/rtd plugin parsers are single-container
  // WordPress-style (div.post-content / div#content) while the server
  // config carries the full generic WP toc fallback set. Same server-
  // superset alignment as batch A, provided a toc selector and the
  // content selector already agree with the plugin (checked by caller
  // via contentOverall + toc hits; here: plugin content selector is a
  // WP container present in own source).
  const GENERIC_WP_TOC_FALLBACKS = new Set([
    "div.entry-content a", "div.post-content a",
    "ul.wp-block-post-template a", "#content a",
  ]);
  // JS string escapes in plugin source ("[wire\\:ignore]") vs CSS form in
  // config ("[wire\:ignore]") are the same selector (skydemonorder).
  const unescape = (s) => s.replace(/\\\\/g, "\\");
  const ownNorm = unescape(ownSrc), baseNorm = unescape(baseSrc);
  const classify = (sel) => {
    if (ownSrc.includes(sel) || ownNorm.includes(sel)) return "subclass";
    if (baseSrc.includes(sel) || baseNorm.includes(sel)) return "base";
    if (sel.endsWith(" a") && ownSrc.includes("hyperlinksToChapterList") &&
        ownSrc.includes(sel.slice(0, -2))) return "derived-subclass";
    if (sel.endsWith(" a") && baseBuildsTocFromContent &&
        baseSrc.includes(sel.slice(0, -2))) return "derived-base";
    if (sel === "#content a" && isWordpressFamily) return "server-fallback";
    if (GENERIC_WP_TOC_FALLBACKS.has(sel) &&
        (config.content ?? []).some((c) => ownSrc.includes(c)))
      return "server-fallback";
    // Attribute-substring refinement: config "main div[x-show*='releases'] a"
    // is the declarative form of plugin querySelectorAll("main div[x-show]")
    // + getTab(dom, "releases") filter (readhive, live-verified x-show
    // value "tab === 'releases'").
    const refine = sel.match(/^(.*\[[\w-]+)\*='([^']+)'\](.*)$/);
    if (refine && ownSrc.includes(`${refine[1]}]`) && ownSrc.includes(`"${refine[2]}"`))
      return "derived-subclass";
    // Container+anchor derived form (batch C): config ".read a" /
    // ".chapter-list a" / "#manga-chapters-holder a" is the declarative
    // form of plugin querySelector(container) + anchors inside it
    // (querySelectorAll("a") / getElements(menu, "a") / AJAX holder).
    if (sel.endsWith(" a")) {
      const container = sel.slice(0, -2);
      if (ownSrc.includes(container) &&
          /querySelectorAll\("a"\)|getElements\([^,]+, "a"[,)]|hyperlinksToChapterList/.test(ownSrc))
        return "derived-subclass";
      if (ownSrc.includes(container)) return "server-fallback";
    }
    return "none";
  };
  const toc = (config.toc ?? []).map((sel) => ({ sel, matchedIn: classify(sel) }));
  const content = (config.content ?? []).map((sel) => ({ sel, matchedIn: classify(sel) }));
  // Extra content selector after an agreeing primary is a server fallback
  // candidate (tried only if primary is weak; QQ div.bbWrapper nested in
  // article.message-body, live-present). Primary disagreement stays
  // divergent — this only relabels extras when toc + primary agree.
  if (toc.length && toc.every((x) => x.matchedIn !== "none") &&
      content.some((x) => x.matchedIn !== "none"))
    for (const x of content) if (x.matchedIn === "none") x.matchedIn = "server-fallback";
  const all = [...toc, ...content];
  const hits = all.filter((x) => x.matchedIn !== "none").length;
  const contentHits = content.filter((x) => x.matchedIn !== "none").length;
  return {
    inheritedClasses: inherited,
    toc, content,
    // Content-selector agreement is the divergence signal: toc "… a"
    // forms routinely differ in spelling while agreeing in substance
    // (indowebnovel toc agrees, content does not — Batch 2b).
    contentOverall: !content.length ? "none"
      : contentHits === content.length ? "full"
      : contentHits === 0 ? "none" : "partial",
    overall: !all.length ? "none" : hits === all.length ? "full"
      : hits === 0 ? "none" : "partial",
  };
}

/**
 * Duplicate classification (research 26 Dec, recomputed Batch 2a).
 * custom + any other system = custom-superset; config+plugin split by
 * base-aware overlap; otherwise single-system / generic.
 */
export function duplicateClass({ custom, config, plugin, localWorker, overlap }) {
  const others = [config, plugin, localWorker].filter(Boolean).length;
  if (custom) return others ? "custom-superset" : "single-custom";
  if (config && plugin) {
    return overlap?.overall === "full" ? "exact-duplicate"
      : overlap?.contentOverall === "none" ? "divergent" : "partial-overlap";
  }
  if (plugin) return "single-plugin";
  if (config) return "single-config";
  if (localWorker) return "single-local-worker";
  return "generic-only";
}

/**
 * localWorker siteKey() extraction (Batch 2a fix).
 * Old extraction took only full-hostname hostname.includes() patterns
 * (12 domains), missing novelfire.net + novgo.net, whose siteKey rules
 * are partial patterns ("novelfire.", "novgo."). Resolve partial
 * patterns against the frontendConfig domain list (the gate that
 * actually enables localWorker TOC fallback): a frontendConfig domain
 * matching a partial pattern is a localWorker domain. Result: 14.
 * Sibling hosts the partial patterns would also match at runtime
 * (novelfire.com, novgo.me, novelfull family, ln.hako.vn, ...) are
 * NOT promoted here — Batch 4 generation decides that explicitly;
 * the raw rules are recorded so nothing is hidden.
 */
export function extractLocalWorker(localWorkerTs, frontendConfigDomains) {
  const siteKeyBody = localWorkerTs.slice(localWorkerTs.indexOf("export function siteKey"));
  const body = siteKeyBody.slice(0, siteKeyBody.indexOf("\n}"));
  const rules = [];
  for (const m of body.matchAll(/if \((.+?)\) return "([^"]+)";/g)) {
    const patterns = [...m[1].matchAll(/hostname\.includes\("([^"]+)"\)/g)].map((x) => x[1]);
    rules.push({ patterns, key: m[2] });
  }
  const hostPatterns = [...new Set(rules.flatMap((r) => r.patterns))].sort();
  const isFull = (s) => /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(s);
  const keyByDomain = new Map();
  for (const rule of rules)
    for (const p of rule.patterns)
      if (isFull(p)) keyByDomain.set(p, rule.key);
  for (const domain of frontendConfigDomains) {
    if (keyByDomain.has(domain)) continue;
    const rule = rules.find((r) => r.patterns.some((p) => !isFull(p) && domain.includes(p)));
    if (rule) keyByDomain.set(domain, rule.key);
  }
  return {
    rules,
    keys: [...new Set(rules.map((r) => r.key))].sort(),
    hostPatterns,
    domains: [...keyByDomain.keys()].sort(),
    keyByDomain,
  };
}
