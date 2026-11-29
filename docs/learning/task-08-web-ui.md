# Task 8 — Web UI Dashboard (React + Vite)

## Goal

Build a clean, functional **React + Vite + TypeScript** web interface (`apps/web`) served behind Nginx in Docker Compose, delivering all four required views: **Login** (admin & viewer roles), **Live Dashboard** (polling progress, queue length, active workers, DLQ & admin controls), **Full-Text Search** (highlighted snippets + site filter), and **Document Detail** (structured content blocks including HTML tables, source URL, links, raw HTML, and version history).

---

## Files Created

| File                                                     | Purpose                                                                                                                                                              |
| :------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/src/api/client.ts`                             | Typed `ApiClient` talking to `/api/*` with JWT Bearer header and clean error parsing                                                                                 |
| `apps/web/src/utils/snippet.ts`                          | XSS-safe `parseHighlightedSnippet()` converting `<mark>...</mark>` into safe React text nodes                                                                        |
| `apps/web/src/components/LoginView.tsx`                  | Role-aware login view (`admin` vs. `viewer`)                                                                                                                         |
| `apps/web/src/components/DashboardView.tsx`              | Live polling (every 2.5s) for health, active workers, queue length, crawl progress; admin-only crawl launcher & DLQ retry table                                      |
| `apps/web/src/components/SearchView.tsx`                 | Keyword search with site filter dropdown, safely highlighted snippets, plus recent documents browser                                                                 |
| `apps/web/src/components/DocumentView.tsx`               | Renders structured blocks (`heading`, `paragraph`, `list`, `table`), source URL, site fields, outgoing links, version history switcher, and optional Raw HTML viewer |
| `apps/web/src/App.tsx`, `src/styles.css`, `src/main.tsx` | Top navigation bar, role badge, session state, and view routing                                                                                                      |
| `apps/web/tests/snippet-and-client.test.ts`              | TDD unit tests for XSS-safe snippet parsing and `ApiClient` auth/error behavior                                                                                      |

---

## How It Works & Why Each Decision Was Made

### 1. Why Reverse-Proxy `/api/*` Through Nginx (and Vite in Dev)?

- **How:** In development, `apps/web/vite.config.ts` proxies `/api/*` to `http://localhost:3000`. In Docker, `apps/web/nginx.conf` proxies `/api/*` to `http://api:3000/`.
- **Why:** The browser only talks to one origin (`http://localhost:8080`), eliminating cross-origin cookie/CORS deployment headaches and letting the same compiled React bundle run unchanged across local dev, Docker Compose, or cloud deployment without hardcoding backend hostnames.

### 2. Why `parseHighlightedSnippet()` Instead of `dangerouslySetInnerHTML`?

- **How:** PostgreSQL's `ts_headline()` wraps matched keywords in `<mark>...</mark>`. Rather than rendering raw HTML via `dangerouslySetInnerHTML`, `parseHighlightedSnippet()` extracts `<mark>` spans into `{ text, highlighted }[]` objects rendered as standard React JSX text nodes.
- **Why:** Scraped web pages are **untrusted external input**. If a crawled page ever contained `<script>alert(1)</script>` or `<img onerror=...>`, `dangerouslySetInnerHTML` would create a stored XSS vulnerability. React text nodes automatically escape all HTML characters while still rendering highlighted `<mark>` keywords cleanly.

### 3. Why Live Polling (`setInterval` every 2.5s) Over WebSockets?

- **How:** `DashboardView` runs `useEffect` with `setInterval(refresh, 2500)` and cleans up the timer on unmount (`return () => clearInterval(timer)`).
- **Why:** Polling is stateless, works effortlessly across horizontal API replicas and proxies without sticky sessions, recovers automatically after brief network hiccups, and is explicitly encouraged by the Phase 1 spec for a clean, low-complexity dashboard.

### 4. Role-Based UI + Server-Side Enforcement

- **How:** `DashboardView` hides the "Start New Crawl" form and "Dead-Letter Queue" retry panel when `user.role === 'viewer'`.
- **Why:** Hiding admin controls makes the UX clean for viewers—while real security is always enforced server-side in `apps/api` (`403 Forbidden` via `requireRole('admin')`), never trusted solely to the browser!

---

## Verification Results

- **89/89 tests passing** across 20 suites (`snippet.ts`: **100% lines**, Vite production build: **516ms**)
- **Global coverage:** 90.09% statements/lines, 82.48% branches, 81.33% functions
- **Quality gates:** `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all green

```powershell
npm run build
npm run test:coverage
```
