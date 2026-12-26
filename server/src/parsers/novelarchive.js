// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- NovelArchive (novelarchive.st): a custom JS app. The HTML pages
// are server-rendered and work from a datacenter IP, but the JSON API
// (/api/*) is Cloudflare-challenged, and search is API-only — so no
// dedicated search is wired (the generic engine search covers it).
//   Novel page: /novel?id=<24-hex-id> — the HTML lists only ch 1
//     ("Start Reading") and ch N ("Read Latest"), but the total is in
//     <span id="novel-total-chapters">N</span>, and chapter URLs are
//     sequential (/reader?novel=<id>&chapter=<N>), so the TOC is
//     constructed as chapters 1..N.
//   Chapter URL: /reader?novel=<id>&chapter=<N>.
//   Chapter prose: <article id="reader-article" class="reading-content">
//     holds the prose as <p> tags.
// Verified live on "MTL-What are you looking at? You're the female
// lead too!" (123 chapters).
export const NOVELARCHIVE_ORIGIN = "https://novelarchive.st";

export function novelArchiveNovelId(url) {
  try {
    const u = new URL(url);
    return u.searchParams.get("novel") || u.searchParams.get("id") || null;
  } catch {
    return null;
  }
}

export async function tocNovelArchive(tocUrl) {
  const id = novelArchiveNovelId(tocUrl);
  if (!id)
    throw new Error("NovelArchive: could not read the novel id from the URL");
  const html = await smartGetText(
    `${NOVELARCHIVE_ORIGIN}/novel?id=${encodeURIComponent(id)}`,
    15000,
    45000
  );
  let total = 0;
  const m = html.match(
    /id=["']novel-total-chapters["'][^>]*>\s*(\d+)\s*</i
  );
  if (m) total = parseInt(m[1], 10);
  // Cross-check against this novel's largest linked chapter number (the page
  // may also link chapters of other novels).
  let maxLink = 0;
  for (const mm of html.matchAll(/novel=([^&"'\s]+)&(?:amp;)?chapter=(\d+)/g)) {
    if (mm[1] === encodeURIComponent(id)) maxLink = Math.max(maxLink, parseInt(mm[2], 10));
  }
  total = Math.max(total, maxLink);
  if (!total)
    throw new Error("NovelArchive: no chapters found for this novel");
  const out = [];
  for (let n = 1; n <= total; n++) {
    out.push({
      url: `${NOVELARCHIVE_ORIGIN}/reader?novel=${encodeURIComponent(id)}&chapter=${n}`,
      title: `Chapter ${n}`,
      _num: n,
    });
  }
  return out;
}

export async function bodyNovelArchive(chapterUrl) {
  const doc = parseHtml(await smartGetText(chapterUrl, 15000, 45000));
  const article = doc.querySelector("article#reader-article");
  const texts = [];
  if (article) {
    for (const p of article.querySelectorAll("p")) {
      const t = (p.textContent || "").replace(/[\u200B\u200C\u200D\uFEFF]/g, "").trim();
      if (t) texts.push(t);
    }
  }
  if (!texts.length)
    throw new Error("NovelArchive: this chapter has no readable content");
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

export async function novelarchiveMeta(tocUrl) {
  const id = novelArchiveNovelId(tocUrl);
  if (!id) return null;
  const html = await smartGetText(
    `${NOVELARCHIVE_ORIGIN}/novel?id=${encodeURIComponent(id)}`,
    15000,
    45000
  );
  const doc = parseHtml(html);
  const rawTitle = doc.querySelector("title")?.textContent || "";
  // <title> is "<Title> | Novel Archive".
  const title = rawTitle.split(" | ")[0].trim();
  if (!title) return null;
  return {
    title,
    author: "",
    cover: "",
    description: "",
  };
}
