// Server-side port of src/utils/localWorker.ts.
// Runs on Node, so it fetches sites DIRECTLY (no CORS proxy) — much faster.
// CORS proxies are kept only as a fallback when a site blocks the dyno IP.
import JSZip from "jszip";
import crypto from "node:crypto";
import fs from "node:fs";
import { firecrawlEnabled, firecrawlHost, firecrawlFetchHtml, firecrawlScrapeHtml } from "./firecrawlSession.js";
import { recordToc, recordContent, recordFetch } from "./telemetry.js";
import { parseHtml, unwrapProxyUrl, absoluteUrl, stripInside, sanitizeHtml, splitSelectors, extractWithSelector, cleanChapterContent } from "./fetch/html.js";
export { parseHtml, unwrapProxyUrl };
import { isIncomplete, UA, DEFAULT_HEADERS, PROXIES, buildUrl, sleep, throttle, blockedHosts, looksLikeChallenge, httpGet, getText, smartGetText, getJson, jarCookieHeader, jarStore, peerFetchHtmlLocal, httpPostText, warmJar, peerPostHtml, stealthGet, stealthAvailable, decodeBodyText, fetchPagesComplete, retryTocPage, mapPool } from "./fetch/http.js";
export { mapPool, smartGetText, jarCookieHeader, jarStore, peerFetchHtmlLocal, httpPostText, warmJar, peerPostHtml, stealthGet, stealthAvailable, decodeBodyText };
import { chapterNumber, extractChapterFromHtml, detectChapterSelectors, bodyByDensity, bodyGeneric, lookupSiteConfig, supportedDomains, heuristicTocLinks, textOf, tryText, linksFrom, dedupeByUrl } from "./fetch/generic.js";
export { detectChapterSelectors, lookupSiteConfig, supportedDomains };
import { tocFromConfig } from "./fetch/genericToc.js";
import { createTocSink } from "./tocStream.js";
import { recordTocTiming } from "./telemetry.js";
import { bodyFreeWebNovel, tocFreeWebNovel } from "./parsers/freewebnovel.js";
import { bodyJadeScrolls, jadescrollsNovel, tocJadeScrolls } from "./parsers/jadescrolls.js";
import { ridiSeriesId, ridiSeriesPage } from "./parsers/ridibooks.js";
import { bodySnowyTranslations, tocSnowyTranslations } from "./parsers/snowytranslations.js";
import { bodyNovelFire, tocNovelFire } from "./parsers/novelfire.js";
import { bodyNovGo, tocNovGo } from "./parsers/novgo.js";
import { bodyNovelBuddy, novelBuddyTitleId, tocNovelBuddy } from "./parsers/novelbuddy.js";
import { bodyLncrawl, lncrawlGet, lncrawlNovelId, lncrawlNovelMeta, tocLncrawl } from "./parsers/lncrawl.js";
import { bodyNoveli, noveliGet, noveliNovelMeta, noveliNovelSlug, tocNoveli } from "./parsers/noveli.js";
import { READNOVELEU_ORIGIN, bodyReadNovelEu, readnovelEuMeta, readnovelEuPageProps, tocReadNovelEu } from "./parsers/readnoveleu.js";
import { bodyGoogleSites, googleSitesMeta, tocGoogleSites } from "./parsers/googlesites.js";
import { bodyWuxiadreams, tocWuxiadreams, wuxiadreamsMeta } from "./parsers/wuxiadreams.js";
import { bodyMubooks, mubooksMeta, tocMubooks } from "./parsers/mubooks.js";
import { setFetchChapterContent, regexLinks, markdownToHtml } from "./parsers/_shared.js";
export { lncrawlAuthHeader } from "./parsers/lncrawl.js";
import { bodyReadNovel, readnovelMeta, tocReadNovel } from "./parsers/readnovel.js";
import { bodyLightNovelTo, tocLightNovelTo } from "./parsers/lightnovelto.js";
import { bodyReadAllNovel, tocReadAllNovel } from "./parsers/readallnovel.js";
import { NOVELROLL_ORIGIN, bodyNovelRoll, tocNovelRoll } from "./parsers/novelroll.js";
import { NOVELPING_AJAX, NOVELPING_ORIGIN, bodyNovelPing, tocNovelPing } from "./parsers/novelping.js";
import { tocBlogArchive, tocBlogPage } from "./parsers/blogarchive.js";
import { bodyBornToBeNovel, tocBornToBeNovel } from "./parsers/borntobenovel.js";
import { bodyRaeiNovels, tocRaeiNovels } from "./parsers/raeinovels.js";
import { tocCrescentMoon } from "./parsers/crescentmoon.js";
import { bodyNovelArrow, tocNovelArrow } from "./parsers/novelarrow.js";
import { tocNovelFull } from "./parsers/novelfull.js";
import { bodyWattpad, tocWattpad } from "./parsers/wattpad.js";
import { bodyHako, tocHako } from "./parsers/hako.js";
import { bodyTianya, tocTianya } from "./parsers/tianya.js";
import { bodySkynovels, tocSkynovels } from "./parsers/skynovels.js";
import { bodyFuckNovelpia, tocFuckNovelpia } from "./parsers/fucknovelpia.js";
import { tocReadhive } from "./parsers/readhive.js";
import { bodyFictionLive, tocFictionLive } from "./parsers/fictionlive.js";
import { ao3Meta, bodyAo3, tocAo3 } from "./parsers/ao3.js";
import { bodyRoyalRoad, royalRoadMeta, tocRoyalRoad } from "./parsers/royalroad.js";
import { scribbleHubLockedChapter, scribbleHubMeta, tocScribbleHub, tocScribbleHubFirecrawl } from "./parsers/scribblehub.js";
import { tocFanFiction } from "./parsers/fanfiction.js";
import { tocParahumans } from "./parsers/parahumans.js";
import { tocLightNovelWorld } from "./parsers/lightnovelworld.js";
import { tocRanobes } from "./parsers/ranobes.js";
import { tocMadara } from "./parsers/madara.js";
import { tocReadNovelFull } from "./parsers/readnovelfull.js";
import { tocWebnovel } from "./parsers/webnovel.js";
import { bodyNovelCool, tocNovelCool } from "./parsers/novelcool.js";
import { tocAllNovelFull } from "./parsers/allnovelfull.js";
import { tocNovel18, tocSyosetu } from "./parsers/syosetu.js";
import { tocKakuyomu } from "./parsers/kakuyomu.js";
import { bodyXenForo, tocXenForo } from "./parsers/xenforo.js";
import { tocCreativeNovels } from "./parsers/creativenovels.js";
import { bodyNovelHi, tocNovelHi } from "./parsers/novelhi.js";
import { tocJjwxc } from "./parsers/jjwxc.js";
import { bodyPixivNovel, tocPixivNovel } from "./parsers/pixiv.js";
import { tocStoriesOnline } from "./parsers/storiesonline.js";
import { tocFicwad } from "./parsers/ficwad.js";
import { tocWuxiaWorldEu } from "./parsers/wuxiaworldeu.js";
import { tocBakaTsuki } from "./parsers/bakatsuki.js";
import { tocAlphapolis } from "./parsers/alphapolis.js";
import { tocLibread } from "./parsers/libread.js";
import { tocNaver } from "./parsers/naver.js";
import { tocNovelCeo } from "./parsers/novelceo.js";
import { tocNineHeavens } from "./parsers/nineheavens.js";
import { tocLnmtl } from "./parsers/lnmtl.js";
import { novelBinMeta, tocNovelBinMirror } from "./parsers/novelbin.js";
import { tocTtshu8 } from "./parsers/ttshu8.js";
import { tocXpaoshuba } from "./parsers/xpaoshuba.js";
import { tocIlwxsMobile } from "./parsers/ilwxs.js";
import { bodyWuxiaWorld, tocWuxiaWorld } from "./parsers/wuxiaworld.js";
import { bodyInkitt, inkittMeta, tocInkitt } from "./parsers/inkitt.js";
import { bodyFimfiction, fimfictionMeta, tocFimfiction } from "./parsers/fimfiction.js";
import { bodyReadLightNovel, tocReadLightNovel } from "./parsers/readlightnovel.js";
import { bodyLiterotica, literoticaMeta, tocLiterotica } from "./parsers/literotica.js";
import { body69shuba, toc69shuba } from "./parsers/shuba69.js";
import { tocMvlempyr } from "./parsers/mvlempyr.js";
import { tocLunox } from "./parsers/lunox.js";
import { bodyFoxteller } from "./parsers/foxteller.js";
import { tocTimotxt } from "./parsers/timotxt.js";
import { tocWuxiaClick } from "./parsers/wuxiaclick.js";
import { bodyRealmRead, realmreadMeta, tocRealmRead } from "./parsers/realmread.js";
import { bodyNovelArchive, novelarchiveMeta, tocNovelArchive } from "./parsers/novelarchive.js";
import { bodyPiaotia } from "./parsers/piaotia.js";
import { bodyQuanben, tocQuanben } from "./parsers/quanben.js";
import { tocWoopRead } from "./parsers/woopread.js";
import { tocTomoTranslations } from "./parsers/tomotranslations.js";
import { tocShmTranslations } from "./parsers/shmtranslations.js";
import { tocNovelVerseTranslations } from "./parsers/novelverse.js";
import { tocZirusMusings } from "./parsers/zirusmusings.js";
import { tocPawRead } from "./parsers/pawread.js";
import { tocTeanovel } from "./parsers/teanovel.js";
import { tocWeTriedTls } from "./parsers/wetriedtls.js";
import { tocCkandaWrites } from "./parsers/ckandawrites.js";
import { bodySnoutAndCo, tocSnoutAndCo } from "./parsers/snoutandco.js";
import { tocMetanovel } from "./parsers/metanovel.js";
import { bodyKonkon, tocKonkon } from "./parsers/konkon.js";
import { tocJonaxxStories } from "./parsers/jonaxxstories.js";
import { tocTigerTranslations } from "./parsers/tigertranslations.js";
import { tocUniversalNovel } from "./parsers/universalnovel.js";
import { tocWtNovels } from "./parsers/wtnovels.js";
import { tocTwkan } from "./parsers/twkan.js";
import { bodyNovel543, tocNovel543 } from "./parsers/novel543.js";
import { tocNovelingua } from "./parsers/novelingua.js";
import { tocScifiStories } from "./parsers/scifistories.js";
import { tocOntimestory } from "./parsers/ontimestory.js";
import { tocAsianovel } from "./parsers/asianovel.js";
import { tocXiaxueNovels } from "./parsers/xiaxuenovels.js";
import { bodySonako, tocSonako } from "./parsers/sonako.js";
import { bodyReadingpia } from "./parsers/readingpia.js";
import { bodyNeobook, tocNeobook } from "./parsers/neobook.js";
import { tocTruyenNhabo } from "./parsers/truyennhabo.js";
import { bodyIxdzs8 } from "./parsers/ixdzs8.js";
import { bodyAlicesw, tocAlicesw } from "./parsers/alicesw.js";
import { bodyCrushnovel } from "./parsers/crushnovel.js";
import { tocMatchaNovels } from "./parsers/matchanovels.js";
import { bodyShanghaiFantasy, filterShanghaiLockedLinks, tocShanghaiFantasy } from "./parsers/shanghaifantasy.js";
import { bodyNovelNice, tocNovelNice } from "./parsers/novelnice.js";
import { bodyNovelFreely, tocNovelFreely } from "./parsers/novelfreely.js";
import { bodyReadNovelMtl, tocReadNovelMtl } from "./parsers/readnovelmtl.js";
import { tocNovelphoenix } from "./parsers/novelphoenix.js";
import { tocTruyenfull } from "./parsers/truyenfull.js";
import { tocChireads } from "./parsers/chireads.js";
import { tocNovelFrance } from "./parsers/novelfrance.js";
import { tocXperimentalhamid } from "./parsers/xperimentalhamid.js";
import { bodyEfiction, tocEfiction } from "./parsers/efiction.js";
import { tocBloodshedverse } from "./parsers/bloodshedverse.js";
import { bodyMediaminer, tocMediaminer } from "./parsers/mediaminer.js";
import { tocFicbook } from "./parsers/ficbook.js";
import { tocFanfictionsFr } from "./parsers/fanfictionsfr.js";
import { bodyFanficAuthors, tocFanficAuthors } from "./parsers/fanficauthors.js";
import { tocFictionalley } from "./parsers/fictionalley.js";
import { bodyLcfanfic, tocLcfanfic } from "./parsers/lcfanfic.js";
import { bodyPhoenixsong, tocPhoenixsong } from "./parsers/phoenixsong.js";
import { tocPmdfanfiction } from "./parsers/pmdfanfiction.js";
import { tocStoriesOfArda } from "./parsers/storiesofarda.js";
import { tocTouchFluffyTail } from "./parsers/touchfluffytail.js";
import { bodyReadonlymind, tocReadonlymind } from "./parsers/readonlymind.js";
import { tocAdultFanfiction } from "./parsers/adultfanfiction.js";
import { bodyMoboreader, tocMoboreader } from "./parsers/moboreader.js";
import { bodyAnystories, tocAnystories } from "./parsers/anystories.js";
import { bodyFictionmania, tocFictionmania } from "./parsers/fictionmania.js";
import { bodyMasseffect2, tocMasseffect2 } from "./parsers/masseffect2.js";
import { bodyBiquge, tocBiquge } from "./parsers/biquge.js";
import { bodyCharvi, tocCharvi } from "./parsers/charvi.js";
import { bodyHollywoodNovels, hollywoodNovelsMeta, tocHollywoodNovels } from "./parsers/hollywoodnovels.js";
import { bodyPotionsandsnitches, tocPotionsandsnitches } from "./parsers/potionsandsnitches.js";
import { bodyTrekfanfiction, tocTrekfanfiction } from "./parsers/trekfanfiction.js";
import { bodyUtopiastories, tocUtopiastories } from "./parsers/utopiastories.js";
import { tocAsexstories } from "./parsers/asexstories.js";
import { tocHoneyfeed } from "./parsers/honeyfeed.js";
import { tocMtlnovel } from "./parsers/mtlnovel.js";
import { bodyWntl, tocWntl } from "./parsers/wntl.js";
import { bodyNovelnow, tocNovelnow } from "./parsers/novelnow.js";
import { bodyMtlNovel, metaMtlNovel, tocMtlNovel } from "./parsers/mtl-novel.js";
import { tocIndowebnovelId } from "./parsers/indowebnovel.js";
import { tocWuxiasky } from "./parsers/wuxiasky.js";
import { bodyNovelight, tocNovelight } from "./parsers/novelight.js";
import { tocXtruyen } from "./parsers/xtruyen.js";
// bodyNoveli recurses into dispatch via parsers/_shared.js (no import cycle).
setFetchChapterContent(fetchChapterContent);


