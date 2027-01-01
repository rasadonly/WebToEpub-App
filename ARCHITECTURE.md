# LinkToEpub Architecture — read this first

Last updated: 2026-12-26. Counts change; registry is the source of truth.
Run `node scripts/validate-registry.mjs` before any deploy (like design guard).

## System tree

```
linktoepub.com
│
├── FRONTEND (React + HashRouter, GitHub Pages)        src/
│   ├── pages/            Index, Converter, Sites, Guide, Alternatives,
│   │                     WebToEpub, Privacy, NotFound
│   ├── components/
│   │   ├── ConversionForm.tsx   search UI + convert + live-reader entry
│   │   ├── LiveReaderModal.tsx  server-first, plugin-engine fallback, TTS
│   │   ├── EpubReaderModal.tsx  opens EPUB files (epub.js), TTS
│   │   ├── reader/              shared by both: controls, settings, read-aloud
│   │   └── ForumModal.tsx       Supabase forum
│   └── utils/
│       ├── backend.ts           server API wrappers (jobs, toc, search)
│       ├── supportedHosts.ts    GENERATED from registry (404) — do not edit
│       ├── localWorker.ts       browser direct parsers, 14 sites, 3rd-line fallback
│       ├── siteConfigs.ts       frontendConfig-8, gates localWorker fallback
│       ├── proxyMap.json        frontend proxy routes (440 keys)
│       └── webtoepub/bridge.ts  drives plugin engine in hidden iframe
│
├── PLUGIN ENGINE (vendored WebToEpub, browser only)   public/webtoepub/plugin/
│   ├── popup.html               parser script list GENERATED (320)
│   ├── live-reader.html         standalone live reader, list GENERATED (320)
│   └── js/
│       ├── parsers/*.js         320 files, 432 domains (39 generated wrappers,
│       │                        rest hand-written; family/base files stay)
│       ├── ParserFactory.js     picks parser by domain
│       ├── SiteSearchEngine.js  engine search, 65 hosts
│       └── LiveReaderUI.js      standalone reader (plugin parsers only)
│
├── BACKEND (Node, Heroku primary)                      server/src/
│   ├── index.js          API routes, jobs, admin; search routes from table
│   ├── fetcher.js        ~1.8k lines: dispatch/router (siteKey, switches,
│   │                     tables), tocFromConfig
│   ├── search/*.js       35 per-site catalogue searches + _shared.js
│   │                     (eFiction/WordPress helpers) + index.js
│   │                     SEARCH_SITES table (slug/domain/fn)
│   ├── parsers/*.js      139 per-site/family custom parser modules
│   │                     (184 owner domains) + _shared.js (regexLinks,
│   │                     markdownToHtml, late-binding dispatch for noveli).
│   │                     Import fetch/ only, never fetcher.js (no cycles)
│   ├── fetch/http.js     fetch/proxy/peer/stealth ladder, politeness/anti-bot
│   │                     wall state, mapPool/pagination-complete helpers
│   ├── fetch/guard.js    SSRF guard: public-address check on every hop
│   ├── fetch/genericToc.js  chapter list of sites without a parser: all pages
│   │                     or an error; AI may only remove links of other books
│   ├── fetch/generic.js  config table, heuristic TOC, density/differential
│   │                     content, shared parser helpers
│   ├── fetch/html.js     parseHtml, sanitize, extract, boilerplate clean
│   ├── siteConfigs.json  selector configs extracted from plugin parsers;
│   │                     server-runnable form of plugin logic (fallback layer)
│   ├── aiParser.js       AI-detected selectors, cached per host
│   ├── firecrawlSession.js  Firecrawl browser session, 9 walled hosts
│   ├── stealth.py        stealth fetch helper
│   ├── epub.js/download.js  EPUB build + download
│   ├── library.js/libraryIndex.js  Community Library (HF), never indexed
│   ├── workPool.js       shared chapter/upload pools
│   ├── proxyMap.json     server proxy routes (440 keys)
│   └── sites/
│       ├── registry.json SINGLE SOURCE OF TRUTH: 824 domains, one entry
│       │                 per domain (conversion owner, search, live reader,
│       │                 proxies, flags, duplicate class, ultimate-parser spec)
│       └── README.md     schema, rules, never-delete list
│
├── SCRIPTS                                            scripts/
│   ├── build-registry.mjs      seed registry mechanically from all systems
│   ├── sync-registry.mjs       generate lists/wrappers/counts from registry
│   ├── validate-registry.mjs   drift validator, exit 1 naming exact drift
│   ├── prove-generated-wrappers.mjs  hand-vs-generated equivalence proof
│   └── lib/  custom-handlers, plugin-overlap, plugin-selectors, plugin-spec
│
└── PEERS (shadow only, never serve users directly)
    ├── Altare (Prague)     peer fetch egress
    └── Northflank          peer fetch egress
```

