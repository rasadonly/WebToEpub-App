"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for watashiwasugoidesu.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("watashiwasugoidesu.com", () => new WatashiwasugoidesuParser());

class WatashiwasugoidesuParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        let menu = dom.querySelector("ul.display-posts-listing");
        return util.hyperlinksToChapterList(menu);
    }

    findContent(dom) {
        return dom.querySelector("div#wtr-content");
    }

    findCoverImageUrl(dom) {
        return util.getFirstImgSrc(dom, "div#primary");
    }

    getInformationEpubItemChildNodes(dom) {
        return [...dom.querySelectorAll("div.wp-block-media-text__content p")];
    }
}