// Catalogue searches live in server/src/search/<site>.js (Step 9),
// wired via server/src/search/index.js SEARCH_SITES table.


/** Hosts covered by the dedicated parsers above (used by supportedDomains). */
const MAJOR_DOMAINS = [
  "novelight.net",
  "scribblehub.com",
  "fanfiction.net",
  "fictionpress.com",
  "pandanovel.co",
  "readnovelfull.com",
  "wuxiaworld.site",
  "wuxiaworld.com",
  "sonicmtl.com",
  "hiraethtranslation.com",
  "wetriedtls.com",
  "mvlempyr.com",
  "wuxiabox.com",
  "novgo.net",
  "69shuba.com",
  "ptwxz.com",
  // New sites
  "inkitt.com",
  "literotica.com",
  "akknovel.com",
  "gravitytales.com",
  "lunoxscans.com",
  "readnovel.eu",
  "sites.google.com",
  "wuxiadreams.com",
  "mubooks.com",
  "read-novel.com",
  "realmread.com",
  "novelarchive.st",
  // Fanfic sites (wpd.my build, 6 Dec 2026)
  "psychfic.com",
  "siye.co.uk",
  "midnightwhispers.net",
  "mtt.just-once.net",
  "narutofic.org",
  "potionsandsnitches.org",
  "chaos.sycophanthex.com",
  "erosnsappho.sycophanthex.com",
  "walkingtheplank.org",
  "whofic.com",
  "gluttonyfiction.com",
  "lumos.sycophanthex.com",
  "bloodshedverse.com",
  "forums.spacebattles.com",
  "althistory.com",
  "mediaminer.org",
  "ficbook.net",
  "fanfictions.fr",
  "fanficauthors.net",
  "fictionalley-archive.org",
  "lcfanfic.com",
  "phoenixsong.net",
  "pmdfanfiction.com",
  "storiesofarda.com",
  "touchfluffytail.org",
  "readonlymind.com",
  "adult-fanfiction.org",
  "moboreader.com",
  "anystories.app",
  "fictionmania.tv",
  "masseffect2.in",
  "trekfanfiction.net",
  "utopiastories.com",
  "asexstories.com",
  "xtruyen.vn",
];

/** Chapter-body selectors for the dedicated sites, tried in order. */
const MAJOR_BODY_SELECTORS = {
  parahumans: ".entry-content",
  scribblehub: "div#chp_raw, div.chp_raw, div.fic_row",
  fanfiction: "div.storytext, #storytext",
  lightnovelworld: "#chapter-container, div.chapter-content, .chapter-container",
  ranobes: "div#arrticle, .story, #dle-content .text-story",
  webnovel: "div.chapter_content, .cha-words, .cha-content",
  readnovelfull: "#chr-content, #chapter-content, div.chapter-content",
  madara: "div.reading-content .text-left, div.reading-content, div.entry-content, .text-left",
  novelcool: ".chapter-content, .text-content, #chapterContent, .reading-content",
  allnovelfull: ".chr-c, #chapter-content, .reading-content, div.chapter-content",
  syosetu: "#novel_honbun, .p-novel__body, div#novel_color",
  kakuyomu: ".widget-episodeBody, .js-episode-body, article.widget-episodeBody",
  wuxiaworld_eu: "#chapter-content, .reader-text",
  alphapolis: "div#novelBody",
  libread: "div#article, div.txt",
  naver: "div.viewer_container",
  novelceo: "#chr-content, #chapter-content, div.chapter-content, .chapter-c",
  nineheavens: "article.chapter__article",
  lnmtl: "div.chapter-body",
  novelbinmirror: "#chr-content, #chapter-content, div.chapter-content, .chapter-c, #chapterContent",
  ttshu8: "div.content",
  wuxiaclick: "#chapterText",
  xpaoshuba: "div#content, div.content",
  tigertl: "div.entry-content",
  universalnovel: ".entry-content",
  wtnovels: "div.entry-content, div.post-content",
  twkan: "#txtcontent0",
  novel543: "div.chapter-content",
  novelingua: ".entry-content, article",
  scifistories: "article",
  ontimestory: "div.post-content, div.entry-content",
  asianovel: "#chapter-content",
  sonako: "div.mw-content-ltr",
  readingpia: "div#chapter-body, div.chapter-body",
  neobook: "div.book-text, article",
  truyennhabo: "article.blog, article",
  ilwxsm: "div.content",
  piaotia: "body",
  quanben: "div#content",
  woopread: "div[id^='chapter']",
  tomotranslations: "section.entry, .entry-content",
  shmtranslations: "article .entry-content, .entry-content",
  novelversetl: "article .entry-content, .entry-content",
  zirusmusings: "article, .chapter-content, main",
  metanovel: "#content",
  pawread: "#chapter_item",
  teanovel: "div.prose",
  wetriedtls: "div.entry-content, #chaptercontent, article, main",
  bakatsuki: ".mw-parser-output",
  fictionlive: "article.chapter:not(.choice):not(.readerPost) .chapterContent",
  xenforo: "article.message-body .bbWrapper, .message-body .bbWrapper, .message-userContent",
  creativenovels: ".entry-content, .chapter-content, article .post-content",
  nextjs: ".chapter-content, .reader-content, main article",
  novelhi: "#chr-content, #chapter-content, div.chapter-content",
  foxteller: "article",
  lightnovelpub: "#chapter-content, .chapter-content, .chapter-body",
  asianfanfics: ".story-body, .chapter-text, .container .text",
  jjwxc: "div.noveltext, #noveltext, .readtxt",
  pixivnovel: "section.novel-text, .works-display, p",
  storiesonline: "#chapter_body, .chapter-text, div#story",
  ficwad: ".storytext, #story, .storyBody",
  volarenovels: ".entry-content, .chapter-content, article .post-content",
  gravitytales: ".entry-content, .chapter-content, article",
  // New sites
  wuxiaworld: ".chapter-content, #chapter-content, .cha-words, article .content",
  readlightnovel: ".chapter-content, #chapter-content, .desc, .novel-body",
  knoxt: ".entry-content, .chapter-content, article .post-content",
  chrysanthemumgarden: ".entry-content, .chapter-content, article",
  genesistranslations: ".entry-content, .chapter-content, article",
  novelnest: "#chr-content, #chapter-content, div.chapter-content",
  novelmtl: ".chapter-content, #chapter-content, .text-content",
  novelstar: "#chr-content, #chapter-content, div.chapter-content",
  akknovel: "#chr-content, .chapter-content, #chapter-content",
  "69shuba": "#content, #booktxt, .booktxt, .readcontent",
  uukanshu: "#content, #booktxt, .booktxt, .content",
  // Fanfic sites (wpd.my build, 6 Dec 2026) — selector-only bodies.
  // Sites with stripping/walk logic use dedicated body functions instead.
  mediaminer: "div#content",
  ficbook: ".part_text",
  fanfictionsfr: "div#readarea",
  fictionalley: "main#content",
  pmdfanfiction: "#chapter-content",
  storiesofarda: "main",
  touchfluffytail: ".entry-content",
  adultfanfiction: "div.chapter-body",
  anystories: "article",
  fictionmania: "pre",
  masseffect2: "div[itemprop=articleBody]",
  asexstories: "div.story-block",
  bloodshedverse: ".storytext",
  xtruyen: ".reading-content",
};

