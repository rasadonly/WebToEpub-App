import test from "node:test";
import assert from "node:assert/strict";
import { tocMatchaNovels } from "../../src/parsers/matchanovels.js";
import { mockSite } from "./_harness.js";

const NOVEL = "https://matchanovels.com/novela/demo";

test("matchanovels: lists free chapters from the page data in number order", async (t) => {
  const data = JSON.stringify(`{"capitulos":[["10","id-a",false,null],["2","id-b",false,"La llegada"],["11","id-c",true,"Solo VIP"]]}`);
  mockSite(t, { [NOVEL]: `<a href="/novela/demo/capitulo/99">Teaser</a><script>push(${data})</script>` });
  assert.deepEqual(await tocMatchaNovels(`${NOVEL}/capitulo/2`), [
    { url: `${NOVEL}/capitulo/2`, title: "Capítulo 2 - La llegada" },
    { url: `${NOVEL}/capitulo/10`, title: "Capítulo 10" },
  ]);
});

test("matchanovels: falls back to the chapter links", async (t) => {
  mockSite(t, { [NOVEL]: `<a href="/novela/demo/capitulo/10">Último</a><a href="/novela/demo/capitulo/9">9</a><a href="/novela/demo/capitulo/9">9</a><a href="/generos">Géneros</a>` });
  assert.deepEqual(await tocMatchaNovels(NOVEL), [
    { url: `${NOVEL}/capitulo/9`, title: "Capítulo 9" },
    { url: `${NOVEL}/capitulo/10`, title: "Capítulo 10" },
  ]);
});

test("matchanovels: an address outside a novel is an error", async (t) => {
  mockSite(t, {});
  await assert.rejects(tocMatchaNovels("https://matchanovels.com/generos"), /open the novel page/);
});
