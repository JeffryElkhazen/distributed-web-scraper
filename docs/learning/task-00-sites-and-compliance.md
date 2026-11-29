# Task 0 — Theme, Site Selection & Compliance Audit

## Goal

Select **three websites sharing one common theme** that satisfy every technical requirement of Phase 1 while setting up rich cross-site data for Phase 2—and verify that crawling them is legal, polite, and technically reliable.

---

## What We Chose

**Theme:** **Books & Literature Catalogs**

| Slot                                | Site                                       | Fetch Strategy                | Key Characteristics                                                                                                                                                                                     |
| :---------------------------------- | :----------------------------------------- | :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Site A (Static HTML)**            | `https://books.toscrape.com/`              | Plain HTTP (`fetch`)          | 1,000 static book pages; sends `ETag` + `Last-Modified` headers; every book page includes an HTML `<table>` (UPC, price, tax, stock). Uses the 1 allowed scraping sandbox.                              |
| **Site B (JS-Rendered)**            | `https://librivox.org/search`              | Playwright (headless browser) | Catalog search/browse results load dynamically via JavaScript (absent from raw HTML). Individual audiobook pages stay on `librivox.org` (20,000+ books) and include chapter/runtime `<table>` elements. |
| **Site C (Pagination, 500+ pages)** | `https://standardebooks.org/ebooks?page=1` | Plain HTTP (`fetch`)          | 129 paginated listing pages linking to 1,500+ individual ebook pages. Clean semantic HTML5, fast responses, no `ETag`/`Last-Modified` (exercises SHA-256 content-hash change detection).                |

---

## Why This Trio Works So Well

1. **Cross-Site Overlap for Phase 2:**
   - Phase 2 requires answering questions that combine data from multiple sites.
   - `librivox.org` and `standardebooks.org` share hundreds of the **exact same books and authors** (e.g., _Pride and Prejudice_, _Frankenstein_, _Dracula_), allowing Phase 2 to combine audiobook runtime/readers with ebook word counts/subjects, while `books.toscrape.com` adds catalog pricing, ratings, and categories.
2. **Exercises Every Technical Path Naturally:**
   - **Plain HTTP vs. Playwright:** Static pages (`books.toscrape.com`, `standardebooks.org`) stay lightweight via plain `fetch`, while `librivox.org/search` proves Playwright is used only when JS rendering is genuinely required.
   - **Conditional HTTP vs. Content Hash:** `books.toscrape.com` returns `ETag` and `Last-Modified` (testing `304 Not Modified`), while `librivox.org` and `standardebooks.org` omit them (testing SHA-256 content hashing).
   - **Extra Content Type (Tables):** Both `books.toscrape.com` and `librivox.org` contain structured `<table>` elements on book pages.
3. **Reliability:** None of the three sites require logins, paywalls, CAPTCHAs, or aggressive anti-bot bypasses.

---

## Compliance Audit (`robots.txt` & Rate Limits)

Every candidate site's `robots.txt` was fetched and verified live before selection:

| Site                 | `robots.txt` Status                | Disallowed Paths                                                               | Planned Shared Rate Limit |
| :------------------- | :--------------------------------- | :----------------------------------------------------------------------------- | :------------------------ |
| `books.toscrape.com` | `404` (sandbox built for scraping) | None                                                                           | `2 req/s`                 |
| `librivox.org`       | `200`                              | `/uploads/`, `/auth/`, `/librivox-validator-books/`, `/public_readers_iframe/` | `1 req/s`                 |
| `standardebooks.org` | `200`                              | `/honeypot`                                                                    | `1 req/s`                 |

### Sites Audited & Rejected (Why We Skipped Them)

- **`openlibrary.org`** — `robots.txt` explicitly disallows `/search` and `/subjects`, preventing polite catalog discovery.
- **`open.umn.edu/opentextbooks`** — `robots.txt` specifies `Crawl-delay: 120` (2 minutes between requests; 100 pages would take over 3 hours).
- **`gutenberg.org`** — Terms of service restrict automated scraping of the main site.

---

## Key Takeaway

Always audit `robots.txt`, HTTP caching headers (`ETag`, `Last-Modified`), and raw vs. JS-rendered HTML **before writing crawler code**. A 2-minute live audit prevents hours of wasted work on blocked or incompatible targets and gives you concrete evidence for the compliance section of your report.
