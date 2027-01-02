// sonako.fandom.com catalogue search (2 Jan 2027): MediaWiki API
// list=search answers direct (rendered HTML is CF-walled). Results are
// wiki pages; series pages are what tocSonako takes.
import { getJson } from "../fetch/http.js";

export async function searchSonako(query, limit = 10) {
  const q = String(query || "").trim();
  if (!q) return [];
  const data = await getJson(
    `https://sonako.fandom.com/vi/api.php?action=query&list=search&srsearch=${encodeURIComponent(q)}&srlimit=${limit}&format=json`,
    12000
  );
  const items = data?.query?.search;
  if (!Array.isArray(items)) return [];
  return items
    .filter((it) => it?.title)
    .slice(0, limit)
    .map((it) => ({
      title: it.title,
      url: `https://sonako.fandom.com/vi/wiki/${encodeURIComponent(it.title.replace(/ /g, "_"))}`,
      chapters: 0,
      author: "",
      language: "vi",
      source: "sonako.fandom.com",
    }));
}
