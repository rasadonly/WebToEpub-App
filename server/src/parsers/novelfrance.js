// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { getJson, retryTocPage, tocPaginated } from "../fetch/http.js";

// --- NovelFrance (novelfrance.fr, French, API-only) ---
// TOC: GET /api/chapters/<slug>?skip=<n>&take=100 returns
// {total, hasMore, chapters: [{chapterNumber, title, slug, isPremium,
// wordCount}]}. Chapter pages are /novel/<slug>/<chapterSlug> with prose
// in .chapter-content. Verified live 2026-12-06: Shadow Slave = 3,261
// chapters, 0 premium, ch 1 = 11,693 chars. Premium chapters are
// skipped so EPUBs contain only free chapters.
export async function tocNovelFrance(url, ctx = null) {
  const m = String(url).match(/novelfrance\.fr\/novel\/([a-z0-9][a-z0-9\-]*)/i);
  if (!m) throw new Error("NovelFrance: no novel slug in URL");
  const slug = m[1];
  const byNum = new Map();
  const load = (skip, take) => retryTocPage(
    () => getJson(`https://novelfrance.fr/api/chapters/${slug}?skip=${skip}&take=${take}`, 15000),
    1
  );
  let premium = 0;
  const collect = (chapters) => {
    for (const c of chapters) {
      if (c.isPremium) { premium++; continue; }
      const num = parseFloat(c.chapterNumber); // 0 is a real chapter (prologue)
      const cslug = (c.slug || "").trim();
      if (Number.isNaN(num) || !cslug || byNum.has(num)) continue;
      const name = (c.title || "").trim();
      byNum.set(num, {
        url: `https://novelfrance.fr/novel/${slug}/${cslug}`,
        title: name ? `Chapter ${num}: ${name}` : `Chapter ${num}`,
      });
    }
  };
  const firstData = await load(0, 100);
  let total = Number(firstData?.total) || 0;
  collect(firstData?.chapters || []);
  if (total > 100 && firstData?.hasMore && (firstData?.chapters || []).length >= 100) {
    // Page index = skip/100 (firstPage 0 already collected). collect()
    // counts premium into byNum; helper emits each page's new items in
    // order for the reader. Its returned list is ignored here.
    try { ctx?.emit?.([...byNum.values()], { pagesDone: 1 }); } catch {}
    await tocPaginated({
      ctx, host: "novelfrance.fr", firstPage: 0, firstItems: [],
      totalPages: Math.ceil(Math.min(total, 20000) / 100) - 1,
      loadPage: (p) => load((p + 1) * 100, 100),
      collect: (d) => { const before = new Set(byNum.keys()); collect(d?.chapters || []);
        return { rawCount: (d?.chapters || []).length,
          items: [...byNum.entries()].filter(([n]) => !before.has(n)).map(([, v]) => v) }; },
    });
  } else if (firstData?.hasMore) {
    let skip = (firstData?.chapters || []).length;
    let data = firstData;
    for (let page = 0; page < 200 && data?.hasMore && skip; page++) {
      data = await load(skip, 100);
      const chapters = data?.chapters || [];
      collect(chapters);
      if (!chapters.length) break;
      skip += chapters.length;
    }
  }
  // The API's tail paging can miss the last chapter (verified 2026-12-06:
  // skip=3250 returns ch 3250–3260 with hasMore=false while total=3261),
  // so sweep the tail directly and merge anything the walk missed.
  if (total > byNum.size + premium) {
    collect((await load(Math.max(0, total - 10), 20))?.chapters || []);
  }
  if (!byNum.size) throw new Error("NovelFrance: no chapters found");
  return [...byNum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, e]) => e);
}
