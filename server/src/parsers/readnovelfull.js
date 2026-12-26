// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom, tryText } from "../fetch/generic.js";
import { getText } from "../fetch/http.js";

// --- ReadNovelFull family (novelfull clones with an AJAX chapter archive) ---
export async function tocReadNovelFull(url) {
  const html = await getText(url);
  const origin = new URL(url).origin;
  let items = linksFrom(html, url, "ul.list-chapter a, .list-chapter a");
  // The book page embeds only the first page of chapters (~30); the archive
  // endpoint returns the complete list. Prefer it whenever it has more.
  const novelId =
    html.match(/data-novel-id=["'](\d+)["']/)?.[1] || html.match(/novelId["'\s:=]+(\d+)/)?.[1];
  if (novelId) {
    const ajax = await tryText(`${origin}/ajax/chapter-archive?novelId=${novelId}`);
    if (ajax) {
      const ajaxItems = linksFrom(ajax, origin, "a[href]").filter((i) =>
        i.url.includes("/chapter-")
      );
      if (ajaxItems.length > items.length) items = ajaxItems;
    }
  }
  return dedupeByUrl(items);
}