const MAJOR_SITES = [
  [/(^|\.)scribblehub\.com$/, "scribblehub"],
  [/(^|\.)xtruyen\.vn$/, "xtruyen"],
  [/(^|\.)(fanfiction|fictionpress)\.net$/, "fanfiction"],
  [/(^|\.)parahumans\.wordpress\.com$/, "parahumans"],
  [/(^|\.)fictionpress\.com$/, "fanfiction"],
  [/(^|\.)pandanovel\.co$/, "lightnovelworld"],
  [/(^|\.)mvlempyr\.(com|io)$/, "mvlempyr"],
  [/(^|\.)lunoxscans\.com$/, "lunox"],
  [/(^|\.)timotxt\.com$/, "timotxt"],
  [/(^|\.)wuxia\.click$/, "wuxiaclick"],
  [/(^|\.)piaotia\.com$/, "piaotia"],
  [/(^|\.)ptwxz\.com$/, "piaotia"],
  [/(^|\.)quanben\.io$/, "quanben"],
  [/(^|\.)woopread\.com$/, "woopread"],
  [/(^|\.)konkon\.ink$/, "konkon"],
  [/(^|\.)tomotranslations\.com$/, "tomotranslations"],
  [/(^|\.)shmtranslations\.com$/, "shmtranslations"],
  [/(^|\.)novelversetranslations\.com$/, "novelversetl"],
  [/(^|\.)zirusmusings\.net$/, "zirusmusings"],
  [/(^|\.)pawread\.com$/, "pawread"],
  [/(^|\.)teanovel\.com$/, "teanovel"],
  [/(^|\.)wetriedtls\.com$/, "wetriedtls"],
  [/(^|\.)ckandawrites\.online$/, "ckanda"],
  [/(^|\.)snoutandco\.ca$/, "snoutandco"],
  [/(^|\.)jonaxxstories\.com$/, "jonaxx"],
  [/(^|\.)tigertranslations\.org$/, "tigertl"],
  [/(^|\.)universalnovel\.com$/, "universalnovel"],
  [/(^|\.)wtnovels\.com$/, "wtnovels"],
  [/(^|\.)twkan\.com$/, "twkan"],
  [/(^|\.)novel543\.com$/, "novel543"],
  [/(^|\.)novelingua\.com$/, "novelingua"],
  [/(^|\.)scifistories\.com$/, "scifistories"],
  [/(^|\.)ontimestory\.eu$/, "ontimestory"],
  [/(^|\.)asianovel\.net$/, "asianovel"],
  [/(^|\.)sonako\.(fandom\.com|wikia\.com)$/, "sonako"],
  [/(^|\.)readingpia\.me$/, "readingpia"],
  [/(^|\.)neobook\.org$/, "neobook"],
  [/(^|\.)truyennhabo\.com$/, "truyennhabo"],
  [/(^|\.)ranobes\.com$/, "ranobes"],
  [/(^|\.)webnovel\.com$/, "webnovel"],
  [/(^|\.)(readnovelfull\.com|wuxiabox\.com)$/, "readnovelfull"],
    [
    /(^|\.)(wuxiaworld\.site|woopread\.com|sonicmtl\.com|hiraethtranslation\.com|wetriedtls\.com|mvlempyr\.com)$/,
    "madara",
  ],
  [/(^|\.)novelnice\.com$/, "novelnice"],
  [/(^|\.)novelfreely\.com$/, "novelfreely"],
  [/(^|\.)ncode\.syosetu\.com$/, "syosetu"],
  [/(^|\.)kakuyomu\.jp$/, "kakuyomu"],
  [/(^|\.)novelcool\.com$/, "novelcool"],
  [/(^|\.)allnovelfull\.(com|net)$/, "allnovelfull"],
  [/(^|\.)wuxiaworld\.eu$/, "wuxiaworld_eu"],
  [/(^|\.)baka-tsuki\.org$/, "bakatsuki"],
  [/(^|\.)alternatehistory\.com$/, "xenforo"],
  [/(^|\.)alphapolis\.co\.jp$/, "alphapolis"],
  [/(^|\.)libread\.com$/, "libread"],
  [/(^|\.)novel\.naver\.com$/, "naver"],
  [/(^|\.)novelceo\.com$/, "novelceo"],
  [/(^|\.)noveldrama\.org$/, "novelceo"],
  [/(^|\.)nineheavens\.org$/, "nineheavens"],
  [/(^|\.)ixdzs8\.com$/, "ixdzs8"],
  [/(^|\.)lnmtl\.com$/, "lnmtl"],
  [/(^|\.)novel-bin\.(com|net|org)$/, "novelbinmirror"],
  [/(^|\.)ttshu8\.com$/, "ttshu8"],
  [/(^|\.)xpaoshuba\.com$/, "xpaoshuba"],
  [/(^|\.)forum\.questionablequesting\.com$/, "xenforo"],
  [/(^|\.)creative-novels\.com$/, "creativenovels"],
  [/(^|\.)jjwxc\.net$/, "jjwxc"],
  [/(^|\.)pixiv\.net$/, "pixivnovel"],
  [/(^|\.)storiesonline\.net$/, "storiesonline"],
  [/(^|\.)ficwad\.com$/, "ficwad"],
  [/(^|\.)wuxiaworld\.com$/, "wuxiaworld"],
  [/(^|\.)inkitt\.com$/, "inkitt"],
  [/(^|\.)akknovel\.com$/, "readlightnovel"],
  [/(^|\.)literotica\.com$/, "literotica"],
  [/(^|\.)fimfiction\.net$/, "fimfiction"],
  [/(^|\.)69shuba\.com$/, "69shuba"],
];

export function siteKey(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^www\./, "");
  if (host.includes("freewebnovel.com")) return "freewebnovel";
  if (host.includes("novelfire.") || host.includes("novelcake.") || host.includes("readfromhome.")) return "novelfire";
  if (host.includes("jadescrolls.com")) return "jadescrolls";
  if (host.includes("snowytranslations.com")) return "snowytranslations";
  if (host.includes("novgo.")) return "novgo";
  if (host.includes("zenithtls.com")) return "zenithtls";
  if (host.includes("hako.vn") || host.includes("docln.")) return "hako";
  if (host.includes("tianyabooks.com")) return "tianya";
  if (host.includes("novelbuddy.")) return "novelbuddy";
  if (host.includes("webnovelonline.com")) return "novelbuddy";
  if (host.includes("crescentmoon.blog") || host.includes("ikigainovels.wordpress.com")) return "crescentmoon";
  if (host.includes("novelarrow.com")) return "novelarrow";
  if (host.includes("readnovelfull.")) return "readnovelfull";
  if (host.includes("novelfull.net")) return "novelfullnet";
  if (host.includes("novelfull.com")) return "novelfullcom";
  if (host.includes("novelfull.")) return "novelfull";
  if (host.includes("wattpad.com")) return "wattpad";
  if (host.includes("novelhi.com")) return "novelhi";
  if (host.includes("foxteller.com")) return "foxteller";
  if (host === "m.88xiaoshuo.net") return "xpaoshuba";
  if (host === "m.ilwxs.com") return "ilwxsm";
  if (host === "m.metanovel.org") return "metanovel";
  if (host.includes("creative-novels.com")) return "creativenovels";
  if (host.includes("readnovelmtl.com")) return "readnovelmtl";
  if (host.includes("shanghaifantasy.com")) return "shanghaifantasy";
  if (host.includes("alicesw.")) return "alicesw";
  if (host === "crushnovelpo.blog" || host === "crushread.com" || host.endsWith(".crushread.com")) return "crushnovel";
  if (host.includes("matchanovels.com")) return "matchanovels";
  // New sites
  if (host === "wuxiaworld.com" || host.endsWith(".wuxiaworld.com")) return "wuxiaworld";
  if (host.includes("inkitt.com")) return "inkitt";
  if (host === "akknovel.com") return "readlightnovel";
  if (host.includes("literotica.com")) return "literotica";
  if (host.includes("69shuba.com")) return "69shuba";
  if (host.includes("novelight.net")) return "novelight";
  if (host.includes("honeyfeed.fm")) return "honeyfeed";
  if (host.includes("mtlnovel.me")) return "mtlnovel";
  if (host.includes("mtl-novel.com")) return "mtlnovelcom";
  if (host.includes("wntl.net")) return "wntl";
  if (host.includes("novelnow.com")) return "novelnow";
  if (host.includes("xiaxuenovels.xyz")) return "xiaxuenovels";
  if (host.includes("novelphoenix.com")) return "novelphoenix";
  if (host.includes("borntobenovel.com")) return "borntobenovel";
  if (host.includes("raeinovels.com")) return "raeinovels";
  if (host.includes("truyenfull.")) return "truyenfull";
  if (host.includes("skynovels.net")) return "skynovels";
  if (host.includes("fucknovelpia.com")) return "fucknovelpia";
  if (host === "readhive.org" || host.endsWith(".readhive.org")) return "readhive";
  if (host === "fiction.live" || host.endsWith(".fiction.live")) return "fictionlive";
  if (host === "archiveofourown.org" || host.endsWith(".archiveofourown.org")) return "ao3";
  if (host === "royalroad.com" || host.endsWith(".royalroad.com") || host === "royalroadl.com") return "royalroad";
  if (host.includes("chireads.com")) return "chireads";
  if (host.includes("novelfrance.fr")) return "novelfrance";
  if (host.includes("xperimentalhamid.com")) return "xperimentalhamid";
  // Fanfic sites (wpd.my build, 6 Dec 2026): generic eFiction family
  if (host.includes("psychfic.com")) return "efiction";
  if (host.includes("siye.co.uk")) return "efiction";
  if (host.includes("midnightwhispers.net")) return "efiction";
  if (host.includes("mtt.just-once.net")) return "efiction";
  if (host.includes("narutofic.org")) return "efiction";
  if (host.includes("potionsandsnitches.org")) return "potionsandsnitches";
  if (host.includes("chaos.sycophanthex.com")) return "efiction";
  if (host.includes("erosnsappho.sycophanthex.com")) return "efiction";
  if (host.includes("walkingtheplank.org")) return "efiction";
  if (host.includes("whofic.com")) return "efiction";
  if (host.includes("gluttonyfiction.com")) return "efiction";
  if (host.includes("lumos.sycophanthex.com")) return "efiction";
  if (host.includes("bloodshedverse.com")) return "bloodshedverse";
  if (host.includes("spacebattles.com")) return "xenforo";
  if (host.includes("althistory.com")) return "xenforo";
  if (host.includes("mediaminer.org")) return "mediaminer";
  if (host.includes("ficbook.net")) return "ficbook";
  if (host.includes("fanfictions.fr")) return "fanfictionsfr";
  if (host.includes("fanficauthors.net")) return "fanficauthors";
  if (host.includes("fictionalley-archive.org")) return "fictionalley";
  if (host.includes("lcfanfic.com")) return "lcfanfic";
  if (host.includes("phoenixsong.net")) return "phoenixsong";
  if (host.includes("pmdfanfiction.com")) return "pmdfanfiction";
  if (host.includes("storiesofarda.com")) return "storiesofarda";
  if (host.includes("touchfluffytail.org")) return "touchfluffytail";
  if (host.includes("readonlymind.com")) return "readonlymind";
  if (host.includes("adult-fanfiction.org")) return "adultfanfiction";
  if (host.includes("moboreader.com")) return "moboreader";
  if (host.includes("anystories.app")) return "anystories";
  if (host.includes("fictionmania.tv")) return "fictionmania";
  if (host.includes("masseffect2.in")) return "masseffect2";
  if (host === "biquge.tw" || host.endsWith(".biquge.tw")) return "biquge";
  if (host === "charvi-novel.blogspot.com") return "charvi";
  if (host === "hollywoodnovels.blogspot.com") return "hollywoodnovels";
  if (host.includes("trekfanfiction.net")) return "trekfanfiction";
  if (host.includes("utopiastories.com")) return "utopiastories";
  if (host.includes("asexstories.com")) return "asexstories";
  if (host.includes("lncrawl.bitanon.dev")) return "lncrawl";
  if (host.includes("noveli.to")) return "noveli";
  if (host.includes("lightnovel.to")) return "lightnovelto";
  if (host.includes("readallnovel.online")) return "readallnovel";
  if (host.includes("novelroll.com")) return "novelroll";
  if (host.includes("novelping.com")) return "novelping";
  if (host.includes("readnovel.eu")) return "readnoveleu";
  if (host.includes("sites.google.com")) return "googlesites";
  if (host.includes("wuxiadreams.com")) return "wuxiadreams";
  if (host.includes("mubooks.com")) return "mubooks";
  if (host.includes("read-novel.com")) return "readnovel";
  if (host.includes("realmread.com")) return "realmread";
  if (host.includes("novelarchive.st")) return "novelarchive";

  for (const [re, key] of MAJOR_SITES) {
    if (re.test(host)) return key;
  }
  return "generic";
}

