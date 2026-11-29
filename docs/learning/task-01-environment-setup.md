# Task 1 — Environment Setup, Docker Compose & CI Pipeline

## Goal

Build a clean **"walking skeleton"** before adding business logic: a strict Node.js + TypeScript monorepo, fail-fast Zod environment validation, multi-stage Docker containers supporting horizontal worker scaling (`--scale worker=4`), Vitest unit testing with 80% coverage rules, and automated GitHub Actions CI.

---

## Files Created

| Area                       | Key Files                                                                                    | Purpose                                                                              |
| :------------------------- | :------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------- |
| **Monorepo & Tooling**     | `package.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `vitest.config.ts` | npm workspaces, strict TypeScript rules, linting, formatting, coverage thresholds    |
| **Shared Config (TDD)**    | `packages/shared/src/config/env.ts`, `packages/shared/tests/env.test.ts`, `.env.example`     | Zod-validated immutable env config + secret-free config template                     |
| **Service Scaffolds**      | `apps/api`, `apps/worker`, `apps/web`, `apps/test-server`                                    | Independent buildable services with `/health` checks and graceful `SIGTERM` shutdown |
| **Docker & Orchestration** | `docker-compose.yml`, `.dockerignore`, 4 `Dockerfile`s, `apps/web/nginx.conf`                | One-command startup (`docker compose up`) and worker scaling (`--scale worker=4`)    |
| **CI & Git Hygiene**       | `.github/workflows/ci.yml`, `.gitignore`, `.gitattributes`, `README.md`                      | Automated lint, typecheck, tests, and Docker builds on every push                    |

---

## How It Works & Why Each Decision Was Made

### 1. npm Workspaces Monorepo (`packages/*` + `apps/*`)

- **How:** Root `package.json` declares `"workspaces": ["packages/*", "apps/*"]`. Services import shared code via `@scraper/shared` using a single root `package-lock.json`.
- **Why:** In distributed systems, contract drift between services (e.g., worker writes a JSON shape that the API doesn't expect) causes subtle production bugs. Sharing TypeScript types and Zod schemas through `packages/shared` lets `tsc` catch mismatches at compile time.
- **Real Monorepo Lesson:** When `vitest` hoisted `vite@7` at the root while `apps/web` requested `vite@6`, TypeScript flagged incompatible `Plugin` types between the two copies. Aligning `apps/web` to `vite@^7` deduplicated `vite` to one single copy and resolved the error cleanly.

### 2. Strict TypeScript (`tsconfig.base.json`)

- **How:** Every workspace extends `tsconfig.base.json`, which enables `"strict": true`, `"noUncheckedIndexedAccess": true`, and `"exactOptionalPropertyTypes": true`.
- **Why:** Indexing an array (`items[0]`) is typed as `T | undefined`, forcing explicit checks before use and preventing classic `Cannot read properties of undefined` runtime crashes.

### 3. Fail-Fast Environment Validation (`parseEnv` + TDD)

- **How:** `packages/shared/src/config/env.ts` parses `process.env` through a Zod schema (`envSchema`), coerces numeric strings (`API_PORT`, `WORKER_CONCURRENCY`), validates cross-field constraints (`AUTOSCALE_MIN_WORKERS <= AUTOSCALE_MAX_WORKERS`), and returns `Object.freeze({ ...result.data })`.
- **Why:**
  - **Fail fast:** Misconfigured secrets or URLs crash immediately at boot with an exact field-level error message instead of failing midway through a crawl.
  - **Immutability:** `Object.freeze` guarantees no module can mutate global configuration at runtime.
  - **TDD:** We wrote `packages/shared/tests/env.test.ts` first (verified **RED**), then implemented `env.ts` until all 6 tests passed (**GREEN**).

### 4. Why `worker` Has NO `container_name` and NO `ports` in `docker-compose.yml`

- **How:** In `docker-compose.yml`, `api` maps port `3000:3000` and `web` maps `8080:80`, whereas `worker` defines **neither** `container_name` **nor** `ports`.
- **Why:** Docker requires container names and host port bindings to be unique. If `worker` declared either one, `docker compose up --scale worker=4` would immediately fail with a name or port collision. Workers only make _outbound_ connections to Redis, PostgreSQL, and target sites, so omitting both allows scaling to any number of containers.

### 5. Health Checks & Redis AOF Persistence

- **How:** `postgres` runs `pg_isready` and `redis` runs `redis-cli ping`. Dependent services use `depends_on: { condition: service_healthy }`. Redis starts with `--appendonly yes` on a named volume.
- **Why:** Plain `depends_on` only waits for a container to _start_, not for Postgres to finish initializing. Health conditions eliminate startup race conditions, and Redis AOF prevents queued jobs from vanishing if Redis restarts.

### 6. Multi-Stage Dockerfiles & LF Line Endings (`.gitattributes`)

- **How:** Each `Dockerfile` uses a `builder` stage (`node:22-alpine`) to compile TypeScript (`tsc` or `vite build`), then copies only `dist/` and production dependencies (`npm ci --omit=dev`) into a slim `runner` stage.
- **Why:** Production containers stay small and fast without shipping `typescript`, `eslint`, or `vitest`. `.gitattributes` enforces `eol=lf` so Windows CRLF endings never break Linux containers.

### 7. Two-Stage CI Pipeline (`.github/workflows/ci.yml`)

- **How:** Job 1 (`quality-and-tests`) runs `build`, `typecheck`, `lint`, `format:check`, and `test:coverage`. Job 2 (`container-builds`) runs `docker compose build` only after Job 1 succeeds.
- **Why:** Fails fast in seconds on syntax/type/test errors before spending CI minutes building Docker images, while still verifying every container builds on every push.

---

## Verification Commands

```powershell
npm run build
npm run typecheck
npm run lint
npm run format:check
npm run test:coverage
```
