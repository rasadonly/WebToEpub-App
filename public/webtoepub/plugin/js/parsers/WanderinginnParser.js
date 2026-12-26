"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for wanderinginn.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("wanderinginn.com", () => new WanderinginnParser());

class WanderinginnParser extends WordpressBaseParser {
    constructor() {
        super();
    }

    async getChapterUrls(dom) {
        return [...dom.querySelectorAll("#table-of-contents a:not(.book-title-num, .volume-book-card)")]
            .map(a => util.hyperLinkToChapter(a));
    }

    findContent(dom) {
        return dom.querySelector("div#reader-content");
    }

    extractTitleImpl(dom) {
        return "The Wandering Inn";
    }

    extractAuthor(dom) {
        return "pirateaba";
    }

    findChapterTitle(dom) {
        const titles = dom.querySelectorAll("h2.elementor-heading-title");
        for (const title of titles) {
            if (title.textContent.trim() !== "loading...") {
                return title;
            }
        }
        return null;
    }

    removeNextAndPreviousChapterHyperlinks(webPage, content) {
        util.removeElements(content.querySelectorAll("a[href*='https://wanderinginn.com/']"));
    }

    preprocessRawDom(webPageDom) {
        const content = this.findContent(webPageDom);
        if (content) {
            for (const element of content.querySelectorAll(".mrsha-write")) {
                element.setAttribute("style", "font-style: italic;");
            }
            for (const span of content.querySelectorAll("span[style*='color:']")) {
                span.classList.add("ibooks-dark-theme-use-custom-text-color");
            }
        }
    }
}
