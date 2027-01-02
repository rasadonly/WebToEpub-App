// SnoutAndCo (snoutandco.ca): the JS directory is backed by a static
// JSON index per book: /{folder}/chapters.json; chapter prose lives in
// plain-text files at /{folder}/chapters/{filename}.
//
// Verified live 2 Jan 2027 from this VM: both book indexes answer in
// ~0.4 s on www and bare host alike (mute: 80 chapters, notafish: 174),
// and chapter .txt files in ~0.8 s. The production failure was ours:
// the old parser fetched with NO timeout and no alternate route, so one
// hung connection held the TOC stream for the full 120 s (step0 retest,
// both books), and a folder-less address returned [] — which sent the
// generic fallback crawling the home page for 139 s (408 run). Every
// fetch here is now bounded (8 s), tries the other host spelling once
// and then a peer backend once (Heroku's egress gets 0 chapters where
// Northflank reads all 174, 2 Jan 2027), and a non-book address fails
// honestly at once (restricted, so no generic crawl). Search: this is
// a small translation site, so per the
// house rule its books belong in search/bookList.json, not a per-site
// search function — the home page statically lists 18 books as
// directory.html?book=…&folder=… links (verified 2 Jan 2027).
import { guardedFetch } from "../fetch/guard.js";
import { DEFAULT_HEADERS, looksLikeChallenge, peerFetchText } from "../fetch/http.js";

const FETCH_TIMEOUT_MS = 8_000;
const FOLDER_RE = /^[a-z0-9][a-z0-9_-]*$/i;
const FILE_RE = /^[a-z0-9][a-z0-9._-]*\.txt$/i;

function restrictedError(message) {
  return Object.assign(new Error(message), { restricted: true });
}

/** The same address on the other host spelling (www <-> bare). */
function alternateHost(url) {
  const u = new URL(url);
  u.hostname = u.hostname.startsWith("www.")
    ? u.hostname.slice(4)
    : `www.${u.hostname}`;
  return u.href;
}

/**
 * Bounded text fetch: the address as given, then the other host
 * spelling, then one peer-backend fetch (our second egress — Heroku's
 * egress returns nothing for this host while Northflank reads the full
 * index, 2 Jan 2027). A peer that answers nothing (or with a challenge
 * page) changes nothing: a 404 on both spellings stays an honest HTTP
 * 404, a hang an honest "did not answer", never an unbounded wait.
 */
async function fetchTextBounded(url) {
  let lastErr = null;
  for (const target of [url, alternateHost(url)]) {
    try {
      const r = await guardedFetch(target, {
        headers: DEFAULT_HEADERS,
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (r.ok) return await r.text();
      lastErr = Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
      if (r.status !== 404 && r.status < 500) break; // a real refusal, not a dead host
    } catch (e) {
      lastErr = e?.name === "TimeoutError" || e?.name === "AbortError"
        ? new Error("Snout and Co did not answer in time — please try again")
        : e;
    }
  }
  const peerText = await peerFetchText(url).catch(() => null);
  if (peerText && !looksLikeChallenge(peerText)) return peerText;
  throw lastErr || new Error("Snout and Co could not be reached");
}

/** Book folder from any address shape the site mints, or null. */
function folderFromUrl(u) {
  const fromQuery = u.searchParams.get("folder");
  if (fromQuery) return fromQuery;
  // /{folder}/chapters/{file} and /{folder}/ (but not site pages)
  const m = u.pathname.match(/^\/([a-z0-9][a-z0-9_-]*)(?:\/chapters\/[^/]+)?\/?$/i);
  if (m && !/^(directory|chapter|index)\.html$/i.test(m[1])) return m[1];
  return null;
}

export async function tocSnoutAndCo(startUrl) {
  const u = new URL(startUrl);
  const folder = folderFromUrl(u);
  if (!folder || !FOLDER_RE.test(folder)) {
    throw restrictedError(
      "Snout and Co: paste a book's directory address (it carries ?folder=…), not the home page"
    );
  }
  const text = await fetchTextBounded(`${u.origin}/${folder}/chapters.json`);
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    throw new Error("Snout and Co: the chapter list for this book came back unreadable");
  }
  const out = [];
  const seen = new Set();
  for (const c of Array.isArray(j?.chapters) ? j.chapters : []) {
    // Filenames come from the site's JSON: keep them plain .txt names,
    // never paths — extras/art entries and duplicates stay out.
    const filename = String(c?.filename || "").split("/").pop();
    if (!FILE_RE.test(filename) || seen.has(filename)) continue;
    seen.add(filename);
    out.push({
      url: `${u.origin}/${folder}/chapters/${encodeURIComponent(filename)}`,
      title: c.title || filename,
    });
  }
  if (!out.length) {
    throw restrictedError("Snout and Co: no chapters found for this book");
  }
  return out;
}

export async function bodySnoutAndCo(url) {
  const u = new URL(url);
  if (!/(^|\.)snoutandco\.ca$/i.test(u.hostname)) {
    throw restrictedError("Snout and Co: that chapter address is not on snoutandco.ca");
  }
  // Legacy chapter.html?folder=…&chapter=….txt addresses name the same
  // plain-text file the TOC mints directly.
  const folder = u.searchParams.get("folder");
  const chapter = u.searchParams.get("chapter");
  let target = url;
  if (folder && chapter && FOLDER_RE.test(folder) && FILE_RE.test(chapter)) {
    target = `${u.origin}/${folder}/chapters/${encodeURIComponent(chapter)}`;
  }
  const text = await fetchTextBounded(target);
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const paras = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  if (!paras.length) throw new Error("Snout and Co: this chapter file is empty");
  return `<div>${paras.map((p) => `<p>${esc(p)}</p>`).join("")}</div>`;
}
