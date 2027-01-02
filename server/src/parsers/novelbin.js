// Novel-Bin mirrors (novel-bin.com/.net).
//
// Live state 2 Jan 2027: both domains are dead as book sites.
//   novel-bin.net  serves a ParkLogic parked-domain router page
//                  (<title>Redirecting...</title>, POSTs to
//                  router.parklogic.com) on every route — direct socket
//                  closes, both proxies return the same shell.
//   novel-bin.com  serves a 1.6 KB ad-redirect shell (base64
//                  djedforce.net/go/… location.replace) with no book HTML.
//   novel-bin.org  is parked the same way.
// So the old parser faithfully parsed a shell and returned 0 chapters,
// and meta took the title "Redirecting...".
//
// The NovelBin catalogue's live successor in this codebase is NovelPing
// (novelbin → novelarrow → novelping domain chain; novelarrow.com book
// addresses now serve NovelPing pages), with the same book slugs:
// novel-bin.net/novel-bin/master-of-none/ ↔ novelping.com/book/master-of-none
// (3,088 archive chapters live, chapter bodies in .chr-c, dispatched by
// the existing novelping body parser). When the hyphen page yields no
// chapters, fall back to the exact-slug NovelPing archive; when that
// has no such book either, fail honestly and fast (restricted, so the
// generic fallback does not churn over a parked shell).
//
// If novel-bin ever serves book pages again, the primary path below
// still parses them: first ~30 chapters linked, total printed
// ("Showing 1-30 of 2,693 chapters" / "2,693 total"), chapter addresses
// purely sequential …/chapter-{n} — synthesize the full list from the
// real link template.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";
import { tocNovelPing } from "../parsers/novelping.js";

/** Book slug from /novel-bin/{slug}, /b/{slug}, /book/{slug} (+ chapter). */
export function novelBinSlug(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  for (const marker of ["novel-bin", "b", "book"]) {
    const i = parts.indexOf(marker);
    if (i >= 0 && parts[i + 1]) return decodeURIComponent(parts[i + 1]);
  }
  const last = parts.at(-1) || "";
  return /^chapter-/i.test(last) ? (parts.at(-2) || "") : decodeURIComponent(last);
}

const isParkedShell = (html) =>
  /parklogic/i.test(html) ||
  /<title>\s*Redirecting\.\.\./i.test(html) ||
  /ZGplZGZvcmNl/.test(html); // base64 "djedforce" ad-redirect shell

function emitAll(ctx, items) {
  try { ctx?.emit?.(items.slice(0, 50), { pagesDone: 1, pagesTotal: 1 }); } catch { /* preview only */ }
  if (items.length > 50) {
    try { ctx?.emit?.(items.slice(50), { pagesDone: 1, pagesTotal: 1 }); } catch { /* preview only */ }
  }
}

