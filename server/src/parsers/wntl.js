// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { getJson, getText } from "../fetch/http.js";
import { markdownToHtml } from "../parsers/_shared.js";

export async function tocWntl(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const id = parts[1];
  if (!id) throw new Error("No WNTL novel id in URL");
  const data = await getJson(`https://wntl.net/api/chapters/${encodeURIComponent(id)}`);
  return (data?.chapters || []).map((c) => ({
    url: `https://wntl.net/read/${id}/${c.id}`,
    title: c.title || `Chapter ${c.number}`,
  }));
}

export async function bodyWntl(chapterUrl) {
  const parts = new URL(chapterUrl).pathname.split("/").filter(Boolean);
  const novel = parts[1];
  const chapterId = parts[2];
  // A miss is a 404 or a JSON error message instead of markdown.
  const isJson = (s) => { try { return typeof JSON.parse(s) === "object"; } catch { return false; } };
  let text = "";
  try {
    text = await getText(`https://wntl.net/api/chapter-content/${novel}/${chapterId}.md`);
  } catch (e) {
    if (e?.status !== 404) throw e;
  }
  if (!text.trim() || isJson(text)) {
    // Fall back to the chapter object's file field when the id.md guess misses.
    const obj = await getJson(`https://wntl.net/api/chapters/${novel}/${chapterId}`);
    const file = obj?.chapter?.file;
    text = file ? await getText(`https://wntl.net/api/chapter-content/${novel}/${file}`) : "";
    if (!text.trim() || isJson(text)) throw new Error("WNTL: this chapter has no readable content");
  }
  return markdownToHtml(text);
}
