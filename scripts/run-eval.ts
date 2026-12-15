import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import {
  aggregateEvalReport,
  computeHumanAgreement,
  evalDatasetSchema,
  formatEvalMarkdownTable,
  scoreAnswerCorrectness,
  type EvalQuestion,
  type EvalQuestionResult,
  type EvalRunSummary,
  type HumanCheckVerdict,
} from '@scraper/rag';

interface EvalConfigSpec {
  readonly name: string;
  readonly mode: 'rag' | 'graph';
  readonly chunkProfile: 'compact' | 'broad';
  readonly rerank: boolean;
  readonly depth?: number;
  readonly includeLinkEdges?: boolean;
}

interface ApiAskResponse {
  readonly answer: string;
  readonly refused: boolean;
  readonly citations: readonly { readonly sourceUrl: string }[];
  readonly retrievedChunks: readonly { readonly sourceUrl: string }[];
}

interface HandCheckFile {
  readonly checks: readonly {
    readonly questionId: string;
    readonly humanCorrect: boolean | null;
    readonly notes?: string;
  }[];
}

const ALL_CONFIGS: readonly EvalConfigSpec[] = [
  { name: 'rag-compact', mode: 'rag', chunkProfile: 'compact', rerank: false },
  { name: 'rag-broad', mode: 'rag', chunkProfile: 'broad', rerank: false },
  { name: 'rag-compact-rerank', mode: 'rag', chunkProfile: 'compact', rerank: true },
  {
    name: 'graphrag-compact',
    mode: 'graph',
    chunkProfile: 'compact',
    rerank: false,
    depth: 2,
    includeLinkEdges: true,
  },
];

const API_URL = process.env['EVAL_API_URL'] ?? 'http://localhost:3000';
const ADMIN_EMAIL = process.env['ADMIN_EMAIL'] ?? 'admin@example.com';
const ADMIN_PASSWORD = process.env['ADMIN_PASSWORD'] ?? 'change_me_admin_password';

async function login(apiUrl: string): Promise<string> {
  const res = await fetch(`${apiUrl}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: ADMIN_EMAIL, password: ADMIN_PASSWORD }),
  });
  if (!res.ok) {
    throw new Error(`Login failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { token: string };
  return data.token;
}

async function askOne(
  apiUrl: string,
  token: string,
  question: EvalQuestion,
  cfg: EvalConfigSpec,
): Promise<EvalQuestionResult> {
  const started = Date.now();
  const res = await fetch(`${apiUrl}/ask`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      question: question.question,
      mode: cfg.mode,
      chunkProfile: cfg.chunkProfile,
      rerank: cfg.rerank,
      ...(cfg.mode === 'graph'
        ? { depth: cfg.depth ?? 2, includeLinkEdges: cfg.includeLinkEdges ?? false }
        : {}),
    }),
  });
  const latencyMs = Date.now() - started;

  if (!res.ok) {
    throw new Error(`POST /ask failed for ${question.id} (${cfg.name}): HTTP ${res.status}`);
  }

  const body = (await res.json()) as ApiAskResponse;
  return scoreAnswerCorrectness(question, {
    answer: body.answer,
    refused: body.refused,
    citedUrls: body.citations.map((c) => c.sourceUrl),
    retrievedUrls: body.retrievedChunks.map((c) => c.sourceUrl),
    latencyMs,
  });
}

