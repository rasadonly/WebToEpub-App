"use strict";

// GENERATED from server/src/sites/registry.json by scripts/sync-registry.mjs — do not edit by hand.
// One ultimate parser for translationchicken.com: declarative spec lives in the
// registry entry (conversion.pluginSpec); server selectors in siteConfig.
// Change the registry, then: node scripts/sync-registry.mjs && node scripts/validate-registry.mjs

parserFactory.register("translationchicken.com", () => new TranslationChickenParser());

class TranslationChickenParser extends WordpressBaseParser {
    constructor() {
        super();
    }

    findContent(dom) {
        let content = dom.querySelector("div.post-content");
        let feature = dom.querySelector("div.featured-media");
        if (feature !== null) {
            feature.remove();
            content.insertBefore(feature, content.children[0]);
        }
        return content;
    }
}
