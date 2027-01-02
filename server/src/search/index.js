// Server catalogue-search table (Step 9, 26 Dec 2026).
//
// ONE line per search site: slug (route /api/<slug>/search), domain
// (frontend merge source label), fn (per-site module in this folder).
// index.js registers every route from this table; build-registry reads
// it into registry.json search.sites; sync-registry generates the
// frontend wrappers (backend.ts) + table (serverSearches.ts) from the
// registry. Adding a search site = new module here + one line below +
// build/sync/validate. Engine search (67 hosts, SiteSearchEngine.js)
// stays hand-verified in the browser plugin — not generated.
// lncrawl removed from search 31 Dec 2026 (intermittent); conversion stays.
import { searchNoveli } from "./noveli.js";
import { searchNovelRoll } from "./novelroll.js";
import { searchNovelPing } from "./novelping.js";
import { searchReadNovelEu } from "./readnoveleu.js";
import { searchReadNovel } from "./readnovel.js";
import { searchNoBadNovel } from "./nobadnovel.js";
import { searchMvlempyr } from "./mvlempyr.js";
import { searchAlphapolis } from "./alphapolis.js";
import { searchAsianovel } from "./asianovel.js";
import { searchDasuitl } from "./dasuitl.js";
import { searchNovelbuddy } from "./novelbuddy.js";
import { searchNovelphoenix } from "./novelphoenix.js";
import { searchTruyenfull } from "./truyenfull.js";
import { searchChireads } from "./chireads.js";
import { searchNovelFrance } from "./novelfrance.js";
import { searchXperimentalhamid } from "./xperimentalhamid.js";
import { searchPsychfic } from "./psychfic.js";
import { searchSiye } from "./siye.js";
import { searchMidnightwhispers } from "./midnightwhispers.js";
import { searchMtt } from "./mtt.js";
import { searchNarutofic } from "./narutofic.js";
import { searchWalkingtheplank } from "./walkingtheplank.js";
import { searchWhofic } from "./whofic.js";
import { searchGluttonyfiction } from "./gluttonyfiction.js";
import { searchMediaminer } from "./mediaminer.js";
import { searchAlthistory } from "./althistory.js";
import { searchPmdfanfiction } from "./pmdfanfiction.js";
import { searchTouchfluffytail } from "./touchfluffytail.js";
import { searchTrekfanfiction } from "./trekfanfiction.js";
import { searchFictionalley } from "./fictionalley.js";
import { searchStoriesofarda } from "./storiesofarda.js";
import { searchReadonlymind } from "./readonlymind.js";
import { searchAdultfanfiction } from "./adultfanfiction.js";
import { searchMasseffect2 } from "./masseffect2.js";
import { searchBookList } from "./booklist.js";
import { searchFictionLive } from "./fictionlive.js";
import { searchBakaTsuki } from "./bakatsuki.js";
import { searchMtlNovel } from "./mtlnovel.js";
import { searchAlicesw } from "./alicesw.js";
import { searchWebNovelOnline } from "./webnovelonline.js";
import { searchSonako } from "./sonako.js";
import { searchUtopiastories } from "./utopiastories.js";
import { searchLiterotica } from "./literotica.js";
import { searchInkitt } from "./inkitt.js";

export const SEARCH_SITES = [
  { slug: "noveli", domain: "noveli.to", fn: searchNoveli },
  { slug: "novelroll", domain: "novelroll.com", fn: searchNovelRoll },
  { slug: "novelping", domain: "novelping.com", fn: searchNovelPing },
  { slug: "readnoveleu", domain: "readnovel.eu", fn: searchReadNovelEu },
  { slug: "readnovel", domain: "read-novel.com", fn: searchReadNovel },
  { slug: "nobadnovel", domain: "nobadnovel.com", fn: searchNoBadNovel },
  { slug: "mvlempyr", domain: "mvlempyr.io", fn: searchMvlempyr },
  { slug: "alphapolis", domain: "alphapolis.co.jp", fn: searchAlphapolis },
  { slug: "asianovel", domain: "asianovel.net", fn: searchAsianovel },
  { slug: "dasuitl", domain: "dasuitl.com", fn: searchDasuitl },
  { slug: "novelbuddy", domain: "novelbuddy.me", fn: searchNovelbuddy },
  { slug: "novelphoenix", domain: "novelphoenix.com", fn: searchNovelphoenix },
  { slug: "truyenfull", domain: "truyenfull.live", fn: searchTruyenfull },
  { slug: "chireads", domain: "chireads.com", fn: searchChireads },
  { slug: "novelfrance", domain: "novelfrance.fr", fn: searchNovelFrance },
  { slug: "xperimentalhamid", domain: "xperimentalhamid.com", fn: searchXperimentalhamid },
  { slug: "psychfic", domain: "psychfic.com", fn: searchPsychfic },
  { slug: "siye", domain: "siye.co.uk", fn: searchSiye },
  { slug: "midnightwhispers", domain: "midnightwhispers.net", fn: searchMidnightwhispers },
  { slug: "mtt", domain: "mtt.just-once.net", fn: searchMtt },
  { slug: "narutofic", domain: "narutofic.org", fn: searchNarutofic },
  { slug: "walkingtheplank", domain: "walkingtheplank.org", fn: searchWalkingtheplank },
  { slug: "whofic", domain: "whofic.com", fn: searchWhofic },
  { slug: "gluttonyfiction", domain: "gluttonyfiction.com", fn: searchGluttonyfiction },
  { slug: "mediaminer", domain: "mediaminer.org", fn: searchMediaminer },
  { slug: "althistory", domain: "althistory.com", fn: searchAlthistory },
  { slug: "pmdfanfiction", domain: "pmdfanfiction.com", fn: searchPmdfanfiction },
  { slug: "touchfluffytail", domain: "touchfluffytail.org", fn: searchTouchfluffytail },
  { slug: "trekfanfiction", domain: "trekfanfiction.net", fn: searchTrekfanfiction },
  { slug: "fictionalley", domain: "fictionalley-archive.org", fn: searchFictionalley },
  { slug: "storiesofarda", domain: "storiesofarda.com", fn: searchStoriesofarda },
  { slug: "readonlymind", domain: "readonlymind.com", fn: searchReadonlymind },
  { slug: "adultfanfiction", domain: "adult-fanfiction.org", fn: searchAdultfanfiction },
  { slug: "masseffect2", domain: "masseffect2.in", fn: searchMasseffect2 },
  { slug: "fictionlive", domain: "fiction.live", fn: searchFictionLive },
  { slug: "bakatsuki", domain: "baka-tsuki.org", fn: searchBakaTsuki },
  { slug: "mtlnovel", domain: "mtl-novel.com", fn: searchMtlNovel },
  { slug: "alicesw", domain: "alicesw.com", fn: searchAlicesw },
  { slug: "webnovelonline", domain: "webnovelonline.com", fn: searchWebNovelOnline },
  { slug: "sonako", domain: "sonako.fandom.com", fn: searchSonako },
  { slug: "utopiastories", domain: "utopiastories.com", fn: searchUtopiastories },
  { slug: "literotica", domain: "literotica.com", fn: searchLiterotica },
  // Inkitt search is an attempt (site search page scrape): VM egress
  // CF-walls inkitt, so it needs the prod real+nonsense proof gate.
  { slug: "inkitt", domain: "inkitt.com", fn: searchInkitt },
  // Many small sites in one: their books are in bookList.json.
  { slug: "booklist", domain: "translation sites", fn: searchBookList },
];