// --- JonaxxStories (jonaxxstories.com): WordPress comment machinery leaks
// into the swept TOC — the a.comment-reply-link "Reply" anchor
// (?replytocom={id}#respond, plus bare #respond self-links), #comment-
// permalinks, ?share= links, and
// /amp/ + /feed/ self-variants of a post URL. Filter them from whatever
// route produced the list (cleanup only; the book landing page carries no
// fuller list to walk).
function cleanJonaxxToc(items) {
  const seen = new Set();
  const out = [];
  for (const item of items || []) {
    let url = item.url || '';
    if (!url) continue;
    if (url.includes('replytocom') || url.includes('#comment-') || url.includes('#respond') || url.includes('?share=')) continue;
    url = url.replace(/\/(amp|feed)\/?$/, '/');
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ ...item, url });
  }
  return out;
}

/** Returns [{ url, title }]. */
// TOC through the Firecrawl session for hosts whose wall blocks even the
// table of contents (fanfiction.net). Heuristic link sweep on the fetched
// HTML, plus fanfiction.net's chapter-select dropdown.
async function firecrawlToc(tocUrl) {
  const host = new URL(tocUrl).hostname;
  // ScribbleHub TOC paginates 15/page: a one-page sweep would ship a
  // 15-chapter stub of a 100+ chapter book. Its parser rides the
  // session with the site's whole-list ajax call instead (bounded).
  if (/scribblehub\.com$/i.test(host)) return tocScribbleHubFirecrawl(tocUrl);
  const html = await firecrawlFetchHtml(tocUrl);
  const doc = parseHtml(html);
  if (/fanfiction\.net$/i.test(host)) {
    const m = tocUrl.match(/fanfiction\.net\/s\/(\d+)/i);
    const opts = [...doc.querySelectorAll("select#chap_select option, select[name='chapter'] option")];
    if (m && opts.length) {
      return opts.map((o, i) => ({
        url: `https://www.fanfiction.net/s/${m[1]}/${o.getAttribute("value") || i + 1}/`,
        title: (o.textContent || "").trim() || `Chapter ${i + 1}`,
      }));
    }
  }
  let swept = heuristicTocLinks(doc, tocUrl);
  // ShanghaiFantasy's API marks locked chapters with a boolean the
  // anchor sweep cannot see; drop rows the HTML marks locked/premium
  // so a paywalled chapter never enters the list (see the parser).
  if (/shanghaifantasy\.com$/i.test(host)) {
    swept = filterShanghaiLockedLinks(doc, swept, tocUrl);
  }
  if (swept.length) return swept;
  const e = new Error("Firecrawl session returned no chapter list");
  e.blocked = true;
  throw e;
}


// Premium/paywalled hosts are unsupported everywhere, enforced here so
// no endpoint or parser path can reach them (22 Dec 2026).
const PREMIUM_HOSTS = ["webnovel.com", "wbnv.in"]; // wbnv.in is Webnovel's short-link domain (28 Dec 2026)
export function assertNotPremium(url) {
  let host = "";
  try { host = new URL(String(url || "")).hostname.toLowerCase(); } catch { return; }
  if (PREMIUM_HOSTS.some((h) => host === h || host.endsWith("." + h))) {
    const e = new Error("Webnovel is a premium site — its chapters are paywalled, so we can't convert books from there. Please use a free site instead.");
    e.premiumSite = true;
    throw e;
  }
}

// Flipbook / ebook-reader links carry no chapter text: FlipHTML5 and
// AnyFlip serve page images, Odilo's reader is an account ebook shell.
// Jobs against them only churned to "All chapters failed to download"
// (1 Jan 2027 sweep: online.fliphtml5.com, nubereader-epub.odilotk.es).
// Fail fast with the real reason at the same shared layer.
const READER_ONLY_HOSTS = ["fliphtml5.com", "anyflip.com", "odilotk.es"];
export function assertConvertible(url) {
  assertNotPremium(url);
  let host = "";
  try { host = new URL(String(url || "")).hostname.toLowerCase(); } catch { return; }
  if (READER_ONLY_HOSTS.some((h) => host === h || host.endsWith("." + h))) {
    const e = new Error("That link is a flipbook / ebook-reader page, not a novel site — its pages are images or locked in a reader, so there is no chapter text to convert. Please paste the book's page on a free novel site instead.");
    e.unsupportedReader = true;
    throw e;
  }
}

// TocSink contract (1 Jan 2027): ctx is optional {emit, signal, mode,
// deadlineMs}. Parsers that ignore it keep working — the sink emits their
// whole list once at the end. Parsers that emit per page-batch get dedupe
// + order preserved. Only a returned full list completes the sink; a throw
// (incl. incompleteError after partial emits) is a failure, never a
// partial-but-complete list. See server/src/tocStream.js.
export async function fetchChapterLinks(tocUrl, linkSelector = "", ctx = null) {
  // Links copied from a page we served carry our own proxy in front.
  if (PROXIES.some((p) => p && tocUrl.startsWith(p))) tocUrl = unwrapProxyUrl(tocUrl);
  assertConvertible(tocUrl);
  const sink = createTocSink(ctx || {});
  const host = (() => { try { return new URL(tocUrl).hostname; } catch { return ""; } })();
  try {
    const items = await fetchChapterLinksInner(tocUrl, linkSelector, sink.ctx);
    sink.finish(items);
    recordTocTiming({ host, tocMs: Date.now() - sink.state.startedAt, firstBatchMs: sink.state.firstBatchMs, pages: sink.state.pages, mode: sink.state.mode, complete: true, chapters: items?.length || 0 });
    return items;
  } catch (e) {
    if (e?.blocked && firecrawlHost(new URL(tocUrl).hostname)) {
      const items = await firecrawlToc(tocUrl);
      recordFetch("firecrawl");
      recordToc("firecrawl", items?.length || 0);
      sink.finish(items);
      recordTocTiming({ host, tocMs: Date.now() - sink.state.startedAt, firstBatchMs: sink.state.firstBatchMs, pages: sink.state.pages, mode: sink.state.mode, complete: true, chapters: items?.length || 0 });
      return items;
    }
    sink.fail(e);
    recordTocTiming({ host, tocMs: Date.now() - sink.state.startedAt, firstBatchMs: sink.state.firstBatchMs, pages: sink.state.pages, mode: sink.state.mode, complete: false, chapters: sink.state.emitted });
    recordToc("none", 0);
    throw e;
  }
}

