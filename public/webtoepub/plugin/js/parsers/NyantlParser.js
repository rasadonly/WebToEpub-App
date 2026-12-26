"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for nyantl.wordpress.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("nyantl.wordpress.com", () => new NyantlParser());

class NyantlParser extends WordpressBaseParser {
    constructor() {
        super();
    }

    findChapterTitle(dom) {
        return dom.querySelector("h1.wp-block-post-title");
    }
}
