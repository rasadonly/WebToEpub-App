"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for shintranslations.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("shintranslations.com", () => new ShintranslationsParser());

class ShintranslationsParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        return [...dom.querySelectorAll("div.text-formatting a")]
            .map(a => util.hyperLinkToChapter(a));
    }

    findContent(dom) {
        return dom.querySelector("div.content-area");
    }
}
