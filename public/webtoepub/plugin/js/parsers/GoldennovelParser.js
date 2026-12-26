"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for goldennovel.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("goldennovel.com", () => new GoldennovelParser());

class GoldennovelParser extends Parser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        let menu = dom.querySelector("div#content-b ul.list.clearfix");
        return util.hyperlinksToChapterList(menu);
    }

    findContent(dom) {
        return dom.querySelector("div.content");
    }

    extractAuthor(dom) {
        let authorSpan = dom.querySelector("span.tip");
        if (authorSpan && authorSpan.textContent.includes("Author:")) {
            let authorLink = authorSpan.parentElement.querySelector("a");
            if (authorLink) {
                return authorLink.textContent;
            }
        }
        return super.extractAuthor(dom);
    }

    findChapterTitle(dom) {
        return dom.querySelector("h1.align-center");
    }

    findCoverImageUrl(dom) {
        return util.extractImgSrc(dom.querySelector("div.cover img"));
    }
}
