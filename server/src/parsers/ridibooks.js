// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { PROXIES, buildUrl, httpGet, looksLikeChallenge } from "../fetch/http.js";

// ---- Ridibooks (ridibooks.com) ----
// Ridi is a Next.js app. A series page (ridibooks.com/books/{seriesId})
// server-renders the book header and the first episodes into __NEXT_DATA__
// (the riGrid cells); the remaining episodes come from the site's public
// GraphQL API (api.ridibooks.com/graphql), paged 100 at a time. Chapter
// text comes from the web viewer: POST /api/web-viewer/generate returns
// signed spine files ({value: html}). Free episodes work anonymously;
// paid episodes answer INVALID_ACCESS and app-only titles answer
// BOOK_NOT_SUPPORTED_ON_WEB_VIEWER — both fail with a clear error.
export const RIDI_GQL = "https://api.ridibooks.com/graphql";

export const RIDI_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";

// Ridi refuses direct requests from datacenter IPs (HTTP 403 on the web
// hosts, a Cloudflare challenge on the API host), so the series page is
// fetched through the shared httpGet proxy cascade and the JSON POSTs go
// through the proxy pool, the same reader-API pattern used elsewhere.
export const RIDI_API_HEADERS = {
  "User-Agent": RIDI_UA,
  Accept: "application/json",
  // Apollo Server's CSRF guard: carried so the call passes even if a proxy
  // rewrites the Content-Type on the way.
  "Apollo-Require-Preflight": "true",
  "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8,en;q=0.7",
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-origin",
  "Sec-Ch-Ua": '"Chromium";v="126", "Google Chrome";v="126", "Not-A.Brand";v="99"',
  "Sec-Ch-Ua-Mobile": "?0",
  "Sec-Ch-Ua-Platform": '"Windows"',
};

// POST JSON to a Ridi endpoint through the proxy pool (direct first),
// remembering the route that last answered so a long conversion does not
// re-probe the blocked direct route for every chapter.
export let ridiRoute = 0;

export async function ridiPostJson(target, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  let lastErr = null;
  for (let n = 0; n < PROXIES.length; n++) {
    const idx = (ridiRoute + n) % PROXIES.length;
    const routeName =
      idx === 0 ? "direct" : new URL(PROXIES[idx]).hostname;
    const t0 = Date.now();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 25000);
      let res;
      try {
        res = await fetch(buildUrl(PROXIES[idx], target), {
          method: "POST",
          headers: {
            ...RIDI_API_HEADERS,
            "Content-Type": "application/json",
            ...extraHeaders,
          },
          body,
          signal: ctrl.signal,
        });
      } finally {
        clearTimeout(timer);
      }
      const text = await res.text();
      if (!res.ok) {
        console.log(
          `[ridi] route ${routeName} -> HTTP ${res.status} in ${Date.now() - t0}ms: ${text.slice(0, 120).replace(/\s+/g, " ")}`
        );
        lastErr = new Error(`Ridibooks HTTP ${res.status}`);
        continue;
      }
      if (looksLikeChallenge(text)) {
        console.log(
          `[ridi] route ${routeName} -> challenge page in ${Date.now() - t0}ms`
        );
        lastErr = new Error("Ridibooks: Cloudflare challenge");
        continue;
      }
      let json = null;
      try {
        json = JSON.parse(text);
      } catch {
        /* not JSON — try the next route */
      }
      if (!json) {
        console.log(
          `[ridi] route ${routeName} -> non-JSON in ${Date.now() - t0}ms: ${text.slice(0, 120).replace(/\s+/g, " ")}`
        );
        lastErr = new Error("Ridibooks: non-JSON response");
        continue;
      }
      console.log(
        `[ridi] route ${routeName} -> OK in ${Date.now() - t0}ms`
      );
      ridiRoute = idx;
      return json;
    } catch (e) {
      console.log(
        `[ridi] route ${routeName} -> threw in ${Date.now() - t0}ms: ${e.message}`
      );
      lastErr = e;
    }
  }
  throw lastErr || new Error("Ridibooks request failed on every route");
}

export async function ridiGql(query, variables) {
  const json = await ridiPostJson(
    RIDI_GQL,
    { query, variables },
    { Origin: "https://ridibooks.com", Referer: "https://ridibooks.com/" }
  );
  if (json.errors && json.errors.length)
    throw new Error(
      `Ridibooks API: ${json.errors[0].message || "unknown error"}`
    );
  return json.data;
}

export function ridiSeriesId(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const id = parts[0] === "books" ? parts[1] : null;
  if (!id || !/^\d+$/.test(id))
    throw new Error(
      "Ridibooks: could not read the book id from the URL — paste a series page like https://ridibooks.com/books/3302009326"
    );
  return id;
}

// Fetch the series page once and pull the SSR'd riGrid cells out of
// __NEXT_DATA__: the header (title / author / cover) and the episode-list
// cell (first episodes + the cell id the GraphQL pager needs).
export async function ridiSeriesPage(seriesId) {
  const res = await httpGet(
    `https://ridibooks.com/books/${seriesId}`,
    {},
    25000
  );
  if (!res.ok) throw new Error(`Ridibooks: series page HTTP ${res.status}`);
  const html = await res.text();
  const m = html.match(
    /<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/
  );
  if (!m)
    throw new Error(
      "Ridibooks: the series page did not contain its data block (has the layout changed?)"
    );
  let data;
  try {
    data = JSON.parse(m[1]);
  } catch {
    throw new Error("Ridibooks: could not parse the series page data");
  }
  const cells =
    (data &&
      data.props &&
      data.props.pageProps &&
      data.props.pageProps.sectionProps &&
      data.props.pageProps.sectionProps.gridQuery &&
      data.props.pageProps.sectionProps.gridQuery.riGrid &&
      data.props.pageProps.sectionProps.gridQuery.riGrid.grid &&
      data.props.pageProps.sectionProps.gridQuery.riGrid.grid.cells) ||
    [];
  let header = null;
  let episodeCell = null;
  let episodeCellId = null;
  for (const c of cells) {
    if (c.type === "BookDetailHomeHeader")
      header = c.cell__BookDetailHomeHeader || null;
    if (c.type === "BookDetailHomeEpisodeBookList") {
      episodeCell = c.cell__BookDetailHomeEpisodeBookList || null;
      episodeCellId = c.id || null;
    }
  }
  return { header, episodeCell, episodeCellId, html };
}

// (unused GraphQL query kept with the Ridibooks parser — zero loss)
export const RIDI_EPISODE_QUERY = `query BookDetailHomeEpisodeBooksPagination($id: UUID!, $context: BookDetailHomeEpisodeBookListCellContext!) {
  riGrid { cells { bookDetailHome { episodeBookListCell(id: $id, context: $context) { cell {
    books { bookId title price { sellingPrice } }
    pagination { nextPage { order offset limit } }
    seriesId
  } } } } } }`;

