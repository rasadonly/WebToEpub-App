// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { sanitizeHtml } from "../fetch/html.js";

// --- Lightnovel Crawler (lncrawl.bitanon.dev): existing catalogue only.
// The instance is a hosted Lightnovel Crawler (FastAPI + React SPA), so
// TOC/chapters come from its REST API, not from HTML — the pages are
// client-side shells. Auth is HTTP Basic (email + password) from the
// Heroku config vars LNCRAWL_EMAIL / LNCRAWL_PASSWORD; the backend
// accepts Basic auth and it never expires (unlike the 7-day JWT).
// ONLY the existing catalogue (/api/novels) is used — the slow
// cross-source search job is never started. Chapter text comes from
// GET /api/chapter/{id}/read (plain prose or HTML, handled both ways).
export const LNCRAWL_API = "https://lncrawl.bitanon.dev/api";

export function lncrawlAuthHeader() {
  const email = (process.env.LNCRAWL_EMAIL || "").trim();
  const password = (process.env.LNCRAWL_PASSWORD || "").trim();
  if (!email || !password) return null;
  return (
    "Basic " +
    Buffer.from(`${email}:${password}`, "utf8").toString("base64")
  );
}

export async function lncrawlGet(path) {
  const auth = lncrawlAuthHeader();
  if (!auth) {
    throw new Error(
      "Lncrawl: set LNCRAWL_EMAIL and LNCRAWL_PASSWORD in the server config to fetch from lncrawl.bitanon.dev"
    );
  }
  const res = await fetch(`${LNCRAWL_API}${path}`, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      Accept: "application/json",
      Authorization: auth,
    },
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`Lncrawl API HTTP ${res.status} for ${path}`);
  return res.json();
}

export function lncrawlNovelId(url) {
  const m = String(url || "").match(/\/novel\/([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

export function lncrawlChapterId(url) {
  const m = String(url || "").match(/\/read\/([0-9a-f-]{36})/i);
  return m ? m[1] : null;
}

export async function lncrawlNovelMeta(novelId) {
  const n = await lncrawlGet(`/novel/${novelId}`);
  // Most catalogue novels list chapters that were never crawled
  // (is_available=false), so the chapter list exists but there is no
  // readable content. Check the first chapter so the caller can warn
  // the user instead of letting them convert an empty book.
  let hasContent = null;
  try {
    const c = await Promise.race([
      lncrawlGet(`/novel/${novelId}/chapters?offset=0&limit=1`),
      new Promise((_, rej) =>
        setTimeout(() => rej(new Error("check timeout")), 5000)
      ),
    ]);
    const first = (c?.items || [])[0];
    hasContent = first ? first.is_available === true : null;
  } catch {
    hasContent = null;
  }
  return {
    title: n?.title || "",
    author: n?.authors || "",
    cover: n?.cover_url || "",
    description: String(n?.synopsis || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
    // true = first chapter has content (novel is crawled/usable),
    // false = first chapter has no content (bare listing, not fetched),
    // null = could not check.
    hasContent,
  };
}

export async function tocLncrawl(url) {
  const novelId = lncrawlNovelId(url);
  if (!novelId)
    throw new Error("Lncrawl: could not read the novel id from the URL");
  const items = [];
  let offset = 0;
  const limit = 100;
  for (;;) {
    const data = await lncrawlGet(
      `/novel/${novelId}/chapters?offset=${offset}&limit=${limit}`
    );
    const chaps = data?.items || [];
    for (const ch of chaps) {
      if (!ch?.id) continue;
      items.push({
        url: `https://lncrawl.bitanon.dev/read/${ch.id}`,
        title: ch.title || `Chapter ${ch.serial ?? items.length + 1}`,
        _num: typeof ch.serial === "number" ? ch.serial : items.length + 1,
      });
    }
    offset += chaps.length;
    const total = typeof data?.total === "number" ? data.total : null;
    if (chaps.length === 0) break;
    if (total !== null && offset >= total) break;
    if (total === null && chaps.length < limit) break;
  }
  if (!items.length)
    throw new Error("Lncrawl: no chapters found for this novel");
  return items;
}

export function lncrawlTextToHtml(text) {
  const esc = String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return esc
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${p.replace(/\n/g, "<br>")}</p>`)
    .join("");
}

export async function bodyLncrawl(url) {
  const chapterId = lncrawlChapterId(url);
  if (!chapterId)
    throw new Error("Lncrawl: could not read the chapter id from the URL");
  const data = await lncrawlGet(`/chapter/${chapterId}/read`);
  const content = data?.content || "";
  if (!content.trim())
    throw new Error(
      "Lncrawl: this chapter has no readable content yet — open it once in the lncrawl reader, or use Fetch Latest on the novel page, then try again"
    );
  // The API returns either HTML (with <p>/<br>) or plain prose text.
  if (/<(p|br|div|span)[\s/>]/.test(content)) return sanitizeHtml(content);
  return lncrawlTextToHtml(content);
}
