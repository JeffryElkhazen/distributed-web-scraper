import {
  EVAL_CATEGORIES,
  type EvalAnswerObservation,
  type EvalCategory,
  type EvalCategoryMetrics,
  type EvalQuestion,
  type EvalQuestionResult,
  type EvalRunSummary,
  type HumanAgreementSummary,
  type HumanCheckVerdict,
  type MergeAuditSample,
  type MergePrecisionByRule,
  type MergePrecisionSummary,
} from './types.js';

/**
 * Normalizes a URL for deterministic Recall@K comparison (lowercase origin/path, no trailing slash).
 */
export function normalizeUrlForEval(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    const pathname = parsed.pathname.replace(/\/+$/, '') || '';
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${pathname}${parsed.search}`;
  } catch {
    return trimmed.toLowerCase().replace(/\/+$/, '');
  }
}

/**
 * Normalizes answer text for fact matching: lowercases, removes thousand-separator commas inside
 * numbers (`211,202` -> `211202`), and collapses whitespace.
 */
export function normalizeTextForFactMatch(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/(?<=\d),(?=\d)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Computes Recall@K over the top-K unique normalized document URLs in `retrievedUrls`.
 */
export function computeRecallAtK(
  retrievedUrls: readonly string[],
  expectedUrls: readonly string[],
  k = 5,
): number {
  const normalizedExpected = Array.from(
    new Set(expectedUrls.map(normalizeUrlForEval).filter(Boolean)),
  );
  if (normalizedExpected.length === 0) {
    return 1;
  }

  const topKUnique: string[] = [];
  const seen = new Set<string>();
  for (const url of retrievedUrls) {
    const norm = normalizeUrlForEval(url);
    if (!norm || seen.has(norm)) {
      continue;
    }
    seen.add(norm);
    topKUnique.push(norm);
    if (topKUnique.length >= k) {
      break;
    }
  }

  const topKSet = new Set(topKUnique);
  let hits = 0;
  for (const exp of normalizedExpected) {
    if (topKSet.has(exp)) {
      hits += 1;
    }
  }

  return hits / normalizedExpected.length;
}

/**
 * Scores a single evaluation response for Recall@5, expected-fact coverage,
 * citation presence, and refusal behavior.
 */
export function scoreAnswerCorrectness(
  question: EvalQuestion,
  observation: EvalAnswerObservation,
): EvalQuestionResult {
  const recallAt5 = question.shouldRefuse
    ? 1
    : computeRecallAtK(observation.retrievedUrls, question.expectedSourceUrls, 5);

  if (question.shouldRefuse) {
    const trueRefusal = observation.refused;
    const hallucinatedOnUnanswerable = !observation.refused;
    return Object.freeze({
      id: question.id,
      category: question.category,
      shouldRefuse: true,
      recallAt5,
      factScore: trueRefusal ? 1 : 0,
      matchedFacts: Object.freeze([]),
      missedFacts: Object.freeze([]),
      hasValidCitation: false,
      isCorrect: trueRefusal,
      refused: observation.refused,
      trueRefusal,
      falseRefusal: false,
      hallucinatedOnUnanswerable,
      latencyMs: observation.latencyMs,
    });
  }

  const normAnswer = normalizeTextForFactMatch(observation.answer);
  const matchedFacts: string[] = [];
  const missedFacts: string[] = [];

  for (const fact of question.expectedFacts) {
    const normFact = normalizeTextForFactMatch(fact);
    if (normFact && normAnswer.includes(normFact)) {
      matchedFacts.push(fact);
    } else {
      missedFacts.push(fact);
    }
  }

  const factScore =
    question.expectedFacts.length === 0 ? 1 : matchedFacts.length / question.expectedFacts.length;
  const hasValidCitation = observation.citedUrls.length > 0;
  const falseRefusal = observation.refused;
  const isCorrect = !falseRefusal && hasValidCitation && factScore >= 0.75;

  return Object.freeze({
    id: question.id,
    category: question.category,
    shouldRefuse: false,
    recallAt5,
    factScore,
    matchedFacts: Object.freeze(matchedFacts),
    missedFacts: Object.freeze(missedFacts),
    hasValidCitation,
    isCorrect,
    refused: observation.refused,
    trueRefusal: false,
    falseRefusal,
    hallucinatedOnUnanswerable: false,
    latencyMs: observation.latencyMs,
  });
}

function mean(values: readonly number[]): number {
  if (values.length === 0) {
    return 0;
  }
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Aggregates per-category and overall Part B evaluation metrics.
 */
export function aggregateEvalReport(
  runName: string,
  results: readonly EvalQuestionResult[],
): EvalRunSummary {
  const answerable = results.filter((r) => !r.shouldRefuse);
  const unanswerable = results.filter((r) => r.shouldRefuse);

  const byCategory: EvalCategoryMetrics[] = EVAL_CATEGORIES.map((category: EvalCategory) => {
    const rows = results.filter((r) => r.category === category);
    const answerableRows = rows.filter((r) => !r.shouldRefuse);
    return Object.freeze({
      category,
      count: rows.length,
      avgRecallAt5: answerableRows.length > 0 ? mean(answerableRows.map((r) => r.recallAt5)) : null,
      answerCorrectnessRate:
        rows.length > 0 ? rows.filter((r) => r.isCorrect).length / rows.length : 0,
      refusalRate: rows.length > 0 ? rows.filter((r) => r.refused).length / rows.length : 0,
      avgLatencyMs: mean(rows.map((r) => r.latencyMs)),
    });
  });

  return Object.freeze({
    runName,
    totalQuestions: results.length,
    answerableCount: answerable.length,
    unanswerableCount: unanswerable.length,
    overallRecallAt5: mean(answerable.map((r) => r.recallAt5)),
    overallAnswerCorrectness:
      results.length > 0 ? results.filter((r) => r.isCorrect).length / results.length : 0,
    trueRefusalRate:
      unanswerable.length > 0
        ? unanswerable.filter((r) => r.trueRefusal).length / unanswerable.length
        : 0,
    falseRefusalRate:
      answerable.length > 0
        ? answerable.filter((r) => r.falseRefusal).length / answerable.length
        : 0,
    avgLatencyMs: mean(results.map((r) => r.latencyMs)),
    byCategory: Object.freeze(byCategory),
  });
}

function pct(value: number | null): string {
  if (value === null) {
    return '—';
  }
  return `${(value * 100).toFixed(1)}%`;
}

/**
 * Formats an `EvalRunSummary` into a Markdown per-category comparison table.
 */
export function formatEvalMarkdownTable(summary: EvalRunSummary): string {
  const lines = [
    `### ${summary.runName}`,
    '',
    '| Category | Questions | Recall@5 | Answer Correctness | Refusal Rate | Avg Latency |',
    '| :------- | :-------: | :------: | :----------------: | :----------: | :---------: |',
  ];

  for (const row of summary.byCategory) {
    if (row.count === 0) {
      continue;
    }
    lines.push(
      `| \`${row.category}\` | ${row.count} | ${pct(row.avgRecallAt5)} | ${pct(row.answerCorrectnessRate)} | ${pct(row.refusalRate)} | ${Math.round(row.avgLatencyMs)} ms |`,
    );
  }

  lines.push(
    `| **Overall** | **${summary.totalQuestions}** | **${pct(summary.overallRecallAt5)}** | **${pct(summary.overallAnswerCorrectness)}** | **True: ${pct(summary.trueRefusalRate)} / False: ${pct(summary.falseRefusalRate)}** | **${Math.round(summary.avgLatencyMs)} ms** |`,
  );

  return lines.join('\n');
}

