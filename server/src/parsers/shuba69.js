// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- NovelStar: CN novel site, AJAX chapter archive ---

// --- 69shuba.com: CN raw fiction, paginated TOC ---
export async function toc69shuba(url) {
  // Normalize: /book/<id>/ or /txt/<id>/ or /<id>/
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  const idPart = parts.find(p => /^\d+$/.test(p)) || parts[parts.length - 1].replace(/\D/g, '');
  const origin = u.origin;
  // Try both URL patterns
  const candidates = [
    url,
    idPart ? `${origin}/book/${idPart}/` : null,
    idPart ? `${origin}/txt/${idPart}/` : null,
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      const html = await getText(candidate);
      const doc = parseHtml(html);
      const out = [];
      doc.querySelectorAll('#catalog a[href], .catalog a[href], dl dd a[href], #list a[href], .book-list a[href]').forEach(a => {
        const href = a.getAttribute('href');
        if (href && !/login|register|search/.test(href))
          out.push({ url: absoluteUrl(origin, href), title: textOf(a) });
      });
      if (out.length) return dedupeByUrl(out);
    } catch {}
  }
  return [];
}

export async function body69shuba(url) {
  return extractWithSelector(parseHtml(await getText(url)),
    '#content, #booktxt, .booktxt, .readcontent');
}
