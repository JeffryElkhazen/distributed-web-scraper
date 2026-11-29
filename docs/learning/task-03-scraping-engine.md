# Task 3 — Scraping Engine, Politeness & Structured Cleaning

## Goal

Build the core crawling, politeness, change-detection, and HTML-cleaning engine (`packages/scraper`)—**completely unit-tested against saved HTML fixtures** so CI runs reliably without touching live websites.

---

## Files Created

| Module                          | File                                                            | Purpose                                                                                                                                                         |
| :------------------------------ | :-------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **URL Normalization & Scope**   | `packages/scraper/src/url-normalizer.ts`                        | Resolves relative links, strips fragments & tracking params, sorts query params, enforces allowed domain and max depth                                          |
| **Robots.txt Compliance**       | `packages/scraper/src/robots.ts`                                | Fetches, parses (`robots-parser`), and caches `robots.txt` per origin (`Disallow` + `Crawl-delay`)                                                              |
| **Distributed Rate Limiter**    | `packages/scraper/src/rate-limiter.ts`                          | Atomic Redis **Lua token bucket** ensuring N workers share one per-domain req/s budget                                                                          |
| **Retry Policy**                | `packages/scraper/src/retry-policy.ts`                          | Exponential backoff + jitter + `Retry-After` parsing (seconds and HTTP-date) for `429`, `503`, and network errors                                               |
| **Change Detection**            | `packages/scraper/src/change-detector.ts`                       | Canonical SHA-256 content hashing, `304 Not Modified` detection, and conditional `If-None-Match`/`If-Modified-Since` headers                                    |
| **Structured HTML Cleaner**     | `packages/scraper/src/html-cleaner.ts`                          | Cheerio DOM parser (no regex) stripping scripts/styles/nav/footer/ads while preserving headings, paragraphs, lists, **tables**, links, and site-specific fields |
| **Dual Fetcher**                | `packages/scraper/src/fetcher.ts`                               | Plain HTTP (`HttpFetcher`) for static sites and headless Chromium (`PlaywrightFetcher`) for JS-rendered sites, selected per site config                         |
| **Saved HTML Fixtures & Tests** | `packages/scraper/tests/fixtures/*.html` + 6 `*.test.ts` suites | Deterministic unit tests with zero live network calls                                                                                                           |

---

## How It Works & Why Each Decision Was Made

### 1. Why URL Normalization Is Mandatory Before Deduplication

- **How:** `normalizeUrl(rawUrl, baseUrl)` resolves relative paths (`../category/...`), lowercases protocol/hostname, removes default ports (`:80`, `:443`), drops `#fragments`, strips tracking query parameters (`utm_*`, `fbclid`, `gclid`, `ref`), sorts remaining query parameters alphabetically, and normalizes trailing slashes. It also rejects non-`http(s)` links (`mailto:`, `javascript:`, `tel:`).
- **Why:** Without normalization, `https://Site.com/book?b=2&a=1#top` and `https://site.com/book?a=1&b=2&utm_source=x` look like two different URLs in the shared Redis `seen` set—causing duplicate crawling, wasted rate-limit tokens, and duplicate database rows.

### 2. Why Per-Worker `setTimeout` Fails — and How the Atomic Redis Lua Token Bucket Solves It

- **The distributed problem:** Suppose `standardebooks.org` has a limit of **1 request/second** and you scale up with `docker compose up --scale worker=4` (or 8 workers). If each worker simply runs `await sleep(1000)` locally, all 8 workers fire simultaneously and hit the site at **8 requests/second**—violating politeness and risking an IP ban.
- **How our Redis Lua script works (`TOKEN_BUCKET_LUA`):**
  1. Each domain gets a shared Redis hash key: `ratelimit:<domain>` storing `tokens` and `last_refill`.
  2. When _any_ worker wants to fetch a URL, Redis runs `TOKEN_BUCKET_LUA` **atomically in one single-threaded step**:
     - Computes elapsed time since `last_refill` and refills `tokens = min(capacity, tokens + elapsed * rate)`.
     - If `tokens >= 1`: subtracts `1`, saves the hash with TTL, and returns `{1, 0}` (proceed immediately).
     - Otherwise: calculates the exact wait time `ceil((1 - tokens) / rate * 1000)` and returns `{0, waitMs}` (worker sleeps `waitMs` and asks again).
