"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for isotls.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("isotls.com", () => new IsotlsParser());

class IsotlsParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        let menu = dom.querySelector("ul.table-of-contents");
        return util.hyperlinksToChapterList(menu);
    }

    findContent(dom) {
        return dom.querySelector("article");
    }

    extractTitleImpl(dom) {
        return dom.querySelector("header h1");
    }

    findChapterTitle(dom) {
        return dom.title;
    }

    findCoverImageUrl(dom) {
        return util.getFirstImgSrc(dom, "section.project-information");
    }

    getInformationEpubItemChildNodes(dom) {
        return [...dom.querySelectorAll("section.project-information > div")];
    }

    removeUnwantedElementsFromContentElement(element) {
        util.removeChildElementsMatchingSelector(element, "header, nav, footer");
        super.removeUnwantedElementsFromContentElement(element);
    }
}
