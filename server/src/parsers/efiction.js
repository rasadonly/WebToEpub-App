// Custom parser(s) moved from fetcher.js (Step 8, 26 Dec 2026) — pure move, no logic change.
import { textOf, tryText } from "../fetch/generic.js";
import { absoluteUrl, extractWithSelector, parseHtml, sanitizeHtml, stripInside } from "../fetch/html.js";
import { getText, smartGetText } from "../fetch/http.js";

// --- eFiction family (wpd.my build, 6 Dec 2026) ---
// 12 sites share one engine: story viewstory.php?sid=N (prefix
// /fanfiction/ on mtt + potionsandsnitches, /archive/ on walkingtheplank),
// chapters viewstory.php?sid=N&chapter=M, prose in #story — except siye
// (largest leaf <td>, no #story) and whofic (<span> inside
// div.col-12.box.BGWhite; the container also holds two
// <form><select name="chapter"> navs that would inject the full TOC twice
// into every chapter). Age gates are PER-STORY, never per-site: harvest
// warning/ageconsent from the story's own JS-confirm link and append to
// story + chapter URLs. Never use action=printable (returns stubs on
// psychfic/narutofic). Prose is often <br>-separated (0 <p>), so never
// require <p> elements. Sycophanthex hosts (chaos/lumos) time out ~1 in
// 4–5 fetches and lumos 401s intermittently — the fetch retries cover it.
// NOTE: when a page was served via the Lovable proxy, every href is
// rewritten as api/proxy?url=<encoded>; absoluteUrl() decodes it, so
// chapter= matching must run AFTER absoluteUrl, never on raw hrefs.
export function efictionGate(html, sid) {
  if (!html || !sid) return "";
  const re = new RegExp("viewstory\\.php\\?sid=" + sid + "([^\"'\\s]*)", "g");
  let m;
  while ((m = re.exec(html))) {
    const tail = m[1].replace(/&amp;/g, "&");
    if (/[?&](warning|ageconsent)=/.test("?" + tail)) {
      const params = tail
        .split("&")
        .filter((p) => /^(warning|ageconsent)=/.test(p));
      if (params.length) return "&" + params.join("&");
    }
  }
  return "";
}

