import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  aggregateEvalReport,
  computeHumanAgreement,
  computeMergePrecision,
  computeRecallAtK,
  formatEvalMarkdownTable,
  normalizeTextForFactMatch,
  normalizeUrlForEval,
  scoreAnswerCorrectness,
} from '../src/eval/metrics.js';
import {
  evalDatasetSchema,
  EXPECTED_CATEGORY_COUNTS,
  type EvalQuestion,
} from '../src/eval/types.js';

describe('evalDatasetSchema and eval/questions.json', () => {
  it('validates the checked-in 30-question eval/questions.json dataset', async () => {
    const raw = await readFile(resolve(process.cwd(), 'eval/questions.json'), 'utf8');
    const parsed = evalDatasetSchema.parse(JSON.parse(raw));

    expect(parsed.questions).toHaveLength(30);
    const counts = parsed.questions.reduce<Record<string, number>>((acc, q) => {
      acc[q.category] = (acc[q.category] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts).toEqual(EXPECTED_CATEGORY_COUNTS);

    const handCheckCount = parsed.questions.filter((q) => q.handCheckPriority).length;
    expect(handCheckCount).toBe(10);
  });

  it('rejects datasets with wrong category totals or answerable questions missing sources', () => {
    const bad = {
      version: '1.0.0',
      corpus: 'test',
      questions: Array.from({ length: 30 }, (_, i) => ({
        id: `q-${i}`,
        category: 'single_fact',
        question: `Question number ${i}?`,
        expectedAnswer: 'Answer',
        expectedFacts: [],
        expectedSourceUrls: [],
        expectedSites: ['librivox'],
        shouldRefuse: false,
      })),
    };

    const result = evalDatasetSchema.safeParse(bad);
    expect(result.success).toBe(false);
  });
});

describe('Part B evaluation metrics (Recall@5, correctness, refusals, agreement, merge precision)', () => {
  const sampleQuestion: EvalQuestion = {
    id: 'sf-08',
    category: 'single_fact',
    question: "What is the word count of Herman Melville's Moby Dick?",
    expectedAnswer: 'Moby Dick by Herman Melville has 211,202 words.',
    expectedFacts: ['211202', 'Herman Melville'],
    expectedSourceUrls: ['https://standardebooks.org/ebooks/herman-melville/moby-dick'],
    expectedSites: ['standardebooks'],
    shouldRefuse: false,
    handCheckPriority: true,
  };

  const unanswerableQuestion: EvalQuestion = {
    id: 'un-01',
    category: 'unanswerable',
    question: 'What is the ISBN of Martian Sourdough Baking?',
    expectedAnswer: 'Refusal expected.',
    expectedFacts: [],
    expectedSourceUrls: [],
    expectedSites: [],
    shouldRefuse: true,
    handCheckPriority: true,
  };

  it('normalizes URLs and numbers for deterministic fact matching', () => {
    expect(normalizeUrlForEval('HTTPS://StandardEbooks.org/ebooks/moby-dick/')).toBe(
      'https://standardebooks.org/ebooks/moby-dick',
    );
    expect(normalizeTextForFactMatch('Moby Dick has 211,202 words.')).toBe(
      'moby dick has 211202 words.',
    );
  });

  it('computes Recall@5 over top-5 unique retrieved URLs', () => {
    const expected = ['https://librivox.org/book-a', 'https://standardebooks.org/book-a/'];

    expect(
      computeRecallAtK(
        [
          'https://librivox.org/book-a',
          'https://librivox.org/book-a',
          'https://books.toscrape.com/other',
          'https://standardebooks.org/book-a',
        ],
        expected,
        5,
      ),
    ).toBe(1);

    expect(
      computeRecallAtK(
        [
          'https://books.toscrape.com/1',
          'https://books.toscrape.com/2',
          'https://books.toscrape.com/3',
          'https://books.toscrape.com/4',
          'https://librivox.org/book-a',
          'https://standardebooks.org/book-a',
        ],
        expected,
        5,
      ),
    ).toBe(0.5);

    expect(computeRecallAtK([], [], 5)).toBe(1);
  });

  it('scores answer correctness, false refusals, missing citations, and unanswerable refusals', () => {
    const correct = scoreAnswerCorrectness(sampleQuestion, {
      answer: 'Moby Dick by Herman Melville contains 211,202 words [1].',
      refused: false,
      citedUrls: ['https://standardebooks.org/ebooks/herman-melville/moby-dick'],
      retrievedUrls: ['https://standardebooks.org/ebooks/herman-melville/moby-dick'],
      latencyMs: 320,
    });
    expect(correct.isCorrect).toBe(true);
    expect(correct.factScore).toBe(1);
    expect(correct.recallAt5).toBe(1);
    expect(correct.falseRefusal).toBe(false);

    const falseRefusal = scoreAnswerCorrectness(sampleQuestion, {
      answer: 'I cannot answer this question.',
      refused: true,
      citedUrls: [],
      retrievedUrls: [],
      latencyMs: 200,
    });
    expect(falseRefusal.isCorrect).toBe(false);
    expect(falseRefusal.falseRefusal).toBe(true);

    const uncited = scoreAnswerCorrectness(sampleQuestion, {
      answer: 'Herman Melville wrote 211,202 words.',
      refused: false,
      citedUrls: [],
      retrievedUrls: ['https://standardebooks.org/ebooks/herman-melville/moby-dick'],
      latencyMs: 210,
    });
    expect(uncited.isCorrect).toBe(false);
    expect(uncited.hasValidCitation).toBe(false);

    const trueRefusal = scoreAnswerCorrectness(unanswerableQuestion, {
      answer: 'I cannot answer because the retrieved sources lack this information.',
      refused: true,
      citedUrls: [],
      retrievedUrls: [],
      latencyMs: 180,
    });
    expect(trueRefusal.isCorrect).toBe(true);
    expect(trueRefusal.trueRefusal).toBe(true);

    const hallucinated = scoreAnswerCorrectness(unanswerableQuestion, {
      answer: 'The ISBN is 999-000 and costs £12.00.',
      refused: false,
      citedUrls: ['https://books.toscrape.com/other'],
      retrievedUrls: [],
      latencyMs: 250,
    });
    expect(hallucinated.isCorrect).toBe(false);
    expect(hallucinated.hallucinatedOnUnanswerable).toBe(true);
  });

  it('aggregates per-category summary, markdown table, human agreement, and merge precision', () => {
    const r1 = scoreAnswerCorrectness(sampleQuestion, {
      answer: 'Herman Melville wrote 211202 words [1].',
      refused: false,
      citedUrls: ['https://standardebooks.org/ebooks/herman-melville/moby-dick'],
      retrievedUrls: ['https://standardebooks.org/ebooks/herman-melville/moby-dick'],
      latencyMs: 300,
    });
    const r2 = scoreAnswerCorrectness(unanswerableQuestion, {
      answer: 'Cannot answer.',
      refused: true,
      citedUrls: [],
      retrievedUrls: [],
      latencyMs: 100,
    });

    const summary = aggregateEvalReport('rag-compact', [r1, r2]);
    expect(summary.totalQuestions).toBe(2);
    expect(summary.overallRecallAt5).toBe(1);
    expect(summary.overallAnswerCorrectness).toBe(1);
    expect(summary.trueRefusalRate).toBe(1);
    expect(summary.falseRefusalRate).toBe(0);

    const md = formatEvalMarkdownTable(summary);
    expect(md).toContain('rag-compact');
    expect(md).toContain('single_fact');
    expect(md).toContain('unanswerable');

    const agreement = computeHumanAgreement([
      { questionId: 'sf-01', autoCorrect: true, humanCorrect: true },
      { questionId: 'sf-04', autoCorrect: true, humanCorrect: false },
      { questionId: 'un-01', autoCorrect: true, humanCorrect: true },
      { questionId: 'mh-01', autoCorrect: false, humanCorrect: true },
    ]);
    expect(agreement.totalChecked).toBe(4);
    expect(agreement.agreements).toBe(2);
    expect(agreement.agreementRate).toBe(0.5);
    expect(agreement.autoFalsePositives).toBe(1);
    expect(agreement.autoFalseNegatives).toBe(1);

    const mergePrecision = computeMergePrecision([
      { id: '1', ruleName: 'tier1_canonical', handChecked: true, isCorrect: true },
      { id: '2', ruleName: 'tier1_canonical', handChecked: true, isCorrect: true },
      { id: '3', ruleName: 'tier2_initial', handChecked: true, isCorrect: false },
      { id: '4', ruleName: 'tier2_initial', handChecked: false, isCorrect: null },
    ]);
    expect(mergePrecision.totalAudits).toBe(4);
    expect(mergePrecision.checkedCount).toBe(3);
    expect(mergePrecision.correctCount).toBe(2);
    expect(mergePrecision.precision).toBeCloseTo(2 / 3, 5);
    expect(mergePrecision.byRule).toHaveLength(2);
  });
});
