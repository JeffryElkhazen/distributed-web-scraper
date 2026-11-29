import { describe, expect, it } from 'vitest';
import { computeScaleDecision, type AutoscalerPolicyConfig } from '../src/policy.js';

const policy: AutoscalerPolicyConfig = {
  minWorkers: 1,
  maxWorkers: 6,
  highWatermark: 50,
  lowWatermark: 5,
  cooldownMs: 30_000,
};

describe('computeScaleDecision (queue-length autoscaler policy)', () => {
  it('scales up when queueLength exceeds highWatermark and clamps at maxWorkers', () => {
    const decision = computeScaleDecision(
      {
        currentWorkers: 1,
        queueLength: 120,
        nowMs: 100_000,
        lastScaleAtMs: 0,
      },
      policy,
    );

    expect(decision.action).toBe('scale_up');
    expect(decision.targetWorkers).toBeGreaterThan(1);
    expect(decision.targetWorkers).toBeLessThanOrEqual(6);

    const clamped = computeScaleDecision(
      {
        currentWorkers: 6,
        queueLength: 500,
        nowMs: 100_000,
        lastScaleAtMs: 0,
      },
      policy,
    );
    expect(clamped.action).toBe('noop');
    expect(clamped.targetWorkers).toBe(6);
  });

  it('scales down conservatively by 1 when queueLength is at or below lowWatermark', () => {
    const decision = computeScaleDecision(
      {
        currentWorkers: 4,
        queueLength: 2,
        nowMs: 100_000,
        lastScaleAtMs: 0,
      },
      policy,
    );

    expect(decision.action).toBe('scale_down');
    expect(decision.targetWorkers).toBe(3);

    const atMin = computeScaleDecision(
      {
        currentWorkers: 1,
        queueLength: 0,
        nowMs: 100_000,
        lastScaleAtMs: 0,
      },
      policy,
    );
    expect(atMin.action).toBe('noop');
    expect(atMin.targetWorkers).toBe(1);
  });

  it('stays idle inside the hysteresis deadband and enforces cooldown to prevent thrashing', () => {
    const inBand = computeScaleDecision(
      {
        currentWorkers: 2,
        queueLength: 25,
        nowMs: 100_000,
        lastScaleAtMs: 0,
      },
      policy,
    );
    expect(inBand.action).toBe('noop');
    expect(inBand.reason).toBe('within_band');

    const coolingDown = computeScaleDecision(
      {
        currentWorkers: 2,
        queueLength: 200,
        nowMs: 110_000,
        lastScaleAtMs: 100_000,
      },
      policy,
    );
    expect(coolingDown.action).toBe('noop');
    expect(coolingDown.reason).toBe('cooldown');
  });
});