export function efictionChapterLinks(doc, base, sid) {
  const byNum = new Map();
  // 1) The chapter-jump <select name="chapter"> is the authoritative list
  //    on eFiction 3.x skins (psychfic, mtt): option value = chapter number,
  //    text = "N. Title". The <a> list on those skins is only nav controls
  //    ("-", "+", "Next", printable) — no real chapter links at all — so
  //    link-only counting undercounts (psychfic 4376 is 7 chapters, not 2;
  //    mtt 6274 is 6, not 2). Option values are bare numbers on most skins;
  //    accept a full URL value too.
  doc.querySelectorAll("select[name=chapter] option").forEach((o) => {
    const val = (o.getAttribute("value") || "").trim();
    let num = null;
    if (/^\d+$/.test(val)) num = Number(val);
    else {
      const vm = val.match(/[?&]chapter=(\d+)/);
      if (vm) num = Number(vm[1]);
    }
    if (num === null) return;
    const title = textOf(o).replace(/^\d+\.\s*/, "").trim() || `Chapter ${num}`;
    const ch = new URL(base);
    ch.searchParams.set("sid", String(sid));
    ch.searchParams.set("chapter", String(num));
    ch.searchParams.delete("textsize");
    ch.searchParams.delete("index");
    ch.hash = "";
    byNum.set(num, { url: ch.href, title, _num: num });
  });
  // 2) Chapter links (older skins list chapters as <a> rows).
  doc.querySelectorAll("a[href]").forEach((a) => {
    const href = absoluteUrl(base, a.getAttribute("href") || "");
    if (!href.includes("viewstory.php") || href.includes("action=printable")) return;
    if (href.includes("textsize=")) return; // font-size controls, not chapters
    const m = href.match(/[?&]sid=(\d+)[^#]*[?&]chapter=(\d+)/);
    if (!m || m[1] !== String(sid)) return;
    const title = textOf(a);
    if (["-", "+", "Next", "Previous", "Chapter", "Story"].includes(title)) return;
    const num = Number(m[2]);
    if (byNum.has(num)) return; // the <select> title wins when both exist
    byNum.set(num, { url: href.split("#")[0], title: title || `Chapter ${num}`, _num: num });
  });
  return [...byNum.values()]
    .sort((x, y) => x._num - y._num)
    .map(({ url, title }) => ({ url, title }));
}

function efictionProse(doc, host) {
  // whofic: prose is the <span>; never the container (it holds two 495-option
  // chapter-select forms + a header div).
  return extractWithSelector(doc, host.includes("whofic.com") ? "div.col-12.box.BGWhite > span" : "#story");
}

export async function tocEfiction(url) {
  const u = new URL(url);
  const sid = u.searchParams.get("sid");
  if (!sid) throw new Error("eFiction: no story id (sid) in URL");
  let gate = "";
  for (const [k, v] of u.searchParams) {
    if (k === "warning" || k === "ageconsent") gate += `&${k}=${v}`;
  }
  const base = `${u.origin}${u.pathname}`;
  let html = await getText(url);
  let links = efictionChapterLinks(parseHtml(html), url, sid);
  if (!links.length) {
    // Gated story: the plain page is the warning interstitial with no
    // chapter links. Harvest the gate from its own JS-confirm link and
    // re-fetch gated (mtt, chaos, erosnsappho, whofic, gluttonyfiction).
    gate = gate || efictionGate(html, sid);
    if (!gate) {
      // The story page itself may be a JS shell (proxy) with no gate link;
      // harvest this story's gate from the site's browse pages instead
      // (efictionGate matches this sid specifically).
      const storyDir = u.pathname.slice(0, u.pathname.lastIndexOf("/") + 1);
      for (const cand of [u.origin + storyDir, u.origin + "/"]) {
        const html2 = await tryText(cand);
        if (!html2) continue;
        gate = efictionGate(html2, sid);
        if (gate) break;
      }
    }
    if (gate) {
      html = await getText(`${base}?sid=${sid}${gate}`);
      links = efictionChapterLinks(parseHtml(html), url, sid);
    }
  }
  if (!links.length) {
    // Sycophanthex skin also lists chapters under ?sid=N&index=1.
    try {
      const idxHtml = await getText(`${base}?sid=${sid}${gate}&index=1`);
      links = efictionChapterLinks(parseHtml(idxHtml), url, sid);
    } catch {}
  }
  if (!links.length) {
    // One-shots have no chapter menu: the story page is the only chapter.
    const doc = parseHtml(html);
    if (efictionProse(doc, u.hostname).replace(/<[^>]+>/g, "").trim().length >= 200)
      links = [{ url: `${base}?sid=${sid}`, title: textOf(doc.querySelector("#pagetitle a[href*='viewstory.php']")) || "Chapter 1" }];
  }
  if (!links.length) throw new Error("eFiction: no chapters found");
  // Gated stories need the gate on chapter URLs too (whofic chapters were
  // verified with &warning=Adult); ungated stories have gate === "".
  if (gate) {
    links = links.map((e) => ({
      url: /[?&](warning|ageconsent)=/.test(e.url) ? e.url : e.url + gate,
      title: e.title,
    }));
  }
  return links;
}

export async function bodyEfiction(chapterUrl) {
  const u = new URL(chapterUrl);
  const host = u.hostname.replace(/^www\./, "");
  const sid = u.searchParams.get("sid");
  const hasGate = /[?&](warning|ageconsent)=/.test(chapterUrl);
  const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
  const proseFrom = (doc) => {
    if (host.includes("siye.co.uk")) {
      // No #story here: prose is the largest LEAF <td> (no nested <td>).
      // The largest td overall is an outer wrapper with nav chrome.
      let best = null;
      let bestLen = 0;
      doc.querySelectorAll("td").forEach((td) => {
        if (td.querySelector("td")) return;
        const len = (td.textContent || "").trim().length;
        if (len > bestLen) {
          bestLen = len;
          best = td;
        }
      });
      if (best && bestLen >= 200) {
        stripInside(best, "script, style, ins, iframe");
        return sanitizeHtml(best.innerHTML);
      }
      return "";
    }
    return efictionProse(doc, host);
  };
  let raw = await smartGetText(chapterUrl, 20000, 75000);
  let html = proseFrom(parseHtml(raw));
  if ((!html || textLen(html) < 20) && !hasGate && sid) {
    // Possibly a gated chapter fetched without its gate: harvest it from
    // the interstitial and retry once.
    const gate = efictionGate(raw, sid);
    if (gate) {
      const gated = chapterUrl.includes("?")
        ? chapterUrl + gate
        : chapterUrl + "?" + gate.slice(1);
      raw = await smartGetText(gated, 20000, 75000);
      html = proseFrom(parseHtml(raw));
    }
  }
  if (!html || textLen(html) < 20) throw new Error("eFiction: chapter prose not found");
  return html;
}
