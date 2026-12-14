import type { z } from 'zod';
import { ModelInvalidJsonError, type LlmProviderName } from './types.js';

/**
 * Strips optional markdown code fences or surrounding prose to isolate a JSON object or array.
 */
export function extractJsonPayload(rawText: string): string {
  const trimmed = rawText.trim();
  const fencedMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
  if (fencedMatch?.[1]) {
    return fencedMatch[1].trim();
  }

  const firstObj = trimmed.indexOf('{');
  const firstArr = trimmed.indexOf('[');
  const startCandidates = [firstObj, firstArr].filter((idx) => idx >= 0);
  if (startCandidates.length === 0) {
    return trimmed;
  }

  const start = Math.min(...startCandidates);
  const openChar = trimmed[start];
  const closeChar = openChar === '[' ? ']' : '}';
  const end = trimmed.lastIndexOf(closeChar);

  if (end > start) {
    return trimmed.slice(start, end + 1).trim();
  }

  return trimmed;
}

/**
 * Parses model text as JSON and validates it against the supplied Zod schema.
 */
export function parseAndValidateJson<T>(
  rawText: string,
  schema: z.ZodType<T>,
  provider: LlmProviderName = 'ollama',
): T {
  const payload = extractJsonPayload(rawText);

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(payload);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ModelInvalidJsonError(`Invalid JSON returned by ${provider}: ${reason}`, {
      provider,
      rawText,
    });
  }

  const validation = schema.safeParse(parsedJson);
  if (!validation.success) {
    const issues = validation.error.issues
      .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
      .join('; ');
    throw new ModelInvalidJsonError(`JSON schema validation failed for ${provider}: ${issues}`, {
      provider,
      rawText,
    });
  }

  return validation.data;
}
