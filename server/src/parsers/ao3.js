// Archive of Our Own (archiveofourown.org) via its official download
// endpoint (30 Dec 2026). The works/chapter pages bot-wall datacenter
// IPs (429 "bot servers are currently overloaded" from this server),
// which is why AO3 conversion used to die chapter by chapter. The
// download subdomain answers cleanly instead:
//
//   https://download.archiveofourown.org/downloads/{workId}/{slug}.html
//
// Verified live 30 Dec 2026 on work 84942966 (29 chapters, ~1 MB,
// ~2 s): the slug is ignored for .html (any name works) and no
// updated_at parameter is needed, so the URL is constructible from
// the work id alone — no works-page fetch required. (The .epub
// variant needs the exact slug + updated_at, which only the walled
// works page knows; .html carries the same text and splits cleanly,
// so .html is the route.) One fetch returns the whole work: preface
// meta (title/byline/summary), then per chapter a div.meta.group
// heading ("Chapter N: Title") + notes, the chapter div.userstuff,
// and optional div.meta#endnotesN. TOC, meta and every chapter body
// are served from that single download, cached per work so a job
// never re-downloads it chapter by chapter.
//
// Restricted (registered-users-only) works have no public download:
// the endpoint 404s, and we surface that honestly instead of falling
// back to the walled works page. Series URLs are not a single work
// and are rejected with a pointer to paste a work link.
import { parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

export const AO3_RESTRICTED =
  "This AO3 work can't be downloaded publicly — it is restricted to registered AO3 users, deleted, or the link is wrong. Public works convert fine; restricted ones need an AO3 account, so we can't fetch them.";

export function ao3WorkId(url) {
  let u;
  try {
    u = new URL(String(url || ""));
  } catch {
    return null;
  }
  if (!/(^|\.)archiveofourown\.org$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/\/(?:works|downloads)\/(\d+)(?:\/|$)/);
  return m ? m[1] : null;
}

export function ao3DownloadUrl(workId) {
  return `https://download.archiveofourown.org/downloads/${workId}/work.html`;
}

const text = (el) => (el?.textContent || "").replace(/\s+/g, " ").trim();

// Split one downloaded work HTML into meta + chapters. Pure, so the
// tests can pin the exact AO3 download markup.
export function ao3ParseWork(html, workId) {
  const doc = parseHtml(html);
  const chaptersRoot = doc.querySelector("#chapters");
  if (!chaptersRoot) {
    const err = new Error(AO3_RESTRICTED);
    err.restricted = true;
    err.lockedChapter = true;
    throw err;
  }
  const preface = doc.querySelector("#preface .meta") || doc.querySelector("#preface");
  const title = text(preface?.querySelector("h1")) || "Untitled";
  const authors = [...(preface?.querySelectorAll('a[rel="author"]') || [])]
    .map((a) => text(a))
    .filter(Boolean);
  // Summary is the blockquote after the "Summary" label in the preface.
  let description = "";
  for (const p of preface?.querySelectorAll("p") || []) {
    if (text(p) === "Summary") {
      description = text(p.nextElementSibling);
      break;
    }
  }

  const chapters = [];
  let current = null;
  for (const node of chaptersRoot.children) {
    const cls = node.getAttribute?.("class") || "";
    const heading = node.querySelector?.("h2.heading");
    if (heading && /\bmeta\b/.test(cls)) {
      current = { title: text(heading), parts: [] };
      chapters.push(current);
      const notes = node.querySelector("blockquote");
      if (notes) current.parts.push(`<blockquote>${notes.innerHTML}</blockquote>`);
    } else if (/^endnotes\d+$/.test(node.getAttribute?.("id") || "")) {
      const notes = node.querySelector("blockquote");
      if (current && notes)
        current.parts.push(`<p><em>Chapter End Notes</em></p><blockquote>${notes.innerHTML}</blockquote>`);
    } else if (/\buserstuff\b/.test(cls)) {
      if (!current) {
        // Single-chapter work: no chapter heading, the body stands alone.
        current = { title, parts: [] };
        chapters.push(current);
      }
      current.parts.push(node.innerHTML);
    }
  }
  const out = chapters
    .map((c) => ({
      title: c.title || title,
      html: c.parts.join("\n").replace(/<a[^>]*class="[^"]*endnote-link[^"]*"[^>]*>[\s\S]*?<\/a>/gi, ""),
    }))
    .filter((c) => c.html.replace(/<[^>]+>/g, "").trim().length > 0);
  if (!out.length) {
    const err = new Error(AO3_RESTRICTED);
    err.restricted = true;
    err.lockedChapter = true;
    throw err;
  }
  return {
    workId,
    meta: { title, author: [...new Set(authors)].join(", "), cover: "", description },
    chapters: out,
  };
}

// One download per work per job: TOC + meta + all chapter bodies share
// it. In-flight promises are shared too, so parallel chapter fetches
// never stampede AO3. Small bounded cache — a work can be megabytes.
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 6;
const cache = new Map(); // workId -> { at, promise }

export function ao3Work(workId) {
  const hit = cache.get(workId);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.promise;
  const promise = (async () => {
    let html;
    try {
      html = await smartGetText(ao3DownloadUrl(workId), 45000, 90000);
    } catch (e) {
      if (e?.status === 404) {
        const err = new Error(AO3_RESTRICTED);
        err.restricted = true;
        err.lockedChapter = true;
        throw err;
      }
      if (e?.status === 429 || e?.blocked) {
        const err = new Error(
          "AO3 is rate-limiting downloads from the server right now — please try again in a few minutes."
        );
        err.blocked = true;
        throw err;
      }
      throw e;
    }
    return ao3ParseWork(html, workId);
  })();
  cache.set(workId, { at: Date.now(), promise });
  while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
  promise.catch(() => {
    if (cache.get(workId)?.promise === promise) cache.delete(workId);
  });
  return promise;
}

function requireWorkId(url) {
  const id = ao3WorkId(url);
  if (id) return id;
  let path = "";
  try {
    path = new URL(String(url || "")).pathname;
  } catch { /* fall through */ }
  if (/\/series\/\d+/.test(path)) {
    const err = new Error(
      "That is an AO3 series link, not a single work — paste the link of one work in the series and it will convert."
    );
    err.restricted = true;
    throw err;
  }
  const err = new Error(AO3_RESTRICTED);
  err.restricted = true;
  err.lockedChapter = true;
  throw err;
}

export async function tocAo3(tocUrl) {
  const workId = requireWorkId(tocUrl);
  const work = await ao3Work(workId);
  return work.chapters.map((c, i) => ({
    url: `${ao3DownloadUrl(workId)}#chapter-${i + 1}`,
    title: c.title,
  }));
}

export async function bodyAo3(chapterUrl) {
  const workId = requireWorkId(chapterUrl);
  const m = String(chapterUrl).match(/#chapter-(\d+)$/);
  const work = await ao3Work(workId);
  const idx = m ? Number(m[1]) - 1 : 0;
  const chapter = work.chapters[idx];
  if (!chapter) {
    const err = new Error(`AO3 work ${workId} has no chapter ${idx + 1} in its download.`);
    err.status = 404;
    throw err;
  }
  return chapter.html;
}

export async function ao3Meta(tocUrl) {
  const workId = ao3WorkId(tocUrl);
  if (!workId) return null;
  const work = await ao3Work(workId);
  return work.meta;
}
