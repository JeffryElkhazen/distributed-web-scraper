# Task 9 — Scaling Benchmark & Queue-Length Autoscaler (Bonus)

## Goal

1. Build an automated **500+ page horizontal scaling benchmark** (`scripts/benchmark-scaling.ts` + `packages/shared/src/utils/benchmark.ts`) measuring total duration, pages/minute, speedup, and efficiency across **1, 2, and 4 worker containers**, plus generating a ready-to-embed Mermaid chart.
2. Implement the **+5-point Bonus**: a queue-length **Autoscaler container** (`apps/autoscaler`) that monitors BullMQ queue depth and dynamically scales `worker` containers up and down via the Docker Engine API with hysteresis and cooldown protection.

---

## Files Created

| Area                          | File                                                                                           | Purpose                                                                                                                                        |
| :---------------------------- | :--------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| **Benchmark Metrics & Chart** | `packages/shared/src/utils/benchmark.ts`, `packages/shared/tests/benchmark.test.ts`            | Computes `pagesPerMinute`, `speedupVsBaseline`, `efficiencyPct`, and renders a Markdown table + Mermaid `xychart-beta`                         |
| **Benchmark Runner**          | `scripts/benchmark-scaling.ts`                                                                 | Automates `docker compose up -d --scale worker=N` for `1, 2, 4` workers against 550 pages on `test-server` (`npm run benchmark:scaling`)       |
| **Autoscaler Policy (TDD)**   | `apps/autoscaler/src/policy.ts`, `apps/autoscaler/tests/policy.test.ts`                        | Pure hysteresis + cooldown scaling state machine (`scale_up`, `scale_down`, `noop`)                                                            |
| **Docker Engine Client**      | `apps/autoscaler/src/docker-scaler.ts`                                                         | Calls `/var/run/docker.sock` via native `node:http` (clones worker template to scale up; sends graceful `SIGTERM` stop + delete to scale down) |
| **Autoscaler Service**        | `apps/autoscaler/src/index.ts`, `Dockerfile`, `docker-compose.yml` (`profiles: ['autoscale']`) | Polls BullMQ every 5s and scales worker replicas within `[MIN_WORKERS, MAX_WORKERS]`                                                           |

---

## How It Works & Why Each Decision Was Made

### 1. Why Horizontal Speedup Eventually Plateaus (Amdahl's Law — Report Section 6!)

When scaling from `1 -> 2 -> 4` workers against 550 pages:

- **1 -> 2 workers** typically approaches near-linear speedup (~1.7x–1.9x) because network/HTML fetch latency dominates and both workers execute I/O concurrently.
- **2 -> 4+ workers** begins showing diminishing returns due to **serial bottlenecks (Amdahl's Law)**:
  1. **Per-domain politeness rate limit:** On real sites (`1 req/s`), 1 worker already saturates the rate limit—scaling workers only helps when crawling _multiple domains simultaneously_ or high-latency Playwright pages.
  2. **Shared PostgreSQL write contention:** All workers write `raw_pages`, `documents` (`FOR UPDATE` + `GIN` FTS index updates), and `page_links` into one database instance.
  3. **Sequential pagination discovery:** Paginated chains (`/catalog?page=1 -> page=2 -> ...`) must discover page `N` before page `N+1` enters the queue, limiting initial parallelism until enough book URLs fan out into Redis.
  4. **Local CPU / RAM contention:** On a single host machine, 4+ worker containers (especially with Playwright Chromium instances) share the same CPU cores and memory bus.

### 2. Why Hysteresis (Two Watermarks) & Cooldown Prevent Autoscaler Thrashing

- **The thrashing bug:** If an autoscaler simply says _"if queue > 20 scale up, else scale down"_, then when queue length hovers around 19–21, it spawns and destroys worker containers every 5 seconds—wasting CPU and dropping warm Playwright browsers!
- **How our control loop fixes it (`policy.ts`):**
  - **Deadband (Hysteresis):** Scale up only when `queueLength >= highWatermark` (`50`), scale down only when `queueLength <= lowWatermark` (`5`). Between `6` and `49`, do nothing (`within_band`).
  - **Asymmetric Scaling:** Scale up quickly (`+1` to `+2` workers) to drain spikes, but scale down **conservatively (`-1` worker at a time)** so sudden follow-up fan-out jobs still have capacity.
  - **Cooldown (`30s`):** After any scale action, wait `cooldownMs` before scaling again so new workers have time to start, connect to BullMQ, and actually reduce queue depth.

### 3. Why Docker Engine Socket API Instead of Shelling Out to `docker` CLI?

- **How:** `DockerSocketScaler` sends clean HTTP requests directly over `/var/run/docker.sock` using Node's built-in `http.request({ socketPath })`. When scaling down, it calls `POST /containers/:id/stop?t=15` (giving `apps/worker` 15 seconds to finish its active BullMQ job cleanly on `SIGTERM`!).
- **Why:** Zero shell-injection risk, no need to install the 50MB Docker CLI binary inside the autoscaler container, and cleanly isolated behind `docker compose --profile autoscale up`.

---

## How to Run Once Docker Desktop Is Installed

```powershell
# Run the 1, 2, 4 worker scaling benchmark (saves exports/benchmark-report.md):
docker compose up -d --build
npm run benchmark:scaling

# Or run with live Queue-Length Autoscaling enabled (Bonus):
docker compose --profile autoscale up --build
```

## Verification Results

- **94/94 tests passing** across 22 suites (`policy.ts`: **100% lines & branches**, `benchmark.ts`: **96.36% lines**)
- **Global coverage:** 87.30% statements/lines, 82.79% branches, 81.16% functions
- **Quality gates:** `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all green across all 9 workspaces

```powershell
npm run test:coverage
```
