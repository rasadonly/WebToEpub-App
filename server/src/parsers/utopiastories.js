// UtopiaStories (GaggedUtopia's Story Archive): since Feb 2022 the site is
// a static HTTrack mirror of the old ASP archive, served from the apex
// host only (www does not answer). The old dynamic addresses
//   /code/show_story.asp?recid=N   and   /code/show_story.asp/recid/N
// 403/404 on every server route, but mirrored stories live at
//   /code/show_story/recid/N.html       (linked from home.html)
//   /code/show_story.asp/recid/N.html   (linked from stories.html)
// Verified live 2 Jan 2027: recid 10039 answers at both spellings and
// recid 86902 at the .asp spelling; the mirror is partial, so a recid
// that was never crawled (e.g. 7, 70410) 404s at both and must fail
// honestly instead of churning the fetch ladder. Stories are free, one
// page each; there is no premium tier to exclude. Never fetch / (18+
// splash) or home.html as a story.
import { parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { guardedFetch } from "../fetch/guard.js";
import { decodeBodyText } from "../fetch/http.js";

export const UTOPIA_ORIGIN = "https://utopiastories.com";

/** The recid in any spelling of a story address, or null. */
export function utopiastoriesRecid(url) {
  const s = String(url || "");
  const m =
    s.match(/[?&]recid=(\d+)/i) ||
    s.match(/\/recid\/(\d+)(?:\.html)?(?:[/?#]|$)/i);
  return m ? m[1] : null;
}

/** Static-mirror addresses for a recid, in the order to try them. */
export function utopiastoriesCandidates(recid) {
  return [
    `${UTOPIA_ORIGIN}/code/show_story.asp/recid/${recid}.html`,
    `${UTOPIA_ORIGIN}/code/show_story/recid/${recid}.html`,
  ];
}

const notMirrored = (recid) =>
  Object.assign(
    new Error(
      `UtopiaStories is a static archive mirror and story ${recid} was not ` +
        "captured in it, so it cannot be converted server-side. Stories " +
        "linked from the site's home/latest pages do convert."
    ),
    { restricted: true }
  );

/** One bounded direct fetch of a mirror page. Returns HTML, or null on a
 * 404 (not mirrored). Other failures throw so the caller can decide. */
async function fetchMirror(url) {
  const r = await guardedFetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
      Accept: "text/html,*/*;q=0.8",
    },
    signal: AbortSignal.timeout(15000),
  });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`UtopiaStories: HTTP ${r.status}`);
  return (await decodeBodyText(r)).text;
}

/** HTML of a story from whichever mirror spelling has it. A direct
 * mirror fetch is used on purpose: the generic ladder would spend its
 * sweeps on proxies for a plain static 404, and a cooldown earned by
 * the old .asp address would skip the direct route that works. */
export async function utopiastoriesHtml(url) {
  const recid = utopiastoriesRecid(url);
  if (!recid) {
    // Not a story address at all (e.g. a mirror page pasted directly):
    // fetch it as given, apex-normalised.
    const u = new URL(url);
    u.protocol = "https:";
    u.hostname = "utopiastories.com";
    u.hash = "";
    const html = await fetchMirror(u.href);
    if (html == null) throw notMirrored(u.pathname);
    return { html, url: u.href };
  }
  let lastErr = null;
  for (const cand of utopiastoriesCandidates(recid)) {
    try {
      const html = await fetchMirror(cand);
      if (html != null) return { html, url: cand };
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) throw lastErr;
  throw notMirrored(recid);
}

export async function tocUtopiastories(url) {
  const { html, url: storyUrl } = await utopiastoriesHtml(url);
  const doc = parseHtml(html);
  const raw = (doc.querySelector("title")?.textContent || "").trim();
  const title =
    raw.replace(/\s*::\s*GaggedUtopia.*$/i, "").trim() || "Story";
  return [{ url: storyUrl, title }];
}

export async function bodyUtopiastories(chapterUrl) {
  const { html: page } = await utopiastoriesHtml(chapterUrl);
  const doc = parseHtml(page);
  let best = null;
  let bestLen = 0;
  doc.querySelectorAll("div").forEach((d) => {
    const len = (d.textContent || "").trim().length;
    if (len > bestLen) {
      bestLen = len;
      best = d;
    }
  });
  if (!best || bestLen < 200) throw new Error("UtopiaStories: chapter prose not found");
  const ps = [...best.querySelectorAll("p")];
  let html = "";
  // Mirror pages hold the prose in one big <p> with <br> breaks; older
  // pages use many <p>s. Either way the <p>s are the prose when they
  // carry most of the block's text (that drops header/footer chrome
  // sitting outside them); otherwise keep the whole block minus chrome.
  const psLen = ps.reduce((n, p) => n + (p.textContent || "").trim().length, 0);
  if (ps.length && psLen >= bestLen * 0.6) {
    html = sanitizeHtml(ps.map((p) => `<p>${p.innerHTML}</p>`).join("\n"));
  } else {
    stripInside(best, "script, style, ins, iframe, center");
    html = sanitizeHtml(best.innerHTML);
  }
  if (!html || html.replace(/<[^>]+>/g, "").trim().length < 20) {
    throw new Error("UtopiaStories: chapter prose not found");
  }
  return html;
}