async function fetchChapterLinksInner(tocUrl, linkSelector = "", ctx = null) {
  const key = siteKey(new URL(tocUrl).hostname);
  const isJonaxx = new URL(tocUrl).hostname.includes("jonaxxstories.com");
  const dedicated = async () => {
    switch (key) {
      case "freewebnovel":
        return tocFreeWebNovel(tocUrl, ctx);
      case "novelfire":
        return tocNovelFire(tocUrl, ctx);
      case "jadescrolls":
        return tocJadeScrolls(tocUrl, ctx);
      case "snowytranslations":
        return tocSnowyTranslations(tocUrl, ctx);
      case "novgo":
        return tocNovGo(tocUrl, ctx);
      case "novelbuddy":
        return tocNovelBuddy(tocUrl, ctx);
      case "borntobenovel":
        return tocBornToBeNovel(tocUrl, ctx);
      case "raeinovels":
        return tocRaeiNovels(tocUrl, ctx);
      case "lncrawl":
        return tocLncrawl(tocUrl, ctx);
      case "noveli":
        return tocNoveli(tocUrl, ctx);
      case "lightnovelto":
        return tocLightNovelTo(tocUrl, ctx);
      case "readallnovel":
        return tocReadAllNovel(tocUrl, ctx);
      case "novelroll":
        return tocNovelRoll(tocUrl, ctx);
      case "novelping":
        return tocNovelPing(tocUrl, ctx);
      case "readnoveleu":
        return tocReadNovelEu(tocUrl, ctx);
      case "googlesites":
        return tocGoogleSites(tocUrl, ctx);
      case "wuxiadreams":
        return tocWuxiadreams(tocUrl, ctx);
      case "mubooks":
        return tocMubooks(tocUrl, ctx);
      case "readnovel":
        return tocReadNovel(tocUrl, ctx);
      case "realmread":
        return tocRealmRead(tocUrl, ctx);
      case "novelarchive":
        return tocNovelArchive(tocUrl, ctx);
      case "crescentmoon":
        return tocCrescentMoon(tocUrl, ctx);
      case "novelarrow":
        return tocNovelArrow(tocUrl, ctx);
      case "novelfullnet":
      case "novelfullcom":
      case "novelfull":
        return tocNovelFull(tocUrl, ctx);
      case "wattpad":
        return tocWattpad(tocUrl, ctx);
      case "hako":
        return tocHako(tocUrl, ctx);
      case "tianya":
        return tocTianya(tocUrl, ctx);
      case "scribblehub":
        return tocScribbleHub(tocUrl, ctx);
      case "fanfiction":
        return tocFanFiction(tocUrl, ctx);
      case "parahumans":
        return tocParahumans(tocUrl, ctx);
      case "lightnovelworld":
        return tocLightNovelWorld(tocUrl, ctx);
      case "ranobes":
        return tocRanobes(tocUrl, ctx);
      case "webnovel":
        return tocWebnovel(tocUrl, ctx);
      case "readnovelfull":
        return tocReadNovelFull(tocUrl, ctx);
      case "madara":
        return tocMadara(tocUrl, ctx);
      case "novelnice":
        return tocNovelNice(tocUrl, ctx);
      case "novelfreely":
        return tocNovelFreely(tocUrl, ctx);
      case "novelcool":
        return tocNovelCool(tocUrl, ctx);
      case "allnovelfull":
        return tocAllNovelFull(tocUrl, ctx);
      case "syosetu":
        return tocSyosetu(tocUrl, ctx);
      case "novel18":
        return tocNovel18(tocUrl, ctx);
      case "kakuyomu":
        return tocKakuyomu(tocUrl, ctx);
      case "wuxiaworld_eu":
        return tocWuxiaWorldEu(tocUrl, ctx);
      case "bakatsuki":
        return tocBakaTsuki(tocUrl, ctx);
      case "alphapolis":
        return tocAlphapolis(tocUrl, ctx);
      case "libread":
        return tocLibread(tocUrl, ctx);
      case "naver":
        return tocNaver(tocUrl, ctx);
      case "novelceo":
        return tocNovelCeo(tocUrl, ctx);
      case "nineheavens":
        return tocNineHeavens(tocUrl, ctx);
      case "lnmtl":
        return tocLnmtl(tocUrl, ctx);
      case "novelbinmirror":
        return tocNovelBinMirror(tocUrl, ctx);
      case "ttshu8":
        return tocTtshu8(tocUrl, ctx);
      case "xpaoshuba":
        return tocXpaoshuba(tocUrl, ctx);
      case "ilwxsm":
        return tocIlwxsMobile(tocUrl, ctx);
      case "quanben":
        return tocQuanben(tocUrl, ctx);
      case "woopread":
        return tocWoopRead(tocUrl, ctx);
      case "metanovel":
        return tocMetanovel(tocUrl, ctx);
      case "konkon":
        return tocKonkon(tocUrl, ctx);
      case "tomotranslations":
        return tocTomoTranslations(tocUrl, ctx);
      case "shmtranslations":
        return tocShmTranslations(tocUrl, ctx);
      case "novelversetl":
        return tocNovelVerseTranslations(tocUrl, ctx);
      case "zirusmusings":
        return tocZirusMusings(tocUrl, ctx);
      case "pawread":
        return tocPawRead(tocUrl, ctx);
      case "teanovel":
        return tocTeanovel(tocUrl, ctx);
      case "wetriedtls":
        return tocWeTriedTls(tocUrl, ctx);
      case "ckanda":
        return tocCkandaWrites(tocUrl, ctx);
      case "snoutandco":
        return tocSnoutAndCo(tocUrl, ctx);
      case "jonaxx":
        return tocJonaxxStories(tocUrl, ctx);
      case "tigertl":
        return tocTigerTranslations(tocUrl, ctx);
      case "universalnovel":
        return tocUniversalNovel(tocUrl, ctx);
      case "wtnovels":
        return tocWtNovels(tocUrl, ctx);
      case "twkan":
        return tocTwkan(tocUrl, ctx);
      case "novel543":
        return tocNovel543(tocUrl, ctx);
      case "novelingua":
        return tocNovelingua(tocUrl, ctx);
      case "scifistories":
        return tocScifiStories(tocUrl, ctx);
      case "ontimestory":
        return tocOntimestory(tocUrl, ctx);
      case "asianovel":
        return tocAsianovel(tocUrl, ctx);
      case "sonako":
        return tocSonako(tocUrl, ctx);
      case "neobook":
        return tocNeobook(tocUrl, ctx);
      case "truyennhabo":
        return tocTruyenNhabo(tocUrl, ctx);
      case "mvlempyr":
        return tocMvlempyr(tocUrl, ctx);
      case "lunox":
        return tocLunox(tocUrl, ctx);
      case "timotxt":
        return tocTimotxt(tocUrl, ctx);
      case "wuxiaclick":
        return tocWuxiaClick(tocUrl, ctx);
      case "xenforo":
        return tocXenForo(tocUrl, ctx);
      case "creativenovels":
        return tocCreativeNovels(tocUrl, ctx);
      case "novelhi":
        return tocNovelHi(tocUrl, ctx);
      case "jjwxc":
        return tocJjwxc(tocUrl, ctx);
      case "pixivnovel":
        return tocPixivNovel(tocUrl, ctx);
      case "storiesonline":
        return tocStoriesOnline(tocUrl, ctx);
      case "ficwad":
        return tocFicwad(tocUrl, ctx);
      case "readnovelmtl":
        return tocReadNovelMtl(tocUrl, ctx);
      case "shanghaifantasy":
        return tocShanghaiFantasy(tocUrl, ctx);
      case "alicesw":
        return tocAlicesw(tocUrl, ctx);
      case "novelphoenix":
        return tocNovelphoenix(tocUrl, ctx);
      case "truyenfull":
        return tocTruyenfull(tocUrl, ctx);
      case "skynovels":
        return tocSkynovels(tocUrl, ctx);
      case "fucknovelpia":
        return tocFuckNovelpia(tocUrl, ctx);
      case "readhive":
        return tocReadhive(tocUrl, ctx);
      case "fictionlive":
        return tocFictionLive(tocUrl, ctx);
      case "ao3":
        return tocAo3(tocUrl, ctx);
      case "royalroad":
        return tocRoyalRoad(tocUrl, ctx);
      case "chireads":
        return tocChireads(tocUrl, ctx);
      case "novelfrance":
        return tocNovelFrance(tocUrl, ctx);
      case "xperimentalhamid":
        return tocXperimentalhamid(tocUrl, ctx);
      // Fanfic sites (wpd.my build, 6 Dec 2026)
      case "efiction":
        return tocEfiction(tocUrl, ctx);
      case "bloodshedverse":
        return tocBloodshedverse(tocUrl, ctx);
      case "mediaminer":
        return tocMediaminer(tocUrl, ctx);
      case "ficbook":
        return tocFicbook(tocUrl, ctx);
      case "fanfictionsfr":
        return tocFanfictionsFr(tocUrl, ctx);
      case "fanficauthors":
        return tocFanficAuthors(tocUrl, ctx);
      case "fictionalley":
        return tocFictionalley(tocUrl, ctx);
      case "lcfanfic":
        return tocLcfanfic(tocUrl, ctx);
      case "phoenixsong":
        return tocPhoenixsong(tocUrl, ctx);
      case "pmdfanfiction":
        return tocPmdfanfiction(tocUrl, ctx);
      case "storiesofarda":
        return tocStoriesOfArda(tocUrl, ctx);
      case "touchfluffytail":
        return tocTouchFluffyTail(tocUrl, ctx);
      case "readonlymind":
        return tocReadonlymind(tocUrl, ctx);
      case "adultfanfiction":
        return tocAdultFanfiction(tocUrl, ctx);
      case "moboreader":
        return tocMoboreader(tocUrl, ctx);
      case "anystories":
        return tocAnystories(tocUrl, ctx);
      case "fictionmania":
        return tocFictionmania(tocUrl, ctx);
      case "masseffect2":
        return tocMasseffect2(tocUrl, ctx);
      case "biquge":
        return tocBiquge(tocUrl);
      case "charvi":
        return tocCharvi(tocUrl);
      case "hollywoodnovels":
        return tocHollywoodNovels(tocUrl);
      case "potionsandsnitches":
        return tocPotionsandsnitches(tocUrl, ctx);
      case "trekfanfiction":
        return tocTrekfanfiction(tocUrl, ctx);
      case "utopiastories":
        return tocUtopiastories(tocUrl, ctx);
      case "asexstories":
        return tocAsexstories(tocUrl, ctx);
      case "matchanovels":
        return tocMatchaNovels(tocUrl, ctx);
      // New sites
      case "wuxiaworld":
        return tocWuxiaWorld(tocUrl, ctx);
      case "inkitt":
        return tocInkitt(tocUrl, ctx);
      case "readlightnovel":
        return tocReadLightNovel(tocUrl, ctx);
      case "literotica":
        return tocLiterotica(tocUrl, ctx);
      case "fimfiction":
        return tocFimfiction(tocUrl, ctx);
      case "69shuba":
        return toc69shuba(tocUrl);
      case "novelight":
        return tocNovelight(tocUrl, ctx);
      case "honeyfeed":
        return tocHoneyfeed(tocUrl, ctx);
      case "mtlnovel":
        return tocMtlnovel(tocUrl, ctx);
      case "mtlnovelcom":
        return tocMtlNovel(tocUrl, ctx);
      case "wntl":
        return tocWntl(tocUrl, ctx);
      case "novelnow":
        return tocNovelnow(tocUrl, ctx);
      case "xiaxuenovels":
        return tocXiaxueNovels(tocUrl, ctx);
      case "xtruyen":
        return tocXtruyen(tocUrl);

      default:
        return [];
    }
  };

  if (key !== "generic") {
    try {
      const items = await dedicated();
      if (items?.length) { recordToc("custom", items.length); return isJonaxx ? cleanJonaxxToc(items) : items; }
    } catch (e) {
      // A proven bot wall applies to every fallback too — don't re-churn.
      // Nor may a list known to be partial be swapped for a guessed one.
      if (e?.blocked || e?.restricted || e?.premiumSite || isIncomplete(e)) throw e;
      console.warn("[fetcher] dedicated TOC parser failed", key, e?.message || e);
    }
  }

  // Slow-first-batch hosts with a proven faster complete list
  // (indowebnovel.id/.com, wuxiasky.net, 2 Jan 2027): their parsers emit the
  // opening chapters after page 1. Host-scoped here, not in siteKey, so
  // chapter body/meta keep their existing generic/config paths. A plain
  // or incomplete failure falls through to the generic complete list
  // below (the sink dedupes any preview already emitted); a proven bot
  // wall rethrows so the Firecrawl TOC route can answer.
  const fastHost = new URL(tocUrl).hostname.toLowerCase().replace(/^www\./, "");
  const fastToc = fastHost === "indowebnovel.id" || fastHost === "indowebnovel.com" ? tocIndowebnovelId
    : fastHost === "wuxiasky.net" ? tocWuxiasky : null;
  if (fastToc) {
    try {
      const items = await fastToc(tocUrl, ctx);
      if (items?.length) { recordToc("custom", items.length); return items; }
    } catch (e) {
      if (e?.blocked || e?.restricted || e?.premiumSite) throw e;
      console.warn("[fetcher] fast TOC parser failed, generic list decides", fastHost, e?.message || e);
    }
  }

  // Unknown site, or the dedicated parser came back empty: staged generic
  // path (selectors, heuristic, AI, Madara probe) inside tocFromConfig.
  const config = lookupSiteConfig(new URL(tocUrl).hostname);
  // Sites with NO defined parser (no dedicated parser, no site config):
  // the main URL itself is chapter 1, and the default parser's chapters
  // follow it. The empty title becomes "Chapter 1" downstream (job and
  // frontend both fall back to Chapter N on empty titles). A page that
  // links to itself further down is moved to the front, not listed twice;
  // only a pasted link that is itself a numbered chapter keeps its place.
  const normMainUrl = (u) => String(u || "").split("#")[0].replace(/\/$/, "");
  const withMainFirst = (list) => {
    if (key !== "generic" || config || !list?.length) return list;
    const isOwn = (i) => normMainUrl(i.url) === normMainUrl(tocUrl);
    const at = list.findIndex(isOwn);
    if (at === 0 || (at > 0 && chapterNumber(list[at]) !== null)) return list;
    return [{ url: tocUrl, title: "" }, ...list.filter((i) => !isOwn(i))];
  };
  // Blogs: a category, tag or label page, then a page of links to the chapters.
  if (key === "generic" && !config?.toc?.length && !linkSelector) {
    try {
      const posts = await tocBlogArchive(tocUrl);
      if (posts.length) { recordToc("blog-archive", posts.length); return posts; }
      const linked = await tocBlogPage(tocUrl);
      if (linked.length) { recordToc("blog-page", linked.length); return withMainFirst(linked); }
    } catch (e) {
      if (e?.blocked || e?.restricted || e?.premiumSite || isIncomplete(e)) throw e;
    }
  }
  const tocOut = {};
  const items = await tocFromConfig(tocUrl, config, linkSelector, tocOut, ctx).catch((e) => {
    if (e?.blocked || e?.restricted || e?.premiumSite || isIncomplete(e)) throw e;
    return [];
  });
  if (items.length) { recordToc(tocOut.layer || "generic", items.length); return withMainFirst(isJonaxx ? cleanJonaxxToc(items) : items); }
  // Last resort: the deterministic heuristic on a fresh fetch. If even that
  // finds no chapter-like cluster, return an honest empty result instead of
  // the old raw sweep, which returned the page's navigation as a "TOC".
  // A fetch failure here still propagates, as it did before: the caller
  // should see the real error (404, blocked), not a silent empty list.
  const doc = parseHtml(await getText(tocUrl));
  const swept = heuristicTocLinks(doc, tocUrl);
  if (swept.length) { recordToc("heuristic", swept.length); return withMainFirst(isJonaxx ? cleanJonaxxToc(swept) : swept); }
  // Single-page fallback (generic hosts only): a page with no chapter list
  // but substantial readable text - an article, a one-shot story - converts
  // as a one-chapter book instead of failing or inventing a list from the
  // page's utility links.
  if (key === "generic") {
    const textLen = (doc.body?.textContent || "").replace(/\s+/g, " ").trim().length;
    if (textLen >= 800) {
      const title =
        textOf(doc.querySelector("h1")) ||
        (doc.title || "").split(/[|\u2013\u2014]/)[0].trim() ||
        "Untitled";
      recordToc("single-page", 1);
      return withMainFirst([{ url: tocUrl, title }]);
    }
  }
  recordToc("none", 0);
  return swept;
}

