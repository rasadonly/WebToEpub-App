// Potions and Snitches (potionsandsnitches.org): an eFiction archive
// under /fanfiction/, but its chapter addresses use chapid= (the
// chapter row id), not the chapter= number the shared eFiction parser
// reads — viewstory.php?sid=1151&chapid=1511. Fed to tocEfiction, a
// story page yields no chapter links and a chapter page falls into the
// one-shot fallback, silently shipping a single chapter. This parser
// reads the chapid list itself; prose is the usual eFiction #story.
//
// The host sits behind a Cloudflare managed challenge ("Just a
// moment...") on every server route checked 2 Jan 2027 — story,
// chapter, printable, search.php, rss.php, www and apex, direct and
// through the public proxies. There is no public API/RSS/mobile route
// around it, so a walled fetch fails bounded and honest (blocked)
// instead of churning; if a peer/browser route ever answers, the
// chapid parsing below is what makes the book complete. The archive
// is free (no premium chapters); age/warning gates are per-story and
// harvested like the rest of the eFiction family.
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";
import { efictionGate } from "./efiction.js";

export const POTIONS_ORIGIN = "https://potionsandsnitches.org";
const STORY_PATH = "/fanfiction/viewstory.php";

const walled = (cause) =>
  Object.assign(
    new Error(
      "Potions and Snitches is behind a Cloudflare browser check on " +
        "every server route, so this story cannot be converted " +
        "server-side right now. Open it in your browser to read it there."
    ),
    { blocked: true, cause }
  );

/** Bounded fetch that turns a bot wall into the honest error above. */
async function potionsFetch(url) {
  try {
    return await smartGetText(url, 7000, 20000);
  } catch (e) {
    if (e?.status === 404) throw e;
    // Wall, deadline or route failure: one bounded attempt, then the
    // honest error (the biquge precedent for CF-walled hosts).
    throw walled(e);
  }
}

export function potionsSid(url) {
  const m = String(url || "").match(/[?&]sid=(\d+)/);
  return m ? m[1] : null;
}

const NAV_LABELS = new Set([
  "-", "+", "next", "previous", "chapter", "story", "chapter or story",
  "text size", "printable", "reviews", "index",
]);

/** Chapter list from a story page: chapid links in document order
 * (the archive's own order), deduped. Select-menu options are only a
 * fallback, and only when their values are chapid-sized ids carried
 * in a chapid-bearing value — a bare small number is a chapter
 * position on other skins and must not be guessed into a chapid. */
export function potionsChapterLinks(doc, sid) {
  const seen = new Set();
  const out = [];
  const push = (chapid, title) => {
    if (!chapid || seen.has(chapid)) return;
    seen.add(chapid);
    out.push({
      url: `${POTIONS_ORIGIN}${STORY_PATH}?sid=${sid}&chapid=${chapid}`,
      title: title || `Chapter ${out.length + 1}`,
    });
  };
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = (a.getAttribute("href") || "").replace(/&amp;/g, "&");
    if (!href.includes("viewstory.php") || href.includes("action=printable")) continue;
    const m = href.match(/[?&]sid=(\d+)[^#]*[?&]chapid=(\d+)/) ||
      href.match(/[?&]chapid=(\d+)[^#]*[?&]sid=(\d+)/);
    if (!m) continue;
    const [aSid, chapid] = href.indexOf("sid=") < href.indexOf("chapid=")
      ? [m[1], m[2]]
      : [m[2], m[1]];
    if (aSid !== String(sid)) continue;
    const title = (a.textContent || "").replace(/\s+/g, " ").trim();
    if (NAV_LABELS.has(title.toLowerCase())) continue;
    push(chapid, title);
  }
  if (!out.length) {
    for (const o of doc.querySelectorAll("select[name=chapter] option, select[name=chapid] option")) {
      const val = (o.getAttribute("value") || "").trim();
      const vm = val.match(/chapid=(\d+)/);
      if (!vm) continue;
      const title = (o.textContent || "").replace(/\s+/g, " ").trim()
        .replace(/^\d+\.\s*/, "");
      push(vm[1], title);
    }
  }
  return out;
}

export async function tocPotionsandsnitches(url) {
  const sid = potionsSid(url);
  if (!sid) throw new Error("Potions and Snitches: no story id (sid) in URL");
  let gate = "";
  try {
    for (const [k, v] of new URL(url).searchParams) {
      if (k === "warning" || k === "ageconsent") gate += `&${k}=${v}`;
    }
  } catch { /* sid already read from the raw string */ }
  const base = `${POTIONS_ORIGIN}${STORY_PATH}?sid=${sid}`;
  let html = await potionsFetch(base + gate);
  let links = potionsChapterLinks(parseHtml(html), sid);
  if (!links.length && !gate) {
    // Warning interstitial: harvest this story's own gate and retry once.
    gate = efictionGate(html, sid);
    if (gate) {
      html = await potionsFetch(base + gate);
      links = potionsChapterLinks(parseHtml(html), sid);
    }
  }
  if (!links.length) {
    // One-shot: the story page itself carries the prose.
    const prose = extractWithSelector(parseHtml(html), "#story");
    if (prose.replace(/<[^>]+>/g, "").trim().length >= 200) {
      links = [{ url: base, title: "Chapter 1" }];
    }
  }
  if (!links.length) throw new Error("Potions and Snitches: no chapters found");
  if (gate) {
    links = links.map((e) => ({
      url: /[?&](warning|ageconsent)=/.test(e.url) ? e.url : e.url + gate,
      title: e.title,
    }));
  }
  return links;
}

export async function bodyPotionsandsnitches(chapterUrl) {
  const sid = potionsSid(chapterUrl);
  const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
  let raw = await potionsFetch(chapterUrl);
  let html = extractWithSelector(parseHtml(raw), "#story");
  if ((!html || textLen(html) < 20) && sid && !/[?&](warning|ageconsent)=/.test(chapterUrl)) {
    const gate = efictionGate(raw, sid);
    if (gate) {
      raw = await potionsFetch(chapterUrl + gate);
      html = extractWithSelector(parseHtml(raw), "#story");
    }
  }
  if (!html || textLen(html) < 20) {
    if (sid && efictionGate(raw, sid)) {
      throw Object.assign(
        new Error("This story is behind the site's age/warning confirmation and the chapter could not be opened server-side — open it in your browser to confirm, then try again."),
        { restricted: true }
      );
    }
    throw new Error("Potions and Snitches: chapter prose not found");
  }
  return html;
}
