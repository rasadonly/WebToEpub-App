// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// ---------------- Fictioneer / cherrymist.cafe ----------------

/**
 * Parse a Fictioneer story page (e.g. cherrymist.cafe/story/SLUG/).
 * Chapter list lives in <ol class="chapter-group__list"> with <li._publish a>.
 * Fictioneer uses single-quoted href attributes, so we combine DOM + regex.
 */

// ---------------- ln.hako.vn / docln (Vietnamese light novels) ----------------

export async function tocHako(url) {
  const doc = parseHtml(await getText(url));
  const out = [];
  doc
    .querySelectorAll(".chapter-name a, .list-chapters a, .chapter_list a, ul.list-chapters li a")
    .forEach((a) => {
      const href = a.getAttribute("href");
      if (!href) return;
      out.push({ url: absoluteUrl(url, href), title: (a.textContent || "").trim() });
    });
  return out;
}

export async function bodyHako(url) {
  const html = await getText(url);
  // Protected chapters: #chapter-c-protected carries data-c (JSON array of
  // "NNNN<base64>" chunks), data-k (per-page key, in the clear) and data-s
  // (scheme). The site's own decoder: sort chunks by the numeric prefix,
  // base64-decode, then for xor_shuffle XOR each byte with the key's ASCII.
  const prot = html.match(/id="chapter-c-protected"[^>]*>/);
  if (prot) {
    const tag = prot[0];
    const attr = (n) => tag.match(new RegExp(`${n}="([^"]*)"`))?.[1];
    const scheme = attr('data-s') || '';
    const key = attr('data-k') || '';
    const rawC = attr('data-c');
    if (rawC) {
      try {
        const chunks = JSON.parse(rawC.replace(/&quot;/g, '"').replace(/&amp;/g, '&'));
        const parts = chunks
          .slice()
          .sort((a, b) => parseInt(a.slice(0, 4), 10) - parseInt(b.slice(0, 4), 10))
          .map((c) => Buffer.from(c.slice(4), 'base64'));
        let text;
        if (scheme === 'xor_shuffle' && key) {
          text = parts.map((buf) => {
            const out = Buffer.alloc(buf.length);
            for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ key.charCodeAt(i % key.length);
            return out.toString('utf8');
          }).join('');
        } else if (scheme === 'base64_reverse') {
          text = Buffer.from(parts.map((b) => b.toString('binary')).join('').split('').reverse().join(''), 'base64').toString('utf8');
        } else {
          text = parts.map((b) => b.toString('utf8')).join('');
        }
        const length = (text || '').replace(/<[^>]+>/g, '').trim().length;
        // A short result is a short chapter, unless it did not decode cleanly.
        if (length > 200 || (length && !text.includes('\uFFFD'))) return `<div>${text}</div>`;
      } catch { /* fall through to selector extraction */ }
    }
  }
  return extractWithSelector(parseHtml(html), "#chapter-content, .long-text, .chapter-content");
}
