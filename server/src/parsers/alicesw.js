// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { bodyGeneric } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { guardedFetch } from "../fetch/guard.js";
import { DEFAULT_HEADERS, getJson, getText, retryTocPage } from "../fetch/http.js";
import { firecrawlFetchHtml } from "../firecrawlSession.js";

// --- UUKanshu: CN raw fiction ---

// --- Shanghai Fantasy: chapter list comes from a WordPress JSON API keyed by data-cat ---
export async function tocAlicesw(url) {
  // alicesw.com rebuilt as Next.js (deployed 3 Dec 2026): the book page no
  // longer renders .mulu_list, /other/chapters/id/<id>.html 404s, and book
  // URLs moved from /novel/<id> to /books/<id> — so the old parser threw
  // "book id not found" on every book and the generic fallback returned a
  // partial, scrambled list (it silently dropped ch 1–2: the AI filter's
  // prev/next subtraction cannot restore /read/<id> links, which carry no
  // book id in the URL). The chapter list is embedded in the book page as
  // JSON: "initialChapters" (first 10) plus a "chapters" window (latest
  // 10), each entry with its /read/<id>, chapter_index and display_title.
  // A long book's middle is recovered by walking the "下一章" links from
  // the end of the first window to the start of the latest window.
  const readUrl = (id) => `https://www.alicesw.com/read/${id}`;
  const chapterObjs = (clean) => {
    const re = /"id":(\d+),"chapter_no":\d+,"book_id":\d+,"title":"((?:[^"\\]|\\.)*)","chapter_index":(\d+),"display_number":(\d+),"display_title":"((?:[^"\\]|\\.)*)"/g;
    return [...clean.matchAll(re)].map((m) => ({
      url: readUrl(m[1]),
      title: m[5].replace(/\\"/g, '"'),
      idx: Number(m[3]),
    }));
  };
  const pageTitle = (clean) => {
    const m = clean.match(/"display_title":"((?:[^"\\]|\\.)*)"/);
    return m ? m[1].replace(/\\"/g, '"') : "";
  };
  const nextLink = (doc) =>
    [...doc.querySelectorAll("a[href]")].find(
      (a) => (a.getAttribute("href") || "").startsWith("/read/") && a.textContent.trim() === "下一章"
    );

  let pageUrl = url;
  let html = await getText(pageUrl);
  let doc = parseHtml(html);
  if (/\/read\/\d+/.test(pageUrl)) {
    const bl = [...doc.querySelectorAll("a[href]")].find((a) => /^\/books\/\d+/.test(a.getAttribute("href") || ""));
    if (bl) {
      pageUrl = new URL(bl.getAttribute("href"), "https://www.alicesw.com/").href;
      html = await getText(pageUrl);
      doc = parseHtml(html);
    }
  }
  const bookTitle = (doc.querySelector("h1")?.textContent || "").trim();
  const clean = html.replace(/\\"/g, '"');
  // 22 Dec 2026: chapter pages dropped their 下一章 anchors, so the
  // gap-walk below silently returned only the 20 embedded chapters
  // (forum report 21 Dec: "only went to 20"). The site's own chapters
  // API returns the full list in one call — use it first.
  const bookId = clean.match(/"book_id":(\d+)/)?.[1];
  if (bookId) {
    // null after a second failure: fall through to embedded windows + walk.
    const api = await retryTocPage(() => getJson(`https://www.alicesw.com/api/v1/books/${bookId}/chapters`), 0);
    const rows = Array.isArray(api?.data) ? api.data : [];
    const list = rows
      .filter((c) => c && c.chapter_no && c.is_free !== false)
      .map((c) => ({ url: readUrl(c.chapter_no), title: c.display_title || c.title || `Chapter ${c.display_number || ""}`.trim() }));
    if (list.length) return list;
  }
  let out = chapterObjs(clean);
  // The JSON windows miss unnumbered extras (e.g. a 后记 epilogue, which
  // is rendered as a chapter row but is not a chapter object), so merge in
  // any /read/ row the JSON did not cover, in page order.
  const cleanAnchorTitle = (a) => {
    const span = a.querySelector('[class*="ChapterList_title"]');
    const t = (span ? span.textContent : a.textContent).trim();
    return t.replace(/\s*\d[\d,]*\s*字\s*·.*$/, "").trim();
  };
  const seen = new Map(out.map((c) => [c.url, c]));
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = a.getAttribute("href") || "";
    if (!href.startsWith("/read/")) continue;
    const title = cleanAnchorTitle(a);
    if (!title || title === "开始阅读") continue;
    const abs = new URL(href, "https://www.alicesw.com/").href;
    if (!seen.has(abs)) seen.set(abs, { url: abs, title, idx: NaN });
  }
  out = [...seen.values()];
  out.sort((a, b) => (a.idx - b.idx) || 0);
  // Fill index gaps by walking 下一章. Only long books have gaps (a short
  // book's JSON windows are contiguous), so small books cost one fetch.
  for (let g = 0; g < out.length - 1; g++) {
    const a = out[g], b = out[g + 1];
    if (!Number.isFinite(a.idx) || !Number.isFinite(b.idx) || b.idx - a.idx <= 1) continue;
    const target = b.url;
    const middle = [];
    const seenWalk = new Set(out.map((c) => c.url));
    let curHtml = await retryTocPage(() => getText(a.url), out.length);
    let reached = false;
    for (let step = 0; step < 2000; step++) {
      const nx = nextLink(parseHtml(curHtml));
      if (!nx) break;
      const nu = new URL(nx.getAttribute("href"), "https://www.alicesw.com/").href;
      if (nu === target) { reached = true; break; }
      if (seenWalk.has(nu)) break;
      const nhtml = await retryTocPage(() => getText(nu), out.length);
      const nclean = nhtml.replace(/\\"/g, '"');
      if (bookTitle && !nclean.includes(bookTitle)) break;
      middle.push({ url: nu, title: pageTitle(nclean) || "下一章", idx: NaN });
      seenWalk.add(nu);
      curHtml = nhtml;
    }
    if (!reached) throw new Error("Incomplete chapter list: the middle chapters could not be loaded — please try again");
    if (middle.length) out.splice(g + 1, 0, ...middle);
  }
  if (!out.length) throw new Error("AliceSW: no chapters found on book page");
  return out.map(({ url, title }) => ({ url, title }));
}

// --- Chapter body: the site's own web-reader ticket route (2 Jan 2027) ---
// The old route fetched the chapter API inside a Firecrawl browser session:
// scrape (waitFor 5 s, 90 s cap) + unlock interact (goto the API URL, whose
// short JSON error never passes the >1000-char unlock check, so it waits
// out nav + 15 x 1 s polls) + batched fetch with 4 s pacing. That routinely
// passed Heroku's 30 s router limit (reader HTTP 503), and a blocked error
// made fetcher.js open a SECOND session for the chapter page. The site's
// public reader JS instead: POST /api/v1/reader/ticket {ts, nonce, sig}
// (FNV-1a signature, X-Reader-Client: web-reader-1), then GET
// /api/v1/chapters/<id> with X-Reader-Token + X-Reader-Shield: 1; the body
// arrives content_encoded (base64, RC4-drop256 keyed
// "nb-rs-v1:<content_nonce>:<token>"). Verified live 2 Jan 2027 on
// /read/97901290: ticket 0.36 s + chapter 0.20 s, 3,462 chars decoded.
// Ticket is cached to 90 s before expiry (site does the same) and deduped
// in flight, so a book costs one ticket per ~18 min, not one per chapter.
const READER_CLIENT = "web-reader-1";
const DIRECT_TIMEOUT_MS = 8_000;
const FIRECRAWL_BUDGET_MS = 16_000;
let ticketCache = null; // { token, expiresAt }
let ticketInFlight = null;

export function _resetAliceswTicketCache() {
  ticketCache = null;
  ticketInFlight = null;
}

function fnv1a(str) {
  let e = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    e ^= str.charCodeAt(i) & 0xff;
    e = Math.imul(e, 0x1000193) >>> 0;
  }
  return e >>> 0;
}

function ticketSig(ts, nonce) {
  const a = fnv1a(`nb-rtk-v1:${READER_CLIENT}:${ts}:${nonce}`);
  const b = fnv1a(`nb-rtk-v1#:${nonce}:${ts}:${READER_CLIENT}:${a.toString(16)}`);
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

async function readerTicket() {
  if (ticketCache && Date.now() < ticketCache.expiresAt - 90_000) return ticketCache.token;
  if (ticketInFlight) return ticketInFlight;
  ticketInFlight = (async () => {
    const ts = Math.floor(Date.now() / 1000);
    const nonce = [...crypto.getRandomValues(new Uint8Array(8))]
      .map((b) => b.toString(16).padStart(2, "0")).join("");
    const r = await guardedFetch("https://www.alicesw.com/api/v1/reader/ticket", {
      method: "POST",
      headers: {
        ...DEFAULT_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
        "X-Reader-Client": READER_CLIENT,
        Referer: "https://www.alicesw.com/",
      },
      body: JSON.stringify({ ts, nonce, sig: ticketSig(ts, nonce) }),
      signal: AbortSignal.timeout(DIRECT_TIMEOUT_MS),
    });
    const j = await r.json().catch(() => null);
    const token = j?.data?.token || j?.token || "";
    if (!r.ok || !token) throw new Error(`AliceSW reader ticket failed (HTTP ${r.status})`);
    const expiresIn = Number(j?.data?.expires_in || j?.expires_in) || 1200;
    ticketCache = { token, expiresAt: Date.now() + expiresIn * 1000 };
    return token;
  })();
  try {
    return await ticketInFlight;
  } finally {
    ticketInFlight = null;
  }
}

/** RC4 with 256-byte drop, exactly as the site's reader decodes it. */
export function decodeAliceswContent(encoded, nonce, token) {
  const data = Buffer.from(String(encoded || ""), "base64");
  const key = Buffer.from(`nb-rs-v1:${nonce}:${token}`, "utf8");
  const s = Array.from({ length: 256 }, (_, i) => i);
  let n = 0;
  for (let i = 0; i < 256; i++) {
    n = (n + s[i] + key[i % key.length]) & 0xff;
    [s[i], s[n]] = [s[n], s[i]];
  }
  let l = 0;
  n = 0;
  const step = () => {
    l = (l + 1) & 0xff;
    n = (n + s[l]) & 0xff;
    [s[l], s[n]] = [s[n], s[l]];
    return s[(s[l] + s[n]) & 0xff];
  };
  for (let i = 0; i < 256; i++) step();
  const out = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) out[i] = data[i] ^ step();
  return out.toString("utf8");
}

function chapterHtml(content) {
  return /<p[\s>]/i.test(content)
    ? content
    : content.split(/\n{2,}|\r\n\r\n/).map((t) => `<p>${t.trim()}</p>`).join("");
}

async function bodyAliceswDirect(id) {
  const token = await readerTicket();
  const r = await guardedFetch(`https://www.alicesw.com/api/v1/chapters/${id}`, {
    headers: {
      ...DEFAULT_HEADERS,
      Accept: "application/json",
      "X-Reader-Token": token,
      "X-Reader-Shield": "1",
      Referer: `https://www.alicesw.com/read/${id}`,
    },
    signal: AbortSignal.timeout(DIRECT_TIMEOUT_MS),
  });
  const j = await r.json().catch(() => null);
  const d = j?.data || j;
  if (r.status === 403 && /READER_TICKET/.test(JSON.stringify(j || ""))) {
    ticketCache = null; // stale ticket: next chapter re-mints instead of looping
    throw new Error("AliceSW reader ticket refused");
  }
  // Guest login wall (2 Jan 2027, books/594021): guests read only the
  // first N chapters; the rest answer 401 GUEST_LOGIN_REQUIRED with
  // guest_free_chapters=N, no can_read, chapter.is_free still true
  // (free after a free login, not paid). Classify locked so the job
  // packs the readable chapters instead of burning a Firecrawl session
  // per chapter and dying as "anti-bot" (13 consecutive failures).
  const guestLimit = j?.guest_free_chapters ?? d?.guest_free_chapters;
  if (r.status === 401 && (j?.code === "GUEST_LOGIN_REQUIRED" || d?.code === "GUEST_LOGIN_REQUIRED" || guestLimit != null)) {
    throw Object.assign(
      new Error(`AliceSW: guest reading stops after the first ${guestLimit ?? "few"} chapters — the rest require a free AliceSW login`),
      { lockedChapter: true, loginRequired: true }
    );
  }
  if (!r.ok || !d) throw new Error(`AliceSW chapter API failed (HTTP ${r.status})`);
  // Premium exclusion: a chapter the guest reader cannot read ships its
  // lock state, never a teaser. TOC already filters is_free === false;
  // this catches a directly pasted paid chapter URL too.
  if (d.can_read === false || (d.chapter?.is_free === false && d.can_read !== true)) {
    throw Object.assign(
      new Error("AliceSW: this chapter is paid/locked and cannot be read for free"),
      { lockedChapter: true }
    );
  }
  let content = d.content || "";
  if (!content && d.content_encoded && d.content_nonce) {
    content = decodeAliceswContent(d.content_encoded, d.content_nonce, token);
  }
  if (content.replace(/<[^>]+>/g, "").trim().length <= 20) {
    throw new Error("AliceSW chapter API returned no readable text");
  }
  return chapterHtml(content);
}

export async function bodyAlicesw(url) {
  const id = url.match(/\/read\/(\d+)/)?.[1];
  if (!id) return bodyGeneric(url, ".read-content, .j_readContent");
  try {
    return await bodyAliceswDirect(id);
  } catch (e) {
    if (e?.lockedChapter || e?.code === "FIRECRAWL_CAP") throw e;
    // Direct route refused (e.g. datacenter IP): one bounded Firecrawl
    // session attempt. The race caps the reader wait well under Heroku's
    // 30 s router limit; a session still opening keeps warming in the
    // background for the next chapter. chapterRouteBounded tells
    // fetcher.js not to open a second session or sweep the generic ladder.
    const apiUrl = `https://www.alicesw.com/api/v1/chapters/${id}`;
    let raw = "";
    try {
      const fc = firecrawlFetchHtml(apiUrl);
      fc.catch(() => {});
      raw = await Promise.race([
        fc,
        new Promise((_, rej) => setTimeout(
          () => rej(new Error("AliceSW chapter timed out waiting for the browser session")),
          FIRECRAWL_BUDGET_MS
        )),
      ]);
    } catch (fcErr) {
      if (fcErr?.code === "FIRECRAWL_CAP") throw fcErr;
      raw = "";
    }
    if (raw) {
      try {
        const j = JSON.parse(raw);
        const d = j?.data || j;
        if (d?.can_read === false) {
          throw Object.assign(
            new Error("AliceSW: this chapter is paid/locked and cannot be read for free"),
            { lockedChapter: true }
          );
        }
        const content = d?.content || d?.body || d?.text || "";
        if (content && content.replace(/<[^>]+>/g, "").trim().length > 20) {
          return chapterHtml(content);
        }
      } catch (parseErr) {
        if (parseErr?.lockedChapter) throw parseErr;
        /* not JSON: fall through */
      }
      if (raw.replace(/<[^>]+>/g, "").trim().length > 500 && !/READER_TICKET/.test(raw)) return raw;
    }
    const err = new Error(
      "AliceSW chapter text requires a browser reader ticket and the direct reader route was refused — please try again"
    );
    err.blocked = true;
    err.chapterRouteBounded = true;
    throw err;
  }
}