// Whole-page download, used for the main URL chapter on undefined-parser
// hosts: no content selector is applied at all, so the chapter is the
// page itself (scripts/styles stripped, everything else kept - including
// the page's own nav/footer text, because "whole" means whole).
export async function fetchWholePage(url) {
  const html = await smartGetText(url, 20000, 75000);
  const doc = parseHtml(html);
  doc.querySelectorAll("script, style, noscript, template, svg, iframe").forEach((n) => n.remove());
  if (!doc.body) throw new Error("No readable content on page");
  return doc.body.innerHTML;
}

async function firecrawlChapter(chapterUrl, key, selector) {
  const html = await firecrawlFetchHtml(chapterUrl);
  // Scheduled/premium interstitials never ship as chapter text.
  if (key === "scribblehub" && scribbleHubLockedChapter(html)) {
    throw Object.assign(new Error("ScribbleHub chapter is scheduled/premium — not published free yet"), { lockedChapter: true });
  }
  const out = extractChapterFromHtml(html, chapterUrl, key, selector);
  if (!out || out.replace(/<[^>]+>/g, "").trim().length < 20) {
    const e = new Error("Firecrawl session returned no readable chapter text");
    e.blocked = true;
    throw e;
  }
  return out;
}

export async function fetchChapterContent(chapterUrl, contentSelector = "") {
  assertConvertible(chapterUrl);
  let hostname = "";
  try {
    hostname = new URL(chapterUrl).hostname;
  } catch {
    /* ignore */
  }
  const key = siteKey(hostname);
  let attemptOut = {};
  let usedGeneric = false;
  const attempt = () => {
    attemptOut = {};
    usedGeneric = false;
    switch (key) {
      case "freewebnovel":
        return bodyFreeWebNovel(chapterUrl);
      case "pixivnovel":
        return bodyPixivNovel(chapterUrl);
      case "novelfire":
        return bodyNovelFire(chapterUrl);
      case "jadescrolls":
        return bodyJadeScrolls(chapterUrl);
      case "snowytranslations":
        return bodySnowyTranslations(chapterUrl);
      case "novgo":
        return bodyNovGo(chapterUrl);
      case "novelbuddy":
        return bodyNovelBuddy(chapterUrl);
      case "borntobenovel":
        return bodyBornToBeNovel(chapterUrl);
      case "raeinovels":
        return bodyRaeiNovels(chapterUrl);
      case "lncrawl":
        return bodyLncrawl(chapterUrl);
      case "noveli":
        return bodyNoveli(chapterUrl);
      case "lightnovelto":
        return bodyLightNovelTo(chapterUrl);
      case "readallnovel":
        return bodyReadAllNovel(chapterUrl);
      case "novelroll":
        return bodyNovelRoll(chapterUrl);
      case "novelping":
        return bodyNovelPing(chapterUrl);
      case "readnoveleu":
        return bodyReadNovelEu(chapterUrl);
      case "googlesites":
        return bodyGoogleSites(chapterUrl);
      case "wuxiadreams":
        return bodyWuxiadreams(chapterUrl);
      case "mubooks":
        return bodyMubooks(chapterUrl);
      case "readnovel":
        return bodyReadNovel(chapterUrl);
      case "realmread":
        return bodyRealmRead(chapterUrl);
      case "novelarchive":
        return bodyNovelArchive(chapterUrl);
      case "crescentmoon":
        return bodyGeneric(chapterUrl, ".entry-content");
      case "novelarrow":
        return bodyNovelArrow(chapterUrl);
      case "wattpad":
        return bodyWattpad(chapterUrl);
      case "hako":
        return bodyHako(chapterUrl);
      case "tianya":
        return bodyTianya(chapterUrl);
      case "zenithtls":
        return bodyGeneric(chapterUrl, '.chapter__content, article, .entry-content');
      case "readnovelmtl":
        return bodyReadNovelMtl(chapterUrl);
      case "shanghaifantasy":
        return bodyShanghaiFantasy(chapterUrl);
      case "novelnice":
        return bodyNovelNice(chapterUrl);
      case "novelfreely":
        return bodyNovelFreely(chapterUrl);
      case "novelcool":
        return bodyNovelCool(chapterUrl);
      case "alicesw":
        return bodyAlicesw(chapterUrl);
      case "crushnovel":
        return bodyCrushnovel(chapterUrl);
      case "sonako":
        return bodySonako(chapterUrl);
      case "fictionmania":
        return bodyFictionmania(chapterUrl);
      case "masseffect2":
        return bodyMasseffect2(chapterUrl);
      case "biquge":
        return bodyBiquge(chapterUrl);
      case "charvi":
        return bodyCharvi(chapterUrl);
      case "hollywoodnovels":
        return bodyHollywoodNovels(chapterUrl);
      case "potionsandsnitches":
        return bodyPotionsandsnitches(chapterUrl);
      case "novelphoenix":
        return bodyGeneric(chapterUrl, "#content");
      case "truyenfull":
        return bodyGeneric(chapterUrl, "#chapter-c");
      case "skynovels":
        return bodySkynovels(chapterUrl);
      case "fucknovelpia":
        return bodyFuckNovelpia(chapterUrl);
      case "readhive":
        return bodyGeneric(chapterUrl, "main div.justify-center:not([x-data])");
      case "fictionlive":
        return bodyFictionLive(chapterUrl);
      case "ao3":
        return bodyAo3(chapterUrl);
      case "royalroad":
        return bodyRoyalRoad(chapterUrl);
      case "chireads":
        return bodyGeneric(chapterUrl, "div#content");
      case "novelfrance":
        return bodyGeneric(chapterUrl, ".chapter-content");
      case "xperimentalhamid":
        return bodyGeneric(chapterUrl, "article");
      // Fanfic sites (wpd.my build, 6 Dec 2026)
      case "efiction":
        return bodyEfiction(chapterUrl);
      case "xenforo":
        return bodyXenForo(chapterUrl);
      case "mediaminer":
        return bodyMediaminer(chapterUrl);
      case "fanficauthors":
        return bodyFanficAuthors(chapterUrl);
      case "lcfanfic":
        return bodyLcfanfic(chapterUrl);
      case "phoenixsong":
        return bodyPhoenixsong(chapterUrl);
      case "readonlymind":
        return bodyReadonlymind(chapterUrl);
      case "moboreader":
        return bodyMoboreader(chapterUrl);
      case "trekfanfiction":
        return bodyTrekfanfiction(chapterUrl);
      case "utopiastories":
        return bodyUtopiastories(chapterUrl);
      case "anystories":
        return bodyAnystories(chapterUrl);
      case "matchanovels":
        return bodyGeneric(chapterUrl, ".mn-lector");
      // New sites
      case "wuxiaworld":
        return bodyWuxiaWorld(chapterUrl);
      case "inkitt":
        return bodyInkitt(chapterUrl);
      case "readlightnovel":
        return bodyReadLightNovel(chapterUrl);
      case "literotica":
        return bodyLiterotica(chapterUrl);
      case "fimfiction":
        return bodyFimfiction(chapterUrl);
      case "69shuba":
        return body69shuba(chapterUrl);
      case "ixdzs8":
        return bodyIxdzs8(chapterUrl);
      case "novelhi":
        return bodyNovelHi(chapterUrl);
      case "foxteller":
        return bodyFoxteller(chapterUrl);
      case "piaotia":
        return bodyPiaotia(chapterUrl);
      case "quanben":
        return bodyQuanben(chapterUrl);
      case "konkon":
        return bodyKonkon(chapterUrl);
      case "snoutandco":
        return bodySnoutAndCo(chapterUrl);
      case "novel543":
        return bodyNovel543(chapterUrl);
      case "readingpia":
        return bodyReadingpia(chapterUrl);
      case "neobook":
        return bodyNeobook(chapterUrl);
      case "novelight":
        return bodyNovelight(chapterUrl);
      case "wntl":
        return bodyWntl(chapterUrl);
      case "novelnow":
        return bodyNovelnow(chapterUrl);
      case "mtlnovelcom":
        return bodyMtlNovel(chapterUrl);

      default:
        usedGeneric = true;
        if (MAJOR_BODY_SELECTORS[key]) {
          return bodyGeneric(chapterUrl, contentSelector || MAJOR_BODY_SELECTORS[key], attemptOut);
        }
        return bodyGeneric(chapterUrl, contentSelector, attemptOut);
    }
  };

  const textLen = (h) => (h ? h.replace(/<[^>]+>/g, "").trim().length : 0);
  // JS-shell loading placeholders (AliceSW 22 Dec: "正在加载章节")
  // are not chapter text, however long the title makes them.
  const isLoadingShell = (h) => /正在加载章节|loading chapter/i.test(h || "") && textLen(h) < 300;
  const enough = (h) => textLen(h) >= 20 && !isLoadingShell(h);
  // Some parsers already retry internally against metered APIs — don't stack
  // up to 5 reader calls per attempt) — restarting those from this outer loop
  // multiplies straight into the site's rate limit, so they get one attempt.
  // The generic path already sweeps every route inside one attempt, so a
  // single retry is plenty there too.
  // Firecrawl hosts: one direct attempt, then the session/scrape route.
  // Three ladder sweeps per chapter made webnovel jobs crawl at
  // ~1 chapter/30 s (22 Dec 2026 verification job).
  const maxAttempts = firecrawlHost(hostname) ? 1 : key === "generic" ? 2 : 3;
  let last = "";
  let lastLayer = null;
  const attemptLayer = () => (usedGeneric ? attemptOut.layer || "generic" : "custom-body");
  let thinTries = 0;
  let partial = null; // a page of a multi-page chapter could not be read
  for (let i = 0; i < maxAttempts; i++) {
    try {
      const html = await attempt();
      if (enough(html)) { recordContent(attemptLayer()); return cleanChapterContent(html); }
      if (textLen(html) > 0) {
        // The parser DID return content — the chapter is genuinely short (an
        // author's note, a prologue card). Re-downloading cannot change that:
        // allow one second chance in case the first hit was a partial page,
        // then accept the longest version instead of burning more requests.
        if (textLen(html) > textLen(last)) { last = html; lastLayer = attemptLayer(); }
        if (++thinTries >= 2) break;
      }
    } catch (e) {
      if (e?.blocked) {
        // Bounded host parsers (alicesw/crushnovel) already spent their
        // route + Firecrawl budget inside one attempt; a second session
        // or generic sweep here is what pushed the reader past Heroku's
        // 30 s router limit (HTTP 503, 2 Jan 2027).
        if (e?.chapterRouteBounded) { recordContent("failed"); throw e; }
        // Bot wall on every datacenter route: the Firecrawl session route
        // (mobile-carrier egress) is the proven way through for its hosts.
        if (firecrawlHost(hostname)) { recordFetch("firecrawl"); recordContent("firecrawl"); return firecrawlChapter(chapterUrl, key, contentSelector); }
        recordContent("failed");
        throw e;
      }
      if (e?.lockedChapter) { recordContent("failed"); throw e; } // paywalled chapter — retrying cannot
      // help, and the generic fallback below would ship the lock teaser.
      if (e?.status === 404) { recordContent("failed"); throw e; } // chapter/book gone (2026-12-20:
      // NovelNice deleted a book mid-job; swallowing the 404 here turned
      // it into "empty content", which the job runner read as a bot wall)
      if (isIncomplete(e)) partial = e;
      /* retry */
    }
    if (i < maxAttempts - 1) await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  if (!last && partial) { recordContent("failed"); throw partial; }
  // Only when the parser produced nothing at all (site changed its markup) —
  // retry through the generic path, which includes the AI selector fallback.
  if (!last && key !== "generic") {
    try {
      const genericOut = {};
      const html = await bodyGeneric(chapterUrl, contentSelector, genericOut);
      if (enough(html)) { recordContent(genericOut.layer || "generic"); return cleanChapterContent(html); }
      if (!last && html) lastLayer = genericOut.layer || "generic";
      last = last || html;
    } catch {
      /* ignore */
    }
  }
  // Thin junk from a wall page must not ship when the Firecrawl route
  // can get the real chapter (webnovel wall pages extract ~100 chars).
  if (firecrawlHost(hostname) && textLen(last) < 200) {
    try {
      const fc = await firecrawlChapter(chapterUrl, key, contentSelector);
      if (textLen(fc) > textLen(last)) { recordFetch("firecrawl"); recordContent("firecrawl"); return fc; }
    } catch { /* fall through to whatever we have */ }
  }
  if (last) { recordContent(lastLayer || "weak"); return cleanChapterContent(last); }
  // Nothing readable through the normal routes: for Firecrawl hosts the
  // empty page is usually the wall itself, so try the session route once.
  if (firecrawlHost(hostname)) { recordFetch("firecrawl"); recordContent("firecrawl"); return firecrawlChapter(chapterUrl, key, contentSelector); }
  recordContent("failed");
  throw new Error("Chapter content appears to be empty");

}

/**
 * Strip the website name and SEO tags that novel sites append to a book
 * title (in <title> / og:title): "Read <Title> Novel Online For Free",
 * "<Title> Online — ReadAllNovel", "<Title> | NovelPing", and the like.
 * Only strips segments that look like site/tag junk — a real subtitle
 * (e.g. "Re:Zero - Starting Life in Another World") is kept, and a title
 * that merely contains "Online" or "Library" (e.g. "Online Game: …",
 * "Library of Heaven's Path") is untouched. Used by fetchBookMeta so the
 * EPUB title and the Library name are clean, and by the library title
 * derivation so already-stored polluted names display cleanly.
 */
export function cleanBookTitle(raw) {
  let t = String(raw || "").replace(/\s+/g, " ").trim();
  if (!t) return t;
  const SITE_WORDS = /novel|read|online|librar|webnovel|wuxia|fanfic|manga|manhwa|manhua|book|fiction|free|stories|chapter/i;
  const BRANDS = new Set([
    "novelping", "readallnovel", "novelfull", "novelbuddy", "novelroll",
    "readnovelfree", "wuxiaworld", "royalroad", "scribblehub",
    "novelbin", "novelhall", "lightnovel", "webnovel", "readlightnovel",
    "novelupdates", "novelgo", "novelfire", "novelcool", "fanfiction",
    "wattpad", "archiveofourown", "ao3", "novelonline", "readnovel", "freenovel",
    "lightnovelpub",
  ]);
  // A brand token: the word equals a known brand, or starts with one
  // (catches suffixed forms like "wuxiaworldeu", "lightnovel.to",
  // "readnoveleu", "novelcool.com", "ao3saver.com").
  const isBrandToken = (w) => {
    const c = String(w || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!c) return false;
    if (BRANDS.has(c)) return true;
    for (const b of BRANDS) if (c.length > b.length && c.startsWith(b)) return true;
    return false;
  };
  const isBrandWord = (w) => /^[A-Z][a-z]+[A-Z]/.test(w) || /^[a-z]+[A-Z]/.test(w);
  // URL-like leading token (for titles that are really a URL).
  const isUrlToken = (w) => {
    const lw = String(w || "").toLowerCase();
    return /^(https?|www|m|web|book|works?|story|com|org|net)$/.test(lw) || lw.includes(".");
  };
  for (let i = 0; i < 5; i++) {
    const before = t;
    // A title that is really a URL ("https m.webnovel.com book shadow-slave
    // <id>"): drop the leading URL tokens, keep the book slug words.
    if (/^https?\b/i.test(t)) {
      const words = t.split(/\s+/);
      let j = 0;
      while (j < words.length && isUrlToken(words[j])) j++;
      if (j > 0 && j < words.length) t = words.slice(j).join(" ");
    }
    // Leading site-brand word (e.g. "Readallnovel A Court Of Lost Stars").
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && isBrandToken(words[0])) t = words.slice(1).join(" ");
    }
    // Leading "404" (an error-page title) and leading "Read " SEO prefix.
    t = t.replace(/^404\s+/i, "");
    t = t.replace(/^read\s+/i, "");
    // Trailing "table of contents" (a TOC page title used as the book title).
    t = t.replace(/\s+table\s+of\s+contents\s*$/i, "");
    // Trailing "read <word> novels at <brand>" — the WuxiaWorldEU /
    // ReadNovelEU title format ("... Read Wuxia Novels At Wuxiaworldeu").
    t = t.replace(/\s+read\s+\w+\s+novels?\s+at\s+\S+\s*$/i, "");
    // Trailing tag phrases at the very end.
    t = t.replace(/\s+novel\s+online(\s+for)?(\s+free)?\s*$/i, "");
    t = t.replace(/\s+online\s+(for\s+)?free\s*$/i, "");
    t = t.replace(/\s+read\s+online\s*$/i, "");
    t = t.replace(/\s+online\s+read\s*$/i, "");
    t = t.replace(/\s+free\s+online\s*$/i, "");
    t = t.replace(/\s+online\s*$/i, "");
    // Trailing URL fragment starting at https/http (mid-title URL junk).
    t = t.replace(/\s+https?\b.*$/i, "");
    // Trailing chapter-range tag from batch files ("... C1 574").
    t = t.replace(/\s+c\d+\s+\d+(\s+\d+)?\s*$/i, "");
    // Trailing "<brand> <long-number>" (a category tag + story id).
    {
      const words = t.split(/\s+/);
      const n = words.length;
      if (n > 2 && /^\d{5,}$/.test(words[n - 1]) && isBrandToken(words[n - 2])) {
        t = words.slice(0, -2).join(" ");
      }
    }
    // Trailing long numeric id on its own (a URL/story id artifact).
    t = t.replace(/\s+\d{5,}\s*$/, "");
    // Trailing "<brand> official" / "<brand> archive" (site attribution).
    {
      const words = t.split(/\s+/);
      const n = words.length;
      if (n > 2 && ["official", "archive"].includes(words[n - 1].toLowerCase()) && isBrandToken(words[n - 2])) {
        t = words.slice(0, -2).join(" ");
      }
    }
    // Leading long numeric id on its own (a work/story id artifact).
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && /^\d{5,}$/.test(words[0])) t = words.slice(1).join(" ");
    }
    // Trailing site-name segment after |, em/en dash, or hyphen — only when
    // the tail looks like a site/brand (short + site keyword, or a single
    // CamelCase brand word). A longer descriptive subtitle is kept.
    const m = t.match(/^(.*)[\s]*[|—–\-]\s*([^|—–\-]{1,40})$/);
    if (m) {
      const head = m[1].trim();
      const tail = m[2].trim();
      const tailWords = tail.split(/\s+/).length;
      if (head && tail && tailWords <= 4 && (SITE_WORDS.test(tail) || (tailWords === 1 && isBrandWord(tail)))) {
        t = head;
      }
    }
    // Trailing site-brand word (no separator left — e.g. a filename-derived
    // title), suffix-tolerant.
    {
      const words = t.split(/\s+/);
      if (words.length > 1 && isBrandToken(words[words.length - 1])) t = words.slice(0, -1).join(" ");
    }
    // Lone trailing status/tag words ("Novel", "Complete", "Read", "Free").
    // "Novel" is not stripped when it follows a/an/the — there it is part
    // of the title phrase ("... in a novel"), not a tag.
    {
      const words = t.split(/\s+/);
      const last = (words[words.length - 1] || "").toLowerCase();
      const prev = (words[words.length - 2] || "").toLowerCase();
      const isNovelAfterArticle = last === "novel" && ["a", "an", "the"].includes(prev);
      if (words.length > 1 && ["novel", "complete", "read", "free"].includes(last) && !isNovelAfterArticle) {
        t = words.slice(0, -1).join(" ");
      }
    }
    t = t.replace(/\s+/g, " ").trim();
    if (!t) { t = before; break; }
    if (t === before) break;
  }
  return t;
}