## Conversion fallback chain (server-first, always)

```
URL
 └─ 1. Custom fetcher parser        (184 domains: API/pagination/anti-bot)
 └─ 2. Site-config selectors        (extracted from plugin; S1 regenerated 55)
 └─ 3. Generic selector sweep
 └─ 4. Heuristic TOC finder         (deterministic, no AI)
 └─ 5. AI parser selectors          (cached per host, 20s race cap)
 └─ 6. Madara AJAX check            (theme signature)
 └─ content: custom body → config → chapter containers → density → page
             containers → AI (only if AI_CONTENT_FALLBACK=1) → boilerplate clean
 └─ fetch under all: direct → proxies → peer → stealth → Firecrawl (walled)
 └─ server fails → localWorker (14, gated) → plugin engine (browser, user IP)
 └─ anti-bot: ~10 zero-content chapters fails job; auto-close >20 at >80% fail
```

## Fallback telemetry (server/src/telemetry.js, 26 Dec 2026)

Per-job record of which layer won: `job.telemetry` {host, tocLayer,
tocChapters, tocAiFilter, content{layer:count}, fetch{route:count}} plus one
structured `[telemetry]` JSON log line per job (and per standalone TOC).
Admin `GET /api/jobs` also returns process-lifetime `telemetryTotals`.
Taxonomy — toc: custom|config|generic|heuristic|ai|madara|single-page|
provided|firecrawl|none; content: custom-body|config|generic|ai|density|
weak|firecrawl|failed; fetch: direct|proxy|peer|stealth|firecrawl.
Host + layer + counts only, never URLs/titles/text. All recorders guarded
(telemetry can never throw into a job). Browser fallback (localWorker/plugin)
not yet reported. Live since Step 10 deploy (26 Dec 2026).

## Job durability (26 Dec 2026 fix)

Heroku disk is ephemeral (STATE_DIR + chapter spool under os.tmpdir(),
wiped on deploy/restart). Durable job state lives in the HF dataset
`job-state/<id>.json`. Progress checkpoints: dirty jobs batch into ONE
HF commit per flush (`saveJobStatesBatch`, inside the 128/hour cap);
forced persists (creation/error/cancel) coalesce over ~2s, running
progress flushes every JOB_CHECKPOINT_MS (default 120s), done state is
checkpointed even if the library commit fails, and SIGTERM drains
(no new jobs) + flushes all checkpoints before exit. Restore: any
non-terminal job inside its TTL resumes (queue bounds concurrency);
stale-error rule removed — expiry is TTL only; done jobs never flip.
Chapter spool is NOT durable (public dataset, copyright) — a resumed
job re-downloads chapters; `completedBeforeRestart` records prior
progress. Peers: DISABLE_JOB_RESTORE=1 so shadows never resume the
primary's jobs. Deploy guard above still applies first.

## Reader auto-adapt (Phase 1+3, 1 Jan 2027)

TocSink contract: `fetchChapterLinks(url, selector, ctx?)`, ctx =
`{emit, signal, mode:'reader'|'convert', deadlineMs}` (server/src/tocStream.js).
Parsers ignoring ctx emit once at end; emitting parsers get dedupe/order.
Only a returned full list completes a crawl — partial emits + throw
(incompleteError) = failure. `/api/toc/stream` is true streaming over a
shared crawl cache (reader+converter share one crawl, late subscribers
replay batches): ping/meta/chapters/progress/error/done{total,complete}.
CONVERTER NEVER-SHORT: frontend backendToc resolves only on done
complete:true (or legacy full list); partial previews are discarded on
failure, never converted. Reader opens on first batch labelled
"loading rest…", 25s first-batch plugin race without abandoning the
server crawl, loser AbortSignal-cancelled, 30s idle between batches, no
total cap while progress arrives. Registry liveReader declares
tocMode (single|ajax|paginated|generic|sequential-allowlisted),
readerBudgetMs, paced — validator fails supported server-first sites
undeclared or sequential without allowlist reason
(scripts/lib/live-reader.mjs). Telemetry: tocMs/firstBatchMs/pages/mode/
readerOutcome per crawl. Contract tests: server/test_toc_stream.js;
big-book smoke: scripts/smoke-toc-timing.mjs. Phase 2 (tocPaginated
helper + sequential migration) and Phase 4 (ajax auto-discovery) not done.

## Search / Live reader

```
Search:  35 server searches (server/src/search/<site>.js) + 65 engine hosts,
         merged in ConversionForm via generated SERVER_SEARCHES table;
         no match → generic engine search; nonsense query → empty
Add a search site: new server/src/search/<slug>.js + one SEARCH_SITES line
  in server/src/search/index.js, then build-registry + sync-registry +
  validate-registry (routes, backend.ts wrappers, serverSearches.ts all
  generated from registry search.sites). Engine 65 stays hand-verified in
  SiteSearchEngine.js — not generated.
Live reader (modal): server TOC/chapter (30s) → plugin engine fallback
Live reader (standalone page): plugin parsers only, no server
```

