// 69shuba.com (69书吧): free CN raw fiction, no login. The book page
// (…/book/<id>.htm) links its catalogue with a.more-btn; the catalogue
// page holds #catalog ul, newest chapter first; chapter prose is
// div.txtnav (plugin 69shuParser.js ShuParser, GB18030 — the fetch
// layer decodes the declared charset).
//
// Verified 2 Jan 2027 (step0 confirmed-broken): every server route is
// Cloudflare-walled — direct www/apex/m. and the .cx mirror answer 403
// "Just a moment...", 69shu.com likewise, liujiushuba.com 403, and
// 69shuba.tw is a different (traditional-Chinese) catalogue whose ids
// do not carry over. There is no public API/RSS/mobile route to use
// instead; the site search (POST /modules/article/search.php) sits
// behind the same wall, so no search is added unverified. The old
// parser tried three guessed catalogue addresses, swallowed every
// wall, returned [] and let the generic path churn the whole route
// ladder again (11–40 s in prod) before the same wall error. This
// parser makes one bounded fetch per page, follows the plugin's real
// catalogue route when a route does answer, and otherwise says so
// honestly (blocked) so the browser/plugin route — 69shuParser.js is
// in the plugin and live-reader lists and runs on the user's IP — is
// what the user is pointed at instead of a long hang. Firecrawl is
// the only server-side candidate and needs an explicit spend test
// before this host joins its list; it is not wired here.
import { dedupeByUrl, textOf } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

export const SHUBA69_BLOCKED =
  "69shuba.com blocks server-side fetching (Cloudflare) — open the book in your browser and use the WebToEpub plugin / live reader there instead.";

function blockedError() {
  return Object.assign(new Error(SHUBA69_BLOCKED), { blocked: true });
}

const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);

async function fetchPage(url) {
  try {
    return await smartGetText(url, 7000, 20000);
  } catch (e) {
    if (e?.status === 404) throw e;
    throw blockedError();
  }
}

/** Catalogue links of a page, oldest first (the menu is newest first).
 *  Only real anchors count: a protected/premium row rendered as a span
 *  (as on the .tw sister site) is not a free chapter and stays out. */
export function shuba69Chapters(html, pageUrl) {
  const doc = parseHtml(html);
  const out = [];
  doc.querySelectorAll("#catalog ul a[href], #catalog a[href]").forEach((a) => {
    const href = a.getAttribute("href") || "";
    if (!href || /login|register|search/.test(href)) return;
    out.push({ url: absoluteUrl(pageUrl, href), title: textOf(a) });
  });
  return dedupeByUrl(out.filter((i) => i.title)).reverse();
}

export async function toc69shuba(url) {
  const html = await fetchPage(url);
  // Book page: follow its own catalogue link (a.more-btn), once. The
  // book page's own list, if any, is only the latest chapters — the
  // plugin never trusts it, and neither do we.
  const tocHref = parseHtml(html).querySelector("a.more-btn[href]")?.getAttribute("href");
  if (tocHref) {
    const tocUrl = absoluteUrl(url, tocHref);
    const items = shuba69Chapters(await fetchPage(tocUrl), tocUrl);
    if (!items.length) throw blockedError();
    return items;
  }
  // Pasted catalogue page: the chapters are already here.
  const direct = shuba69Chapters(html, url);
  if (direct.length) return direct;
  throw blockedError();
}

export async function body69shuba(url) {
  const doc = parseHtml(await fetchPage(url));
  doc.querySelectorAll(".txtinfo, #txtright, .bottom-ad").forEach((n) => n.remove());
  const html = extractWithSelector(doc, "div.txtnav, #content, #booktxt, .booktxt, .readcontent");
  if (textLen(html) < 20) throw blockedError();
  return html;
}
