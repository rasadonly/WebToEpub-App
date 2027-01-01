# Site registry (Steps 2–5 + Batch 1 — not read by the app yet)

`registry.json` is the single per-domain registry being built by the
10-step parser-registry refactor (plan:
`~/workspace/proactivity/parser-registry-26dec/step-plan.md`).
Step 2 seeded it mechanically; **no runtime code reads it yet**.
Step 4 generates frontend lists from it (below); Step 5 generates the
plugin parser script lists (popup.html + live-reader.html, both 320 =
the *.js files on disk in parsers/; live-reader gained LightNovelTo,
Lncrawl, NovelPing, NovelRoll, Noveli, ReadAllNovel; the not-on-disk
WebNovelFreeParser.js reference was dropped, not invented). Later
steps split parsers per site (Step 8/9).

Regenerate registry (deterministic, idempotent):

```sh
node scripts/build-registry.mjs
```

Generate frontend lists from registry (Step 4) — writes
`src/utils/supportedHosts.ts` (239 hosts + `SUPPORTED_SITE_COUNT`),
the `public/sites.html` list, and supported-site count text in
frontend pages/static HTML. Generated files carry a GENERATED header;
never hand-edit them:

```sh
node scripts/sync-registry.mjs && node scripts/validate-registry.mjs
```

Validate — **run before every deploy**, like the design guard. It
re-derives every fact from the source files and fails (exit 1, naming
the exact domain/file) on any drift between registry and reality:
parser files/registrations, siteConfigs, supported 239 set, search
86 + 35/35/35, proxyMap 440/440, popup 320 / live-reader 320 lists,
Firecrawl flags, per-domain fields, counts.

```sh
node scripts/validate-registry.mjs
# optional Step 1 baseline completeness:
node scripts/validate-registry.mjs --baseline ~/workspace/proactivity/parser-registry-26dec/baseline.json
```

Do not hand-edit `registry.json` — edit the source system it was seeded
from, or (from Step 4 on) the registry entry + re-run sync/validate.

## Schema (schemaVersion 1)

Top level: `_meta` (generator + counts), `fallbackLayers`, `search`
(server fn/route/wrapper inventories), `pluginParserFiles` (all 321),
`sites` (one entry per domain, 659).

Per site entry:

- `domain`, `supported` (in the 239 supportedDomains set)
- `conversion.owner` — precedence mirrors runtime: `custom-fetcher`
  (dedicated fetcher.js parser) → `site-config` (selector config) →
  `plugin` (browser WebToEpub parser) → `local-worker` →
  `generic-fallback`. Plus the raw facts: `customFetcher`,
  `siteConfig` (full selector config or null), `pluginParserFiles`,
  `pluginDeadSite`, `localWorker`, `frontendSiteConfig`.
- `search.engine` (SiteSearchEngine WORKING_HOSTS), `search.serverFns`
  (fetcher search fns whose body references this domain).
- `liveReader.serverFirst`, `liveReader.tocMode` (single|ajax|paginated|generic|sequential-allowlisted), `liveReader.readerBudgetMs`, `liveReader.paced` (+ `sequentialReason` when allowlisted) — reader auto-adapt Phase 3: validator fails a supported server-first site that does not declare tocMode, or a sequential TOC loop without an allowlist reason in `scripts/lib/live-reader.mjs`. Adding a site forces the reader question at registration, same checklist slot as trying search.
- `liveReader.pluginInPopupList`,
  `liveReader.pluginInLiveReaderList` (both lists generated in Step 5,
  identical 320, popup load order canonical).
- `proxies.server` / `proxies.frontend` (proxyMap routes; values drift
  between the two maps today — recorded as-is).
- `flags`: `firecrawl`, `herokuOnly`, `altareProxy`,
  `backendSupported`, `inSupportedHostsTs`.

`fallbackLayers` records what has no fixed domain: AI parser
(`server/src/aiParser.js`, optional — default parser uses no AI),
generic/DefaultParser, localWorker host patterns, pattern parsers
(`registerRule`/`registerUrlRule`, 24), manual-select parsers (11),
and parser files with no domain registration.

## Reconciliation vs Step 1 baseline

- Plugin domains: **432** literal `register()` domains (audit was
  right; baseline's 429 missed `cclawtranslations.home.blog`,
  `nulltranslation.com`, `shikkakutranslations.org` — all already in
  the 643 union via other systems) **+ 11** `registerDeadSite`
  domains. `registerManualSelect` names are not domains;
  `registerRule`/`registerUrlRule` are pattern parsers.
- Registry domains **659** = baseline union 643 + 10 dead-site domains
  not in any other system + `hako.vn` (localWorker full hostname) + 5
  backend/heroku-only hosts (`mochistar.org`, `novelfire.com`,
  `novelfire.io`, `novgo.com`, `syosetu.com`). Zero baseline domains
  missing; every parser file, config, search fn/route/wrapper
  represented.
