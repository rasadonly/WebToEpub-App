// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

// --- FanFiction.net / FictionPress: select#chap_select ---
export async function tocFanFiction(url) {
  const html = await getText(url);
  const doc = parseHtml(html);
  const select = doc.querySelector("select#chap_select");
  const storyId = url.match(/\/s\/(\d+)/)?.[1];
  const origin = new URL(url).origin;
  const slug = url.split("/").filter(Boolean).pop();
  if (!select || !storyId) {
    return [{ url, title: textOf(doc.querySelector("div#profile_top b")) || "Chapter 1" }];
  }
  return [...select.querySelectorAll("option")].map((o) => ({
    url: `${origin}/s/${storyId}/${o.getAttribute("value")}/${slug}`,
    title: textOf(o),
  }));
}
