// crushnovelpo.blog chapter body (2 Jan 2027).
//
// The book page redirects crushnovelpo.blog -> crushread.com and answers
// direct (~1.3 s), so the TOC is fast and complete; chapter /read/ pages
// sit behind a Cloudflare "Just a moment" wall on every datacenter route
// (direct, CF Worker, Lovable, cors.lol, codetabs, corsproxy all 401-521
// with the challenge, verified 2 Jan 2027). The old generic route then
// hung: bodyGeneric's smartGetText deadline is 75 s, and because the TOC
// had just answered, httpGet's learnPace() treated the wall as a speed
// block and pacedGet() rested 11+22+44... s waiting it out — past
// Heroku's 30 s router limit, so the reader got HTTP 503 and a second
// generic attempt inherited a 240 s paced deadline.
//
// This parser bounds the whole chapter: three fast routes share a 10 s
// budget, then one Firecrawl session attempt (mobile-carrier egress, the
// proven way through this class of wall) races a hard deadline so the
// total stays under ~24 s. Failure is an honest blocked error flagged
// chapterRouteBounded, so fetcher.js does not re-sweep the generic ladder
// or open a second session. A session still opening keeps warming in the
// background, so the next chapter of a conversion job can reuse it.
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { guardedFetch } from "../fetch/guard.js";
import { DEFAULT_HEADERS, looksLikeChallenge } from "../fetch/http.js";
import { firecrawlFetchHtml } from "../firecrawlSession.js";

const ROUTE_BUDGET_MS = 10_000;
const ROUTE_TIMEOUT_MS = 4_000;
const TOTAL_BUDGET_MS = 24_000;

const ROUTES = [
  (url) => `https://epub-cors-proxy.telegram-cf-proxy.workers.dev/api/proxy?url=${encodeURIComponent(url)}`,
  (url) => url,
  (url) => `https://loveable-proxy-forwebtoepub.lovable.app/api/proxy?url=${encodeURIComponent(url)}`,
];

const textLen = (html) => String(html || "").replace(/<[^>]+>/g, "").trim().length;

/** Chapter HTML from a fetched page, or "" / a lockedChapter throw. */
export function crushChapterFromHtml(html) {
  if (!html || looksLikeChallenge(html)) return "";
  const doc = parseHtml(html);
  const content = extractWithSelector(doc, ".chapter-content");
  if (textLen(content) >= 200) {
    // Premium exclusion: a lock wall inside the content block is not prose,
    // however the site dresses it. Site nav mentioning Premium is outside
    // .chapter-content and never reaches this check.
    const text = content.replace(/<[^>]+>/g, " ");
    if (textLen(content) < 600 && /unlock (this )?chapter|premium chapter|subscribe to (read|continue)|log ?in to (read|continue)/i.test(text)) {
      throw Object.assign(
        new Error("CrushNovel: this chapter is premium/locked and cannot be read for free"),
        { lockedChapter: true }
      );
    }
    return content;
  }
  return "";
}

export async function bodyCrushnovel(url) {
  const startedAt = Date.now();
  // Chapter links are minted on crushnovelpo.blog but the site now lives
  // on crushread.com; go straight there instead of paying the redirect
  // (and its empty-reply flakiness) on every route.
  const target = String(url).replace(
    /^https?:\/\/(?:www\.)?crushnovelpo\.blog/i,
    "https://crushread.com"
  );
  for (const route of ROUTES) {
    const left = ROUTE_BUDGET_MS - (Date.now() - startedAt);
    if (left <= 0) break;
    try {
      const r = await guardedFetch(route(target), {
        headers: { ...DEFAULT_HEADERS, Referer: "https://crushread.com/" },
        signal: AbortSignal.timeout(Math.min(ROUTE_TIMEOUT_MS, left)),
      });
      if (!r.ok) continue;
      const html = await r.text();
      const content = crushChapterFromHtml(html);
      if (content) return content;
    } catch (e) {
      if (e?.lockedChapter) throw e;
      /* walled / timed out route: next one, inside the same budget */
    }
  }
  // Every datacenter route is walled: one bounded Firecrawl attempt.
  const fcBudget = TOTAL_BUDGET_MS - (Date.now() - startedAt);
  if (fcBudget > 1_000) {
    try {
      const fc = firecrawlFetchHtml(target);
      fc.catch(() => {});
      const html = await Promise.race([
        fc,
        new Promise((_, rej) => setTimeout(
          () => rej(new Error("CrushNovel chapter timed out waiting for the browser session")),
          fcBudget
        )),
      ]);
      const content = crushChapterFromHtml(html);
      if (content) return content;
    } catch (e) {
      if (e?.lockedChapter || e?.code === "FIRECRAWL_CAP") throw e;
      /* fall through to the honest blocked error */
    }
  }
  const err = new Error(
    "CrushNovel chapter is blocked by anti-bot protection (Cloudflare challenge) on all routes — please try again"
  );
  err.blocked = true;
  err.chapterRouteBounded = true;
  throw err;
}