/** Fetch metadata (title / author / cover) from a TOC page, best-effort. */
export async function fetchBookMeta(tocUrl) {
  assertConvertible(tocUrl);
  // Ridibooks series pages render the book header (title / author / cover)
  // into __NEXT_DATA__; read the meta from there.
  try {
    if (new URL(tocUrl).hostname.includes("ridibooks.com")) {
      const { header, html } = await ridiSeriesPage(ridiSeriesId(tocUrl));
      const info = (header && header.information) || {};
      const title = (info.title && info.title.title) || "";
      const authors = [];
      for (const g of info.authorGroups || [])
        for (const a of g.authors || []) if (a.name) authors.push(a.name);
      const cover =
        (header &&
          header.thumbnail &&
          header.thumbnail.cover &&
          (header.thumbnail.cover.xxlarge || header.thumbnail.cover.large)) ||
        "";
      const ogDesc = (html.match(/property="og:description" content="([^"]*)"/) || [])[1] || "";
      if (title) {
        return {
          title,
          author: authors.join(", "),
          cover,
          description: ogDesc
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&amp;/g, "&")
            .trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // AO3 works pages bot-wall the server; the meta comes from the same
  // official download the TOC/chapters use (parsers/ao3.js).
  try {
    if (new URL(tocUrl).hostname.includes("royalroad.com")) {
      const meta = await royalRoadMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  try {
    if (new URL(tocUrl).hostname.includes("archiveofourown.org")) {
      const meta = await ao3Meta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // ReadNovelEU pages carry the book meta in __NEXT_DATA__; take it
  // from there so the title is clean (no "Read Wuxia Novels" suffix).
  try {
    if (new URL(tocUrl).hostname.includes("readnovel.eu")) {
      const meta = await readnovelEuMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // novel-bin.com/.net are parked shells ("Redirecting..."); meta comes
  // from the NovelPing successor archive instead.
  try {
    if (/novel-bin\.(com|net|org)$/.test(new URL(tocUrl).hostname)) {
      const meta = await novelBinMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // mtl-novel.com: generic meta picked a chapter title as the author and
  // no cover (lazy-loaded data-src); read the info table instead. The
  // parser also normalizes slash-less/chapter URLs the site 403s.
  try {
    if (new URL(tocUrl).hostname.includes("mtl-novel.com")) {
      const meta = await metaMtlNovel(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  try {
    if (new URL(tocUrl).hostname === "hollywoodnovels.blogspot.com") {
      const meta = await hollywoodNovelsMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch { /* fall through */ }
  // RealmRead pages title themselves "<Title> by <Author> — Read Free |
  // RealmRead"; take the title from the part before " by ".
  try {
    if (new URL(tocUrl).hostname.includes("realmread.com")) {
      const meta = await realmreadMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // NovelArchive pages title themselves "<Title> | Novel Archive".
  try {
    if (new URL(tocUrl).hostname.includes("novelarchive.st")) {
      const meta = await novelarchiveMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Google Sites pages title themselves "<site-name> - <novel-title>"
  // (e.g. "loveeattea - An Unbreakable Marriage"), and the site name is not
  // a known brand, so the generic cleaner would leave it in. Take the
  // title from the part after the last " - ".
  try {
    if (new URL(tocUrl).hostname.includes("sites.google.com")) {
      const meta = await googleSitesMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // WuxiaDreams pages title themselves "<Title> (novel)".
  try {
    if (new URL(tocUrl).hostname.includes("wuxiadreams.com")) {
      const meta = await wuxiadreamsMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // MuBooks pages title themselves "<Title> - Free Ongoing Web Novel |
  // MuBooks" (og:title "<Title> — MuBooks").
  try {
    if (new URL(tocUrl).hostname.includes("mubooks.com")) {
      const meta = await mubooksMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Read-Novel pages title themselves "<Title> - Read Novel" and carry
  // no og: tags.
  try {
    if (new URL(tocUrl).hostname.includes("read-novel.com")) {
      const meta = await readnovelMeta(tocUrl);
      if (meta?.title) return meta;
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // JadeScrolls pages are client-side shells with no book meta in the HTML;
  // take the meta from the same API the TOC parser uses.
  try {
    if (new URL(tocUrl).hostname.includes("jadescrolls.com")) {
      const slug = new URL(tocUrl).pathname.split("/").filter(Boolean)[1];
      if (slug) {
        const novel = await jadescrollsNovel(slug);
        return {
          title: novel.title || "",
          author: novel.author_name || "",
          cover: novel.cover_image || "",
          description: String(novel.synopsis || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // NovelBuddy pages are client-side shells with no book meta in the HTML;
  // take the meta from the same API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("novelbuddy.") || host.includes("webnovelonline.com")) {
      const id = await novelBuddyTitleId(tocUrl);
      const titleJson = await getJson(`https://api.novelbuddy.me/titles/${id}`);
      const t = titleJson?.data?.title || {};
      const authors = [...new Set((t.authors || []).map((a) => a.name).filter(Boolean))];
      if (t.name) {
        return {
          title: t.name,
          author: authors.join(", "),
          cover: t.cover || "",
          description: String(t.summary || "")
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Lncrawl pages are client-side shells with no book meta in the HTML;
  // take the meta from the same API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("lncrawl.bitanon.dev")) {
      const novelId = lncrawlNovelId(tocUrl);
      if (novelId) {
        const meta = await lncrawlNovelMeta(novelId);
        if (meta.title) return meta;
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Noveli.to pages are client-side shells with no book meta in the HTML;
  // take the meta from the same API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("noveli.to")) {
      const novelSlug = noveliNovelSlug(tocUrl);
      if (novelSlug) {
        const meta = await noveliNovelMeta(novelSlug);
        if (meta.title) return meta;
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // WNTL series pages are client-side shells with no book meta in the HTML;
  // take the meta from the same novels API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("wntl.net")) {
      const id = new URL(tocUrl).pathname.split("/").filter(Boolean)[1];
      const data = await getJson("https://wntl.net/api/novels");
      const novel = (data?.novels || []).find((n) => n.id === id);
      if (novel?.title) {
        return {
          title: novel.title,
          author: novel.author || "",
          cover: novel.cover ? `https://wntl.net${novel.cover}` : "",
          description: String(novel.description || "").replace(/\s+/g, " ").trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // NovelNow story pages are client-side shells with no book meta in the HTML;
  // take the meta from the detail API the TOC parser uses.
  try {
    const host = new URL(tocUrl).hostname;
    if (host.includes("novelnow.com")) {
      const story = new URL(tocUrl).pathname.split("/").filter(Boolean)[1] || "";
      const id = story.split("_").pop();
      const d = await getJson(
        `https://api.lyramob.com/v1/detail/${encodeURIComponent(id)}?risk=5&country=us&product=novelfun`
      );
      const info = d?.data || {};
      if (info?.name) {
        const cover = info.cover
          ? `https://s.lyramob.com/images/${String(info.cover).replace(/\.(jpg|gif)$/i, ".webp")}`
          : "";
        return {
          title: info.name,
          author: info.author || "",
          cover,
          description: String(info.description || "").replace(/\s+/g, " ").trim(),
        };
      }
    }
  } catch {
    /* fall through to HTML scraping */
  }
  // Literotica (bare-domain API), Fimfiction (story API) and Inkitt
  // (story API; generic meta picked the "Author Subscriptions" nav link
  // as author): meta from the same APIs their TOC parsers use. A
  // restricted (mature/charged) answer is final, not a fall-through.
  try {
    const host = new URL(tocUrl).hostname;
    const metaFn = host.includes("literotica.com") ? literoticaMeta
      : host.includes("fimfiction.net") ? fimfictionMeta
      : host.includes("inkitt.com") ? inkittMeta : null;
    if (metaFn) {
      const meta = await metaFn(tocUrl);
      if (meta?.title) return meta;
    }
  } catch (e) {
    if (e?.restricted || e?.lockedChapter) throw e;
    /* fall through to HTML scraping */
  }
  try {
    const doc = parseHtml(await getText(tocUrl));
    const pick = (sels) => {
      for (const s of sels) {
        const el = doc.querySelector(s);
        const v = (el?.getAttribute?.("content") || el?.textContent || "").trim();
        if (v) return v;
      }
      return "";
    };
    const pickSrc = (sels) => {
      for (const s of sels) {
        const el = doc.querySelector(s);
        const v = (
          el?.getAttribute?.("content") ||
          el?.getAttribute?.("src") ||
          el?.getAttribute?.("data-src") ||
          ""
        ).trim();
        if (v) {
          try {
            return new URL(v, tocUrl).href;
          } catch {
            return v;
          }
        }
      }
      return "";
    };
    const meta = {
      // NovelFull-family pages have no og:title and their first <h1> is the
      // genre link (e.g. "Action"), while the real title is <h3 class="title">.
      // Clean the picked title: og:title / <title> on many sites carries the
      // site name and SEO tags ("Read <Title> Novel Online For Free",
      // "<Title> | NovelPing") — strip those so the EPUB title and the
      // Library name are the book's name only (cleanBookTitle).
      title: cleanBookTitle(pick(['meta[property="og:title"]', 'meta[name="twitter:title"]', ".desc h3.title", "h3.title", "h1", "title"])),
      author: pick(['meta[property="og:novel:author"]', '[itemprop="author"]', ".author a", 'a[href*="/author/"]', 'a[href*="author"]', ".author"]),
      cover: pickSrc(['meta[property="og:image"]', ".book img", ".book-img img", ".novel-cover img", "img.cover"]),
      description: pick(['meta[property="og:description"]', 'meta[name="description"]']),
    };
    // A site that has shut down serves the same announcement on every page
    // (its meta description says so) — lightnovelpub.com: "The Light Novel
    // World platform has been suspended and permanently shut down." Fail
    // honestly instead of returning the announcement as the book's title
    // and producing a 1-chapter EPUB of the shutdown notice.
    const SHUTDOWN_RE = /permanently shut down|has been suspended|suspended and permanently|platform (has been|is) (shut down|suspended|closed down)/i;
    if (SHUTDOWN_RE.test(meta.description || "") || SHUTDOWN_RE.test(meta.title || "")) {
      let host = "";
      try { host = new URL(tocUrl).hostname.replace(/^www\./, ""); } catch { /* ignore */ }
      throw new Error(
        `${host || "This site"} has shut down — it no longer hosts novels, so there is nothing to download.`
      );
    }
    return meta;
  } catch (e) {
    // A shutdown error is a real answer, not a fetch failure — let it
    // through so the caller shows it instead of an empty title.
    if (e && /has shut down — it no longer hosts novels/.test(e.message)) throw e;
    // ScribbleHub meta is CF-walled direct; read it through the same
    // Firecrawl session the TOC/chapters use (only on direct failure,
    // so a lifted wall never spends credits for meta).
    try {
      const host = new URL(tocUrl).hostname;
      if (/scribblehub\.com$/i.test(host) && firecrawlHost(host)) {
        const meta = await scribbleHubMeta(tocUrl);
        if (meta?.title) return { ...meta, title: cleanBookTitle(meta.title) };
      }
    } catch { /* empty meta below */ }
    return { title: "", author: "", cover: "", description: "" };
  }
}

