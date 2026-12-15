import { z } from 'zod';

export const evalCategorySchema = z.enum([
  'single_fact',
  'multi_source',
  'multi_hop',
  'listing',
  'unanswerable',
]);

export type EvalCategory = z.infer<typeof evalCategorySchema>;

export const EVAL_CATEGORIES: readonly EvalCategory[] = [
  'single_fact',
  'multi_source',
  'multi_hop',
  'listing',
  'unanswerable',
] as const;

export const EXPECTED_CATEGORY_COUNTS: Readonly<Record<EvalCategory, number>> = {
  single_fact: 10,
  multi_source: 6,
  multi_hop: 8,
  listing: 2,
  unanswerable: 4,
};

export const evalQuestionSchema = z.object({
  id: z.string().trim().min(1),
  category: evalCategorySchema,
  question: z.string().trim().min(5),
  expectedAnswer: z.string().trim().min(1),
  expectedFacts: z.array(z.string().trim().min(1)),
  expectedSourceUrls: z.array(z.string().url()),
  expectedSites: z.array(z.string().trim().min(1)),
  shouldRefuse: z.boolean(),
  handCheckPriority: z.boolean().default(false),
  notes: z.string().optional(),
});

export type EvalQuestion = z.infer<typeof evalQuestionSchema>;

export const evalDatasetSchema = z
  .object({
    version: z.string().trim().min(1),
    corpus: z.string().trim().min(1),
    questions: z.array(evalQuestionSchema).length(30),
  })
  .superRefine((dataset, ctx) => {
    const seenIds = new Set<string>();
    const counts: Record<EvalCategory, number> = {
      single_fact: 0,
      multi_source: 0,
      multi_hop: 0,
      listing: 0,
      unanswerable: 0,
    };

    dataset.questions.forEach((q, idx) => {
      if (seenIds.has(q.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['questions', idx, 'id'],
          message: `Duplicate question id "${q.id}"`,
        });
      }
      seenIds.add(q.id);
      counts[q.category] += 1;

      if (q.category === 'unanswerable' && !q.shouldRefuse) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['questions', idx, 'shouldRefuse'],
          message: `Unanswerable question "${q.id}" must have shouldRefuse=true`,
        });
      }

      if (q.category !== 'unanswerable') {
        if (q.shouldRefuse) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['questions', idx, 'shouldRefuse'],
            message: `Answerable question "${q.id}" must have shouldRefuse=false`,
          });
        }
        if (q.expectedFacts.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['questions', idx, 'expectedFacts'],
            message: `Answerable question "${q.id}" must define at least 1 expectedFact`,
          });
        }
        if (q.expectedSourceUrls.length === 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['questions', idx, 'expectedSourceUrls'],
            message: `Answerable question "${q.id}" must define at least 1 expectedSourceUrl`,
          });
        }
      }

      if (q.category === 'multi_source' && q.expectedSites.length < 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['questions', idx, 'expectedSites'],
          message: `Multi-source question "${q.id}" must span at least 2 expectedSites`,
        });
      }
    });

    for (const cat of EVAL_CATEGORIES) {
      if (counts[cat] !== EXPECTED_CATEGORY_COUNTS[cat]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['questions'],
          message: `Category "${cat}" expected ${EXPECTED_CATEGORY_COUNTS[cat]} questions, got ${counts[cat]}`,
        });
      }
    }
  });

export type EvalDataset = z.infer<typeof evalDatasetSchema>;

export interface EvalAnswerObservation {
  readonly answer: string;
  readonly refused: boolean;
  readonly citedUrls: readonly string[];
  readonly retrievedUrls: readonly string[];
  readonly latencyMs: number;
}

export interface EvalQuestionResult {
  readonly id: string;
  readonly category: EvalCategory;
  readonly shouldRefuse: boolean;
  readonly recallAt5: number;
  readonly factScore: number;
  readonly matchedFacts: readonly string[];
  readonly missedFacts: readonly string[];
  readonly hasValidCitation: boolean;
  readonly isCorrect: boolean;
  readonly refused: boolean;
  readonly trueRefusal: boolean;
  readonly falseRefusal: boolean;
  readonly hallucinatedOnUnanswerable: boolean;
  readonly latencyMs: number;
}

export interface EvalCategoryMetrics {
  readonly category: EvalCategory;
  readonly count: number;
  readonly avgRecallAt5: number | null;
  readonly answerCorrectnessRate: number;
  readonly refusalRate: number;
  readonly avgLatencyMs: number;
}

export interface EvalRunSummary {
  readonly runName: string;
  readonly totalQuestions: number;
  readonly answerableCount: number;
  readonly unanswerableCount: number;
  readonly overallRecallAt5: number;
  readonly overallAnswerCorrectness: number;
  readonly trueRefusalRate: number;
  readonly falseRefusalRate: number;
  readonly avgLatencyMs: number;
  readonly byCategory: readonly EvalCategoryMetrics[];
}

export interface HumanCheckVerdict {
  readonly questionId: string;
  readonly autoCorrect: boolean;
  readonly humanCorrect: boolean;
}

export interface HumanAgreementSummary {
  readonly totalChecked: number;
  readonly agreements: number;
  readonly agreementRate: number;
  readonly autoFalsePositives: number;
  readonly autoFalseNegatives: number;
}

export interface MergeAuditSample {
  readonly id: string;
  readonly ruleName: string;
  readonly handChecked: boolean;
  readonly isCorrect: boolean | null;
}

export interface MergePrecisionByRule {
  readonly ruleName: string;
  readonly checkedCount: number;
  readonly correctCount: number;
  readonly precision: number;
}

export interface MergePrecisionSummary {
  readonly totalAudits: number;
  readonly checkedCount: number;
  readonly correctCount: number;
  readonly precision: number;
  readonly byRule: readonly MergePrecisionByRule[];
}
