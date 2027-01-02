// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, textOf } from "../fetch/generic.js";
import { absoluteUrl, parseHtml } from "../fetch/html.js";
import { getText, tocPaginated } from "../fetch/http.js";
import { firecrawlFetchHtml } from "../firecrawlSession.js";

// ---------------- Dedicated parsers for major sites ----------------
//
// These sites paginate their TOC or serve it from a JSON/AJAX endpoint, so the
// static selector table alone only ever sees the first page (or nothing).
// Ported from the matching WebToEpub parsers.

// --- ScribbleHub: TOC paginated with ?toc=N, newest first ---
// Chapters on-site are free; author Patreon advance chapters are off-site
// and never listed (Step 4A, 2 Jan 2027). Scheduled chapters are not
// public, so a TOC row carrying a scheduled/premium/locked marker is
// dropped — only published chapter links ship. The marker check reads
// the row around the link (badge/class text), never the chapter title
// itself, so a story chapter titled "Premium ..." stays listed.
const SCRIBBLE_LOCKED_ROW = /scheduled|premium|patreon|early[ -]?access|locked|🔒/i;

export function scribbleHubChapters(html, base) {
  const out = [];
  if (!html) return out;
  parseHtml(html).querySelectorAll("a.toc_a").forEach((a) => {
    const href = a.getAttribute("href") || "";
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
    const url = absoluteUrl(base, href);
    if (!/\/read\/[^/]+\/chapter\/\d+/i.test(url)) return; // published chapter links only
    let row = a;
    let markerText = `${a.getAttribute("class") || ""} ${a.getAttribute("title") || ""}`;
    for (let i = 0; i < 3 && row.parentElement; i++) {
      row = row.parentElement;
      // Never read a container holding other chapters: its text would
      // mark every row with a neighbour's scheduled/premium badge.
      if (row.querySelectorAll("a[href]").length > 1) break;
      markerText += ` ${row.getAttribute?.("class") || ""}`;
      // Row text minus this link's own title: badges ("Scheduled",
      // "Premium") sit beside the title, not inside it.
      const rowText = textOf(row);
      const title = textOf(a);
      markerText += ` ${title ? rowText.replace(title, " ") : rowText}`;
      if (/toc|chapter|release/i.test(row.getAttribute?.("class") || "")) break;
    }
    if (SCRIBBLE_LOCKED_ROW.test(markerText)) return;
    out.push({ url, title: textOf(a) });
  });
  return out;
}

