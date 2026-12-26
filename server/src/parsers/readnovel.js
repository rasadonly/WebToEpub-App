// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { absoluteUrl, parseHtml, plainText } from "../fetch/html.js";
import { fetchPagesComplete, smartGetText } from "../fetch/http.js";

export function readnovelNovelPrefix(url) {
  try {
    const u = new URL(url);
    const m = u.pathname.match(/^(\/novel\d+-[^/?#]+?)(?:\.html)?$/i);
    if (!m) return null;
    return { origin: u.origin, prefix: m[1] };
  } catch {
    return null;
  }
}

// Every list page (?p=N, 50 chapters each) repeats the newest few chapters
// above its own run, so chapters are collected by address and ordered by the
// site's own index (/chapter149-chapter-150.html -> 149). That index is unique;
// the number in the name can drift from it or be missing.
export async function tocReadNovel(tocUrl) {
  const np = readnovelNovelPrefix(tocUrl);
  if (!np)
    throw new Error("ReadNovel: could not read the novel path from the URL");
  const novelPageUrl = `${np.origin}${np.prefix}.html`;
  const byUrl = new Map();
  const collect = (doc) => {
    let found = 0;
    for (const a of doc.querySelectorAll("ul.list-chapter a[href]")) {
      const url = absoluteUrl(np.origin, a.getAttribute("href"));
      if (!url.startsWith(`${np.origin}${np.prefix}/chapter`)) continue;
      const index = url.match(/\/chapter(\d+)-/)?.[1];
      if (!index) continue;
      found++;
      if (byUrl.has(url)) continue;
      const number = url.match(/\/chapter\d+-chapter-(\d+)/)?.[1] ?? index;
      byUrl.set(url, { url, title: plainText(a.innerHTML) || `Chapter ${number}`, index: Number(index) });
    }
    return found;
  };
  const first = parseHtml(await smartGetText(novelPageUrl, 15000, 45000));
  if (!collect(first))
    throw new Error("ReadNovel: no chapters found for this novel");
  let lastPage = 1;
  for (const a of first.querySelectorAll("ul.pagination a[href]")) {
    const page = absoluteUrl(novelPageUrl, a.getAttribute("href")).match(/[?&]p=(\d+)/);
    if (page) lastPage = Math.max(lastPage, Number(page[1]));
  }
  const pages = Array.from({ length: lastPage - 1 }, (_, i) => i + 2);
  // A page without chapters is not the list (block or error page): count it as failed.
  await fetchPagesComplete(pages, 8, async (p) =>
    collect(parseHtml(await smartGetText(`${novelPageUrl}?p=${p}`, 15000, 45000))));
  return [...byUrl.values()]
    .sort((a, b) => a.index - b.index)
    .map(({ url, title }) => ({ url, title }));
}

export async function bodyReadNovel(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const container = doc.querySelector("div.chapter-content");
  if (!container)
    throw new Error("ReadNovel: this chapter has no readable content");
  const texts = [];
  for (const p of container.querySelectorAll("p")) {
    const t = (p.textContent || "").replace(/[\u200c\u200d\ufeff]/g, "").replace(/\u00a0/g, " ").trim();
    if (t) texts.push(t);
  }
  // Fall back to the container's raw text if it has no <p> children.
  if (!texts.length) {
    const t = (container.textContent || "").replace(/[\u200c\u200d\ufeff]/g, "").replace(/\u00a0/g, " ").trim();
    if (t) texts.push(t);
  }
  if (!texts.length)
    throw new Error("ReadNovel: this chapter has no readable content");
  return texts
    .map(
      (t) =>
        `<p>${t
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")}</p>`
    )
    .join("");
}

/** Novel meta for Read-Novel. The <title> is "<Title> - Read Novel" —
 * strip the suffix. No og: tags. Cover is /files/novel/<slug>.jpg.
 * Author is a[itemprop="author"]. */
export async function readnovelMeta(tocUrl) {
  const np = readnovelNovelPrefix(tocUrl);
  if (!np) return null;
  const html = await smartGetText(`${np.origin}${np.prefix}.html`, 15000, 45000);
  const titleTag = (html.match(/<title>([^<]*)<\/title>/i) || [])[1] || "";
  const raw = plainText(titleTag);
  if (!raw) return null;
  const title = raw.replace(/\s*-\s*Read Novel\s*$/i, "").trim() || raw;
  const slug = np.prefix.replace(/^\/novel\d+-/i, "");
  const cover = `${np.origin}/files/novel/${slug}.jpg`;
  const doc = parseHtml(html);
  const author = (
    doc.querySelector('a[itemprop="author"]')?.textContent || ""
  ).trim();
  const description =
    (html.match(/name="description" content="([^"]*)"/i) || [])[1] || "";
  return {
    title,
    author,
    cover,
    description: plainText(description),
  };
}
