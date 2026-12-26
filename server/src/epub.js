// Server-side EPUB packer — mirrors src/utils/epubGenerator.ts output byte-for-byte
// in structure (same CSS, same OPF/NCX), but returns a Buffer instead of downloading.
import JSZip from "jszip";
import { parseHTML } from "linkedom";
import fs from "node:fs";
import { pipeline } from "node:stream/promises";

const XML_ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
function escapeXml(text = "") {
  return String(text).replace(XML_ILLEGAL, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function uuid() {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export function sanitizeFilename(name = "book") {
  const clean = name.replace(/[<>:"/\\|?*]/g, "_").replace(/\s+/g, "_").toLowerCase() || "book";
  return clean.slice(0, 180) || "book";
}

const FONT_STACKS = {
  Georgia: '"Georgia", "Times New Roman", serif',
  Merriweather: '"Merriweather", "Georgia", serif',
  "Crimson Text": '"Crimson Text", "Times New Roman", serif',
  "Libre Baskerville": '"Libre Baskerville", "Georgia", serif',
  "Source Serif Pro": '"Source Serif Pro", "Georgia", serif',
};

function css(fontFamily = "Georgia") {
  const stack = FONT_STACKS[fontFamily] || FONT_STACKS.Georgia;
  return `@charset "UTF-8";
body { font-family: ${stack}; line-height: 1.6; margin: 0; padding: 1em; }
h1 { font-size: 1.5em; font-weight: bold; margin: 1em 0; text-align: center; }
h2 { font-size: 1.2em; margin: 1em 0 0.5em 0; }
p { margin: 0 0 1em 0; text-indent: 0; }
blockquote { margin: 1em 2em; font-style: italic; }
hr { border: none; border-top: 1px solid #ccc; margin: 1.5em 0; }`;
}

const ENTITIES = {
  nbsp: "&#160;", iexcl: "&#161;", cent: "&#162;", pound: "&#163;", curren: "&#164;", yen: "&#165;",
  brvbar: "&#166;", sect: "&#167;", uml: "&#168;", copy: "&#169;", ordf: "&#170;", laquo: "&#171;",
  not: "&#172;", shy: "&#173;", reg: "&#174;", macr: "&#175;", deg: "&#176;", plusmn: "&#177;",
  sup2: "&#178;", sup3: "&#179;", acute: "&#180;", micro: "&#181;", para: "&#182;", middot: "&#183;",
  cedil: "&#184;", sup1: "&#185;", ordm: "&#186;", raquo: "&#187;", frac14: "&#188;", frac12: "&#189;",
  frac34: "&#190;", iquest: "&#191;", ndash: "&#8211;", mdash: "&#8212;", lsquo: "&#8216;", rsquo: "&#8217;",
  sbquo: "&#8218;", ldquo: "&#8220;", rdquo: "&#8221;", bdquo: "&#8222;", dagger: "&#8224;", Dagger: "&#8225;",
  bull: "&#8226;", hellip: "&#8230;", permil: "&#8240;", lsaquo: "&#8249;", rsaquo: "&#8250;", euro: "&#8364;",
  trade: "&#8482;"
};

function fixEntities(html) {
  return html.replace(/&([a-zA-Z0-9]+);/g, (match, entity) => {
    const lower = entity.toLowerCase();
    if (lower === "amp" || lower === "lt" || lower === "gt" || lower === "quot" || lower === "apos") {
      return match;
    }
    return ENTITIES[entity] || ENTITIES[lower] || `&amp;${entity};`;
  });
}

function toXhtml(html = "") {
  html = String(html).replace(XML_ILLEGAL, "");
  try {
    const { document } = parseHTML(`<div id="__wrap__">${html}</div>`);
    const wrap = document.getElementById("__wrap__");
    if (!wrap) return escapeXml(html);

    wrap.querySelectorAll(
      "script, style, iframe, ins, form, input, button, noscript, svg, canvas, video, audio, .left-rail, .right-rail, #sticky-nav, .sidebar, .share-tools, .part-footer-actions, .component-wrapper, .author-info, .avatar, .reading-widget, .promoted-stories-container, figure.media-share, .share-buttons, [class*='share'], [class*='social'], .btn-fan, .follow-button, .report-story, .carousel-indicators, .social-icons-container, .image-options-container, a[href*='pinterest'], a[href*='facebook.com/sharer'], a[href*='twitter.com/intent'], a[href*='tumblr.com']"
    ).forEach((el) => el.remove());

    wrap.querySelectorAll("*").forEach((el) => {
      [...el.attributes].forEach((attr) => {
        const name = attr.name.toLowerCase();
        const isXmlNs = name === "xmlns" || name.startsWith("xmlns:") || name === "xml:lang" || name === "xml:space";
        const hasColon = name.includes(":");

        if (
          (hasColon && !isXmlNs) ||
          name.startsWith("on") ||
          name.startsWith("x-") ||
          name.startsWith("v-") ||
          name.startsWith("@") ||
          name.startsWith(":") ||
          name.startsWith("?") ||
          name.startsWith("data-") ||
          name.startsWith("aria-") ||
          name.startsWith("ng-") ||
          name === "contenteditable" ||
          name === "itemscope" ||
          name === "itemprop" ||
          name === "itemtype" ||
          name === "itemid" ||
          name === "itemref" ||
          name === "role"
        ) {
          el.removeAttribute(attr.name);
        } else if (attr.value && attr.value.includes('"')) {
          el.setAttribute(attr.name, attr.value.replace(/"/g, "&quot;"));
        }
      });
    });


    const clean = wrap.innerHTML
      .replace(/<(img|br|hr|input|meta|link|embed|source|param|track|wbr)(\s+[^>]*?)?(?<!\/)>/gi, '<$1$2 />')
      .replace(/&(?!(?:[a-zA-Z][a-zA-Z0-9]*|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;");
    return fixEntities(clean);
  } catch {
    return escapeXml(html);
  }
}

function chapterXhtml(chapter) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="en">
<head>
  <title>${escapeXml(chapter.title)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body>
  <h1>${escapeXml(chapter.title)}</h1>
  ${toXhtml(chapter.content)}
</body>
</html>`;
}

/** Body of the page that stands in for a chapter that could not be downloaded. */
export function missingChapterContent(url) {
  const notice = "<p><em>This chapter could not be downloaded.</em></p>";
  if (!/^https?:\/\//i.test(String(url || ""))) return notice;
  const link = escapeXml(url);
  return `${notice}\n<p>Read it on the original site: <a href="${link}">${link}</a></p>`;
}

export async function buildEpub(chapters, metadata, options = {}, outputFile) {
  const zip = new JSZip();
  const id = uuid();

  zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
  zip.folder("META-INF").file(
    "container.xml",
    `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`
  );

  const oebps = zip.folder("OEBPS");
  const ids = chapters.map((c, i) => `${c.missing ? "missing" : "chapter"}_${String(i + 1).padStart(3, "0")}`);

  oebps.file(
    "content.opf",
    `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="BookID">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="BookID">urn:uuid:${id}</dc:identifier>
    <dc:title>${escapeXml(metadata.title)}</dc:title>
    <dc:creator>${escapeXml(metadata.author || "Unknown")}</dc:creator>
    <dc:language>${escapeXml(metadata.language || "en")}</dc:language>
    <dc:date>${new Date().toISOString().split("T")[0]}</dc:date>
    ${metadata.description ? `<dc:description>${escapeXml(metadata.description)}</dc:description>` : ""}
    <meta property="dcterms:modified">${new Date().toISOString()}</meta>
    <meta name="generator" content="Link to EPUB"/>
  </metadata>
  <manifest>
    <item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
    <item id="css" href="style.css" media-type="text/css"/>
${ids.map((cid) => `    <item id="${cid}" href="${cid}.xhtml" media-type="application/xhtml+xml"/>`).join("\n")}
  </manifest>
  <spine toc="ncx">
${ids.map((cid) => `    <itemref idref="${cid}"/>`).join("\n")}
  </spine>
</package>`
  );

  oebps.file(
    "nav.xhtml",
    `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops">
<head><title>${escapeXml(metadata.title)}</title></head>
<body>
<nav epub:type="toc">
<ol>
${chapters.map((c, i) => `  <li><a href="${ids[i]}.xhtml">${escapeXml(c.title)}</a></li>`).join("\n")}
</ol>
</nav>
</body>
</html>`
  );

  oebps.file(
    "toc.ncx",
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://www.daisy.org/z3986/2005/ncx-2005-1.dtd">
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:${id}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>${escapeXml(metadata.title)}</text></docTitle>
  <navMap>
${chapters
  .map(
    (c, i) => `    <navPoint id="navPoint-${i + 1}" playOrder="${i + 1}">
      <navLabel><text>${escapeXml(c.title)}</text></navLabel>
      <content src="${ids[i]}.xhtml"/>
    </navPoint>`
  )
  .join("\n")}
  </navMap>
</ncx>`
  );

  oebps.file("style.css", css(options.fontFamily));
  chapters.forEach((c, i) => oebps.file(`${ids[i]}.xhtml`, c.file ? fs.createReadStream(c.file) : chapterXhtml(c)));

  if (outputFile) {
    await pipeline(zip.generateNodeStream({
      streamFiles: true,
      compression: "DEFLATE",
      compressionOptions: { level: 6 },
    }), fs.createWriteStream(outputFile));
    return;
  }

  return zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });
}

export async function writeChapterFile(file, chapter) {
  await fs.promises.writeFile(file, chapterXhtml(chapter));
}

/**
 * Reads the dc:title of an EPUB held in a Buffer. Returns null when
 * the file cannot be read or carries no usable title — callers must
 * fall back to their own title, never fail over this.
 */
export async function epubTitle(buffer) {
  try {
    const zip = await JSZip.loadAsync(buffer);
    let opfPath = "OEBPS/content.opf";
    const container = zip.file("META-INF/container.xml");
    if (container) {
      const xml = await container.async("string");
      const m = xml.match(/full-path="([^"]+)"/);
      if (m) opfPath = m[1];
    }
    const opf = zip.file(opfPath);
    if (!opf) return null;
    const xml = await opf.async("string");
    const m = xml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
    if (!m) return null;
    const title = m[1]
      .replace(/<[^>]*>/g, "")
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;|&apos;/g, "'")
      .trim();
    return title || null;
  } catch {
    return null;
  }
}
/** Counts real chapters; missing-chapter notices (missing_NNN) do not count. */
export async function countEpubChapters(buffer) {
  try {
    const zip = await JSZip.loadAsync(buffer);
    let opfPath = "OEBPS/content.opf";
    const container = zip.file("META-INF/container.xml");
    if (container) {
      const xml = await container.async("string");
      const m = xml.match(/full-path="([^"]+)"/);
      if (m) opfPath = m[1];
    }
    const opf = zip.file(opfPath);
    if (opf) {
      const xml = await opf.async("string");
      const mediaById = new Map();
      for (const m of xml.matchAll(/<item\s[^>]*>/g)) {
        const id = m[0].match(/id="([^"]+)"/)?.[1];
        const mt = m[0].match(/media-type="([^"]+)"/)?.[1];
        if (id) mediaById.set(id, mt || "");
      }
      const spine = xml.match(/<spine[\s\S]*?<\/spine>/)?.[0] || "";
      let n = 0;
      for (const m of spine.matchAll(/<itemref\s[^>]*idref="([^"]+)"/g)) {
        if (!m[1].startsWith("missing_") && (mediaById.get(m[1]) || "").includes("xhtml")) n++;
      }
      if (n) return n;
    }
    // Fallback: count document files that look like chapters.
    let n = 0;
    zip.forEach((relPath, f) => {
      if (!f.dir && /\.x?html?$/i.test(relPath) && !/(toc|nav|cover|title|opf|missing_)/i.test(relPath)) n++;
    });
    return n;
  } catch {
    return 0;
  }
}
