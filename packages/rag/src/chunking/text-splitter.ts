import { estimateTokens } from '@scraper/llm';

const ABBREVIATIONS = new Set([
  'mr',
  'mrs',
  'ms',
  'dr',
  'prof',
  'st',
  'sr',
  'jr',
  'vol',
  'no',
  'vs',
  'etc',
  'fig',
  'ch',
  'ed',
  'rev',
  'e.g',
  'i.e',
]);

function endsWithAbbreviation(fragment: string): boolean {
  const trimmed = fragment.trimEnd();
  if (!trimmed.endsWith('.')) {
    return false;
  }

  // Strip trailing punctuation except internal dots to inspect the last token
  const withoutTrailingDot = trimmed.slice(0, -1);
  const lastWordMatch = /([A-Za-z.]+)$/.exec(withoutTrailingDot);
  const token = lastWordMatch?.[1]?.toLowerCase();
  if (!token) {
    return false;
  }

  if (ABBREVIATIONS.has(token)) {
    return true;
  }

  // Single-letter initial like "J." in "Dr. J. Okafor"
  if (token.length === 1 && /^[a-z]$/.test(token)) {
    return true;
  }

  return false;
}

/**
 * Splits prose into complete sentences while avoiding false breaks on titles/abbreviations.
 */
export function splitIntoSentences(text: string): readonly string[] {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return Object.freeze([]);
  }

  const sentences: string[] = [];
  let start = 0;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch !== '.' && ch !== '!' && ch !== '?') {
      continue;
    }

    // Consume closing quotes/parens right after terminal punctuation
    let end = i + 1;
    while (
      end < normalized.length &&
      (normalized[end] === '"' || normalized[end] === ')' || normalized[end] === "'")
    ) {
      end += 1;
    }

    const nextChar = normalized[end];
    const atEnd = end >= normalized.length;
    const followedBySpaceAndStart =
      nextChar === ' ' &&
      end + 1 < normalized.length &&
      /[A-Z0-9"'(]/.test(normalized[end + 1] ?? '');

    if (!atEnd && !followedBySpaceAndStart) {
      continue;
    }

    const candidate = normalized.slice(start, end).trim();
    if (ch === '.' && endsWithAbbreviation(candidate)) {
      continue;
    }

    if (candidate) {
      sentences.push(candidate);
    }
    start = end + 1;
    i = end;
  }

  const trailing = normalized.slice(start).trim();
  if (trailing) {
    sentences.push(trailing);
  }

  return Object.freeze(sentences);
}

function splitLongSingleSentence(sentence: string, maxTokens: number): readonly string[] {
  const words = sentence.split(/\s+/).filter(Boolean);
  const parts: string[] = [];
  let current: string[] = [];

  for (const word of words) {
    const next = [...current, word].join(' ');
    if (current.length > 0 && estimateTokens(next) > maxTokens) {
      parts.push(current.join(' '));
      current = [word];
    } else {
      current.push(word);
    }
  }

  if (current.length > 0) {
    parts.push(current.join(' '));
  }
  return Object.freeze(parts);
}

/**
 * Groups sentences into chunks <= maxTokens with sentence-level overlap between adjacent chunks.
 */
export function splitTextBySentences(
  text: string,
  maxTokens: number,
  overlapSentences: number,
): readonly string[] {
  const sentences = splitIntoSentences(text);
  if (sentences.length === 0) {
    return Object.freeze([]);
  }

  const chunks: string[] = [];
  let index = 0;

  while (index < sentences.length) {
    const bucket: string[] = [];
    const startIdx = index;

    while (index < sentences.length) {
      const candidateSentence = sentences[index];
      if (!candidateSentence) {
        break;
      }
      const candidateText = [...bucket, candidateSentence].join(' ');
      if (bucket.length > 0 && estimateTokens(candidateText) > maxTokens) {
        break;
      }
      bucket.push(candidateSentence);
      index += 1;

      // Single sentence exceeds maxTokens on its own: split on word boundaries
      if (bucket.length === 1 && estimateTokens(candidateSentence) > maxTokens) {
        break;
      }
    }

    const firstBucketSentence = bucket[0];
    if (
      bucket.length === 1 &&
      firstBucketSentence &&
      estimateTokens(firstBucketSentence) > maxTokens
    ) {
      const subParts = splitLongSingleSentence(firstBucketSentence, maxTokens);
      chunks.push(...subParts);
    } else {
      chunks.push(bucket.join(' '));
    }

    if (index >= sentences.length) {
      break;
    }

    // Rewind by overlapSentences while guaranteeing forward progress by at least 1 sentence
    const rewind = Math.min(overlapSentences, Math.max(0, bucket.length - 1));
    const nextStart = index - rewind;
    index = nextStart > startIdx ? nextStart : startIdx + 1;
  }

  return Object.freeze(chunks);
}

/**
 * Deterministically formats Phase 1 `siteFields` into a concise, searchable key-value summary.
 */
export function formatSiteFieldsSummary(
  siteFields: Readonly<Record<string, unknown>>,
): string | null {
  const entries = Object.entries(siteFields)
    .filter(([, value]) => {
      if (value === null || value === undefined) {
        return false;
      }
      if (Array.isArray(value)) {
        return value.length > 0;
      }
      return String(value).trim().length > 0;
    })
    .sort(([a], [b]) => a.localeCompare(b));

  if (entries.length === 0) {
    return null;
  }

  const lines = entries.map(([key, value]) => {
    const formattedValue = Array.isArray(value)
      ? value
          .map((item) => String(item).trim())
          .filter(Boolean)
          .join(', ')
      : String(value).trim();
    return `${key}: ${formattedValue}`;
  });

  return lines.join('\n');
}
