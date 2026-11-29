export interface AutoscalerPolicyConfig {
  readonly minWorkers: number;
  readonly maxWorkers: number;
  readonly highWatermark: number;
  readonly lowWatermark: number;
  readonly cooldownMs: number;
}

export interface AutoscalerSnapshot {
  readonly currentWorkers: number;
  readonly queueLength: number;
  readonly nowMs: number;
  readonly lastScaleAtMs: number;
}

export interface ScaleDecision {
  readonly action: 'scale_up' | 'scale_down' | 'noop';
  readonly targetWorkers: number;
  readonly reason: string;
}

export function computeScaleDecision(
  snapshot: AutoscalerSnapshot,
  policy: AutoscalerPolicyConfig,
): ScaleDecision {
  const { currentWorkers, queueLength, nowMs, lastScaleAtMs } = snapshot;

  if (lastScaleAtMs > 0 && nowMs - lastScaleAtMs < policy.cooldownMs) {
    return Object.freeze({
      action: 'noop',
      targetWorkers: currentWorkers,
      reason: 'cooldown',
    });
  }

  if (queueLength >= policy.highWatermark && currentWorkers < policy.maxWorkers) {
    const step = Math.max(1, Math.min(2, Math.floor(queueLength / policy.highWatermark)));
    const targetWorkers = Math.min(policy.maxWorkers, currentWorkers + step);
    return Object.freeze({
      action: 'scale_up',
      targetWorkers,
      reason: `queueLength (${queueLength}) >= highWatermark (${policy.highWatermark})`,
    });
  }

  if (queueLength <= policy.lowWatermark && currentWorkers > policy.minWorkers) {
    const targetWorkers = Math.max(policy.minWorkers, currentWorkers - 1);
    return Object.freeze({
      action: 'scale_down',
      targetWorkers,
      reason: `queueLength (${queueLength}) <= lowWatermark (${policy.lowWatermark})`,
    });
  }

  return Object.freeze({
    action: 'noop',
    targetWorkers: currentWorkers,
    reason: 'within_band',
  });
}
