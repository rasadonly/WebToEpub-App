"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for rubymaybetranslations.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("rubymaybetranslations.com", () => new RubymaybetranslationsParser());

class RubymaybetranslationsParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        return [...dom.querySelectorAll("details a")]
            .map(a => util.hyperLinkToChapter(a));
    }

    findContent(dom) {
        return dom.querySelector("div.entry-content");
    }

    extractTitleImpl(dom) {
        return dom.querySelector(".nv-page-title h1");
    }

    findChapterTitle(dom) {
        return dom.querySelector("h1");
    }

    findCoverImageUrl(dom) {
        return null;
    }

    getInformationEpubItemChildNodes(dom) {
        return [...dom.querySelectorAll(".entry-content > p")];
    }

    findParentNodeOfChapterLinkToRemoveAt(link) {
        return util.moveIfParent(link, "p");
    }

    preprocessRawDom(webPageDom) {
        util.removeChildElementsMatchingSelector(webPageDom, "#comments");
    }
}
