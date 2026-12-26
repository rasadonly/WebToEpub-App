// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf } from "../fetch/generic.js";
import { parseHtml } from "../fetch/html.js";
import { getText } from "../fetch/http.js";

export async function tocAdultFanfiction(url) {
  const u = new URL(url);
  const no = u.searchParams.get("no");
  if (!no) throw new Error("AdultFanfiction: no story number in URL");
  const base = `${u.origin}${u.pathname}?no=${no}`;
  const doc = parseHtml(await getText(base));
  const out = [];
  const seen = new Set();
  doc.querySelectorAll("select.chapter-select option[value]").forEach((o) => {
    const v = (o.getAttribute("value") || "").trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    out.push({ url: `${base}&chapter=${v}`, title: textOf(o) || `Chapter ${v}` });
  });
  if (!out.length) throw new Error("AdultFanfiction: no chapters found");
  return out;
}
