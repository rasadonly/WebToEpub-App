// utopiastories catalogue search: the static mirror has no search
// endpoint, so search its own index pages — stories.html (latest
// ~100, .asp/recid spelling) and home.html (highest ranked, recid
// spelling) — whose story links are exactly the stories the mirror
// can serve. Titles are the link text; a query must match every word
// of a title, so a nonsense query returns []. Verified live
// 2 Jan 2027: "Used" and "Alisa" hit, nonsense returns [].
import { parseHtml } from "../fetch/html.js";
import { guardedFetch } from "../fetch/guard.js";
import { decodeBodyText } from "../fetch/http.js";
import { UTOPIA_ORIGIN, utopiastoriesRecid } from "../parsers/utopiastories.js";
import { cachedCatalogue, wordMatcher } from "./_shared.js";

const INDEX_PAGES = ["/stories.html", "/home.html"];

async function fetchIndex(path) {
  const r = await guardedFetch(UTOPIA_ORIGIN + path, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
      Accept: "text/html,*/*;q=0.8",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`UtopiaStories search: HTTP ${r.status}`);
  return (await decodeBodyText(r)).text;
}

export function utopiastoriesIndexResults(html) {
  const doc = parseHtml(html);
  const out = [];
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    const recid = utopiastoriesRecid(href);
    if (!recid) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    out.push({
      title,
      url: `${UTOPIA_ORIGIN}/code/show_story.asp/recid/${recid}.html`,
      chapters: 1,
      author: "",
      language: "",
      source: "",
      _recid: recid,
    });
  }
  return out;
}

const catalogue = cachedCatalogue(async () => {
  const pages = await Promise.allSettled(INDEX_PAGES.map(fetchIndex));
  const byRecid = new Map();
  for (const p of pages) {
    if (p.status !== "fulfilled") continue;
    for (const r of utopiastoriesIndexResults(p.value)) {
      if (!byRecid.has(r._recid)) byRecid.set(r._recid, r);
    }
  }
  if (!byRecid.size) throw new Error("UtopiaStories search: index pages unreachable");
  return {
    list: [...byRecid.values()].map(({ _recid, ...r }) => r),
    complete: pages.every((p) => p.status === "fulfilled"),
  };
});

export async function searchUtopiastories(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const matches = wordMatcher(q);
  return (await catalogue()).filter((r) => matches(r.title)).slice(0, limit);
}
