// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl } from "../fetch/generic.js";
import { smartGetText } from "../fetch/http.js";
import { regexLinks } from "../parsers/_shared.js";

// --- OnTimeStory (ontimestory.eu): the series page holds the complete
// list in ONE fetch; the app's generic pagination then invents hundreds of
// templated page URLs from furniture numbers and hangs. Collect the dated
// chapter posts directly, sorted by their slug numbers.
export async function tocOntimestory(startUrl) {
  const html = await smartGetText(startUrl);
  const series = new URL(startUrl).pathname.split('/').filter(Boolean).pop();
  const items = regexLinks(html, startUrl, new RegExp(`${series}-chapter-[\\d]`))
    .map((i) => ({ ...i, url: i.url.split('#')[0] })); // drop #comment- furniture variants
  const key = (x) => (x.url.match(/-chapter-([\d-]+)\/?$/)?.[1] || '0').split('-').map((n) => parseInt(n, 10));
  return dedupeByUrl(items).sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < Math.max(ka.length, kb.length); i++) {
      const d = (ka[i] || 0) - (kb[i] || 0);
      if (d) return d;
    }
    return 0;
  });
}
