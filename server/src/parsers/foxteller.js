// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { guardedFetch } from "../fetch/guard.js";
import { bodyGeneric } from "../fetch/generic.js";
import { UA } from "../fetch/http.js";

// --- Foxteller (foxteller.com): chapter text comes from POST /aux_dem with
// the page's own d (novel id) / e (chapter id) variables + CSRF token; the
// payload is base64 with A-F substituted by %R?& tokens.
export async function bodyFoxteller(url) {
  const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
  try {
    const r1 = await guardedFetch(url, { headers: { 'User-Agent': UA } });
    const html = await r1.text();
    const d = html.match(/let d\s*=\s*'(\d+)'/)?.[1];
    const e = html.match(/let e\s*=\s*'(\d+)'/)?.[1];
    const csrf = html.match(/name="csrf-token" content="([^"]+)"/)?.[1];
    if (d && e) {
      const cookies = (r1.headers.getSetCookie?.() || []).map((c) => c.split(';')[0]).join('; ');
      const r2 = await guardedFetch('https://www.foxteller.com/aux_dem', {
        method: 'POST',
        headers: {
          'User-Agent': UA,
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(csrf ? { 'X-CSRF-TOKEN': csrf } : {}),
          ...(cookies ? { Cookie: cookies } : {}),
        },
        body: JSON.stringify({ x1: d, x2: e }),
      });
      const data = await r2.json().catch(() => null);
      if (data?.aux) {
        const b64 = data.aux
          .replaceAll('%Ra&', 'A').replaceAll('%Rc&', 'B').replaceAll('%Rb&', 'C')
          .replaceAll('%Rd&', 'D').replaceAll('%Rf&', 'E').replaceAll('%Re&', 'F');
        const decoded = Buffer.from(b64, 'base64').toString('utf-8');
        if (decoded.length > 200) return `<div>${decoded}</div>`;
      }
    }
  } catch { /* fall through */ }
  return bodyGeneric(url, 'article');
}
