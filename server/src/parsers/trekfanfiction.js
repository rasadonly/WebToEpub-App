// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

// TrekFanfiction: no chapter list and no next-post link exists on these
// posts (verified) — one post = one chapter. A next-post link is followed
// if one ever appears (bounded), so the walk is a no-op in practice.
export async function tocTrekfanfiction(url) {
  const doc = parseHtml(await getText(url));
  const h1 = doc.querySelector("h1");
  const title =
    textOf(h1) || (doc.querySelector("title")?.textContent || "").trim() || "Story";
  const out = [{ url: url.split("#")[0], title }];
  const seen = new Set([out[0].url]);
  let d = doc;
  let cur = out[0].url;
  for (let step = 0; step < 200; step++) {
    const next = d.querySelector(
      ".nav-next a[href], .post-navigation a[rel=next][href], a[rel=next][href]"
    );
    if (!next) break;
    const href = absoluteUrl(cur, next.getAttribute("href") || "").split("#")[0];
    if (!href || seen.has(href)) break;
    seen.add(href);
    out.push({ url: href, title: textOf(next) || href });
    cur = href;
    d = parseHtml(await getText(cur));
  }
  return out;
}

export async function bodyTrekfanfiction(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 20000, 75000));
  const entry = doc.querySelector(".entry-content");
  if (!entry) throw new Error("TrekFanfiction: chapter prose not found");
  // The prose is followed inside .entry-content by a comments CSS block
  // (#wpdevar_comment_1 rules) and a "Share this:" link block — remove
  // them before saving.
  stripInside(
    entry,
    "script, style, ins, iframe, .sharedaddy, .sd-sharing, [class*='wpdevar'], [id*='wpdevar']"
  );
  // Whole share block first (outermost match), so its links go with its heading.
  for (const el of entry.querySelectorAll("*")) {
    const t = (el.textContent || "").trim();
    if (t.startsWith("Share this:") && t.length < 500) el.remove();
  }
  for (const el of [...entry.querySelectorAll("*")].reverse()) {
    const t = el.textContent || "";
    if (
      (t.includes("#wpdevar_comment_1") || t.trim().startsWith("Share this:")) &&
      t.length < 2000
    ) {
      el.remove();
    }
  }
  const html = sanitizeHtml(entry.innerHTML);
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("TrekFanfiction: chapter prose not found");
  }
  return html;
}