/** A chapter page that is a scheduled/premium interstitial, not prose. */
export function scribbleHubLockedChapter(html) {
  const text = String(html || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  return /(this chapter is scheduled|scheduled for release|premium chapter|early access chapter|subscribe to read|login to read)/i.test(text)
    && text.trim().length < 4000;
}

export async function tocScribbleHub(url) {
  const base = url.split("?")[0];
  const first = await getText(base);
  const total = parseInt(textOf(parseHtml(first).querySelector("span.cnt_toc")) || "0");
  const items = scribbleHubChapters(first, base);
  const loadPage = (p) => getText(`${base}?toc=${p}`).catch((e) => {
    if (!total && e?.status === 404) return ""; // past the end
    throw e;
  });
  const collect = (html) => scribbleHubChapters(html || "", base);
  // Newest first: tocPaginated for speed, no ctx emit (preview order).
  // The stated count can overstate the list (empty last page ends
  // normally); without a count, speculative batches stop at empty.
  const all = total && items.length < total
    ? await tocPaginated({ host: "scribblehub.com", firstItems: items, totalPages: Math.ceil(total / 15), loadPage, collect, dedupe: false, allowEmptyPages: true })
    : total
      ? items
      : await tocPaginated({ host: "scribblehub.com", firstItems: items, maxPages: 60, loadPage, collect, dedupe: false });
  return dedupeByUrl(all).reverse();
}

// Firecrawl-session TOC (2 Jan 2027, Step 4A candidate #1): every
// datacenter route is CF-walled and there is no API/RSS, so the TOC
// rides the browser session. Bounded spend: one series-page fetch,
// then the site's own whole-list ajax call (pagenum=-1, the plugin's
// route) as a single in-page POST; only if that comes back short of
// the stated count do we walk ?toc=N pages through the session queue
// (batched 5/interact by firecrawlSession), capped at MAX_TOC_PAGES.
// A page that fails is an incomplete-list error, never a short book.
// fetchHtml is injectable so tests prove this without burning credits.
const SCRIBBLE_MAX_TOC_PAGES = 300; // 15/page -> 4,500 chapters, hard bound

export async function tocScribbleHubFirecrawl(url, fetchHtml = firecrawlFetchHtml) {
  const base = url.split("?")[0];
  const first = await fetchHtml(base);
  const doc = parseHtml(first);
  const total = parseInt((textOf(doc.querySelector("span.cnt_toc")) || "0").replace(/\D/g, "")) || 0;
  const firstItems = scribbleHubChapters(first, base);
  if (total && firstItems.length >= total) return dedupeByUrl(firstItems).reverse();

  const sid = (base.match(/\/series\/(\d+)/) || [])[1]
    || doc.querySelector("#mypostid")?.getAttribute("value");
  if (sid) {
    try {
      const ajax = await fetchHtml("https://www.scribblehub.com/wp-admin/admin-ajax.php", {
        method: "POST",
        body: `action=wi_getreleases_pagination&pagenum=-1&mypostid=${sid}`,
        contentType: "application/x-www-form-urlencoded; charset=UTF-8",
      });
      const all = dedupeByUrl(scribbleHubChapters(ajax, base));
      // Whole list in one call. Accept when it covers the stated count
      // (or no count is stated and it beats the first page); a short
      // ajax answer falls through to the paginated walk below.
      if (all.length && (!total || all.length >= total)) return all.reverse();
      if (!total && all.length > firstItems.length) return all.reverse();
    } catch { /* ajax refused in-session: paginated walk below */ }
  }

  if (!total && firstItems.length < 15) return dedupeByUrl(firstItems).reverse();
  const pages = total ? Math.ceil(total / 15) : SCRIBBLE_MAX_TOC_PAGES;
  if (pages > SCRIBBLE_MAX_TOC_PAGES) {
    const e = new Error(`ScribbleHub book lists ${total} chapters — too large for the browser-session route`);
    e.blocked = true;
    throw e;
  }
  // Pages queue together so the session batches them 5 per interact;
  // order is restored by page index before reversing to reading order.
  const rest = [];
  for (let p = 2; p <= pages; p++) rest.push(p);
  const pageItems = await Promise.all(rest.map(async (p) => {
    const html = await fetchHtml(`${base}?toc=${p}`).catch((e) => {
      if (e?.status === 404) return ""; // count overstated / past the end
      throw Object.assign(new Error(`Incomplete chapter list: ScribbleHub TOC page ${p} could not be read — please try again`), { blocked: Boolean(e?.blocked) });
    });
    return scribbleHubChapters(html, base);
  }));
  const all = dedupeByUrl([...firstItems, ...pageItems.flat()]);
  if (!all.length) {
    const e = new Error("Firecrawl session returned no chapter list for ScribbleHub");
    e.blocked = true;
    throw e;
  }
  return all.reverse();
}

/** Book meta from the series page through the session (direct meta
 *  fetch is CF-walled; only called after that fails). Selectors are
 *  the plugin parser's. */
export async function scribbleHubMeta(url, fetchHtml = firecrawlFetchHtml) {
  const base = url.split("?")[0];
  const doc = parseHtml(await fetchHtml(base));
  const pick = (sels) => {
    for (const s of sels) {
      const el = doc.querySelector(s);
      const v = (el?.getAttribute?.("content") || el?.textContent || "").trim();
      if (v) return v;
    }
    return "";
  };
  const coverEl = doc.querySelector('meta[property="og:image"], div.fic_image img');
  const coverRaw = coverEl?.getAttribute?.("content") || coverEl?.getAttribute?.("src") || "";
  let cover = "";
  try { cover = coverRaw ? new URL(coverRaw, base).href : ""; } catch { cover = coverRaw; }
  return {
    title: pick(['meta[property="og:title"]', "div.fic_title", "h1"]),
    author: pick(["span.auth_name_fic", 'meta[property="og:novel:author"]']),
    cover,
    description: pick(['meta[property="og:description"]', ".wi_fic_desc"]),
  };
}
