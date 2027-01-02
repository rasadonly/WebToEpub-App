// Live-reader TOC shape derivation (reader auto-adapt Phase 3, 1 Jan 2027).
// Shared by build-registry (writes liveReader.tocMode/readerBudgetMs/paced)
// and validate-registry (fails on drift / undeclared / sequential TOC).
//
// tocMode: single | ajax | paginated | generic | sequential-allowlisted
// - generic: no custom TOC parser; genericToc streams first page + parallel
//   addPages, so the reader question is answered by construction.
// - ajax/paginated: custom parser body shows an ajax/list endpoint or a
//   parallel page crawl (fetchPagesComplete/mapPool/Promise.all pages).
// - single: custom parser, one list fetch (no pagination markers).
// - sequential-allowlisted: a for/while loop awaiting page fetches with no
//   parallel helper. Only the explicit allowlist below may ship this, each
//   with a reason (cursor API with unknown total, candidate-URL fallback,
//   paced host). A new sequential TOC parser fails the validator until it
//   is parallelised or allowlisted here with a reason.
export const TOC_MODES = ["single", "ajax", "paginated", "generic", "sequential-allowlisted"];
export const DEFAULT_READER_BUDGET_MS = 25_000;

export const SEQUENTIAL_ALLOWLIST = {
  // Phase 2 (1 Jan 2027): tocPaginated is the only sanctioned page crawl.
  // The entries below are the loops that cannot use it: cursor chains
  // (next URL known only from the previous page), candidate-URL fallback
  // (not pages at all), and offset cursors. Anything else fails CI.
  // hasMore fallback: skip advances by chapters actually returned, so
  // speculative parallel pages would misalign and skip chapters.
  tocNovelFrance: "cursor-api fallback: skip advances by returned count, parallel pages would misalign",
  // Blogger feed: start-index advances by entries actually returned.
  bloggerLabel: "cursor-offset: start-index advances by returned entry count",
  tocCharvi: "cursor-offset: Blogger feed start-index advances by returned entry count",
  tocHollywoodNovels: "cursor-offset: Blogger feed start-index advances by returned entry count",
  // Candidate API bases / catalogue shapes: first that answers wins.
  wordpressArchive: "candidate-fallback: tries wp-json bases, single list wins",
  tocMadara: "candidate-fallback: tries list routes, first complete list wins",
  tocAlicesw: "cursor-chain fallback: next-chapter walk fills embedded-window gaps, API first",
  tocMasseffect2: "cursor-graph: prev/next BFS, each URL known only from a found page",
  tocNovelCool: "cursor-chain fallback: pre_page walk when hrefs are ad-wrapped",
  tocEfiction: "candidate-fallback: tries catalogue URL shapes, single list wins",
  // Loop is over candidate catalogue URLs (fallback), not TOC pages.
  toc69shuba: "single-fetch: novel page then catalogue link, bounded wall error",
  // Fallback only: sequential /N/ probe until first 404, unknown total.
  tocReadonlymind: "probe-until-404 fallback: sequential chapter-number probe, unknown total",
  // Next-link chain: each chapter URL is only known from the previous page.
  tocTrekfanfiction: "cursor-chain: next-link walk, each URL known only from previous page",
};

