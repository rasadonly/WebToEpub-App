"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for mcstories.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("mcstories.com", () => new McStoriesParser());

class McStoriesParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        let menu = dom.querySelector("table#index, div.chapter");
        return util.hyperlinksToChapterList(menu);
    }

    findContent(dom) {
        return dom.querySelector("article");
    }

    extractAuthor(dom) {
        let authorLabel = dom.querySelector("article a[href*='/Authors/']");
        return authorLabel?.textContent ?? super.extractAuthor(dom);
    }

    getInformationEpubItemChildNodes(dom) {
        return [util.dctermsToTable(dom)];
    }
}