function parseSelectedConfigs(argv: readonly string[]): readonly EvalConfigSpec[] {
  const flag = argv.find((a) => a.startsWith('--configs='));
  if (!flag) {
    return ALL_CONFIGS;
  }
  const wanted = new Set(
    flag
      .slice('--configs='.length)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const selected = ALL_CONFIGS.filter((c) => wanted.has(c.name));
  if (selected.length === 0) {
    throw new Error(`No matching evaluation configs for ${flag}`);
  }
  return selected;
}

async function loadHandChecks(
  path: string,
  results: readonly EvalQuestionResult[],
): Promise<ReturnType<typeof computeHumanAgreement> | null> {
  try {
    const raw = await readFile(path, 'utf8');
    const parsed = JSON.parse(raw) as HandCheckFile;
    const byId = new Map(results.map((r) => [r.id, r]));
    const verdicts: HumanCheckVerdict[] = [];

    for (const row of parsed.checks) {
      if (row.humanCorrect === null) {
        continue;
      }
      const auto = byId.get(row.questionId);
      if (auto) {
        verdicts.push({
          questionId: row.questionId,
          autoCorrect: auto.isCorrect,
          humanCorrect: row.humanCorrect,
        });
      }
    }

    return verdicts.length > 0 ? computeHumanAgreement(verdicts) : null;
  } catch {
    return null;
  }
}

async function fetchIndexStats(apiUrl: string, token: string): Promise<unknown> {
  const res = await fetch(`${apiUrl}/index/stats`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.ok ? res.json() : null;
}

async function main(): Promise<void> {
  const datasetPath = resolve(process.cwd(), 'eval/questions.json');
  const handChecksPath = resolve(process.cwd(), 'eval/hand-checks.json');
  const resultsJsonPath = resolve(process.cwd(), 'eval/results.json');
  const summaryMdPath = resolve(process.cwd(), 'eval/summary.md');

  const rawDataset = await readFile(datasetPath, 'utf8');
  const dataset = evalDatasetSchema.parse(JSON.parse(rawDataset));
  const configs = parseSelectedConfigs(process.argv.slice(2));

  const token = await login(API_URL);
  const runs: {
    readonly config: EvalConfigSpec;
    readonly summary: EvalRunSummary;
    readonly results: readonly EvalQuestionResult[];
  }[] = [];

  for (const cfg of configs) {
    console.log(`\nRunning 30-question evaluation for config "${cfg.name}"...`);
    const results: EvalQuestionResult[] = [];
    for (const q of dataset.questions) {
      const scored = await askOne(API_URL, token, q, cfg);
      results.push(scored);
      console.log(
        `  [${q.id}] recall@5=${scored.recallAt5.toFixed(2)} correct=${scored.isCorrect} refused=${scored.refused} (${scored.latencyMs}ms)`,
      );
    }
    const summary = aggregateEvalReport(cfg.name, results);
    runs.push({ config: cfg, summary, results });
  }

  const indexStats = await fetchIndexStats(API_URL, token);
  const primaryRun = runs[runs.length - 1];
  const humanAgreement = primaryRun
    ? await loadHandChecks(handChecksPath, primaryRun.results)
    : null;

  await mkdir(dirname(resultsJsonPath), { recursive: true });
  await writeFile(
    resultsJsonPath,
    JSON.stringify(
      {
        evaluatedAt: new Date().toISOString(),
        apiUrl: API_URL,
        runs,
        humanAgreement,
        indexStats,
      },
      null,
      2,
    ),
    'utf8',
  );

  const mdSections = [
    '# Phase 2 Part B Evaluation Summary',
    '',
    `Evaluated **${dataset.questions.length}** questions at ${new Date().toISOString()} against \`${API_URL}\`.`,
    '',
    ...runs.map((r) => formatEvalMarkdownTable(r.summary)),
  ];

  if (humanAgreement) {
    mdSections.push(
      '',
      '### Human-vs-Automated Agreement (Hand-Checked Sample)',
      '',
      `- **Checked:** ${humanAgreement.totalChecked}`,
      `- **Agreement Rate:** ${(humanAgreement.agreementRate * 100).toFixed(1)}% (${humanAgreement.agreements}/${humanAgreement.totalChecked})`,
      `- **Auto False Positives / False Negatives:** ${humanAgreement.autoFalsePositives} / ${humanAgreement.autoFalseNegatives}`,
    );
  }

  await writeFile(summaryMdPath, `${mdSections.join('\n')}\n`, 'utf8');
  console.log(`\nWrote ${resultsJsonPath} and ${summaryMdPath}`);
}

void main().catch((err: unknown) => {
  console.error('Phase 2 evaluation failed:', err);
  process.exit(1);
});