- Step 3 validator caught a seed bug: `string[]` type annotations made
  array extraction return empty for supportedHosts/BACKEND_SUPPORTED/
  HEROKU_ONLY, so those flags seeded all-false. Extraction fixed in
  both scripts and registry regenerated (flags now 239/21/5 true).
- Step 5: popup.html referenced `WebNovelFreeParser.js`, not on disk
  anywhere in the repo — reference dropped from the generated list
  (no parser invented). Both lists now equal the 320 on-disk *.js
  parser files; the one non-JS junk file in parsers/ is excluded
  (Step 6 deletes dead files).

## Batch 1 — duplicate consolidation (26 Dec 2026)

Phase A (`c27e0de1`): full custom-handler extraction
(`scripts/lib/custom-handlers.mjs`) — siteKey conditionals, MAJOR_SITES,
toc/body dispatch switches, MAJOR_BODY_SELECTORS, fetchBookMeta,
HOST_THROTTLE/CF_PROTECTED. Owners corrected: custom-fetcher 184
(was 95), site-config 81, plugin 250, generic-fallback 144.
Of the 51 research "exact duplicates", 25 actually have custom fetcher
handlers and left the batch; 26 remained (11 family-parser domains —
Fictioneer/Readwn/Noblemtl files stay; 15 single-domain files).

Phase B: 9 of the 15 single-domain hand parsers were proven
declarative-spec-equivalent (`scripts/lib/plugin-spec.mjs` extraction +
`scripts/prove-generated-wrappers.mjs` fixture proof, hand vs generated
behavior identical) and replaced by GENERATED wrappers rendered from
`conversion.pluginSpec` by sync-registry: betwixtedbutterfly.com,
chyoa.com, exiledrebelsscanlations.com, fimfiction.net, karistudio.com,
lorenovels.com, peachpitting.com, rubymaybetranslations.com,
shintranslations.com. The other 6 stay hand-written, deferred with
reasons in `conversion.pluginSpecDeferred` (fetch/pagination/transform
logic: chosentwofanfic, mydramanovel, novelsquare, teenfic, wuxia.city,
yeduge). Validator check 11 enforces spec/wrapper agreement.

## Batch 2a+2b — base-aware overlap, localWorker, indowebnovel (26 Dec 2026)

2a (`scripts/lib/plugin-overlap.mjs`, shared by build + validate):
config/plugin overlap now includes base classes — `extends` chain plus
static references to known parser classes (UnlimitedNovelFailuresParser
extends Parser but calls `WordpressBaseParser.findContentElement`).
Per-selector `matchedIn`: subclass / base / derived-subclass /
derived-base / none; divergence = zero content-selector agreement.
The 4 WordPress false divergents (cclawtranslations, dasuitl, nyantl,
unlimitednovelfailures) classify partial-overlap with full content
overlap; divergent 5 -> 1 (indowebnovel.id), then 0 after 2b.
Duplicate counts recomputed in `_meta.counts.duplicateCounts` and
per-domain `conversion.duplicateClass`: single-plugin 250,
generic-only 144, custom-superset 119, single-custom 65,
exact-duplicate 56, partial-overlap 24, divergent 0, single-config 1.
(Exact rose from 26: derived toc forms `"<container> a"` now count.)

localWorker extraction fixed: siteKey() rules parsed (15 keys);
partial patterns `novelfire.`/`novgo.` resolve via frontendConfig
domains, so localWorker domains 12 -> 14 (novelfire.net, novgo.net
added, with `conversion.localWorkerKey`). Sibling hosts the partial
patterns would also match at runtime (novelfire.com, novgo.me,
novelfull family, ln.hako.vn) are deliberately NOT promoted — Batch 4
generation decides. hako.vn + tianyabooks.com carry
`soleBrowserFallback` + `neverDelete` (localWorker, no plugin parser).

Masked-8 (lncrawl.bitanon.dev, mvlempyr.com, neobook.org, noveli.to,
novelversetranslations.com, snoutandco.ca, wetriedtls.com,
zirusmusings.net): recorded only this batch — custom-superset with
stale/generic config layer (`configPluginOverlap` none/partial);
never delete their plugin copies (sole browser fallback) or custom.

2b indowebnovel.id chapter test (live, 26 Dec 2026): BOTH copies were
stale after a site redesign — chapter page has no `div.entry-content`
(config) and no `div.123` (plugin); prose is in `div#content`
(64 paragraphs, ~13.3k chars raw), TOC is `ul.series-chapterlists`
(no `div.lightnovel-episode`). Both copies fixed minimally, old
selectors kept as fallbacks: siteConfigs toc
`ul.series-chapterlists a` + content `div#content`; plugin
getChapterUrls/findContent same selectors. Local server smoke:
TOC stream 3,067 chapters ascending (Shadow Slave), chapter content
7,115 chars real prose, `/api/sites` 239.

