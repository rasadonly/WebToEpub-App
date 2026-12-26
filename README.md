---
title: Web to EPUB Bot
emoji: 📚
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 7860
pinned: false
---

# [LinkToEpub](https://linktoepub.com)

**Use it now at [linktoepub.com](https://linktoepub.com)** — nothing to install.

Convert web novels into clean, device-ready EPUB files — straight from a link.

Paste a table-of-contents or chapter URL, or search a novel by name, and LinkToEpub
fetches the chapters, cleans the HTML and packs a properly formatted EPUB you can read
anywhere (Kindle, Kobo, Apple Books, Moon+ Reader, and the built-in reader).

## Features

- **Link or search** — paste a TOC/chapter URL, or type a novel name to search supported sites.
- **Over 200 supported sites** — NovelFull, NovelFire, FreeWebNovel, Scribble Hub and many
  more. Other sites go through a default parser, with optional AI help.
- **Chapter manager** — select a range, remove chapters, reorder or reverse the list.
- **Metadata** — auto-detected title, author, language and cover, all editable before export.
- **Live reader** — read a novel in-app with themes, font controls, auto-scroll and text-to-speech.
- **EPUB reader** — open any generated or local EPUB in the built-in reader.
- **Community library** — finished books can be saved to a shared library.
- **Forum** — Reddit-style threads for requests, site reports and discussion.
- **Supported sites page** — live up/down health status, sorted by availability.
- **Server mode (optional)** — offload long conversions to a backend so they keep running
  after you close the tab; can be disabled to run fully in the browser.

## How to use

1. **Paste or search** — open [linktoepub.com](https://linktoepub.com) and drop a table-of-contents or chapter link, or type a novel name.
2. **Pick chapters** — check the detected title/author, then choose a range, reorder or remove chapters.
3. **Get your EPUB** — convert and download, or open the book in the built-in reader.

## Tech stack

- React 18 + TypeScript + Vite
- Tailwind CSS + shadcn/ui
- JSZip / FileSaver for EPUB packaging, epub.js for reading
- Vendored WebToEpub parser engine (`public/webtoepub`)
- Supabase (Postgres + edge functions) for forum, admin and site health
- Optional Node/Express backend (`/server`) deployed to Heroku

## Local development

Requires Node.js and npm ([install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating)).

```sh
git clone https://github.com/rasadonly/WebToEpub-App.git
cd WebToEpub-App
npm i
npm run dev
```

Build for production:

```sh
npm run build
npm run preview
```

## Project structure

```text
src/
  components/      UI: conversion form, chapter manager, readers, library, forum, admin
  hooks/           useEpubConverter — conversion orchestration
  utils/           epub generation, worker/proxy fetching, backend + site configs
public/webtoepub/  vendored parser engine and site parsers
server/            optional Express backend (jobs, fetching, library uploads)
supabase/          database migrations and edge functions
```

## Contributing

To add a site, follow the "Conversion site" steps in [ARCHITECTURE.md](ARCHITECTURE.md). Simple
sites need only selectors in `server/src/siteConfigs.json`; others get their own parser in
`server/src/parsers/`. Broken sites can also be reported in the in-app forum.

## Deployment

[linktoepub.com](https://linktoepub.com) is published by `.github/workflows/deploy-pages.yml` on every push to `main` of
`rasadonly/WebToEpub-App`, after the tests pass. See [GITHUB_PAGES.md](GITHUB_PAGES.md).
