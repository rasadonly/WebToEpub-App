#!/usr/bin/env node
/**
 * prove-generated-wrappers.mjs — Batch 1 Phase B proof (26 Dec 2026).
 *
 * BEFORE sync-registry replaces a hand plugin parser with the generated
 * wrapper, prove behavior equivalence: instantiate hand class and
 * generated class (rendered in memory from registry pluginSpec) against
 * the same synthesized DOM fixture and compare every spec'd method:
 * getChapterUrls, findContent, extractTitleImpl, findChapterTitle,
 * extractAuthor, findCoverImageUrl, getInformationEpubItemChildNodes,
 * removeUnwantedElementsFromContentElement, preprocessRawDom,
 * findParentNodeOfChapterLinkToRemoveAt, keepNextPrevLinks.
 *
 * Fixtures are synthesized from the spec selectors themselves (nested
 * elements per selector, 3 chapter anchors, cover img, removable junk),
 * so both parsers see identical structure. Also checks family-parser
 * domains (file stays): config selectors verbatim in plugin file.
 *
 * Run: node scripts/prove-generated-wrappers.mjs
 * Exit 1 on any mismatch. Tooling only.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { parseHTML } from "../server/node_modules/linkedom/esm/index.js";
import { renderWrapper, GENERATED_MARKER } from "./lib/plugin-spec.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const registry = JSON.parse(read("server/src/sites/registry.json"));

/** Synthesize nested HTML for one complex selector (descendant/child). */
function synthSelector(selector, inner, attrs = "") {
  // first alternative only; strip pseudo-classes we cannot synthesize
  const complex = selector.split(",")[0].trim();
  const parts = complex.split(/\s*>\s*|\s+/).filter(Boolean);
  let html = inner;
  for (let i = parts.length - 1; i >= 0; i--) {
    let part = parts[i].replace(/:(?!not\()[a-z-]+(\([^)]*\))?/g, "");
    let tag = "div", id = "", classes = [], extra = "";
    const attrM = part.match(/\[([\w-]+)(?:=['"]?([^'"\]]+)['"]?)?\]/);
    if (attrM) { extra = ` ${attrM[1]}="${attrM[2] ?? "x"}"`; part = part.replace(attrM[0], ""); }
    const idM = part.match(/#([\w-]+)/);
    if (idM) { id = ` id="${idM[1]}"`; part = part.replace(idM[0], ""); }
    classes = [...part.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    part = part.replace(/\.[\w-]+/g, "");
    if (/^[a-z][a-z0-9-]*$/i.test(part)) tag = part;
    const cls = classes.length ? ` class="${classes.join(" ")}"` : "";
    const a = i === parts.length - 1 ? attrs : "";
    html = `<${tag}${id}${cls}${extra}${a}>${html}</${tag}>`;
  }
  return html;
}

function fixtureHtml(spec) {
  const chunks = [];
  const anchors = [1, 2, 3].map((n) =>
    `<a href="https://example.com/chapter-${n}"> Chapter ${n} </a>`).join("");
  if (spec.toc.inherited || spec.toc.contentMenu) {
    // toc links live inside content element (inherited WP / contentMenu)
    const sel = spec.content.superFallbackSelector ?? spec.content.selectors[0];
    chunks.push(synthSelector(sel, anchors + `<p>Real chapter prose here.</p>`));
  } else if (spec.toc.fetchMenuSelector) {
    chunks.push(synthSelector(spec.toc.fetchMenuSelector, anchors));
  } else if (spec.toc.menuSelectors) {
    const as = [1, 2, 3].map((n) =>
      `<a href="https://example.com/chapter-${n}">Series Bahasa Indonesia Chapter ${n}</a>`).join("");
    chunks.push(synthSelector(spec.toc.menuSelectors[0], as));
  } else if (spec.toc.tableSelector) {
    const rows = [1, 2].map((r) =>
      `<${spec.toc.rowSelector}><td><a href="https://example.com/chapter-${r}a">Chapter ${r}A</a></td>` +
      `<td><a href="https://example.com/chapter-${r}b">Chapter ${r}B</a></td></${spec.toc.rowSelector}>`).join("");
    chunks.push(synthSelector(spec.toc.tableSelector, rows));
  } else if (spec.toc.menuNextSiblingSelector) {
    chunks.push(synthSelector(spec.toc.menuNextSiblingSelector, "Menu") + `<div>${anchors}</div>`);
  } else if (spec.toc.titleSelector) {
    const parent = spec.toc.selector.replace(/\s*a$/, "");
    const as = [1, 2, 3].map((n) =>
      `<a href="https://example.com/chapter-${n}"><${spec.toc.titleSelector}> Chapter ${n} </${spec.toc.titleSelector}></a>`).join("");
    chunks.push(parent ? synthSelector(parent, as) : as);
  } else if (spec.toc.menuSelector) {
    chunks.push(synthSelector(spec.toc.menuSelector, anchors));
  } else if (spec.toc.containerSelector) {
    chunks.push(synthSelector(spec.toc.containerSelector,
      synthSelector(spec.toc.selector, "Chapter X", ` href="https://example.com/chapter-1"`) +
      synthSelector(spec.toc.selector, "Chapter Y", ` href="https://example.com/chapter-2"`)));
  } else if (/(^|\s|>)a(\.|$|\s)/.test(spec.toc.selector) || spec.toc.selector.endsWith(" a")) {
    // toc selector targets anchors: synthesize parent chain, inject anchors
    const parent = spec.toc.selector.replace(/\s*a(\.[\w-]+)?$/, "");
    const cls = spec.toc.selector.match(/\sa\.([\w-]+)$/)?.[1];
    const as = [1, 2, 3].map((n) =>
      `<a${cls ? ` class="${cls}"` : ""} href="https://example.com/chapter-${n}"> Chapter ${n} </a>`).join("");
    chunks.push(parent ? synthSelector(parent, as) : as);
  } else {
    chunks.push(synthSelector(spec.toc.selector, anchors));
  }
  const contentSels = spec.content.superFallbackSelector
    ? [spec.content.superFallbackSelector] : spec.content.selectors;
  if (!(spec.toc.inherited || spec.toc.contentMenu))
  for (const sel of contentSels)
    chunks.push(synthSelector(sel, `<p>Real chapter prose here.</p>` +
      (spec.content.removeInside ? synthSelector(spec.content.removeInside, "JUNKINSIDE") : "") +
      (spec.preprocessAnnotate ? synthSelector(spec.preprocessAnnotate.styleSelector, "Styled") +
        `<span style="color: red">Colored</span>` : "") +
      (spec.preprocessFootnotes ? synthSelector(spec.preprocessFootnotes.removeSelector, "JUNKFOOT") +
        synthSelector(spec.preprocessFootnotes.footnoteSelector, "Footnote") : "") +
      (spec.removeUnwanted ? synthSelector(spec.removeUnwanted.selector, "JUNK") : "") +
      (spec.authorNotes ? synthSelector(spec.authorNotes.selector, "Author note") : "")));
  if (spec.title?.selector) chunks.push(synthSelector(spec.title.selector, "The Book Title"));
  if (spec.chapterTitle?.firstNotText) {
    chunks.push(synthSelector(spec.chapterTitle.selector, spec.chapterTitle.firstNotText));
    chunks.push(synthSelector(spec.chapterTitle.selector, "Chapter One Title"));
  } else if (spec.chapterTitle?.selector) chunks.push(synthSelector(spec.chapterTitle.selector, "Chapter One Title"));
  if (spec.author?.labelSelector) chunks.push(synthSelector(spec.author.labelSelector, `${spec.author.labelIncludes} <a href="https://example.com/a">Jane Author</a>`));
  else if (spec.author?.selector) chunks.push(synthSelector(spec.author.selector, spec.author.replace ? `${spec.author.replace[0]}Jane Author` : "Jane Author"));
  if (spec.cover?.imgSelector) chunks.push(synthSelector(spec.cover.imgSelector, "", ` src="https://example.com/cover.jpg"`));
  else if (spec.cover) chunks.push(synthSelector(spec.cover.selector, `<img src="https://example.com/cover.jpg">`));
  if (spec.description) chunks.push(synthSelector(spec.description.selector, "A fine description." +
    (spec.description.removeInside ? synthSelector(spec.description.removeInside, "JUNKDESC") : "")));
  if (spec.infoNodes?.selector) {
    chunks.push(synthSelector(spec.infoNodes.selector, "Info node one"));
    chunks.push(synthSelector(spec.infoNodes.selector, "Info node two"));
    if (spec.infoNodes.likesSelector)
      chunks.push(synthSelector(spec.infoNodes.likesSelector, "42"));
  }
  if (spec.preprocessRemove) chunks.push(synthSelector(spec.preprocessRemove, "Comments junk"));
  if (spec.content.featureSelector) chunks.push(synthSelector(spec.content.featureSelector, "FEATURE"));
  return `<!DOCTYPE html><html><head><title>Fixture</title></head><body>${chunks.join("\n")}</body></html>`;
}

function loadParser(src, className) {
  const registrations = [];
  class sandboxParserBase {
    constructor() { this.userPreferences = { removeAuthorNotes: { value: false } }; }
    removeUnwantedElementsFromContentElement(el) { el.dataset.superRemoved = "1"; }
    extractAuthor() { return "super-author"; }
    tagAuthorNotes(notes) { for (const n of notes) n.dataset.tagged = "1"; }
    moveFootnotes(dom, content, notes) { content.dataset.footnotesMoved = String(notes.length); }
  }
  const sandboxUtil = {
      hyperLinkToChapter: (a) => ({ sourceUrl: a.href, title: a.textContent }),
      hyperlinksToChapterList: (menu) => [...menu.querySelectorAll("a")].map((a) => ({ sourceUrl: a.href, title: a.textContent })),
      getFirstImgSrc: (dom, sel) => dom.querySelector(sel)?.querySelector("img")?.getAttribute("src") ?? null,
      extractImgSrc: (img) => img?.getAttribute("src") ?? null,
      dctermsToTable: (dom) => { const t = dom.createElement("table"); t.textContent = "dcterms"; return t; },
      removeChildElementsMatchingSelector: (el, sel) => { for (const n of el.querySelectorAll(sel)) n.remove(); },
      removeElements: (els) => { for (const n of els) n.remove(); },
      moveIfParent: (link, sel) => link.closest(sel) ?? link,
  };
  const sandbox = {
    console,
    parserFactory: { register: (d, ctor) => registrations.push([d, ctor]),
      registerRule: () => {}, registerManualSelect: () => {}, registerDeadSite: () => {} },
    Parser: sandboxParserBase,
    WordpressBaseParser: class WordpressBaseParser extends sandboxParserBase {
      static findContentElement(dom) {
        return dom.querySelector("div.entry-content") || dom.querySelector("div.post-content") ||
          dom.querySelector("ul.wp-block-post-template") || dom.querySelector(".wp-block-cover__inner-container");
      }
      async getChapterUrls(dom) {
        let content = this.findContent(dom).cloneNode(true);
        this.removeUnwantedElementsFromContentElement(content);
        return sandboxUtil.hyperlinksToChapterList(content);
      }
      findContent(dom) { return WordpressBaseParser.findContentElement(dom); }
      findChapterTitle(dom) {
        return dom.querySelector(".entry-title") || dom.querySelector(".page-title") ||
          dom.querySelector("header.post-title h1") || dom.querySelector(".post-title") ||
          dom.querySelector("#chapter-heading") || dom.querySelector(".wp-block-post-title");
      }
    },
    util: sandboxUtil,
    HttpClient: { wrapFetch: async (url, options) => ({
      responseXML: sandbox.__tocDoc ?? `fetched:${url}:${options?.makeTextDecoder ? options.makeTextDecoder().encoding : "none"}`,
    }) },
    TextDecoder,
    document: { getElementById: () => ({ hidden: true }) },
  };
  vm.createContext(sandbox);
  vm.runInContext(src + `\n;globalThis.__cls = ${className};`, sandbox);
  return { cls: sandbox.__cls, registrations, sandbox };
}

const text = (v) => v == null ? null
  : typeof v === "string" ? v
  : v.textContent !== undefined ? v.textContent.trim().replace(/\s+/g, " ")
  : JSON.stringify(v);

let failures = 0;
const eligible = Object.entries(registry.sites).filter(([, e]) => e.conversion?.pluginSpec);
console.log(`Proving ${eligible.length} generated wrappers vs hand parsers…`);
for (const [domain, entry] of eligible) {
  const spec = entry.conversion.pluginSpec;
  const file = entry.conversion.pluginParserFiles[0];
  const handSrc = read(`public/webtoepub/plugin/js/parsers/${file}`);
  const alreadyGenerated = handSrc.includes(GENERATED_MARKER);
  const genSrc = renderWrapper(spec);
  const html = fixtureHtml(spec);
  const results = {};
  for (const [label, src] of [["hand", handSrc], ["generated", genSrc]]) {
    const { cls, registrations, sandbox } = loadParser(src, spec.className);
    sandbox.__tocDoc = parseHTML(html).document;
    const parser = new cls();
    const dom = parseHTML(html).document;
    const out = {};
    if (spec.minimumThrottle) out.minimumThrottle = parser.minimumThrottle;
    out.registered = registrations.map(([d]) => d);
    out.toc = (await parser.getChapterUrls(dom)).map((c) => [c.sourceUrl, c.title?.trim()]);
    const dom2 = parseHTML(html).document;
    out.content = text(parser.findContent(dom2));
    if (spec.title) out.title = text(parser.extractTitleImpl(parseHTML(html).document));
    if (spec.chapterTitle) out.chapterTitle = text(parser.findChapterTitle(parseHTML(html).document));
    if (spec.author) out.author = text(parser.extractAuthor(parseHTML(html).document));
    if ("cover" in spec) out.cover = parser.findCoverImageUrl(parseHTML(html).document);
    if (spec.infoNodes) {
      const d = parseHTML(html).document;
      out.info = parser.getInformationEpubItemChildNodes(d).map((n) => text(n));
    }
    if (spec.removeUnwanted) {
      const d = parseHTML(html).document;
      const content = parser.findContent(d);
      parser.removeUnwantedElementsFromContentElement(content);
      out.afterRemove = text(content) + "|super=" + (content.dataset.superRemoved ?? "0");
    }
    if (spec.preprocessRemove || spec.authorNotes || spec.preprocessFootnotes || spec.preprocessAnnotate) {
      const d = parseHTML(html).document;
      parser.preprocessRawDom(d);
      out.afterPreprocess = text(d.body) + "|fn=" + (parser.findContent(d)?.dataset.footnotesMoved ?? "-") +
        "|html=" + d.body.innerHTML.replace(/\s+/g, " ");
    }
    if (spec.parentMoveSelector) {
      const d = parseHTML(`<!DOCTYPE html><body><p><a href="https://example.com/c1">C1</a></p></body>`).document;
      out.parentMove = parser.findParentNodeOfChapterLinkToRemoveAt(d.querySelector("a")).tagName;
    }
    if (spec.language) out.language = parser.extractLanguage();
    if (spec.fetchChapter) out.fetchChapter = await parser.fetchChapter("https://example.com/chapter-1");
    if (spec.description) out.description = parser.extractDescription(parseHTML(html).document);
    if (spec.cleanInfoRemove) {
      const d = parseHTML(html).document;
      const node = d.createElement("div");
      node.innerHTML = synthSelector(spec.cleanInfoRemove, "JUNKINFO") + "<p>Keep</p>";
      parser.cleanInformationNode(node);
      out.cleanInfo = text(node);
    }
    if (spec.removeNextPrevSelector) {
      const d = parseHTML(html).document;
      const content = d.createElement("div");
      content.innerHTML = synthSelector(spec.removeNextPrevSelector, "PREVNEXT") + "<p>Keep</p>";
      parser.removeNextAndPreviousChapterHyperlinks(d, content);
      out.removeNextPrev = text(content);
    }
    if (spec.keepNextPrevLinks) out.keepNextPrev = typeof parser.removeNextAndPreviousChapterHyperlinks === "function"
      && parser.removeNextAndPreviousChapterHyperlinks.length === 0;
    results[label] = out;
  }
  const same = JSON.stringify(results.hand) === JSON.stringify(results.generated);
  console.log(`${same ? "PASS" : "FAIL"} ${domain} (${file}${alreadyGenerated ? ", already generated — self-check" : ""}) toc=${JSON.stringify(results.hand.toc)}`);
  if (!same) {
    failures++;
    console.log("  hand:     ", JSON.stringify(results.hand));
    console.log("  generated:", JSON.stringify(results.generated));
  }
}

// Family-parser domains (file stays hand-written): config selectors must
// be verbatim in the plugin file — the registry entry is the single record.
for (const domain of ["novelib.com", "fanmtl.com", "hoxionia.com"]) {
  const entry = registry.sites[domain];
  const file = entry.conversion.pluginParserFiles[0];
  const src = read(`public/webtoepub/plugin/js/parsers/${file}`);
  const sels = [...(entry.conversion.siteConfig.toc ?? []), ...(entry.conversion.siteConfig.content ?? [])];
  const ok = sels.every((s) => src.includes(s));
  console.log(`${ok ? "PASS" : "FAIL"} family ${domain} (${file} stays) selectors verbatim: ${sels.join(" | ")}`);
  if (!ok) failures++;
}

if (failures) { console.error(`PROOF FAILED: ${failures}`); process.exit(1); }
console.log("Proof OK: generated wrappers behavior-identical to hand parsers on fixtures.");
