import { describe, expect, it } from 'vitest';
import { computeBenchmarkSummary, formatBenchmarkMarkdown } from '../src/utils/benchmark.js';

describe('scaling benchmark calculations', () => {
  it('computes pagesPerMinute, speedup, efficiency, and renders a Mermaid chart + table', () => {
    const summary = computeBenchmarkSummary([
      { workers: 1, pagesCrawled: 550, durationMs: 60_000 },
      { workers: 2, pagesCrawled: 550, durationMs: 33_000 },
      { workers: 4, pagesCrawled: 550, durationMs: 20_000 },
    ]);

    expect(summary).toHaveLength(3);
    expect(summary[0]?.pagesPerMinute).toBe(550);
    expect(summary[0]?.speedupVsBaseline).toBe(1);
    expect(summary[0]?.efficiencyPct).toBe(100);

    expect(summary[1]?.pagesPerMinute).toBe(1000);
    expect(summary[1]?.speedupVsBaseline).toBeCloseTo(1.82, 2);

    expect(summary[2]?.pagesPerMinute).toBe(1650);
    expect(summary[2]?.speedupVsBaseline).toBe(3);
    expect(summary[2]?.efficiencyPct).toBe(75);

    const markdown = formatBenchmarkMarkdown(summary);
    expect(markdown).toContain('xychart-beta');
    expect(markdown).toContain('| Workers | Pages |');
    expect(markdown).toContain('1650');
  });

  it('rejects empty benchmark runs', () => {
    expect(() => computeBenchmarkSummary([])).toThrow(/at least one/);
  });
});
