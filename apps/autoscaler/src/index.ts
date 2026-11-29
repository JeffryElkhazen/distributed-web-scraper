import { createCrawlQueue, getQueueMetrics } from '@scraper/queue';
import { parseEnv } from '@scraper/shared';
import { DockerSocketScaler } from './docker-scaler.js';
import { computeScaleDecision, type AutoscalerPolicyConfig } from './policy.js';

async function main(): Promise<void> {
  const env = parseEnv(process.env);
  const queue = createCrawlQueue(env.REDIS_URL);
  const scaler = new DockerSocketScaler({ serviceName: 'worker' });

  const policy: AutoscalerPolicyConfig = {
    minWorkers: env.AUTOSCALE_MIN_WORKERS,
    maxWorkers: env.AUTOSCALE_MAX_WORKERS,
    highWatermark: env.AUTOSCALE_QUEUE_HIGH_WATERMARK,
    lowWatermark: env.AUTOSCALE_QUEUE_LOW_WATERMARK,
    cooldownMs: env.AUTOSCALE_COOLDOWN_MS,
  };

  let lastScaleAtMs = 0;

  const tick = async (): Promise<void> => {
    try {
      const [metrics, workers] = await Promise.all([getQueueMetrics(queue), scaler.listWorkers()]);

      const queueLength = metrics.waiting + metrics.delayed;
      const decision = computeScaleDecision(
        {
          currentWorkers: workers.length,
          queueLength,
          nowMs: Date.now(),
          lastScaleAtMs,
        },
        policy,
      );

      if (decision.action !== 'noop') {
        console.log(
          `[autoscaler] ${decision.action}: ${workers.length} -> ${decision.targetWorkers} (${decision.reason})`,
        );
        await scaler.scaleTo(decision.targetWorkers);
        lastScaleAtMs = Date.now();
      }
    } catch (err: unknown) {
      console.error('[autoscaler] tick error:', err);
    }
  };

  console.log(
    `[autoscaler] watching queue (min=${policy.minWorkers}, max=${policy.maxWorkers}, high=${policy.highWatermark}, low=${policy.lowWatermark}, cooldownMs=${policy.cooldownMs})`,
  );

  const timer = setInterval(() => {
    void tick();
  }, 5_000);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[autoscaler] received ${signal}, shutting down...`);
    clearInterval(timer);
    await queue.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

void main().catch((err: unknown) => {
  console.error('[autoscaler] fatal startup error:', err);
  process.exit(1);
});