/**
 * Computes human-vs-automated evaluator agreement across hand-checked questions.
 */
export function computeHumanAgreement(
  verdicts: readonly HumanCheckVerdict[],
): HumanAgreementSummary {
  const totalChecked = verdicts.length;
  let agreements = 0;
  let autoFalsePositives = 0;
  let autoFalseNegatives = 0;

  for (const v of verdicts) {
    if (v.autoCorrect === v.humanCorrect) {
      agreements += 1;
    } else if (v.autoCorrect && !v.humanCorrect) {
      autoFalsePositives += 1;
    } else {
      autoFalseNegatives += 1;
    }
  }

  return Object.freeze({
    totalChecked,
    agreements,
    agreementRate: totalChecked > 0 ? agreements / totalChecked : 0,
    autoFalsePositives,
    autoFalseNegatives,
  });
}

/**
 * Computes overall and per-rule entity-resolution merge precision from `kg_merge_audit` records.
 */
export function computeMergePrecision(audits: readonly MergeAuditSample[]): MergePrecisionSummary {
  const checked = audits.filter((a) => a.handChecked && a.isCorrect !== null);
  const byRuleMap = new Map<string, { checked: number; correct: number }>();

  let correctCount = 0;
  for (const item of checked) {
    const bucket = byRuleMap.get(item.ruleName) ?? { checked: 0, correct: 0 };
    const isRight = item.isCorrect === true;
    if (isRight) {
      correctCount += 1;
    }
    byRuleMap.set(item.ruleName, {
      checked: bucket.checked + 1,
      correct: bucket.correct + (isRight ? 1 : 0),
    });
  }

  const byRule: MergePrecisionByRule[] = Array.from(byRuleMap.entries()).map(([ruleName, counts]) =>
    Object.freeze({
      ruleName,
      checkedCount: counts.checked,
      correctCount: counts.correct,
      precision: counts.checked > 0 ? counts.correct / counts.checked : 0,
    }),
  );

  return Object.freeze({
    totalAudits: audits.length,
    checkedCount: checked.length,
    correctCount,
    precision: checked.length > 0 ? correctCount / checked.length : 0,
    byRule: Object.freeze(byRule),
  });
}