/** Fixed paced hosts from server/src/fetch/paced.js SITES (learned pacing is runtime-only). */
export function pacedHostsFromSource(pacedSrc) {
  return [...String(pacedSrc || "").matchAll(/\{\s*host:\s*"([^"]+)"/g)].map((m) => m[1]);
}

export function tocFnBody(parserModules, tocFn) {
  if (!tocFn) return "";
  const i = parserModules.indexOf(`function ${tocFn}(`);
  if (i < 0) return "";
  let depth = 0, started = false;
  for (let j = i; j < parserModules.length; j++) {
    if (parserModules[j] === "{") { depth++; started = true; }
    else if (parserModules[j] === "}" && started && --depth === 0) return parserModules.slice(i, j + 1);
  }
  return parserModules.slice(i);
}

// Direct fetches AND the local load helpers parsers wrap them in — the
// Phase 2 audit found sequential loops hiding behind load()/direct()/
// retryTocPage() that the direct-only regex missed.
const FETCH_AWAIT_RE = /await\s+(?:getText|smartGetText|getJson|httpGet|httpPostText|guardedFetch|fetch|retryTocPage|loadPage|loadList|load|direct|api|get|readPage|tryText|jadescrollsGet)\s*\(/;
/** True when a for/while loop body directly awaits a page fetch. */
function hasSequentialFetchLoop(body) {
  for (const m of body.matchAll(/\b(?:for|while)\s*\(/g)) {
    // skip loop header parens
    let i = m.index + m[0].length, depth = 1;
    while (i < body.length && depth > 0) { if (body[i] === "(") depth++; else if (body[i] === ")") depth--; i++; }
    while (i < body.length && /\s/.test(body[i])) i++;
    if (body[i] !== "{") {
      // single-statement loop body
      const stmt = body.slice(i, body.indexOf(";", i) + 1);
      if (FETCH_AWAIT_RE.test(stmt)) return true;
      continue;
    }
    let d = 0, j = i;
    while (j < body.length) {
      if (body[j] === "{") d++;
      else if (body[j] === "}" && --d === 0) break;
      j++;
    }
    if (FETCH_AWAIT_RE.test(body.slice(i, j))) return true;
  }
  return false;
}
const PARALLEL_RE = /tocPaginated|fetchPagesComplete|mapPool|Promise\.all/;
const AJAX_RE = /ajax|wp-json|api\/|chapter-list|chapter-archive|loadMore|admin-ajax/i;
const PAGINATED_RE = /tocPaginated|fetchPagesComplete|mapPool|totalPages|data-total-page|page=\$\{|pages?\s*<=?\s*limit/i;

/**
 * Derive liveReader reader fields for one domain.
 * input: {domain, supported, customRecord, owner, parserModules, pacedHosts}
 */
export function deriveLiveReader({ domain, supported, customRecord, owner, parserModules, pacedHosts = [] }) {
  const paced = pacedHosts.some((h) => domain === h || domain.endsWith(`.${h}`));
  let tocMode = null;
  let sequentialReason = null;
  if (supported) {
    const tocFn = customRecord?.tocFn || null;
    if (!tocFn || owner !== "custom-fetcher") {
      tocMode = "generic";
    } else {
      let body = tocFnBody(parserModules, tocFn);
      // Brace counting can truncate on a } inside a regex/string, and
      // wrappers delegate (tocSyosetu -> tocSyosetuPages): widen to the
      // next export and append one level of toc* callees for derivation.
      const at = parserModules.indexOf(`function ${tocFn}(`);
      const nextExport = parserModules.indexOf("\nexport ", at + 10);
      if (at >= 0 && nextExport > at) body = parserModules.slice(at, nextExport);
      for (const callee of body.matchAll(/\b(toc[A-Z]\w+)\s*\(/g))
        if (callee[1] !== tocFn) body += tocFnBody(parserModules, callee[1]);
      const sequential = hasSequentialFetchLoop(body) && !PARALLEL_RE.test(body);
      if (sequential) {
        tocMode = "sequential-allowlisted";
        sequentialReason = SEQUENTIAL_ALLOWLIST[tocFn] || null;
      } else if (AJAX_RE.test(body) && PAGINATED_RE.test(body)) tocMode = "paginated";
      else if (AJAX_RE.test(body)) tocMode = "ajax";
      else if (PAGINATED_RE.test(body)) tocMode = "paginated";
      else tocMode = "single";
    }
  }
  return {
    tocMode,
    readerBudgetMs: supported ? DEFAULT_READER_BUDGET_MS : null,
    paced,
    ...(sequentialReason ? { sequentialReason } : {}),
  };
}

/**
 * CI ban (Phase 2): every toc* function (plus the blog-archive helpers)
 * in every parser file is scanned for a loop awaiting page fetches.
 * Returns [{file, fn}] for loops not in SEQUENTIAL_ALLOWLIST. A parser
 * that also uses tocPaginated still fails if it keeps a sequential loop
 * beside it (the NovelFrance fallback is allowlisted for that reason).
 * Body parsers are not scanned: chapter stitching is sequential by
 * nature and not a TOC crawl.
 */
export function sequentialTocLoops(parserFiles) {
  const hits = [];
  for (const { name, src } of parserFiles) {
    for (const m of src.matchAll(/(?:export\s+)?async function (toc\w+|wordpressArchive|bloggerLabel)\s*\(/g)) {
      const fn = m[1];
      const body = tocFnBody(src, fn);
      if (body && hasSequentialFetchLoop(body) && !SEQUENTIAL_ALLOWLIST[fn])
        hits.push({ file: name, fn });
    }
  }
  return hits;
}
