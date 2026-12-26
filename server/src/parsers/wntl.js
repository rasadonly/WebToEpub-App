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
  let text = await getText(`https://wntl.net/api/chapter-content/${novel}/${chapterId}.md`);
  if (text.trim().startsWith("{")) {
    // Fall back to the chapter object's file field when the id.md guess misses.
    const obj = await getJson(`https://wntl.net/api/chapters/${novel}/${chapterId}`);
    const file = obj?.chapter?.file;
    if (file) text = await getText(`https://wntl.net/api/chapter-content/${novel}/${file}`);
  }
  return markdownToHtml(text);
}
