// lncrawl catalogue search (Step 9, 26 Dec 2026).
// Moved verbatim from fetcher.js; pure move, no logic change.
import { lncrawlGet } from "../parsers/lncrawl.js";

/** Search the existing catalogue only (no cross-source search job). */
export async function searchLncrawl(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await lncrawlGet(
    `/novels?search=${encodeURIComponent(q)}&offset=0&limit=${limit}&sort=updated`
  );
  const novels = data?.items || [];
  // A catalogue entry only lists chapters; the content may never have been
  // crawled (is_available=false), so most novels are bare listings with no
  // readable chapters. Check the first chapter of each novel so the caller
  // can tell a usable novel from a bare listing. One small parallel call
  // per novel (5s cap each); a failure/timeout means "unknown", not "no".
  const checks = await Promise.allSettled(
    novels.map(async (n) => {
      if (!n?.id) return null;
      try {
        const c = await Promise.race([
          lncrawlGet(`/novel/${n.id}/chapters?offset=0&limit=1`),
          new Promise((_, rej) =>
            setTimeout(() => rej(new Error("check timeout")), 5000)
          ),
        ]);
        const first = (c?.items || [])[0];
        return first ? first.is_available === true : null;
      } catch {
        return null;
      }
    })
  );
  return novels.map((n, i) => {
    const hasContent =
      checks[i]?.status === "fulfilled" ? checks[i].value : null;
    return {
      title: n?.title || "",
      url: n?.id ? `https://lncrawl.bitanon.dev/novel/${n.id}` : n?.url || "",
      chapters: typeof n?.chapter_count === "number" ? n.chapter_count : 0,
      author: n?.authors || "",
      language: n?.language || "",
      source: n?.domain || "",
      // true = first chapter has content (novel is crawled/usable),
      // false = first chapter has no content (bare listing, not fetched),
      // null = could not check.
      hasContent,
    };
  });
}
