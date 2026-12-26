// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { linksFrom, tryText } from "../fetch/generic.js";
import { getJson } from "../fetch/http.js";

// --- Pixiv Novel (novel.pixiv.net, and the older www.pixiv.net/novel addresses): series API ---
export async function tocPixivNovel(url) {
  const seriesId = url.match(/series\/(\d+)/)?.[1];
  const workId = url.match(/(?:works\/|show\.php\?(?:.*&)?id=)(\d+)/)?.[1];
  if (seriesId) {
    // Fetch series chapter list via AJAX API
    const json = await getJson(
      `https://www.pixiv.net/ajax/novel/series/${seriesId}/content_titles?last_order=0&order_by=asc`
    );
    const works = Array.isArray(json?.body) ? json.body : [];
    if (works.length) {
      return works.map((w, i) => ({
        url: `https://novel.pixiv.net/works/${w.id}`,
        title: w.title || `Chapter ${i + 1}`
      }));
    }
  }
  if (workId) {
    // Single work — check if part of a series
    try {
      const json = await getJson(`https://www.pixiv.net/ajax/novel/${workId}`);
      const sid = json?.body?.seriesNavData?.seriesId;
      if (sid) return tocPixivNovel(`https://novel.pixiv.net/series/${sid}`);
      return [{ url, title: json?.body?.title || 'Chapter 1' }];
    } catch {}
  }
  return linksFrom(await tryText(url), url, 'a[href*="/works/"], a[href*="/series/"]');
}

// The works page no longer shows the novel (it redirects to pixiv comics), so
// the text comes from the same API, with pixiv's [markup] turned into HTML.
export async function bodyPixivNovel(url) {
  const id = url.match(/(?:works\/|show\.php\?(?:.*&)?id=)(\d+)/)?.[1];
  if (!id) throw new Error("Pixiv: no novel id in URL");
  const content = (await getJson(`https://www.pixiv.net/ajax/novel/${id}`))?.body?.content || "";
  const html = content
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/\[(?:newpage|(?:uploadedimage|pixivimage|jump):[^\]]*)\]/g, "\n")
    .replace(/\[\[rb:(.+?) > (.+?)\]\]/g, "$1 ($2)")
    .replace(/\[\[jumpuri:(.+?) > .+?\]\]/g, "$1")
    .replace(/>/g, "&gt;")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => /^\[chapter:.*\]$/.test(line) ? `<h3>${line.slice(9, -1)}</h3>` : `<p>${line}</p>`)
    .join("\n");
  if (!html) throw new Error("Pixiv: this chapter has no readable content");
  return html;
}
