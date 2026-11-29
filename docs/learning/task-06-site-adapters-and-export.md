# Task 6 — Site Adapters (Sites A, B, C) & Sample Data Export

## Goal

Implement declarative, pluggable site configurations and Cheerio selector extractors for all three **Books & Literature** websites (`books.toscrape.com`, `librivox.org`, `standardebooks.org`) plus our `test-server`, wire them directly into `apps/worker`, and build the sample data exporter required for the deliverable (`100+` cleaned documents per site plus multi-version history).

---

## Files Created

| Area                            | File                                                                                                              | Purpose                                                                                                                                                                        |
| :------------------------------ | :---------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Adapter Contract & Registry** | `packages/scraper/src/sites/types.ts`, `registry.ts`                                                              | `SiteConfig` interface (`seedUrl`, `fetchMode`, `rateLimitRps`, `waitForSelector`, `shouldFollowLink`, `extractSiteFields`) and `getSiteConfig()` / `listSiteConfigs()`        |
| **Site A (Static HTML)**        | `packages/scraper/src/sites/books-toscrape.ts`                                                                    | Plain HTTP adapter extracting `price`, `currency`, `rating` (1–5), `inStock`, `stockCount`, `upc`, and `category`                                                              |
| **Site B (JS-Rendered)**        | `packages/scraper/src/sites/librivox.ts`                                                                          | Playwright adapter waiting on `.catalog-result, .chapter-download, main`; extracts `author`, `runtime`, `language`, `genre`, `chapterCount`, and skips `.mp3`/`.zip` downloads |
| **Site C (Pagination 500+)**    | `packages/scraper/src/sites/standardebooks.ts`                                                                    | Plain HTTP adapter walking `/ebooks?page=N`; extracts `author`, `subjects`, `wordCount`, `readingTime`, and skips `.epub`/`.azw3`/honeypot links                               |
| **Local Benchmark Site**        | `packages/scraper/src/sites/test-server.ts`                                                                       | Plain HTTP adapter (`50 req/s`) extracting metadata tables for `/books/*` and `/mutable/*`                                                                                     |
| **Sample Data Exporter**        | `packages/db/src/export.ts`, `scripts/export-sample-data.ts`                                                      | Window-function SQL export (`ROW_NUMBER() OVER (PARTITION BY site ...)`) + version history for multi-version docs (`npm run export:sample`)                                    |
| **Fixture & Tests**             | `packages/scraper/tests/fixtures/librivox-book.html`, `site-adapters.test.ts`, `packages/db/tests/export.test.ts` | Unit tests validating all 3 real site adapters and the export builder                                                                                                          |

---

## How It Works & Why Each Decision Was Made

### 1. Why the Strategy / Plugin Pattern (`SiteConfig`) Instead of `if/else` in the Worker?

- **How:** Every site lives in its own small file implementing `SiteConfig`. `apps/worker/src/index.ts` simply passes `getSiteConfig(site).extractSiteFields` and `shouldFollowLink` into `processCrawlJob()`.
- **Why:** If LibriVox or Standard Ebooks changes a CSS class tomorrow, you only touch **one 60-line adapter file**—zero changes to the queue, worker, rate limiter, or database layers. Adding a 4th or 5th site in Phase 2 takes minutes.

### 2. Why `shouldFollowLink` Exists Alongside `robots.txt`

- **How:** `robots.txt` tells us what we are _allowed_ to crawl; `shouldFollowLink` tells the crawler what is _useful_ to crawl (for example, skipping `.mp3`, `.epub`, `.zip`, `.jpg` binary downloads on LibriVox and Standard Ebooks so we don't waste page budget or attempt to Cheerio-parse an audio file).
- **Why:** Keeps every crawled page high-signal HTML and ensures our 100+ exported documents per site are genuine books/catalog pages.

### 3. Why `ROW_NUMBER() OVER (PARTITION BY site ...)` in the Sample Exporter?

- **How:** `packages/db/src/export.ts` uses a single PostgreSQL window function to select up to `perSiteLimit` (default `120`) documents **per site**, ordering `current_version DESC` first so multi-version documents are guaranteed to be included, then fetches all historical rows from `document_versions` in one batched `WHERE document_id = ANY($1::uuid[])` query.
- **Why:** Avoids N+1 queries and ensures a single command (`npm run export:sample`) produces a clean, reproducible JSON deliverable meeting the _"at least 100 cleaned documents per site, including one with several versions"_ requirement.

---

## Verification Results

- **77/77 tests passing** across 16 suites (`packages/db/src/export.ts`: **100% lines**, `packages/scraper/src/sites/*`: **85.05% lines**)
- **Global coverage:** 89.16% statements/lines, 81.81% branches, 84.42% functions
- **Quality gates:** `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all green

```powershell
npm run test:coverage
npm run export:sample
```
