// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { getJson } from "../fetch/http.js";

export async function tocNovelnow(url) {
  const parts = new URL(url).pathname.split("/").filter(Boolean);
  const story = parts[1] || "";
  const id = story.split("_").pop();
  if (!id) throw new Error("No NovelNow book id in URL");
  const data = await getJson(
    `https://api.lyramob.com/v1/chapters/${encodeURIComponent(id)}?risk=5&country=us&product=novelfun`
  );
  const chapters = data?.data?.chapters || data?.chapters || [];
  const slugOf = (name) =>
    String(name || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  return chapters.map((c) => ({
    url: `https://www.novelnow.com/story/${story}/${slugOf(c.name)}_${c.id}`,
    title: c.name || `Chapter`,
  }));
}

export const NOVELNOW_CONTENT_KEY = "$+(hT5-?#k8D^*N3";

export async function bodyNovelnow(chapterUrl) {
  const parts = new URL(chapterUrl).pathname.split("/").filter(Boolean);
  const story = parts[1] || "";
  const chapterName = parts[2] || "";
  const bookId = story.split("_").pop();
  const chapterId = chapterName.split("_").pop();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 30000);
  try {
    const r = await fetch(
      `https://s.lyramob.com/content/${bookId}/${chapterId}?risk=5&country=us&product=novelfun`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: ctrl.signal }
    );
    if (!r.ok) throw Object.assign(new Error(`NovelNow: HTTP ${r.status}`), { status: r.status });
    const buf = Buffer.from(await r.arrayBuffer());
    const out = Buffer.alloc(buf.length);
    for (let i = 0; i < buf.length; i++) out[i] = buf[i] ^ NOVELNOW_CONTENT_KEY.charCodeAt(i % NOVELNOW_CONTENT_KEY.length);
    const text = out.toString("utf8");
    const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return text
      .split(/\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => `<p>${esc(line)}</p>`)
      .join("\n");
  } finally {
    clearTimeout(timer);
  }
}
