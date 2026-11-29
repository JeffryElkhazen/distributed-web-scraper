import { hostname } from 'node:os';
import { parseEnv } from '@scraper/shared';

const env = parseEnv(process.env);
const workerId = hostname();

console.log(
  `[worker:${workerId}] initialized (concurrency=${env.WORKER_CONCURRENCY}, maxAttempts=${env.JOB_MAX_ATTEMPTS})`,
);

// Keep the container alive until BullMQ worker loop is wired in Task 5
const heartbeat = setInterval(() => {
  console.log(`[worker:${workerId}] idle heartbeat`);
}, 30_000);

const shutdown = (signal: string) => {
  console.log(`[worker:${workerId}] received ${signal}, shutting down gracefully...`);
  clearInterval(heartbeat);
  process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