## Parser duplicate classes (registry _meta.counts.duplicateCounts)

```
659 domains: exact-duplicate 79 (39 generated wrappers / 24 family / 16 deferred)
             custom-superset 119, partial-overlap 1, divergent 0
             single-plugin 250, single-custom 65, generic-only 144, single-config 1
Rule: one ultimate registry record per site; live/plugin files become
GENERATED artifacts; hand copies deleted only where generated equivalent proven.
Never delete: plugin-only sole parsers, hako.vn/tianyabooks localWorker,
family/base/pattern files, Firecrawl-3 customs.
```

## Hard rules

- Never ship a short book silently: a parser that cannot load a list page or
  chapter part throws `incompleteError()` (fetch/http.js) after one retry.
  fetcher.js passes "Incomplete ..." errors on and never falls back over them.
- Every parser has `server/test/parsers/<name>.test.js` (offline, invented
  text only; `npm test` in server/ fails if one is missing).
- The stealth helper (`server/src/stealth.py`) applies the same address rules as
  `guard.js` to every redirect; `npm run test:stealth` in server/ (Python).
- Free public no-login sites only. Webnovel removed (premium) — warning only.
- Library content never indexed. One 300x250 ad banner max; never click own ads.
- Heroku primary; Altare/Northflank peer/shadow only. Deploy pinned commit,
  never HEAD; design guard before frontend push.
- DEPLOY GUARD (26 Dec 2026, Knight incident): deploy ONLY at zero
  running+queued jobs — run `node scripts/deploy-guard.mjs` first, exit 0
  required. Deploying over running jobs needs the user's explicit override
  (`--force-override`). A deploy over 901/1027 chapters lost that job once;
  never again.
- Do not change scraping speed for successful sites; pacing only walled hosts.
- Secrets env-only, never in code/chat/logs. Admin = single panel credential.
- Supported sites 404. Adding a site = `supportedDomains.json` entry, then build + sync + build + validate.

## Refactor state (2026-12-26)

Done: Steps 1-9 (baseline, registry, validator, frontend lists, plugin lists,
dead-file deletion, fetcher plumbing split, custom parsers per site in
parsers/*.js, search per site in search/*.js + registry-driven wiring),
duplicate Batches 1/2a/2b/partial/exact, S1 config regeneration, fallback
telemetry (live after Step 10 deploy).
Step 10 verification + deploy + docs done 26 Dec 2026 —
10-step refactor COMPLETE. Remaining optional: S2-S4 superset batches. Plan: workspace/proactivity/parser-registry-26dec/

## Add / edit a site (procedure, 26 Dec 2026)

Free public no-login sites only. One ultimate registry record per domain;
never hand-edit GENERATED files (supportedHosts.ts, sites.html list,
popup/live-reader parser lists, backend.ts search wrappers,
serverSearches.ts, supportedDomains.json).

Conversion site:
1. Selector-only site: add entry to `server/src/siteConfigs.json`
   (toc/content selectors). Custom logic (API/pagination/anti-bot):
   add `server/src/parsers/<site>.js` (import fetch/ modules only,
   never fetcher.js) + dispatch entry in fetcher.js siteKey/switches.
2. Browser/live-reader support: add plugin parser file in
   `public/webtoepub/plugin/js/parsers/` (or generated wrapper via
   registry pluginSpec + sync) — script lists regenerate, never edit.
3. Mark supported: add the domain to
   `server/src/sites/supportedDomains.json` (the seed input;
   build-registry reads it, sync-registry rewrites it from the
   registry — config entry alone does NOT make a site supported,
   S1 separation).
4. Run: `node scripts/build-registry.mjs && node scripts/sync-registry.mjs
   && node scripts/validate-registry.mjs` — must exit 0, counts reviewed.
5. Smoke: local TOC (real book) + 3-chapter job + telemetry layer as
   expected; design guard if frontend touched.
6. Deploy pinned commit: jobs-idle check, Heroku -> Altare ->
   Northflank -> frontend, prod /api/sites + TOC + job smoke.

Search site: `server/src/search/<slug>.js` + one SEARCH_SITES line in
`server/src/search/index.js`, then build+sync+validate (routes/wrappers
generated). Verify real query + nonsense `zzzzqqqqxxyy` returns empty.
Engine search (65) is hand-verified in SiteSearchEngine.js, not generated.

Live reader: modal uses server conversion path automatically;
standalone page uses plugin parser list (generated). No separate
live-reader parser to write.
