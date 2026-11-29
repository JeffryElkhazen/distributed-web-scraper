export interface BenchmarkRunInput {
  readonly workers: number;
  readonly pagesCrawled: number;
  readonly durationMs: number;
}

export interface BenchmarkRow {
  readonly workers: number;
  readonly pagesCrawled: number;
  readonly durationSeconds: number;
  readonly pagesPerMinute: number;
  readonly speedupVsBaseline: number;
  readonly efficiencyPct: number;
}

export function computeBenchmarkSummary(
  runs: readonly BenchmarkRunInput[],
): readonly BenchmarkRow[] {
  if (runs.length === 0) {
    throw new Error('Benchmark summary requires at least one run');
  }

  const sorted = [...runs].sort((a, b) => a.workers - b.workers);
  const baseline = sorted[0];
  if (!baseline || baseline.durationMs <= 0) {
    throw new Error('Baseline benchmark durationMs must be positive');
  }

  return Object.freeze(
    sorted.map((run) => {
      const durationSeconds = Number((run.durationMs / 1000).toFixed(2));
      const pagesPerMinute = Number(((run.pagesCrawled / run.durationMs) * 60_000).toFixed(1));
      const speedupVsBaseline = Number((baseline.durationMs / run.durationMs).toFixed(2));
      const efficiencyPct = Number(((speedupVsBaseline / run.workers) * 100).toFixed(1));

      return Object.freeze({
        workers: run.workers,
        pagesCrawled: run.pagesCrawled,
        durationSeconds,
        pagesPerMinute,
        speedupVsBaseline,
        efficiencyPct,
      });
    }),
  );
}

export function formatBenchmarkMarkdown(rows: readonly BenchmarkRow[]): string {
  const tableLines = [
    '| Workers | Pages | Duration (s) | Throughput (pages/min) | Speedup vs 1 Worker | Scaling Efficiency |',
    '| :---: | :---: | :---: | :---: | :---: | :---: |',
    ...rows.map(
      (r) =>
        `| ${r.workers} | ${r.pagesCrawled} | ${r.durationSeconds} | ${r.pagesPerMinute} | ${r.speedupVsBaseline}x | ${r.efficiencyPct}% |`,
    ),
  ];

  const xLabels = rows.map((r) => `"${r.workers}w"`).join(', ');
  const yValues = rows.map((r) => Math.round(r.pagesPerMinute)).join(', ');
  const yMax = Math.max(
    100,
    Math.ceil((Math.max(...rows.map((r) => r.pagesPerMinute)) * 1.15) / 50) * 50,
  );

  const chartLines = [
    '```mermaid',
    'xychart-beta',
    '    title "Horizontal Scaling Throughput (550 Pages)"',
    `    x-axis [${xLabels}]`,
    `    y-axis "Pages per Minute" 0 --> ${yMax}`,
    `    bar [${yValues}]`,
    `    line [${yValues}]`,
    '```',
  ];

  return [...tableLines, '', ...chartLines].join('\n');
}
