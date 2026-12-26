// Shared helpers for per-site parser modules (Step 8, 26 Dec 2026).
//
// Late-binding dispatch: bodyNoveli recurses into the fetcher dispatch
// (fetchChapterContent) for source_url chapters. Parser modules must never
// import fetcher.js (cycle), so fetcher.js registers its dispatch here at
// load and noveli.js calls this same-named wrapper. Behavior identical to
// the pre-split direct call.
let dispatchFetchChapterContent = null;
export function setFetchChapterContent(fn) {
  dispatchFetchChapterContent = fn;
}
export function fetchChapterContent(...args) {
  if (!dispatchFetchChapterContent)
    throw new Error("fetchChapterContent dispatch not registered");
  return dispatchFetchChapterContent(...args);
}