Partial-overlap batch (26 Dec 2026, 24 domains, sub-batches A/B/C):
partial-overlap 24 -> 1, exact-duplicate 56 -> 79. Most "partial" was
classifier blindness, not duplication: server-fallback superset
selectors (WordPress `#content a` + generic WP toc set, Madara AJAX
holders, QQ nested `div.bbWrapper`), derived container+anchor forms
(`.read a`, `.chapter-list a`), attribute-refinement
(readhive `x-show*='releases'`, config aligned + live TOC 100 ch),
JS-escape equivalence (skydemonorder). Config alignments to plugin:
crushnovel/dummynovels/Blogus title-artifact toc selectors removed,
madnovel malformed toc selectors fixed to container+anchor form,
skydemonorder invalid double-escaped content selector removed
(linkedom-proven), readhive toc aligned to releases tab.
DEFERRED: ixdzs.tw stays partial-overlap — plugin TOC is a POST fetch
(`/novel/html/` + bid form) with whole-body link extraction, config
`ul.section-list a` is a server static approximation; site returned
403 to live check, so neither copy was touched. Family/base files
(WordpressBase, Madara, Blogus, Spacebattles, 88xiaoshuo) stay
hand-written; registry entry is the single ultimate record per domain.

Exact-duplicate generation batch (26 Dec 2026): candidate gate widened
from verbatim-selector spelling to single-domain file + full
config/plugin overlap (derived/base/server-fallback forms); spec
extractor extended with menu-container toc, content-menu toc,
WordpressBaseParser subclasses (inherited toc/content, super content
fallback), language/description/cleanInformationNode, cover
extractImgSrc/direct-src, author label/replace/constant variants,
dcterms info nodes — each pattern proof-tested hand-vs-generated on
fixtures before replacement. 20 more hand files replaced by generated
wrappers (29 total): aerialrain, asianhobbyist, czbooks, dasuitl,
goldennovel, hui3r, isotls, japtem, leafstudio,
lightnovelstranslations, mcstories, nyantl, peachpuff, quanben5,
re-library, rtd, snowycodex, velvet-reverie, watashiwasugoidesu,
zhenhunxiaoshuo. Remaining exact-duplicate domains: 24 family/multi
files (unified by registry, files stay), 26 single-domain deferred
with reasons in conversion.pluginSpecDeferred (fetch/pagination/
transform/throttle logic), 9 previously generated.
Exact batch B: spec patterns for GB2312 fetchChapter/makeOptions,
featured-element content move, label-title toc + pop chapter title,
next-sibling menu toc + footnote preprocess. 6 more generated
wrappers (35 total): dummynovels, ffxs8, m.sjks88, powanjuan,
secondlifetranslations, translationchicken. Remaining exact:
24 family/multi (registry-unified, files stay), 20 single deferred.
Exact batch C: fetch-menu toc + throttle constructor, menu-fallback +
title-adjust toc, table-column toc, first-not-loading chapter title,
style/class annotate preprocess. 4 more generated wrappers (39
total): indowebnovel, nobadnovel, taffygirl13, wanderinginn.
Remaining exact: 24 family/multi (registry-unified), 16 single
deferred (fetch/pagination/transform logic, reasons in registry).

S1 config regeneration (26 Dec 2026): supported set separated from
siteConfigs keys first — supportedDomains.json generated from registry
supported flags (identical 239 set proven), fetcher no longer spreads
SITE_CONFIGS, validator fails if separation breaks. Config fallbacks
then regenerated for the 55 custom-superset weak-config domains
(scripts/generate-superset-configs.mjs + lib/plugin-selectors.mjs:
plugin selectors base-aware + custom bodySelector, unioned with
existing, never removing selectors). Result: 23 new config entries
(169 -> 192), 12 existing updated, rest already-real or API-only.
DEFERRED (no selectors to extract, custom/API path is the parser):
novelarrow, novelight, sites.google, wattpad, jadescrolls, konkon
(API/constructed content); lncrawl/noveli/snoutandco generic
article/main config kept as honest fallback (SPA/API sites);
hako.vn no plugin parser (custom+localWorker sole, never-delete);
webnovel.com EXCLUDED — premium site removed 22 Dec by user rule,
generator refuses it. Unsupported domains gaining config entries
(e.g. allnovelfull family) stay unsupported: config is fallback
only, supported flag unchanged at 239.

## Add / edit a site (Step 10, 26 Dec 2026 — refactor complete)

See ARCHITECTURE.md "Add / edit a site" for the full procedure.
Short form: conversion = siteConfigs.json entry (selector-only) or
server/src/parsers/<site>.js + fetcher dispatch (custom logic);
browser/live = plugin parser file or generated wrapper; search =
server/src/search/<slug>.js + one SEARCH_SITES line. Supported flag seed
input is supportedDomains.json (build reads it, sync rewrites it
from the registry; a config entry alone does not support a site). Always finish with
build-registry + sync-registry + validate-registry (exit 0), local
TOC/job/search smokes, then pinned-commit deploy with jobs-idle check.
