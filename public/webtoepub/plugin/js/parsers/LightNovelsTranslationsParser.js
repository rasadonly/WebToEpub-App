"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for lightnovelstranslations.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("lightnovelstranslations.com", () => new LightNovelsTranslationsParser());

class LightNovelsTranslationsParser extends WordpressBaseParser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        return [...dom.querySelectorAll("li.chapter-item a")]
            .map(a => util.hyperLinkToChapter(a));
    }

    findContent(dom) {
        return dom.querySelector("div.text_story");
    }

    extractTitleImpl(dom) {
        return dom.querySelector("div.novel_title h3");
    }

    extractAuthor(dom) {
        const authorEl = dom.querySelector("div.novel_detail_info > ul > li:nth-child(1)");
        if (authorEl) {
            return authorEl.textContent.replace("Author: ", "");
        }
        return "<unknown>";
    }

    findCoverImageUrl(dom) {
        return util.getFirstImgSrc(dom, "div.novel_info");
    }

    getInformationEpubItemChildNodes(dom) {
        return [...dom.querySelectorAll("div.novel_text")];
    }
}
