import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseHtml, splitSelectors } from "../../src/fetch/html.js";

const read = (path) => JSON.parse(fs.readFileSync(new URL(path, import.meta.url), "utf8"));

test("every site parser has a test file", () => {
  const parsers = fs.readdirSync(new URL("../../src/parsers/", import.meta.url)).map((f) => f.replace(/\.js$/, "")).filter((n) => n !== "_shared");
  const tested = new Set(fs.readdirSync(new URL("./", import.meta.url)).map((f) => f.replace(/\.test\.js$/, "")));
  assert.deepEqual(parsers.filter((n) => !tested.has(n)), []);
});

// Extraction skips a selector it cannot parse without any warning, so a typo
// would only show up as a site quietly losing its settings.
test("every selector in siteConfigs.json is valid", () => {
  const doc = parseHtml("<html><body><p>x</p></body></html>");
  const invalid = [];
  for (const [host, config] of Object.entries(read("../../src/siteConfigs.json"))) {
    for (const field of ["toc", "content"]) {
      for (const selector of [config[field] || []].flat().flatMap(splitSelectors)) {
        try { doc.querySelectorAll(selector); } catch { invalid.push(`${host} ${field}: ${selector}`); }
      }
    }
  }
  assert.deepEqual(invalid, []);
});
