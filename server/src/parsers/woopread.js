// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { smartGetText } from "../fetch/http.js";

// --- WoopRead (woopread.com): a Next.js app (not Madara, despite the old
// routing). The series page's RSC flight payload embeds the complete
// chapter array as escaped JSON: {"number":N,"slug":"chapter-…",…}.
export async function tocWoopRead(startUrl) {
  const raw = await smartGetText(startUrl);
  const html = raw.replaceAll('\\"', '"');
  const u = new URL(startUrl);
  const bookPath = u.pathname.replace(/\/$/, '');
  const byNum = new Map();
  for (const m of html.matchAll(/"number":\s*(\d+)\s*,\s*"slug":\s*"(chapter-[^"]+)"/g)) {
    const n = parseInt(m[1], 10);
    if (!byNum.has(n)) byNum.set(n, { url: `${u.origin}${bookPath}/${m[2]}`, title: `Chapter ${n}` });
  }
  // Titles ride along in the same objects when present.
  for (const m of html.matchAll(/"title":\s*"([^"]{1,120})"\s*,\s*"number":\s*(\d+)/g)) {
    const it = byNum.get(parseInt(m[2], 10));
    if (it) it.title = m[1];
  }
  return [...byNum.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}
