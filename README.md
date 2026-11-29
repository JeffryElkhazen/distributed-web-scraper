# Distributed Web Scraper (Phase 1)

A distributed, fault-tolerant web scraper built with **Node.js + TypeScript**, **BullMQ + Redis**, **PostgreSQL**, **Playwright**, **Cheerio**, **Fastify**, and **React + Vite**.

## Quick Start (One Command)

```bash
cp .env.example .env
docker compose up --build
```

### Scaling Workers Horizontally

Workers are stateless containers sharing only Redis (queue/cache/rate-limiter) and PostgreSQL:

```bash
docker compose up --build --scale worker=4
```

## Local Development Commands

```bash
npm install
npm run build
npm run typecheck
npm run lint
npm run format:check
npm run test:coverage
```

## Project Structure

- `packages/shared` — Zod schemas, typed environment config, and shared domain contracts
- `apps/worker` — Stateless distributed crawler workers (plain HTTP + Playwright)
- `apps/api` — Authenticated REST API with OpenAPI/Swagger and PostgreSQL Full-Text Search
- `apps/web` — React + Vite dashboard UI (served via Nginx)
- `apps/test-server` — Deterministic local HTTP server for fault injection & scaling benchmarks
- `docs/learning` — Task-by-task "How & Why" architectural learning guides ([index](./docs/learning/README.md))
