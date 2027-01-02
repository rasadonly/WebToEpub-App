/**
 * plugin-spec.mjs — Batch 1 Phase B (26 Dec 2026): declarative plugin
 * parser spec extraction + generated wrapper rendering.
 *
 * The "one ultimate parser" for exact-duplicate sites: the registry entry
 * holds ONE declarative spec (toc/content/title/cover/... selectors and
 * simple behavior flags); scripts/sync-registry.mjs renders the browser
 * plugin wrapper from it, replacing the hand-maintained duplicate file.
 * Server config already lives in the same registry entry (siteConfig).
 *
 * Extraction is deliberately conservative: a hand parser is eligible ONLY
 * if every method matches a known simple pattern below. Anything else
 * (fetching, pagination walks, transforms, throttling, error handling)
 * returns spec=null with reasons — the hand file stays, deferred.
 * Generated wrappers carry a GENERATED header; build-registry preserves
 * their spec from the existing registry instead of re-extracting.
 */

export const GENERATED_MARKER = "// GENERATED from server/src/sites/registry.json";

/** Split a parser class body into methods: [{name, params, body, isStatic}] */
function parseMethods(src) {
  const classM = src.match(/class (\w+) extends (\w+) \{/);
  if (!classM) return null;
  const methods = [];
  const re = /^    (static )?(async )?(\w+)\(([^)]*)\) \{/gm;
  let m;
  while ((m = re.exec(src)) !== null) {
    let depth = 1, i = re.lastIndex;
    while (i < src.length && depth > 0) {
      if (src[i] === "{") depth++;
      else if (src[i] === "}") depth--;
      i++;
    }
    methods.push({
      name: m[3], params: m[4], isStatic: !!m[1],
      body: src.slice(re.lastIndex, i - 1).trim(),
    });
    re.lastIndex = i;
  }
  return { className: classM[1], baseClass: classM[2], methods };
}

/** Normalize a method body for pattern matching: collapse whitespace,
 *  join string concatenations "a" + "b" -> "ab". */
function norm(body) {
  let s = body.replace(/(^|\n)\s*\/\/[^\n]*/g, " ").replace(/\s+/g, " ").trim();
  s = s.replace(/"([^"]*)"\s*\+\s*"([^"]*)"/g, (_, a, b) => `"${a}${b}"`);
  return s;
}
const q = (s) => JSON.stringify(s);

/**
 * Extract a declarative spec from a hand plugin parser.
 * Returns {spec, reasons}: spec null when any method is not a known
 * simple pattern (reasons name the offending methods).
 */
export function extractPluginSpec(src, domain) {
  const reasons = [];
  const parsed = parseMethods(src);
  if (!parsed) return { spec: null, reasons: ["no parser class found"] };
  if (!["Parser", "WordpressBaseParser"].includes(parsed.baseClass))
    reasons.push(`base class ${parsed.baseClass} not supported`);
  const regM = src.match(/parserFactory\.register\(\s*"([^"]+)"/);
  if (!regM || regM[1] !== domain) reasons.push(`register domain ${regM?.[1]} != ${domain}`);
  const spec = { className: parsed.className, domain };
  if (parsed.baseClass !== "Parser") spec.baseClass = parsed.baseClass;

  for (const method of parsed.methods) {
    const b = norm(method.body);
    const bad = () => reasons.push(`method ${method.name}: not a simple pattern`);
    switch (method.name) {
      case "constructor": {
        if (b === "super();") break;
        const m = b.match(/^super\(\); this\.minimumThrottle = (\d+);$/);
        if (m) spec.minimumThrottle = +m[1]; else bad();
        break;
      }
      case "getChapterUrls": {
        let m = b.match(/^return \[\.\.\.dom\.querySelectorAll\("([^"]+)"\)\](\s*\.reverse\(\))?\s*\.map\(\(?(\w+)\)? => util\.hyperLinkToChapter\(\3\)\)(\s*\.reverse\(\))?;$/);
        if (m) { spec.toc = { selector: m[1], reverse: !!(m[2] || m[4]) }; break; }
        // container + buildChapterList (reverse, trimmed titles)
        m = b.match(/^const toc = dom\.querySelector\("([^"]+)"\); if \(!toc\) \{ return \[\]; \} const items = \[\.\.\.toc\.querySelectorAll\( "([^"]+)" \)\]; return this\.buildChapterList\(items\);$/);
        if (m) { spec.toc = { containerSelector: m[1], selector: m[2], reverse: true, trimTitle: true }; break; }
        // menu container + hyperlinksToChapterList (optional reverse/Promise)
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\); return (?:Promise\.resolve\()?util\.hyperlinksToChapterList\(\1\)(\.reverse\(\))?\)?;$/);
        if (m) { spec.toc = { menuSelector: m[2], reverse: !!m[3] }; break; }
        // menu = next sibling of selector element
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\)\.nextElementSibling; return util\.hyperlinksToChapterList\(\1\);$/);
        if (m) { spec.toc = { menuNextSiblingSelector: m[2] }; break; }
        // anchors with title from child element text
        m = b.match(/^return \[\.\.\.dom\.querySelectorAll\("([^"]+)"\)\] \.map\(link => \(\{ sourceUrl: link\.href, title: link\.querySelector\("([^"]+)"\)\.innerText\.trim\(\), \}\)\);$/);
        if (m) { spec.toc = { selector: m[1], titleSelector: m[2] }; break; }
        // fetch toc page then menu list (nobadnovel)
        m = b.match(/^let (\w+) = \(await HttpClient\.wrapFetch\(dom\.baseURI\)\)\.responseXML; let (\w+) = \1\.querySelector\("([^"]+)"\); return util\.hyperlinksToChapterList\(\2\);$/);
        if (m) { spec.toc = { fetchMenuSelector: m[3] }; break; }
        // menu selector fallback + title adjustment + reverse (indowebnovel)
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\) \|\| dom\.querySelector\("([^"]+)"\); return util\.hyperlinksToChapterList\(\1\) \.map\(this\.adjustChapterTitle\) \.reverse\(\);$/);
        if (m) { spec.toc = { menuSelectors: [m[2], m[3]], adjustTitle: true, reverse: true }; break; }
        // table-column toc with super fallback (taffygirl13)
        m = b.match(/^let tables = \[\.\.\.dom\.querySelectorAll\("([^"]+)"\)\] \.map\(table => \[\.\.\.table\.querySelectorAll\("([^"]+)"\)\] \.map\(row => \[\.\.\.row\.querySelectorAll\("([^"]+)"\)\]\) \); if \(tables\.length == 0\) \{ return super\.getChapterUrls\(dom\); \} let chapters = \[\]; for \(let table of tables\) \{ let rhs = \[\]; for \(let row of table\) \{ chapters\.push\(row\[0\]\); if \(row\.length == 2\) \{ rhs\.push\(row\[1\]\); \} \} chapters = chapters\.concat\(rhs\); \} return chapters\.map\(a => util\.hyperLinkToChapter\(a\)\);$/);
        if (m) { spec.toc = { tableSelector: m[1], rowSelector: m[2], cellSelector: m[3] }; break; }
        // toc = links inside findContent()
        m = b.match(/^let (\w+) = this\.findContent\(dom\); return (?:Promise\.resolve\()?util\.hyperlinksToChapterList\(\1\)\)?;$/);
        if (m) { spec.toc = { contentMenu: true }; break; }
        bad(); break;
      }
      case "adjustChapterTitle": {
        const m = b.match(/^let title = chapter\.title\.replace\(\/(.+)\/g, ""\); let index = title\.indexOf\("([^"]+)"\); if \(0 < index\) \{ title = title\.substring\(index\); \} chapter\.title = title\.trim\(\); return chapter;$/);
        if (m && spec.toc?.adjustTitle) spec.toc.adjustTitle = { stripPattern: m[1], marker: m[2] };
        else bad();
        break;
      }
      case "buildChapterList":
        if (!spec.toc?.containerSelector) bad();
        break; // shape verified by getChapterUrls pattern; body checked below
      case "findContent": {
        let m = b.match(/^return (?:\( )?dom\.querySelector\("([^"]+)"\)(?: \))?(?: \|\| dom\.querySelector\("([^"]+)"\))?;$/);
        if (m) { spec.content = { selectors: [m[1], m[2]].filter(Boolean) }; break; }
        // super.findContent() with selector fallback (WordpressBase subclass)
        m = b.match(/^let (\w+) = super\.findContent\(dom\); if \(\1 == null\) \{ \1 = dom\.querySelector\("([^"]+)"\); \} return \1;$/);
        if (m) { spec.content = { superFallbackSelector: m[2] }; break; }
        // selector content with junk elements removed in place
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\); let (\w+) = \1\.querySelectorAll\("([^"]+)"\); ?for \(let element of \3\) \{ element\.remove\(\); \} return \1;$/);
        if (m) { spec.content = { selectors: [m[2]], removeInside: m[4] }; break; }
        // selector chain + className-equality fallback (indowebnovel div.123)
        m = b.match(/^return dom\.querySelector\("([^"]+)"\) \|\| dom\.querySelector\("([^"]+)"\) \|\| \[\.\.\.dom\.querySelectorAll\("([^"]+)"\)\] \.filter\(d => d\.className === "([^"]+)"\)\[0\];$/);
        if (m) { spec.content = { selectors: [m[1], m[2]], classNameFallback: { tag: m[3], className: m[4] } }; break; }
        // content with featured element moved to front
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\); let (\w+) = dom\.querySelector\("([^"]+)"\); if \(\3 !== null\) \{ \3\.remove\(\); \1\.insertBefore\(\3, \1\.children\[0\]\); \} return \1;$/);
        if (m) { spec.content = { selectors: [m[2]], featureSelector: m[4] }; break; }
        bad();
        break;
      }
      case "extractTitleImpl": case "findChapterTitle": {
        const field = method.name === "extractTitleImpl" ? "title" : "chapterTitle";
        let m = b.match(/^return dom\.querySelector\("([^"]+)"\)(\.textContent)?;$/);
        if (m) { spec[field] = { selector: m[1], textContent: !!m[2] }; break; }
        if (b === "return dom.title;") { spec[field] = { domTitle: true }; break; }
        m = b.match(/^const (\w+) = dom\.querySelectorAll\("([^"]+)"\); for \(const (\w+) of \1\) \{ if \(\3\.textContent\.trim\(\) !== "([^"]+)"\) \{ return \3; \} \} return null;$/);
        if (m) { spec[field] = { selector: m[2], firstNotText: m[4] }; break; }
        m = b.match(/^return \[\.\.\.dom\.querySelectorAll\("([^"]+)"\)\]\.pop\(\);$/);
        if (m) { spec[field] = { selector: m[1], pop: true }; break; }
        m = b.match(/^return "([^"]*)";$/);
        if (m) { spec[field] = { constant: m[1] }; break; }
        bad(); break;
      }
      case "extractAuthor": {
        let m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\); return (?:\(\1 === null\) \? super\.extractAuthor\(dom\) : \1\.textContent|\1\?\.textContent \?\? super\.extractAuthor\(dom\));$/);
        if (m) { spec.author = { selector: m[2] }; break; }
        m = b.match(/^return "([^"]*)";$/);
        if (m) { spec.author = { constant: m[1] }; break; }
        // label-gated author link (goldennovel "Author:" span)
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\); if \(\1 && \1\.textContent\.includes\("([^"]+)"\)\) \{ let (\w+) = \1\.parentElement\.querySelector\("([^"]+)"\); if \(\4\) \{ return \4\.textContent; \} \} return super\.extractAuthor\(dom\);$/);
        if (m) { spec.author = { labelSelector: m[2], labelIncludes: m[3], linkSelector: m[5] }; break; }
        // labeled value with prefix strip + unknown fallback
        m = b.match(/^const (\w+) = dom\.querySelector\("([^"]+)"\); if \(\1\) \{ return \1\.textContent\.replace\("([^"]*)", "([^"]*)"\); \} return "([^"]*)";$/);
        if (m) { spec.author = { selector: m[2], replace: [m[3], m[4]], fallback: m[5] }; break; }
        bad();
        break;
      }
      case "findCoverImageUrl": {
        let m = b.match(/^return util\.getFirstImgSrc\(dom, "([^"]+)"\);$/);
        if (m) { spec.cover = { selector: m[1] }; break; }
        if (b === "return null;") { spec.cover = null; break; }
        m = b.match(/^return util\.extractImgSrc\(dom\.querySelector\("([^"]+)"\)\) \?\? null;$/);
        if (m) { spec.cover = { imgSelector: m[1] }; break; }
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\); return util\.extractImgSrc\(\1\);$/);
        if (m) { spec.cover = { imgSelector: m[2], noNullFallback: true }; break; }
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\); return \1 === null \? null : \1\.src;$/);
        if (m) { spec.cover = { imgSelector: m[2], directSrc: true }; break; }
        bad(); break;
      }
      case "getInformationEpubItemChildNodes": {
        let m = b.match(/^return \[\.\.\.dom\.querySelectorAll\("([^"]+)"\)\](?:\s*\.slice\((\d+), (\d+)\))?;$/);
        if (m) { spec.infoNodes = { selector: m[1], slice: m[2] ? [+m[2], +m[3]] : null }; break; }
        m = b.match(/^return \[dom\.querySelector\("([^"]+)"\)\];$/);
        if (m) { spec.infoNodes = { selector: m[1], single: true }; break; }
        // fimfiction: likes-label mutation + description nodes
        m = b.match(/^let likes = dom\.querySelector\("([^"]+)"\); likes\.textContent = "([^"]*)" \+ likes\.textContent; return \[\.\.\.dom\.querySelectorAll\("([^"]+)"\)\]\s*\.concat\(likes\);$/);
        if (m) { spec.infoNodes = { selector: m[3], likesSelector: m[1], likesPrefix: m[2] }; break; }
        if (b === "return [ util.dctermsToTable(dom) ];") { spec.infoNodes = { dcterms: true }; break; }
        bad(); break;
      }
      case "removeUnwantedElementsFromContentElement": {
        let m = b.match(/^util\.removeChildElementsMatchingSelector\(element, "([^"]+)"\s*\); super\.removeUnwantedElementsFromContentElement\(element\);$/);
        if (m) { spec.removeUnwanted = { selector: m[1], superCall: true }; break; }
        m = b.match(/^util\.removeElements\( element\.querySelectorAll\( "([^"]+)" \) \);$/);
        if (m) { spec.removeUnwanted = { selector: m[1], viaRemoveElements: true }; break; }
        bad(); break;
      }
      case "removeNextAndPreviousChapterHyperlinks": {
        const m = b.match(/^util\.removeElements\(content\.querySelectorAll\("([^"]+)"\)\);$/);
        if (m) spec.removeNextPrevSelector = m[1];
        else if (b.replace(/\/\/[^\n]*/g, "").trim() === "" || /^(\/\/.*)?$/.test(b) || b.length < 200 && !b.includes("util.") && !b.includes("querySelector"))
          spec.keepNextPrevLinks = true;
        else bad();
        break;
      }
      case "findParentNodeOfChapterLinkToRemoveAt": {
        const m = b.match(/^return util\.moveIfParent\(link, "([^"]+)"\);$/);
        if (m) spec.parentMoveSelector = m[1];
        else bad();
        break;
      }
      case "preprocessRawDom": {
        let m = b.match(/^util\.removeChildElementsMatchingSelector\(webPageDom, "([^"]+)"\);$/);
        if (m) { spec.preprocessRemove = m[1]; break; }
        // exiledrebels: author-notes relocation gated on user preference
        m = b.match(/^if \(!this\.userPreferences\.removeAuthorNotes\.value\) \{ let notes = \[\.\.\.webPageDom\.querySelectorAll\("([^"]+)"\)\]; let content = this\.findContent\(webPageDom\); this\.tagAuthorNotes\(notes\); for \(let e of notes\) \{ content\.appendChild\(e\); \} \}$/);
        if (m) { spec.authorNotes = { selector: m[1] }; break; }
        // remove junk in content + move footnotes
        m = b.match(/^let (\w+) = this\.findContent\(webPageDom\); util\.removeChildElementsMatchingSelector\(\1, "([^"]+)"\); let (\w+) = \[\.\.\.\1\.querySelectorAll\("([^"]+)"\)\]; this\.moveFootnotes\(webPageDom, \1, \3\);$/);
        if (m) { spec.preprocessFootnotes = { removeSelector: m[2], footnoteSelector: m[4] }; break; }
        // style + class annotation loops over content (wanderinginn)
        m = b.match(/^const (\w+) = this\.findContent\(webPageDom\); if \(\1\) \{ for \(const (\w+) of \1\.querySelectorAll\("([^"]+)"\)\) \{ \2\.setAttribute\("style", "([^"]+)"\); \} for \(const (\w+) of \1\.querySelectorAll\("([^"]+)"\)\) \{ \5\.classList\.add\("([^"]+)"\); \} \}$/);
        if (m) { spec.preprocessAnnotate = { styleSelector: m[3], style: m[4], classSelector: m[6], className: m[7] }; break; }
        bad(); break;
      }
      case "populateUIImpl":
        if (b === 'document.getElementById("removeAuthorNotesRow").hidden = false;')
          spec.populateRemoveAuthorNotesRow = true;
        else bad();
        break;
      case "extractLanguage": {
        const m = b.match(/^return "([^"]*)";$/);
        if (m) spec.language = m[1]; else bad();
        break;
      }
      case "extractDescription": {
        let m = b.match(/^return dom\.querySelector\("([^"]+)"\)\.textContent\.trim\(\);$/);
        if (m) { spec.description = { selector: m[1] }; break; }
        m = b.match(/^let (\w+) = dom\.querySelector\("([^"]+)"\); let (\w+) = \1\.querySelectorAll\("([^"]+)"\); ?for \(let element of \3\) \{ element\.remove\(\); \} return \1\.textContent\.trim\(\);$/);
        if (m) { spec.description = { selector: m[2], removeInside: m[4] }; break; }
        bad(); break;
      }
      case "cleanInformationNode": {
        const m = b.match(/^util\.removeChildElementsMatchingSelector\(node, "([^"]+)"\);$/);
        if (m) spec.cleanInfoRemove = m[1]; else bad();
        break;
      }
      case "fetchChapter": {
        let m = b.match(/^return \(await HttpClient\.wrapFetch\(url, this\.makeOptions\(\)\)\)\.responseXML;$/);
        if (m) { spec.fetchChapter = { viaMakeOptions: true }; break; }
        m = b.match(/^let options = \{ makeTextDecoder: \(\) => new TextDecoder\("([^"]+)"\) \}; return \(await HttpClient\.wrapFetch\(url, options\)\)\.responseXML;$/);
        if (m) { spec.fetchChapter = { decoder: m[1] }; break; }
        bad(); break;
      }
      case "makeOptions": {
        const m = b.match(/^return \(\{ makeTextDecoder: \(\) => new TextDecoder\("([^"]+)"\) \}\);$/);
        if (m) spec.makeOptionsDecoder = m[1]; else bad();
        break;
      }
      default:
        bad();
    }
  }
  // buildChapterList body must be the exact reverse+trim shape
  const bcl = parsed.methods.find((x) => x.name === "buildChapterList");
  if (bcl && !/^return items\s*\.reverse\(\)\s*\.map\(a => \(\{ sourceUrl: a\.href, title: a\.textContent\.trim\(\) \}\)\);$/.test(norm(bcl.body.replace(/\/\/[^\n]*/g, ""))))
    reasons.push("method buildChapterList: not reverse+trim shape");
  if (!spec.toc && parsed.baseClass === "WordpressBaseParser") spec.toc = { inherited: true };
  if (!spec.content && parsed.baseClass === "WordpressBaseParser")
    spec.content = { inherited: true, selectors: ["div.entry-content", "div.post-content", "ul.wp-block-post-template", ".wp-block-cover__inner-container"] };
  if (!spec.toc) reasons.push("no toc spec");
  if (!spec.content) reasons.push("no content spec");
  return { spec: reasons.length ? null : spec, reasons };
}

/** Render the generated plugin wrapper file from a spec. Deterministic. */
export function renderWrapper(spec) {
  const L = [];
  L.push('"use strict";', "");
  L.push(`${GENERATED_MARKER} by scripts/sync-registry.mjs — do not edit by hand.`);
  L.push(`// One ultimate parser for ${[spec.domain, ...(spec.aliases || [])].sort().join(", ")}: declarative spec lives in the`);
  L.push(`// registry entry (conversion.pluginSpec); server selectors in siteConfig.`);
  L.push(`// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs`);
  L.push("");
  for (const domain of [spec.domain, ...(spec.aliases || [])].sort()) L.push(`parserFactory.register(${q(domain)}, () => new ${spec.className}());`);
  L.push("");
  L.push(`class ${spec.className} extends ${spec.baseClass ?? "Parser"} {`);
  L.push("    constructor() {", "        super();");
  if (spec.minimumThrottle) L.push(`        this.minimumThrottle = ${spec.minimumThrottle};`);
  L.push("    }", "");
  // toc
  if (spec.toc.inherited) {
    // getChapterUrls inherited from WordpressBaseParser — no override.
  } else if (spec.toc.fetchMenuSelector) {
    L.push("    async getChapterUrls(dom) {");
    L.push("        let tocHtml = (await HttpClient.wrapFetch(dom.baseURI)).responseXML;");
    L.push(`        let table = tocHtml.querySelector(${q(spec.toc.fetchMenuSelector)});`);
    L.push("        return util.hyperlinksToChapterList(table);", "    }", "");
  } else if (spec.toc.menuSelectors) {
    L.push("    async getChapterUrls(dom) {");
    L.push(`        let menu = dom.querySelector(${q(spec.toc.menuSelectors[0])}) || dom.querySelector(${q(spec.toc.menuSelectors[1])});`);
    L.push("        return util.hyperlinksToChapterList(menu)");
    L.push("            .map(this.adjustChapterTitle)", "            .reverse();", "    }", "");
    L.push("    adjustChapterTitle(chapter) {");
    L.push(`        let title = chapter.title.replace(/${spec.toc.adjustTitle.stripPattern}/g, "");`);
    L.push(`        let index = title.indexOf(${q(spec.toc.adjustTitle.marker)});`);
    L.push("        if (0 < index) {", "            title = title.substring(index);", "        }");
    L.push("        chapter.title = title.trim();", "        return chapter;", "    }", "");
  } else if (spec.toc.tableSelector) {
    L.push("    async getChapterUrls(dom) {");
    L.push(`        let tables = [...dom.querySelectorAll(${q(spec.toc.tableSelector)})]`);
    L.push(`            .map(table => [...table.querySelectorAll(${q(spec.toc.rowSelector)})]`);
    L.push(`                .map(row => [...row.querySelectorAll(${q(spec.toc.cellSelector)})])`, "            );");
    L.push("        if (tables.length == 0) {", "            return super.getChapterUrls(dom);", "        }");
    L.push("        let chapters = [];", "        for (let table of tables) {", "            let rhs = [];");
    L.push("            for (let row of table) {", "                chapters.push(row[0]);");
    L.push("                if (row.length == 2) {", "                    rhs.push(row[1]);", "                }", "            }");
    L.push("            chapters = chapters.concat(rhs);", "        }");
    L.push("        return chapters.map(a => util.hyperLinkToChapter(a));", "    }", "");
  } else if (spec.toc.menuNextSiblingSelector) {
    L.push("    async getChapterUrls(dom) {");
    L.push(`        let menu = dom.querySelector(${q(spec.toc.menuNextSiblingSelector)}).nextElementSibling;`);
    L.push("        return util.hyperlinksToChapterList(menu);");
    L.push("    }", "");
  } else if (spec.toc.titleSelector) {
    L.push("    async getChapterUrls(dom) {");
    L.push(`        return [...dom.querySelectorAll(${q(spec.toc.selector)})]`);
    L.push("            .map(link => ({");
    L.push("                sourceUrl: link.href,");
    L.push(`                title: link.querySelector(${q(spec.toc.titleSelector)}).innerText.trim(),`);
    L.push("            }));", "    }", "");
  } else if (spec.toc.menuSelector) {
    L.push("    async getChapterUrls(dom) {");
    L.push(`        let menu = dom.querySelector(${q(spec.toc.menuSelector)});`);
    L.push(`        return util.hyperlinksToChapterList(menu)${spec.toc.reverse ? ".reverse()" : ""};`);
    L.push("    }", "");
  } else if (spec.toc.contentMenu) {
    L.push("    async getChapterUrls(dom) {");
    L.push("        let menu = this.findContent(dom);");
    L.push("        return util.hyperlinksToChapterList(menu);");
    L.push("    }", "");
  } else if (spec.toc.containerSelector) {
    L.push("    async getChapterUrls(dom) {");
    L.push(`        const toc = dom.querySelector(${q(spec.toc.containerSelector)});`);
    L.push("        if (!toc) {", "            return [];", "        }");
    L.push(`        const items = [...toc.querySelectorAll(${q(spec.toc.selector)})];`);
    L.push("        return items" + (spec.toc.reverse ? ".reverse()" : ""));
    L.push("            .map(a => ({");
    L.push("                sourceUrl: a.href,");
    L.push(`                title: a.textContent${spec.toc.trimTitle ? ".trim()" : ""}`);
    L.push("            }));", "    }", "");
  } else {
    L.push("    async getChapterUrls(dom) {");
    L.push(`        return [...dom.querySelectorAll(${q(spec.toc.selector)})]${spec.toc.reverse ? ".reverse()" : ""}`);
    L.push("            .map(a => util.hyperLinkToChapter(a));", "    }", "");
  }
  // content
  if (spec.content.inherited) {
    // findContent inherited from WordpressBaseParser — no override.
  } else if (spec.content.superFallbackSelector) {
    L.push("    findContent(dom) {");
    L.push("        let content = super.findContent(dom);");
    L.push("        if (content == null) {");
    L.push(`            content = dom.querySelector(${q(spec.content.superFallbackSelector)});`);
    L.push("        }", "        return content;", "    }", "");
  } else if (spec.content.featureSelector) {
    L.push("    findContent(dom) {");
    L.push(`        let content = dom.querySelector(${q(spec.content.selectors[0])});`);
    L.push(`        let feature = dom.querySelector(${q(spec.content.featureSelector)});`);
    L.push("        if (feature !== null) {", "            feature.remove();");
    L.push("            content.insertBefore(feature, content.children[0]);", "        }");
    L.push("        return content;", "    }", "");
  } else if (spec.content.removeInside) {
    L.push("    findContent(dom) {");
    L.push(`        let temp = dom.querySelector(${q(spec.content.selectors[0])});`);
    L.push(`        let toRemove = temp.querySelectorAll(${q(spec.content.removeInside)});`);
    L.push("        for (let element of toRemove) {", "            element.remove();", "        }");
    L.push("        return temp;", "    }", "");
  } else {
    L.push("    findContent(dom) {");
    L.push("        return " + spec.content.selectors.map((s) => `dom.querySelector(${q(s)})`).join("\n            || ") +
      (spec.content.classNameFallback
        ? `\n            || [...dom.querySelectorAll(${q(spec.content.classNameFallback.tag)})].filter(d => d.className === ${q(spec.content.classNameFallback.className)})[0]`
        : "") + ";");
    L.push("    }", "");
  }
  const simple = (name, field) => {
    if (!spec[field]) return;
    L.push(`    ${name}(dom) {`);
    if (spec[field].domTitle) L.push("        return dom.title;");
    else if (spec[field].constant !== undefined) L.push(`        return ${q(spec[field].constant)};`);
    else if (spec[field].firstNotText) {
      L.push(`        const titles = dom.querySelectorAll(${q(spec[field].selector)});`);
      L.push("        for (const title of titles) {");
      L.push(`            if (title.textContent.trim() !== ${q(spec[field].firstNotText)}) {`);
      L.push("                return title;", "            }", "        }", "        return null;");
    }
    else if (spec[field].pop) L.push(`        return [...dom.querySelectorAll(${q(spec[field].selector)})].pop();`);
    else L.push(`        return dom.querySelector(${q(spec[field].selector)})${spec[field].textContent ? ".textContent" : ""};`);
    L.push("    }", "");
  };
  simple("extractTitleImpl", "title");
  if (spec.author) {
    L.push("    extractAuthor(dom) {");
    if (spec.author.constant !== undefined) {
      L.push(`        return ${q(spec.author.constant)};`);
    } else if (spec.author.labelSelector) {
      L.push(`        let authorSpan = dom.querySelector(${q(spec.author.labelSelector)});`);
      L.push(`        if (authorSpan && authorSpan.textContent.includes(${q(spec.author.labelIncludes)})) {`);
      L.push(`            let authorLink = authorSpan.parentElement.querySelector(${q(spec.author.linkSelector)});`);
      L.push("            if (authorLink) {", "                return authorLink.textContent;", "            }", "        }");
      L.push("        return super.extractAuthor(dom);");
    } else if (spec.author.replace) {
      L.push(`        const authorEl = dom.querySelector(${q(spec.author.selector)});`);
      L.push("        if (authorEl) {");
      L.push(`            return authorEl.textContent.replace(${q(spec.author.replace[0])}, ${q(spec.author.replace[1])});`);
      L.push("        }", `        return ${q(spec.author.fallback)};`);
    } else {
      L.push(`        let authorLabel = dom.querySelector(${q(spec.author.selector)});`);
      L.push("        return authorLabel?.textContent ?? super.extractAuthor(dom);");
    }
    L.push("    }", "");
  }
  simple("findChapterTitle", "chapterTitle");
  if ("cover" in spec) {
    L.push("    findCoverImageUrl(dom) {");
    if (!spec.cover) L.push("        return null;");
    else if (spec.cover.directSrc) {
      L.push(`        let img = dom.querySelector(${q(spec.cover.imgSelector)});`);
      L.push("        return img === null ? null : img.src;");
    } else if (spec.cover.imgSelector) {
      L.push(`        return util.extractImgSrc(dom.querySelector(${q(spec.cover.imgSelector)}))${spec.cover.noNullFallback ? "" : " ?? null"};`);
    } else L.push(`        return util.getFirstImgSrc(dom, ${q(spec.cover.selector)});`);
    L.push("    }", "");
  }
  if (spec.infoNodes) {
    const n = spec.infoNodes;
    L.push("    getInformationEpubItemChildNodes(dom) {");
    if (n.dcterms) {
      L.push("        return [util.dctermsToTable(dom)];");
    } else if (n.likesSelector) {
      L.push(`        let likes = dom.querySelector(${q(n.likesSelector)});`);
      L.push(`        likes.textContent = ${q(n.likesPrefix)} + likes.textContent;`);
      L.push(`        return [...dom.querySelectorAll(${q(n.selector)})].concat(likes);`);
    } else if (n.single) {
      L.push(`        return [dom.querySelector(${q(n.selector)})];`);
    } else {
      L.push(`        return [...dom.querySelectorAll(${q(n.selector)})]${n.slice ? `.slice(${n.slice[0]}, ${n.slice[1]})` : ""};`);
    }
    L.push("    }", "");
  }
  if (spec.removeUnwanted) {
    const r = spec.removeUnwanted;
    L.push("    removeUnwantedElementsFromContentElement(element) {");
    if (r.viaRemoveElements) {
      L.push(`        util.removeElements(element.querySelectorAll(${q(r.selector)}));`);
    } else {
      L.push(`        util.removeChildElementsMatchingSelector(element, ${q(r.selector)});`);
      if (r.superCall) L.push("        super.removeUnwantedElementsFromContentElement(element);");
    }
    L.push("    }", "");
  }
  if (spec.keepNextPrevLinks) {
    L.push("    removeNextAndPreviousChapterHyperlinks() {");
    L.push("        // Don't remove next or previous links (choose-your-own-story site)");
    L.push("    }", "");
  }
  if (spec.parentMoveSelector) {
    L.push("    findParentNodeOfChapterLinkToRemoveAt(link) {");
    L.push(`        return util.moveIfParent(link, ${q(spec.parentMoveSelector)});`);
    L.push("    }", "");
  }
  if (spec.preprocessRemove) {
    L.push("    preprocessRawDom(webPageDom) {");
    L.push(`        util.removeChildElementsMatchingSelector(webPageDom, ${q(spec.preprocessRemove)});`);
    L.push("    }", "");
  }
  if (spec.authorNotes) {
    L.push("    preprocessRawDom(webPageDom) {");
    L.push("        if (!this.userPreferences.removeAuthorNotes.value) {");
    L.push(`            let notes = [...webPageDom.querySelectorAll(${q(spec.authorNotes.selector)})];`);
    L.push("            let content = this.findContent(webPageDom);");
    L.push("            this.tagAuthorNotes(notes);");
    L.push("            for (let e of notes) {", "                content.appendChild(e);", "            }", "        }", "    }", "");
  }
  if (spec.populateRemoveAuthorNotesRow) {
    L.push("    populateUIImpl() {");
    L.push('        document.getElementById("removeAuthorNotesRow").hidden = false;');
    L.push("    }", "");
  }
  if (spec.removeNextPrevSelector) {
    L.push("    removeNextAndPreviousChapterHyperlinks(webPage, content) {");
    L.push(`        util.removeElements(content.querySelectorAll(${q(spec.removeNextPrevSelector)}));`);
    L.push("    }", "");
  }
  if (spec.language) {
    L.push("    extractLanguage() {", `        return ${q(spec.language)};`, "    }", "");
  }
  if (spec.description) {
    L.push("    extractDescription(dom) {");
    if (spec.description.removeInside) {
      L.push(`        let temp = dom.querySelector(${q(spec.description.selector)});`);
      L.push(`        let toRemove = temp.querySelectorAll(${q(spec.description.removeInside)});`);
      L.push("        for (let element of toRemove) {", "            element.remove();", "        }");
      L.push("        return temp.textContent.trim();");
    } else {
      L.push(`        return dom.querySelector(${q(spec.description.selector)}).textContent.trim();`);
    }
    L.push("    }", "");
  }
  if (spec.cleanInfoRemove) {
    L.push("    cleanInformationNode(node) {");
    L.push(`        util.removeChildElementsMatchingSelector(node, ${q(spec.cleanInfoRemove)});`);
    L.push("    }", "");
  }
  if (spec.preprocessFootnotes) {
    L.push("    preprocessRawDom(webPageDom) {");
    L.push("        let content = this.findContent(webPageDom);");
    L.push(`        util.removeChildElementsMatchingSelector(content, ${q(spec.preprocessFootnotes.removeSelector)});`);
    L.push(`        let footnotes = [...content.querySelectorAll(${q(spec.preprocessFootnotes.footnoteSelector)})];`);
    L.push("        this.moveFootnotes(webPageDom, content, footnotes);", "    }", "");
  }
  if (spec.preprocessAnnotate) {
    const a = spec.preprocessAnnotate;
    L.push("    preprocessRawDom(webPageDom) {");
    L.push("        const content = this.findContent(webPageDom);");
    L.push("        if (content) {");
    L.push(`            for (const element of content.querySelectorAll(${q(a.styleSelector)})) {`);
    L.push(`                element.setAttribute("style", ${q(a.style)});`, "            }");
    L.push(`            for (const span of content.querySelectorAll(${q(a.classSelector)})) {`);
    L.push(`                span.classList.add(${q(a.className)});`, "            }", "        }", "    }", "");
  }
  if (spec.fetchChapter) {
    L.push("    async fetchChapter(url) {");
    if (spec.fetchChapter.viaMakeOptions) {
      L.push("        return (await HttpClient.wrapFetch(url, this.makeOptions())).responseXML;");
    } else {
      L.push(`        let options = { makeTextDecoder: () => new TextDecoder(${q(spec.fetchChapter.decoder)}) };`);
      L.push("        return (await HttpClient.wrapFetch(url, options)).responseXML;");
    }
    L.push("    }", "");
  }
  if (spec.makeOptionsDecoder) {
    L.push("    makeOptions() {");
    L.push("        return ({");
    L.push(`            makeTextDecoder: () => new TextDecoder(${q(spec.makeOptionsDecoder)})`);
    L.push("        });", "    }", "");
  }
  if (L[L.length - 1] === "") L.pop();
  L.push("}");
  return L.join("\n") + "\n";
}
