// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { dedupeByUrl, linksFrom } from "../fetch/generic.js";
import { extractWithSelector, parseHtml } from "../fetch/html.js";
import { UA, getText } from "../fetch/http.js";

// --- WuxiaWorld.com: gRPC-web binary chapter list decoder ---
export async function tocWuxiaWorld(url) {
  const u = new URL(url);
  const parts = u.pathname.split('/').filter(Boolean);
  const novelIdx = parts.indexOf('novel');
  const slug = novelIdx >= 0 ? parts[novelIdx + 1] : parts[0];
  if (!slug) throw new Error('WuxiaWorld: novel slug not found');

  const novelUrl = `https://www.wuxiaworld.com/novel/${slug}`;
  const html = await getText(novelUrl);

  let novelId = null;
  const match = html.match(/window\.__REACT_QUERY_STATE__\s*=\s*(\{[\s\S]*?\});\s*(?:window|\n|<\/script>)/);
  if (match) {
    try {
      const data = JSON.parse(match[1]);
      novelId = data.queries?.[0]?.state?.data?.item?.id;
    } catch {}
  }
  if (!novelId) {
    const idMatch = html.match(/"item"\s*:\s*\{\s*"id"\s*:\s*(\d+)/) || html.match(/"id"\s*:\s*(\d+)/);
    if (idMatch) novelId = Number(idMatch[1]);
  }

  if (novelId) {
    try {
      const protoPayload = Buffer.from([0x08, novelId]);
      const header = Buffer.alloc(5);
      header.writeUInt8(0, 0);
      header.writeUInt32BE(protoPayload.length, 1);
      const body = Buffer.concat([header, protoPayload]);

      const gRes = await fetch("https://api2.wuxiaworld.com/wuxiaworld.api.v2.Chapters/GetChapterList", {
        method: "POST",
        headers: {
          "User-Agent": UA,
          "Content-Type": "application/grpc-web+proto",
          "Accept": "application/grpc-web+proto",
          "x-grpc-web": "1"
        },
        body
      });

      if (gRes.ok) {
        const buf = Buffer.from(await gRes.arrayBuffer());
        const chapters = [];
        let pos = 5;
        while (pos < buf.length - 10) {
          if (buf[pos] === 0x12) {
            let nameLen = buf[pos + 1];
            let nameOffset = pos + 2;
            if (nameLen & 0x80) {
              nameLen = (nameLen & 0x7f) | (buf[pos + 2] << 7);
              nameOffset = pos + 3;
            }
            if (nameLen > 0 && nameLen < 250 && nameOffset + nameLen < buf.length) {
              const name = buf.subarray(nameOffset, nameOffset + nameLen).toString("utf-8");
              const nextTagPos = nameOffset + nameLen;
              if (buf[nextTagPos] === 0x1a) {
                let slugLen = buf[nextTagPos + 1];
                let slugOffset = nextTagPos + 2;
                if (slugLen & 0x80) {
                  slugLen = (slugLen & 0x7f) | (buf[nextTagPos + 2] << 7);
                  slugOffset = nextTagPos + 3;
                }
                if (slugLen > 0 && slugLen < 250 && slugOffset + slugLen <= buf.length) {
                  const chapSlug = buf.subarray(slugOffset, slugOffset + slugLen).toString("utf-8");
                  if (chapSlug.includes("-") && !chapSlug.includes("http") && !chapSlug.includes("/")) {
                    chapters.push({
                      url: `https://www.wuxiaworld.com/novel/${slug}/${chapSlug}`,
                      title: name.trim() || chapSlug
                    });
                  }
                  pos = slugOffset + slugLen;
                  continue;
                }
              }
            }
          }
          pos++;
        }
        if (chapters.length > 0) return chapters;
      }
    } catch (e) {
      console.warn("[fetcher] WuxiaWorld gRPC fetch failed", e?.message || e);
    }
  }

  // Fallback: scrape links from the novel page
  const items = linksFrom(html, novelUrl, 'a[href*="/novel/"][href*="-chapter-"]');
  return dedupeByUrl(items);
}

export async function bodyWuxiaWorld(url) {
  return extractWithSelector(parseHtml(await getText(url)),
    '.chapter-content, #chapter-content, .cha-words, .chapter-text, article .content');
}