// A chapter row carrying a premium/locked badge is not free to read;
// keep it out of the list instead of shipping a teaser as a chapter.
function premiumChapterUrls(html, base) {
  const out = new Set();
  const anchorRe = /<a[^>]+href=["']([^"']+)["'][^>]*>[\s\S]*?<\/a>/gi;
  for (const m of html.matchAll(anchorRe)) {
    const after = html.slice(m.index + m[0].length, m.index + m[0].length + 300);
    const badge = /<[^>]+class=["'][^"']*(?:premium|platinum|locked|vip)[^"']*["']/i;
    if (badge.test(m[0]) || badge.test(after.split(/<a[\s>]/i)[0])) {
      try { out.add(new URL(m[1].replace(/&amp;/g, "&"), base).href); } catch { /* ignore */ }
    }
  }
  return out;
}

function parseBookPage(html, bookUrl, slug) {
  const u = new URL(bookUrl);
  const premium = premiumChapterUrls(html, bookUrl);
  const links = regexLinks(html, u.origin, /\/chapter-\d+\/?$/)
    .map((i) => ({ ...i, url: i.url.replace(/\/$/, "") }))
    .filter((i) => !premium.has(i.url));
  // Links to other novels must not add to this one. If no link carries
  // this book's address, the site uses another scheme: keep them all.
  const own = links.filter((i) => i.url.includes(`/${slug}/chapter-`));
  const usable = own.length ? own : links;
  if (!usable.length) return [];
  const titled = new Map();
  let maxSeen = 0;
  for (const item of usable) {
    const n = parseInt(item.url.match(/chapter-(\d+)$/)?.[1] || "0", 10);
    if (n && !titled.has(n)) { titled.set(n, item); if (n > maxSeen) maxSeen = n; }
  }
  if (!maxSeen) return usable;
  const text = html.replace(/<[^>]+>/g, " ");
  const printed = Math.max(
    ...[...text.matchAll(/([\d,]+)\s+total\b/gi)].map((m) => parseInt(m[1].replace(/,/g, ""), 10)),
    ...[...text.matchAll(/of\s+([\d,]+)\s+chapters/gi)].map((m) => parseInt(m[1].replace(/,/g, ""), 10)),
    0
  );
  const total = Math.min(Math.max(maxSeen, printed), 20000);
  // Synthesize from a real chapter address, not a guessed shape.
  const template = usable[0].url.replace(/chapter-\d+$/, "chapter-{n}");
  // A premium-badged chapter stays out even though the sequential fill
  // would otherwise guess its address as a free chapter.
  const premiumNums = new Set(
    [...premium].map((u) => parseInt(u.match(/chapter-(\d+)\/?$/)?.[1] || "0", 10)).filter(Boolean)
  );
  const out = [];
  for (let n = 1; n <= total; n++) {
    if (premiumNums.has(n) && !titled.has(n)) continue;
    out.push(titled.get(n) || { url: template.replace("{n}", n), title: `Chapter ${n}` });
  }
  return out;
}

export async function tocNovelBinMirror(startUrl, ctx = null) {
  const u = new URL(startUrl);
  const slug = novelBinSlug(startUrl);
  if (!slug) return [];
  const bookUrl = `${u.origin}/novel-bin/${slug}`;
  let html = "";
  let primaryError = null;
  try {
    html = await smartGetText(bookUrl);
    const items = parseBookPage(html, bookUrl, slug);
    if (items.length) { emitAll(ctx, items); return items; }
  } catch (e) {
    primaryError = e;
  }
  // Dead/parked hyphen domain (or a book it no longer lists): the same
  // slug on the live NovelPing catalogue.
  try {
    const items = (await tocNovelPing(`https://novelping.com/book/${encodeURIComponent(slug)}`))
      .map(({ url, title }) => ({ url, title }));
    if (items.length) { emitAll(ctx, items); return items; }
  } catch { /* honest error below */ }
  const parked = html && isParkedShell(html);
  throw Object.assign(
    new Error(
      parked
        ? `novel-bin.${u.hostname.split(".").at(-1)} no longer serves books — the domain is parked (it answers a "Redirecting..." ad page, not the novel), and no book with the slug "${slug}" was found on NovelPing, its live successor. Please search the title and paste the book's page from a free site that still lists it.`
        : `No chapters were found for "${slug}" on novel-bin or on NovelPing, its live successor${primaryError ? ` (${primaryError.message})` : ""}. Please check the link, or search the title and paste the book's page from a free site that lists it.`
    ),
    { restricted: true }
  );
}

/**
 * Book meta without the parked shell's "Redirecting..." title: the
 * hyphen page's own og tags when it serves a real page, else the
 * NovelPing copy's. Parent: wire into fetchBookMeta for novel-bin.*
 * (fetcher.js is shared, so this module only exports it).
 */
export async function novelBinMeta(startUrl) {
  const u = new URL(startUrl);
  const slug = novelBinSlug(startUrl);
  const read = (html) => {
    if (!html || isParkedShell(html)) return null;
    const doc = parseHtml(html);
    const meta = (sel) => doc.querySelector(sel)?.getAttribute("content")?.trim() || "";
    const title = (meta('meta[property="og:novel:novel_name"]') ||
      meta('meta[property="og:title"]') ||
      (doc.querySelector("h1")?.textContent || ""))
      .replace(/\s*[|–—-]\s*(Novel ?Bin|NovelPing).*$/i, "")
      .trim();
    if (!title || /^redirecting/i.test(title)) return null;
    return {
      title,
      author: meta('meta[property="og:novel:author"]'),
      cover: meta('meta[property="og:image"]'),
      description: meta('meta[name="description"]') || meta('meta[property="og:description"]'),
    };
  };
  try {
    const own = read(await smartGetText(`${u.origin}/novel-bin/${slug}`));
    if (own) return own;
  } catch { /* fall through to the successor */ }
  return read(await smartGetText(`https://novelping.com/book/${encodeURIComponent(slug)}`));
}
