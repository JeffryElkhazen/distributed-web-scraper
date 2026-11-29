# Phase 1 Narrated Demo Video Script (<= 10 Minutes)

Target runtime: **~9 minutes** (leaves a comfortable 1-minute buffer under the 10-minute maximum).

---

## Pre-Recording Checklist

1. Docker Desktop running and clean state:
   ```powershell
   cp .env.example .env
   docker compose down -v
   ```
2. Two browser tabs ready:
   - Tab 1: `http://localhost:8080` (Web UI)
   - Tab 2: `http://localhost:3000/docs` (Swagger / OpenAPI UI)
3. Two terminal panes ready (Pane A for `docker compose` / `curl`, Pane B for live `docker compose logs -f worker`).

---

## Timed Walkthrough

### [0:00 – 1:15] 1. One-Command Startup & Architecture

- **Show:** Run `docker compose up -d --build` in Pane A, then `docker compose ps`.
- **Narrate:** Explain all containers (`postgres`, `redis`, `test-server`, `api`, `worker`, `web`), health checks, and open `http://localhost:3000/health` showing `database: ok`, `redis: ok`, `activeWorkers: 1`.
- **Show:** Briefly open `http://localhost:3000/docs` to show Swagger/OpenAPI documentation.

### [1:15 – 2:15] 2. Scaling Workers Up (`--scale worker=4`)

- **Run:**
  ```powershell
  docker compose up -d --scale worker=4 --no-recreate
  docker compose ps
  ```
- **Narrate:** Show 4 distinct stateless worker containers running simultaneously (not threads inside one container), and point out `Active Workers: 4` updating live on the Web UI Dashboard.

### [2:15 – 4:00] 3. Crawling All Three Themed Sites (Books & Literature)

- **Sign in as Admin** (`admin@example.com`) in the Web UI (`http://localhost:8080`).
- **Start crawls from the Dashboard:**
  1. **Site A (`books-toscrape`, static HTTP):** `maxPages: 30` — point out fast plain HTTP fetching & product tables.
  2. **Site B (`librivox`, JS Playwright):** `maxPages: 15` — point out Playwright headless browser launching _only_ for LibriVox and rendering JS catalog items.
  3. **Site C (`standardebooks`, paginated 500+):** `maxPages: 30` — point out pagination walking `/ebooks?page=1..N` while honoring the shared `1 req/s` Redis Lua rate limit across all 4 workers!
- **Show:** Watch live progress counters (`Fetched`, `Updated`, `Queue Length`) tick up on the Dashboard.

### [4:00 – 6:30] 4. All Four Failure Scenarios (Task 3.2)

Use `test-server` (reset first: `curl.exe -X POST http://localhost:4000/admin/reset`):

1. **Worker killed mid-task (`docker kill`):**
   - Start a crawl targeting `http://test-server:4000/fail/slow?delayMs=8000` (`maxDepth: 0`).
   - Watch Pane B logs to see which worker container picked it up, immediately run `docker kill <worker-container-name>`.
   - Watch another worker pick up the stalled job automatically and complete it with zero loss or duplication!
2. **Network timeout:**
   - Start a crawl targeting `http://test-server:4000/fail/timeout?hangMs=20000&failCount=1&key=vid1` (`maxDepth: 0`).
   - Show attempt 1 timing out -> backoff retry -> attempt 2 succeeding!
3. **Throttling (`429` with `Retry-After`):**
   - Start a crawl targeting `http://test-server:4000/fail/429?failCount=2&retryAfter=3&key=vid2` (`maxDepth: 0`).
   - Show worker logs honoring `Retry-After=3` and succeeding on attempt 3!
4. **Always-failing URL -> Dead-Letter Queue (DLQ) & Retry:**
   - Start a crawl targeting `http://test-server:4000/fail/always` (`maxDepth: 0`).
   - After 4 attempts, show the failed URL, attempt count (`4`), and `HTTP 500` error appear in the Dashboard's **Dead-Letter Queue** panel, then click **Retry**!

### [6:30 – 7:45] 5. Incremental Re-Crawl & Version History

1. Start a `full` crawl targeting `http://test-server:4000/mutable` (`maxDepth: 1`, `maxPages: 10`).
2. Mutate `book-1` between crawls:
   ```powershell
   curl.exe -X POST http://localhost:4000/admin/mutable/book-1/bump
   ```
3. Start an **`incremental`** re-crawl targeting `http://test-server:4000/mutable`.
4. **Show:** Unchanged pages (`book-2`, `book-3`) return HTTP `304 Not Modified` (no new version), while `book-1` creates **Version 2**! Open `book-1` in the Web UI Document Page and toggle between **`v1`** and **`v2`** to show the price & edition change preserved in history.

### [7:45 – 9:00] 6. Web UI Tour (RBAC, FTS Search, Document View & Bonus Autoscaler)

- **Search View:** Search for a keyword (e.g., `Attic` or `Prejudice`), filter by site, highlight the PostgreSQL FTS `<mark>` snippets, and open a document to show structured headings, paragraphs, HTML `<table>`, outgoing links, and Raw HTML view.
- **RBAC Proof:** Sign out, sign back in as **Viewer** (`viewer@example.com`), show that Dashboard, Search, and Document views work while Admin crawl/DLQ controls are hidden (and `POST /crawls` returns `403 Forbidden`).
- **Bonus (+5 pts, 20s mention):** Briefly mention `docker compose --profile autoscale up` scaling worker containers automatically when queue length crosses `highWatermark`.
