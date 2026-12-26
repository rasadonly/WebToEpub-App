// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { DEFAULT_HEADERS } from "../fetch/http.js";

// --- SnoutAndCo (snoutandco.ca): the JS directory is backed by a static
// JSON index per book: /{folder}/chapters.json; chapter prose lives in
// plain-text files at /{folder}/chapters/{filename}.
export async function tocSnoutAndCo(startUrl) {
  const u = new URL(startUrl);
  const folder = u.searchParams.get('folder');
  if (!folder) return [];
  const r = await guardedFetch(`${u.origin}/${folder}/chapters.json`, { headers: DEFAULT_HEADERS });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const j = await r.json();
  return (j.chapters || []).map((c) => ({ url: `${u.origin}/${folder}/chapters/${c.filename}`, title: c.title || c.filename }));
}

export async function bodySnoutAndCo(url) {
  const r = await guardedFetch(url, { headers: DEFAULT_HEADERS });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = await r.text();
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const paras = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  return `<div>${paras.map((p) => `<p>${esc(p)}</p>`).join('')}</div>`;
}