- **Why Lua instead of separate `GET` + `SET` from Node.js?** Two workers calling `GET` at the same millisecond would both see `tokens = 1` and both proceed (a classic check-then-act race condition). A Redis Lua script executes atomically with zero interleaving.

### 3. Why Exponential Backoff Needs Jitter & `Retry-After`

- **How:** `computeRetryDelayMs` first checks `Retry-After` (supporting both integer seconds like `Retry-After: 5` and HTTP dates like `Sun, 29 Nov 2026 12:00:10 GMT`). If absent, it computes `min(maxDelayMs, baseDelayMs * 2^(attempt - 1))` plus `0–25%` random jitter. Only transient statuses (`408`, `429`, `500`, `502`, `503`, `504`) are retried; permanent client errors (`400`, `403`, `404`) fail immediately.
- **Why jitter?** If 8 workers all receive `503` at `t = 0` and all retry at exactly `t = 2000ms`, they create a **"thundering herd"** that knocks the server over again. Random jitter spreads retries smoothly over time.

### 4. Dual Change Detection: HTTP `304` + Canonical SHA-256 Hashing

- **How:**
  - For sites supporting caching headers (like `books.toscrape.com`), `HttpFetcher` sends `If-None-Match` (`ETag`) and `If-Modified-Since` (`Last-Modified`). If the server replies `304 Not Modified`, we skip re-parsing and keep the existing version.
  - For sites without caching headers (like `standardebooks.org` and `librivox.org`), `computeContentHash` recursively sorts object keys and hashes `{ title, blocks, siteFields }` with SHA-256.
- **Why hash cleaned structured content instead of raw HTML?** Real web pages often embed dynamic timestamps, CSRF tokens, or rotating ad banners in raw HTML. Hashing the _cleaned structured document_ ensures we only create a new database version when the actual content changes.

### 5. Cheerio Structured Extraction (Preserving Tables & Links — No Regex)

- **How:** `cleanHtmlDocument` runs `extractSiteFields($raw)` first (so site adapters can inspect badges/classes anywhere on the page), then clones into a clean Cheerio DOM, strips `<script>`, `<style>`, `<nav>`, `<footer>`, `<header>`, `<aside>`, and `.ad` elements, and walks `<main>` / `<article>` / `<body>` in document order to emit typed `ContentBlock` objects (`heading`, `paragraph`, `list`, and **`table`** with `headers: string[]` + `rows: string[][]`). All `<a href>` links inside main content are normalized and deduplicated.
- **Why not regex?** HTML is not a regular language—nested tags, attributes with quotes, and whitespace break regex parsers immediately. Cheerio uses a spec-compliant HTML parser (`parse5`).

### 6. Dual Fetcher (`HttpFetcher` vs. `PlaywrightFetcher`)

- **How:** Static sites (`books.toscrape.com`, `standardebooks.org`) use `HttpFetcher` (Node's built-in `fetch` + `AbortSignal.timeout`), consuming minimal CPU/RAM. JS-rendered sites (`librivox.org/search`) use `PlaywrightFetcher`, which lazily launches one headless Chromium instance per worker and creates a fresh isolated `BrowserContext` per page (closed in a `finally` block to prevent memory leaks).
- **Why not render every page in Playwright?** Headless Chromium uses ~150–300MB RAM and 10–30x more CPU per page than plain HTTP. Selecting the fetcher per site in config keeps static crawls blazing fast while still handling JS-rendered pages cleanly.

---

## Verification Results

- **53/53 unit tests passing** across 11 suites (including 6 new `@scraper/scraper` suites using saved HTML fixtures in `packages/scraper/tests/fixtures/`)
- **Coverage:** 90.31% statements/lines, 80.00% branches, 81.81% functions (all meeting or exceeding the 80% threshold)
- **Quality gates:** `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all green

```powershell
npm run test:coverage
```
