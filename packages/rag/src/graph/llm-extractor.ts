import { z } from 'zod';
import {
  loadPromptTemplate,
  renderPrompt,
  type ModelProvider,
  type PromptTemplate,
} from '@scraper/llm';
import { validateKgExtractionPayload, type KgExtractionPayload } from './ontology.js';

export interface LlmChunkExtractionInput {
  readonly title: string;
  readonly site: string;
  readonly sourceUrl: string;
  readonly chunkText: string;
  readonly modelProvider: ModelProvider;
  readonly promptTemplate?: PromptTemplate | undefined;
  readonly log?: { warn(message: string): void } | undefined;
}

export type LlmChunkExtractionResult =
  | { readonly ok: true; readonly data: KgExtractionPayload; readonly cached: boolean }
  | { readonly ok: false; readonly reasons: readonly string[]; readonly cached: boolean };

const rawJsonRecordSchema = z.record(z.unknown());

/**
 * Extracts literary KG nodes & edges from a single narrative chunk via LLM JSON mode,
 * rejecting and logging any output that violates the fixed ontology.
 */
export async function extractKgFromChunk(
  input: LlmChunkExtractionInput,
): Promise<LlmChunkExtractionResult> {
  const template = input.promptTemplate ?? (await loadPromptTemplate('kg-extract'));
  const prompt = renderPrompt(template, {
    title: input.title,
    site: input.site,
    sourceUrl: input.sourceUrl,
    chunkText: input.chunkText,
  });

  const response = await input.modelProvider.chatJson({
    messages: [{ role: 'user', content: prompt }],
    schema: rawJsonRecordSchema,
    temperature: 0,
    promptVersion: template.version,
    jobType: 'kg-extract',
  });

  const validated = validateKgExtractionPayload(response.data);
  if (!validated.ok) {
    input.log?.warn(
      `[kg-extract] rejected invalid ontology JSON for ${input.sourceUrl}: ${validated.reasons.join('; ')}`,
    );
    return Object.freeze({
      ok: false,
      reasons: validated.reasons,
      cached: response.cached,
    });
  }

  return Object.freeze({
    ok: true,
    data: validated.data,
    cached: response.cached,
  });
}
