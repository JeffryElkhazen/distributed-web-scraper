import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import {
  computeBenchmarkSummary,
  formatBenchmarkMarkdown,
  type BenchmarkRunInput,
} from '@scraper/shared';

const API_URL = process.env['BENCHMARK_API_URL'] ?? 'http://localhost:3000';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'change_me_admin_password';
const DELAY_MS = Number(process.env['BENCHMARK_DELAY_MS'] ?? 150);
const WORKER_COUNTS = [1, 2, 4] as const;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolvePromise) => {
    setTimeout(resolvePromise, ms);
  });

async function loginAsAdmin(): Promise<string> {
  const res = await fetch(`${API_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!res.ok) {
    throw new Error(`Admin login failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { token: string };
  return data.token;
}

async function waitForWorkers(expectedWorkers: number): Promise<void> {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${API_URL}/health`);
    if (res.ok) {
      const health = (await res.json()) as { activeWorkers: number };
      if (health.activeWorkers === expectedWorkers) {
        return;
      }
    }
    await sleep(1000);
  }
  console.warn(
    `Proceeding without exact activeWorkers=${expectedWorkers} match (TTL may still be draining).`,
  );
}

async function runSingleBenchmark(token: string, workers: number): Promise<BenchmarkRunInput> {
  console.log(`\n=== Scaling to ${workers} worker container(s) ===`);
  execFileSync('docker', ['compose', 'up', '-d', '--scale', `worker=${workers}`, '--no-recreate'], {
    stdio: 'inherit',
  });
  await waitForWorkers(workers);

  const startMs = Date.now();
  const startRes = await fetch(`${API_URL}/crawls`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      site: 'test-server',
      mode: 'full',
      seedUrl: `http://test-server:4000/catalog?page=1&delayMs=${DELAY_MS}`,
      maxDepth: 35,
      maxPages: 580,
      rateLimitRps: 100,
    }),
  });

  if (!startRes.ok) {
    throw new Error(`Failed to start benchmark crawl: ${await startRes.text()}`);
  }

  const crawl = (await startRes.json()) as { id: string };
  console.log(`Crawl ${crawl.id} started with ${workers} worker(s)...`);

  for (;;) {
    await sleep(250);
    const pollRes = await fetch(`${API_URL}/crawls/${crawl.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const status = (await pollRes.json()) as {
      status: string;
      pages_fetched: number;
      pages_failed: number;
      started_at?: string;
      finished_at?: string | null;
    };
    process.stdout.write(
      `\r  [${workers}w] status=${status.status} fetched=${status.pages_fetched} failed=${status.pages_failed}   `,
    );
    if (status.status === 'completed' || status.status === 'failed') {
      const startedMs = status.started_at ? new Date(status.started_at).getTime() : Number.NaN;
      const finishedMs = status.finished_at ? new Date(status.finished_at).getTime() : Number.NaN;
      const dbDurationMs = finishedMs - startedMs;
      const durationMs =
        Number.isFinite(dbDurationMs) && dbDurationMs > 0 ? dbDurationMs : Date.now() - startMs;
      console.log(
        `\n  Completed ${status.pages_fetched} pages in ${(durationMs / 1000).toFixed(2)}s`,
      );
      return { workers, pagesCrawled: status.pages_fetched, durationMs };
    }
  }
}

async function main(): Promise<void> {
  const token = await loginAsAdmin();
  const runs: BenchmarkRunInput[] = [];

  for (const workers of WORKER_COUNTS) {
    runs.push(await runSingleBenchmark(token, workers));
  }

  const summary = computeBenchmarkSummary(runs);
  const markdown = formatBenchmarkMarkdown(summary);

  await mkdir(resolve('exports'), { recursive: true });
  await writeFile(
    resolve('exports/benchmark-results.json'),
    JSON.stringify(summary, null, 2),
    'utf8',
  );
  await writeFile(resolve('exports/benchmark-report.md'), markdown + '\n', 'utf8');

  console.log('\n=== Benchmark Summary ===\n');
  console.log(markdown);
}

void main().catch((err: unknown) => {
  console.error('Benchmark failed:', err);
  process.exit(1);
});
