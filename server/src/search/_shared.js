// Shared search helpers (Step 9, 26 Dec 2026): eFiction + WordPress
// catalogue search, moved verbatim from fetcher.js.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { DEFAULT_HEADERS, PROXIES, buildUrl, decodeBodyText, smartGetText } from "../fetch/http.js";

/** Keep a site's whole catalogue in memory. `load` returns { list, complete };
 *  a catalogue with missing pages is used once but never kept. Searches that
 *  arrive during a load share it. */
export function cachedCatalogue(load, ttlMs = 6 * 60 * 60 * 1000) {
  let kept = null;
  let loading = null;
  return async () => {
    if (kept && Date.now() - kept.at < ttlMs) return kept.list;
    loading ||= load()
      .then(({ list, complete }) => {
        if (complete) kept = { list, at: Date.now() };
        return list;
      })
      .finally(() => { loading = null; });
    return loading;
  };
}

export const plain = (s) => String(s || "").normalize("NFKD").replace(/[\u0300-\u036f'’‘`]/g, "").toLowerCase()
  .replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();

/** A test for "this title has every word of the query", ignoring case,
 *  accents and punctuation. */
export function wordMatcher(query) {
  const words = plain(query).split(" ").filter(Boolean);
  return (text) => {
    const hay = plain(text);
    return words.length > 0 && words.every((w) => hay.includes(w));
  };
}

// --- wpd.my 34-site searches (6 Dec 2026) ---
// eFiction POST search (9 sites): the Lovable proxy ignores POST bodies,
// so search POSTs DIRECTLY (like searchReadNovel), never via smartGetText.
// Results are distinct viewstory.php?sid= links; age-gated stories link
// via a javascript:confirm href embedding the same URL with
// &warning=/&ageconsent= params, which are kept on the result URL.
export function efictionSearchResults(html, searchUrl, limit) {
  const doc = parseHtml(html);
  const sU = new URL(searchUrl);
  const dir = sU.pathname.slice(0, sU.pathname.lastIndexOf("/") + 1);
  const out = [];
  const seen = new Set();
  for (const a of doc.querySelectorAll("a[href]")) {
    const raw = (a.getAttribute("href") || "").trim();
    const sidM = raw.match(/viewstory\.php\?sid=(\d+)/);
    if (!sidM) continue;
    const sid = sidM[1];
    if (seen.has(sid)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) continue;
    const gate = [];
    for (const gm of raw.matchAll(/(?:^|[?&]|&amp;)(warning|ageconsent)=([^"'&\s;]+)/g)) {
      gate.push(`${gm[1]}=${gm[2]}`);
    }
    const abs = `${sU.origin}${dir}viewstory.php?sid=${sid}${gate.length ? "&" + gate.join("&") : ""}`;
    seen.add(sid);
    out.push({ title, url: abs, chapters: 0, author: "", language: "", source: "" });
    if (out.length >= limit) break;
  }
  return out;
}

export async function efictionSearchPost(origin, searchPath, params, limit) {
  const body = new URLSearchParams(params).toString();
  const target = `${origin}${searchPath}`;
  const headers = {
    ...DEFAULT_HEADERS,
    "Content-Type": "application/x-www-form-urlencoded",
    Referer: `${origin}/`,
    Origin: origin,
  };
  // Direct first; on a non-OK status or fetch error, retry through the
  // proxy pool (the Lovable proxy ignores POST bodies, so it is skipped).
  // Sycophanthex hosts intermittently 403 the dyno IP on POST (lumos
  // 403s even plain GETs at times) — the proxy routes use a different
  // egress IP. A valid empty result (nonsense query) is a 200 and is
  // returned as-is, never retried.
  const routes = ["", ...PROXIES.filter((p) => p && !p.includes("lovable"))];
  let lastErr = null;
  for (let i = 0; i < routes.length; i++) {
    try {
      const res = await fetch(buildUrl(routes[i], target), {
        method: "POST",
        headers,
        body,
        redirect: "follow",
        signal: AbortSignal.timeout(i === 0 ? 45000 : 20000),
      });
      if (!res.ok) {
        lastErr = new Error(`eFiction search failed: HTTP ${res.status}`);
        continue;
      }
      return efictionSearchResults((await decodeBodyText(res)).text, target, limit);
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("eFiction search failed");
}

// Shared WordPress search (GET /?s=...): results are <article> cards; the
// title link is the story/post link. Used by pmdfanfiction, touchfluffytail
// and trekfanfiction (verified live 2026-12-06).
export async function wordpressSearch(origin, query, limit) {
  const q = String(query || "").trim();
  if (!q) return [];
  const html = await smartGetText(`${origin}/?s=${encodeURIComponent(q)}`, 7000, 17000);
  const doc = parseHtml(html);
  const out = [];
  const seen = new Set();
  const push = (a) => {
    if (!a) return;
    let raw = unwrapProxyUrl(a.getAttribute("href") || "");
    if (!raw) return;
    if (raw.startsWith("/")) raw = origin + raw;
    if (!raw.startsWith(origin)) return;
    if (/\/(category|tag|author|page|feed)\//.test(raw)) return;
    if (raw.includes("#")) raw = raw.split("#")[0]; // drop #respond anchors
    if (seen.has(raw)) return;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (!title) return;
    seen.add(raw);
    out.push({ title, url: raw, chapters: 0, author: "", language: "", source: "" });
  };
  for (const art of doc.querySelectorAll("article")) {
    const a =
      art.querySelector("h2 a[href], h1 a[href], .entry-title a[href]") ||
      art.querySelector("a[href]");
    push(a);
    if (out.length >= limit) return out;
  }
  if (!out.length) {
    // Themes that don't wrap results in <article> (trekfanfiction): the
    // result titles are h2 links.
    for (const a of doc.querySelectorAll("h2 a[href], .entry-title a[href]")) {
      push(a);
      if (out.length >= limit) break;
    }
  }
  return out;
}
