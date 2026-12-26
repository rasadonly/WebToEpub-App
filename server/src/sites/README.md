# Site registry (Step 2 seed — not read by the app yet)

`registry.json` is the single per-domain registry being built by the
10-step parser-registry refactor (plan:
`~/workspace/proactivity/parser-registry-26dec/step-plan.md`).
Step 2 seeded it mechanically; **no runtime code reads it yet**, so it
cannot change behavior. Later steps generate lists from it (Step 4/5),
validate it (Step 3), and split parsers per site (Step 8/9).

Regenerate (deterministic, idempotent):

```sh
node scripts/build-registry.mjs
```

Do not hand-edit `registry.json` — edit the source system it was seeded
from, or (from Step 4 on) the registry entry + re-run sync/validate.

## Schema (schemaVersion 1)

Top level: `_meta` (generator + counts), `fallbackLayers`, `search`
(server fn/route/wrapper inventories), `pluginParserFiles` (all 321),
`sites` (one entry per domain, 654).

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
- `liveReader.serverFirst`, `liveReader.pluginInPopupList`,
  `liveReader.pluginInLiveReaderList` (the two script lists disagree
  today: 321 vs 314 — Step 5 generates both).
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
- Registry domains **654** = baseline union 643 + 10 dead-site domains
  not in any other system + `hako.vn` (localWorker full hostname).
  Zero baseline domains missing; every parser file, config, search
  fn/route/wrapper represented.
