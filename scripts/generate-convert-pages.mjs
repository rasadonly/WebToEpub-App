// Generates one static per-site converter page per entry in SITES, at
// public/convert/<domain>/index.html (served as /convert/<domain>/).
// Each page has its own title/meta/OG/Twitter/canonical/JSON-LD so crawlers
// see 25 distinct pages instead of 25 identical copies of convert.html
// (which only personalises via JS). Re-run after editing SITES:
//   node scripts/generate-convert-pages.mjs
// The generic /convert?site=<domain> URLs keep working (public/convert.html)
// and canonicalise to these pages via its JS.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "public", "convert");

// domain, display name, genre — keep in sync with SITE_META in public/convert.html
const SITES = [
  ["novelfull.net", "NovelFull", "Chinese & Korean web novels"],
  ["wattpad.com", "Wattpad", "stories and romance novels"],
  ["royalroad.com", "Royal Road", "progression fantasy and LitRPG"],
  ["scribblehub.com", "ScribbleHub", "Japanese-style web novels"],
  ["novelbin.com", "NovelBin", "light novels and web novels"],
  ["webnovel.com", "WebNovel", "Chinese web novels"],
  ["wtr-lab.com", "WTR-LAB", "translated web novels"],
  ["lightnovelworld.com", "LightNovelWorld", "Japanese light novels"],
  ["ranobes.top", "Ranobes", "translated light novels"],
  ["novelfire.net", "NovelFire", "web novels and light novels"],
  ["novelcool.com", "NovelCool", "light novels and web novels"],
  ["readnovelfull.com", "ReadNovelFull", "translated Chinese novels"],
  ["allnovelfull.com", "AllNovelFull", "cultivation and xianxia novels"],
  ["novelbuddy.com", "NovelBuddy", "Korean and Chinese web novels"],
  ["freewebnovel.com", "FreeWebNovel", "free translated web novels"],
  ["mtlnovel.com", "MTL Novel", "machine-translated Chinese novels"],
  ["novelhall.com", "NovelHall", "Chinese web novels"],
  ["fanfiction.net", "FanFiction.Net", "fan fiction stories"],
  ["archiveofourown.org", "Archive of Our Own", "fan works and original fiction"],
  ["novelarrow.com", "NovelArrow", "Korean and Chinese web novels"],
  ["boxnovel.com", "BoxNovel", "translated Chinese web novels"],
  ["novelpub.com", "NovelPub", "light novels and web novels"],
  ["mtlnation.com", "MTL Nation", "machine-translated Chinese novels"],
  ["novgo.com", "NovGo", "web novels"],
  ["novelbin.net", "NovelBin", "light novels and web novels"],
];

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function page(domain, name, genre, siblings) {
  const title = `Convert ${name} to EPUB Free — LinkToEpub`;
  const desc = `Download any ${name} novel as a clean, device-ready EPUB. Paste the ${name} novel URL into LinkToEpub and convert ${genre} for free — no sign-up needed.`;
  const url = `https://linktoepub.com/convert/${domain}/`;
  const siblingLinks = siblings
    .map(([d, n]) => `    <a href="https://linktoepub.com/convert/${d}/">${esc(n)}</a>`)
    .join(" &middot;\n");
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(desc)}" />
  <link rel="canonical" href="${url}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(desc)}" />
  <meta property="og:type" content="website" />
  <meta property="og:url" content="${url}" />
  <meta property="og:site_name" content="LinkToEpub" />
  <meta property="og:image" content="https://linktoepub.com/og-image.jpg" />
  <meta property="og:image:width" content="1200" />
  <meta property="og:image:height" content="630" />
  <meta property="og:image:alt" content="LinkToEpub — Convert Web Novels to EPUB" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(desc)}" />
  <meta name="twitter:image" content="https://linktoepub.com/og-image.jpg" />
  <script async src="https://www.googletagmanager.com/gtag/js?id=G-Q5R86ZENND"></script>
  <script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','G-Q5R86ZENND');</script>
  <style>
    *,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
    body{font-family:system-ui,-apple-system,sans-serif;background:#0f0f12;color:#f1f1f1;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:2rem 1rem;text-align:center}
    .logo{font-size:1.1rem;font-weight:700;color:#e11d48;margin-bottom:2rem;letter-spacing:-0.02em}
    h1{font-size:clamp(1.5rem,4vw,2.5rem);font-weight:800;line-height:1.2;margin-bottom:1rem;max-width:640px}
    .badge{display:inline-flex;align-items:center;background:#e11d4820;border:1px solid #e11d4840;color:#e11d48;border-radius:9999px;padding:.25rem .85rem;font-size:.85rem;font-weight:600;margin-bottom:1.2rem}
    p{color:#9ca3af;max-width:520px;line-height:1.7;margin-bottom:2rem;font-size:1.05rem}
    .btn{display:inline-flex;align-items:center;gap:.5rem;background:#e11d48;color:#fff;border:none;border-radius:10px;padding:.85rem 2rem;font-size:1rem;font-weight:700;cursor:pointer;text-decoration:none;transition:background .15s,transform .1s;box-shadow:0 4px 24px #e11d4840}
    .btn:hover{background:#be123c;transform:translateY(-1px)}
    .steps{margin-top:3rem;display:flex;gap:2rem;flex-wrap:wrap;justify-content:center;max-width:640px}
    .step{flex:1;min-width:140px;max-width:180px}
    .step-num{width:2rem;height:2rem;border-radius:50%;background:#e11d4820;border:1px solid #e11d4840;color:#e11d48;font-weight:700;font-size:.9rem;display:flex;align-items:center;justify-content:center;margin:0 auto .5rem}
    .step p{font-size:.82rem;color:#6b7280;margin:0}
    footer{margin-top:3rem;font-size:.78rem;color:#4b5563}
    footer a{color:#6b7280;text-decoration:none}
    footer a:hover{color:#9ca3af}
  </style>
    <script type="application/ld+json">
      {
        "@context": "https://schema.org",
        "@type": "WebPage",
        "@id": "${url}",
        "url": "${url}",
        "name": "${esc(title)}",
        "description": "${esc(desc)}",
        "isPartOf": { "@type": "WebSite", "url": "https://linktoepub.com/", "name": "LinkToEpub" },
        "inLanguage": "en"
      }
    </script>
</head>
<body>
  <div class="logo">LinkToEpub</div>
  <span class="badge">${esc(name)} &rarr; EPUB</span>
  <h1>Convert ${esc(name)} novels to EPUB</h1>
  <p>${esc(desc)}</p>
  <a href="https://linktoepub.com/#/?site=${encodeURIComponent(domain)}" class="btn">Convert ${esc(name)} to EPUB &rarr;</a>
  <div class="steps">
    <div class="step"><div class="step-num">1</div><p>Copy the ${esc(name)} novel's main page URL</p></div>
    <div class="step"><div class="step-num">2</div><p>Paste it into LinkToEpub and fetch chapters</p></div>
    <div class="step"><div class="step-num">3</div><p>Download your clean EPUB file</p></div>
  </div>
  <footer>
    <a href="https://linktoepub.com/">Home</a> &middot;
    <a href="https://linktoepub.com/converter">Best EPUB Converter</a> &middot;
    <a href="https://linktoepub.com/sites">Supported Sites</a> &middot;
    <a href="https://linktoepub.com/guide">How-To Guide</a><br />
${siblingLinks}
  </footer>
</body>
</html>
`;
}

for (let i = 0; i < SITES.length; i++) {
  const [domain, name, genre] = SITES[i];
  const siblings = [1, 2, 3, 4].map((k) => SITES[(i + k) % SITES.length]);
  const dir = join(OUT, domain);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "index.html"), page(domain, name, genre, siblings));
  console.log(`wrote public/convert/${domain}/index.html`);
}
console.log(`done: ${SITES.length} pages`);
