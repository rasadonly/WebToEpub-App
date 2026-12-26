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
  let s = body.replace(/\s+/g, " ").trim();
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
  if (parsed.baseClass !== "Parser") reasons.push(`base class ${parsed.baseClass} != Parser`);
  const regM = src.match(/parserFactory\.register\("([^"]+)"/);
  if (!regM || regM[1] !== domain) reasons.push(`register domain ${regM?.[1]} != ${domain}`);
  const spec = { className: parsed.className, domain };

  for (const method of parsed.methods) {
    const b = norm(method.body);
    const bad = () => reasons.push(`method ${method.name}: not a simple pattern`);
    switch (method.name) {
      case "constructor":
        if (b !== "super();") bad();
        break;
      case "getChapterUrls": {
        let m = b.match(/^return \[\.\.\.dom\.querySelectorAll\("([^"]+)"\)\](\s*\.reverse\(\))?\s*\.map\(\(?(\w+)\)? => util\.hyperLinkToChapter\(\3\)\)(\s*\.reverse\(\))?;$/);
        if (m) { spec.toc = { selector: m[1], reverse: !!(m[2] || m[4]) }; break; }
        // container + buildChapterList (reverse, trimmed titles)
        m = b.match(/^const toc = dom\.querySelector\("([^"]+)"\); if \(!toc\) \{ return \[\]; \} const items = \[\.\.\.toc\.querySelectorAll\( "([^"]+)" \)\]; return this\.buildChapterList\(items\);$/);
        if (m) { spec.toc = { containerSelector: m[1], selector: m[2], reverse: true, trimTitle: true }; break; }
        bad(); break;
      }
      case "buildChapterList":
        if (!spec.toc?.containerSelector) bad();
        break; // shape verified by getChapterUrls pattern; body checked below
      case "findContent": {
        const m = b.match(/^return (?:\( )?dom\.querySelector\("([^"]+)"\)(?: \))?(?: \|\| dom\.querySelector\("([^"]+)"\))?;$/);
        if (m) spec.content = { selectors: [m[1], m[2]].filter(Boolean) };
        else bad();
        break;
      }
      case "extractTitleImpl": case "findChapterTitle": {
        const field = method.name === "extractTitleImpl" ? "title" : "chapterTitle";
        let m = b.match(/^return dom\.querySelector\("([^"]+)"\)(\.textContent)?;$/);
        if (m) { spec[field] = { selector: m[1], textContent: !!m[2] }; break; }
        bad(); break;
      }
      case "extractAuthor": {
        const m = b.match(/^let authorLabel = dom\.querySelector\("([^"]+)"\); return (?:\(authorLabel === null\) \? super\.extractAuthor\(dom\) : authorLabel\.textContent|authorLabel\?\.textContent \?\? super\.extractAuthor\(dom\));$/);
        if (m) spec.author = { selector: m[1] };
        else bad();
        break;
      }
      case "findCoverImageUrl": {
        let m = b.match(/^return util\.getFirstImgSrc\(dom, "([^"]+)"\);$/);
        if (m) { spec.cover = { selector: m[1] }; break; }
        if (b === "return null;") { spec.cover = null; break; }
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
        bad(); break;
      }
      case "removeUnwantedElementsFromContentElement": {
        let m = b.match(/^util\.removeChildElementsMatchingSelector\(element, "([^"]+)"\s*\); super\.removeUnwantedElementsFromContentElement\(element\);$/);
        if (m) { spec.removeUnwanted = { selector: m[1], superCall: true }; break; }
        m = b.match(/^util\.removeElements\( element\.querySelectorAll\( "([^"]+)" \) \);$/);
        if (m) { spec.removeUnwanted = { selector: m[1], viaRemoveElements: true }; break; }
        bad(); break;
      }
      case "removeNextAndPreviousChapterHyperlinks":
        if (b.replace(/\/\/[^\n]*/g, "").trim() === "" || /^(\/\/.*)?$/.test(b) || b.length < 200 && !b.includes("util.") && !b.includes("querySelector"))
          spec.keepNextPrevLinks = true;
        else bad();
        break;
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
        bad(); break;
      }
      case "populateUIImpl":
        if (b === 'document.getElementById("removeAuthorNotesRow").hidden = false;')
          spec.populateRemoveAuthorNotesRow = true;
        else bad();
        break;
      default:
        bad();
    }
  }
  // buildChapterList body must be the exact reverse+trim shape
  const bcl = parsed.methods.find((x) => x.name === "buildChapterList");
  if (bcl && !/^return items\s*\.reverse\(\)\s*\.map\(a => \(\{ sourceUrl: a\.href, title: a\.textContent\.trim\(\) \}\)\);$/.test(norm(bcl.body.replace(/\/\/[^\n]*/g, ""))))
    reasons.push("method buildChapterList: not reverse+trim shape");
  if (!spec.toc) reasons.push("no toc spec");
  if (!spec.content) reasons.push("no content spec");
  return { spec: reasons.length ? null : spec, reasons };
}

/** Render the generated plugin wrapper file from a spec. Deterministic. */
export function renderWrapper(spec) {
  const L = [];
  L.push('"use strict";', "");
  L.push(`${GENERATED_MARKER} by scripts/sync-registry.mjs — do not edit by hand.`);
  L.push(`// One ultimate parser for ${spec.domain}: declarative spec lives in the`);
  L.push(`// registry entry (conversion.pluginSpec); server selectors in siteConfig.`);
  L.push(`// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs`);
  L.push("");
  L.push(`parserFactory.register(${q(spec.domain)}, () => new ${spec.className}());`);
  L.push("");
  L.push(`class ${spec.className} extends Parser {`);
  L.push("    constructor() {", "        super();", "    }", "");
  // toc
  if (spec.toc.containerSelector) {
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
  L.push("    findContent(dom) {");
  L.push("        return " + spec.content.selectors.map((s) => `dom.querySelector(${q(s)})`).join("\n            || ") + ";");
  L.push("    }", "");
  const simple = (name, field) => {
    if (!spec[field]) return;
    L.push(`    ${name}(dom) {`);
    L.push(`        return dom.querySelector(${q(spec[field].selector)})${spec[field].textContent ? ".textContent" : ""};`);
    L.push("    }", "");
  };
  simple("extractTitleImpl", "title");
  if (spec.author) {
    L.push("    extractAuthor(dom) {");
    L.push(`        let authorLabel = dom.querySelector(${q(spec.author.selector)});`);
    L.push("        return authorLabel?.textContent ?? super.extractAuthor(dom);");
    L.push("    }", "");
  }
  simple("findChapterTitle", "chapterTitle");
  if ("cover" in spec) {
    L.push("    findCoverImageUrl(dom) {");
    L.push(spec.cover ? `        return util.getFirstImgSrc(dom, ${q(spec.cover.selector)});` : "        return null;");
    L.push("    }", "");
  }
  if (spec.infoNodes) {
    const n = spec.infoNodes;
    L.push("    getInformationEpubItemChildNodes(dom) {");
    if (n.likesSelector) {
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
  if (L[L.length - 1] === "") L.pop();
  L.push("}");
  return L.join("\n") + "\n";
}
