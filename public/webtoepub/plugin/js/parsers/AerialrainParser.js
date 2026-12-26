"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for aerialrain.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("aerialrain.com", () => new AerialrainParser());

class AerialrainParser extends WordpressBaseParser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        return [...dom.querySelectorAll("ul.frame-links-list a")].reverse()
            .map(a => util.hyperLinkToChapter(a));
    }

    findCoverImageUrl(dom) {
        return util.getFirstImgSrc(dom, "div.entry-content");
    }

    getInformationEpubItemChildNodes(dom) {
        return [...dom.querySelectorAll("div.blog-detail-description p")];
    }
}
