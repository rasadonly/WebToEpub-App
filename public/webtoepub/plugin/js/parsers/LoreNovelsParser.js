"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for lorenovels.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("lorenovels.com", () => new LoreNovelsParser());

class LoreNovelsParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        const toc = dom.querySelector("ul.wp-block-latest-posts__list");
        if (!toc) {
            return [];
        }
        const items = [...toc.querySelectorAll("a.wp-block-latest-posts__post-title")];
        return items.reverse()
            .map(a => ({
                sourceUrl: a.href,
                title: a.textContent.trim()
            }));
    }

    findContent(dom) {
        return dom.querySelector("div.entry-content.wp-block-post-content");
    }

    findChapterTitle(dom) {
        return dom.querySelector("h1");
    }

    removeUnwantedElementsFromContentElement(element) {
        util.removeElements(element.querySelectorAll("div.wp-block-buttons"));
    }
}
