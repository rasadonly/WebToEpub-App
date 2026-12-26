// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { parseHtml, unwrapProxyUrl } from "../fetch/html.js";
import { smartGetText } from "../fetch/http.js";

// --- ChiReads (chireads.com, French) ---
// Novel page: /category/translatedtales/<slug>/ (or /category/original/).
// Volumes are ul.refresh-detail-chapter-list lists (div.chapitre blocks in
// the older layout) of <a> chapter links; chapter URLs are /translatedtales/<slug>/chapitre-N-.../<date>/.
// Verified live 2026-12-06: "Nécromancien !" = 639 chapter links
// (ch 1–634), ch 1 div#content = 6,769 chars of French prose.
export async function tocChireads(url) {
  let pageUrl = String(url);
  const chapMatch = pageUrl.match(/chireads\.com\/(translatedtales|original)\/([a-z0-9][a-z0-9\-]*)\/chapitre-/i);
  if (chapMatch) {
    pageUrl = `https://chireads.com/category/${chapMatch[1]}/${chapMatch[2]}/`;
  }
  const html = await smartGetText(pageUrl, 15000, 45000);
  const doc = parseHtml(html);
  // Volume blocks hold most chapters, but a few links (e.g. the latest
  // chapters at the top of the page) sit outside the volumes — collect
  // both sets and dedupe by chapter number. Some books restart at 1 in every
  // volume; those keep the order in which the site lists them.
  const VOLUME = "div.chapitre, ul.refresh-detail-chapter-list";
  const anchors = [
    ...[...doc.querySelectorAll(VOLUME)].flatMap((v) => [...v.querySelectorAll("a[href]")]),
    ...doc.querySelectorAll("a[href*=\"chapitre-\"]"),
  ];
  // Links under another book's own path are not ours. Older chapters carry no
  // book in their address (/sur-le-web/chapitre-N…), so those always stay.
  const bookOf = (href) => href.match(/\/(?:translatedtales|original)\/(?!chapitre-)([^/]+)\//)?.[1].toLowerCase();
  const book = bookOf(pageUrl.replace(/\/?$/, "/"));
  const hrefOf = (a) => unwrapProxyUrl(a.getAttribute("href") || "");
  const ownLinks = anchors.some((a) => hrefOf(a).includes("/chapitre-") && bookOf(hrefOf(a)) === book);
  const volumes = [...doc.querySelectorAll(VOLUME)];
  const found = [];
  for (const a of anchors) {
    let raw = hrefOf(a);
    if (book && ownLinks && (bookOf(raw) ?? book) !== book) continue;
    if (raw.startsWith("/")) raw = "https://chireads.com" + raw;
    const cm = raw.match(/\/chapitre-(\d+)(?:[-/]|$)/);
    if (!cm) continue;
    const num = Number(cm[1]);
    const text = (a.textContent || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    // The "Commencer la Lecture" start-reading link points at ch 1
    // but carries no chapter title — fall back to Chapitre N.
    const title = /chapitre/i.test(text) ? text : `Chapitre ${num}`;
    found.push({ url: raw, title, num, volume: volumes.indexOf(a.closest(VOLUME)) });
  }
  if (!found.length) throw new Error("ChiReads: no chapters found");
  const inVolume = new Map(); // num -> { url, volume } of its first listing
  const restarts = found.some(({ num, url: link, volume }) => {
    if (volume < 0) return false;
    const first = inVolume.get(num);
    if (!first) inVolume.set(num, { link, volume });
    return first && first.volume !== volume && first.link !== link;
  });
  const chapters = new Map();
  if (restarts) {
    // The volumes come first in `found`, so newest-chapter links outside them
    // only add chapters the volumes do not have yet.
    for (const c of found) if (!chapters.has(c.url)) chapters.set(c.url, c);
  } else {
    for (const c of found) if (!chapters.has(c.num)) chapters.set(c.num, c);
  }
  const list = [...chapters.values()];
  if (!restarts) list.sort((a, b) => a.num - b.num);
  return list.map(({ url: link, title }) => ({ url: link, title }));
}
