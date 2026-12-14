import type { KgNodeType } from './ontology.js';

export interface CanonicalEntity {
  readonly type: KgNodeType;
  readonly key: string;
  readonly canonicalName: string;
  readonly normalizedAlias: string;
  readonly surname: string | null;
  readonly firstInitial: string | null;
  readonly isAbbreviatedFirstName: boolean;
  readonly mergeRule: string | null;
}

export interface PersonCandidateNode {
  readonly id: string;
  readonly type: KgNodeType;
  readonly key: string;
  readonly name: string;
}

export interface Tier2MergeMatch {
  readonly targetNode: PersonCandidateNode;
  readonly ruleName: 'compatible_initial_surname';
  readonly confidence: number;
}

const HONORIFIC_RE = /^(?:prof\.?|professor|dr\.?|mr\.?|mrs\.?|ms\.?|sir|rev\.?|reverend)\s+/i;
const LIFE_DATES_RE = /\s*\(\s*\d{4}\s*[-–—]\s*(?:\d{4})?\s*\)\s*/g;
const RECORDING_TAG_RE =
  /\s*\((?:version\s*\d+[^)]*|dramatic\s+reading[^)]*|solo|unabridged|abridged)\)\s*/gi;
const STANDARD_EBOOKS_SUFFIX_RE =
  /\s*[-–—]\s*free ebook download(?:\s*[-–—]\s*standard ebooks.*)?$/i;
const BOOK_BY_AUTHOR_RE = /,\s+by\s+[A-Z][^,–—-]+$/i;

const GENRE_SYNONYMS: Readonly<Record<string, string>> = Object.freeze({
  'sci-fi': 'Science Fiction',
  scifi: 'Science Fiction',
  'science-fiction': 'Science Fiction',
  'dramatic readings': 'Drama',
  'dramatic reading': 'Drama',
});

function toSlug(text: string): string {
  const normalized = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'unknown';
}

function toNormalizedAlias(text: string): string {
  return (
    text
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9\s]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'unknown'
  );
}

function splitPersonTokens(name: string): {
  readonly firstToken: string | null;
  readonly surname: string | null;
  readonly firstInitial: string | null;
  readonly isAbbreviated: boolean;
} {
  const clean = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = clean.split(' ').filter(Boolean);
  if (parts.length < 2) {
    return {
      firstToken: parts[0]?.toLowerCase() ?? null,
      surname: null,
      firstInitial: parts[0]?.[0]?.toLowerCase() ?? null,
      isAbbreviated: false,
    };
  }
  const firstToken = parts[0] ?? '';
  const surname = parts[parts.length - 1] ?? '';
  return {
    firstToken: firstToken.toLowerCase(),
    surname: surname,
    firstInitial: firstToken[0]?.toLowerCase() ?? null,
    isAbbreviated: firstToken.length === 1,
  };
}

function normalizePerson(type: 'Author' | 'Narrator', rawName: string): CanonicalEntity {
  const original = rawName.replace(/\s+/g, ' ').trim();
  let working = original;
  let mergeRule: string | null = null;

  const withoutDates = working.replace(LIFE_DATES_RE, ' ').replace(/\s+/g, ' ').trim();
  if (withoutDates !== working) {
    working = withoutDates;
    mergeRule = 'strip_life_dates';
  }

  let withoutHonorific = working.replace(HONORIFIC_RE, '').trim();
  // Strip repeated honorifics like "Prof. Dr."
  while (HONORIFIC_RE.test(withoutHonorific)) {
    withoutHonorific = withoutHonorific.replace(HONORIFIC_RE, '').trim();
  }
  if (withoutHonorific !== working && withoutHonorific.length > 0) {
    working = withoutHonorific;
    mergeRule = mergeRule ?? 'strip_honorific';
  }

  // Convert "Dumas, Alexandre" -> "Alexandre Dumas"
  const commaParts = working.split(',').map((p) => p.trim());
  if (commaParts.length === 2 && commaParts[0] && commaParts[1]) {
    working = `${commaParts[1]} ${commaParts[0]}`.replace(/\s+/g, ' ').trim();
    mergeRule = mergeRule ?? 'flip_last_first';
  }

  const tokens = splitPersonTokens(working);
  const slug = toSlug(working);
  const normalizedAlias = toNormalizedAlias(working);

  return Object.freeze({
    type,
    key: `${type.toLowerCase()}:${slug}`,
    canonicalName: working || original,
    normalizedAlias,
    surname: tokens.surname,
    firstInitial: tokens.firstInitial,
    isAbbreviatedFirstName: tokens.isAbbreviated,
    mergeRule,
  });
}

function normalizeBookTitle(rawTitle: string): CanonicalEntity {
  const original = rawTitle.replace(/\s+/g, ' ').trim();
  let working = original;
  let mergeRule: string | null = null;

  const withoutSuffix = working.replace(STANDARD_EBOOKS_SUFFIX_RE, '').trim();
  if (withoutSuffix !== working && withoutSuffix.length > 0) {
    working = withoutSuffix;
    mergeRule = 'strip_catalog_suffix';
  }

  const withoutByAuthor = working.replace(BOOK_BY_AUTHOR_RE, '').trim();
  if (withoutByAuthor !== working && withoutByAuthor.length > 0) {
    working = withoutByAuthor;
    mergeRule = mergeRule ?? 'strip_title_author';
  }

  const withoutRecording = working.replace(RECORDING_TAG_RE, ' ').replace(/\s+/g, ' ').trim();
  if (withoutRecording !== working && withoutRecording.length > 0) {
    working = withoutRecording;
    mergeRule = mergeRule ?? 'strip_recording_tag';
  }

  return Object.freeze({
    type: 'Book',
    key: `book:${toSlug(working)}`,
    canonicalName: working || original,
    normalizedAlias: toNormalizedAlias(working),
    surname: null,
    firstInitial: null,
    isAbbreviatedFirstName: false,
    mergeRule,
  });
}

/**
 * Tier 1 deterministic entity canonicalization across all 6 ontology node types.
 */
export function canonicalizeEntity(type: KgNodeType, rawName: string): CanonicalEntity {
  const trimmed = rawName.replace(/\s+/g, ' ').trim();

  if (type === 'Author' || type === 'Narrator') {
    return normalizePerson(type, trimmed);
  }

  if (type === 'Book') {
    return normalizeBookTitle(trimmed);
  }

  if (type === 'Genre') {
    const lower = trimmed.toLowerCase();
    const mapped = GENRE_SYNONYMS[lower] ?? trimmed;
    const mergeRule = mapped !== trimmed ? 'genre_synonym' : null;
    return Object.freeze({
      type: 'Genre',
      key: `genre:${toSlug(mapped)}`,
      canonicalName: mapped,
      normalizedAlias: toNormalizedAlias(mapped),
      surname: null,
      firstInitial: null,
      isAbbreviatedFirstName: false,
      mergeRule,
    });
  }

  if (type === 'Series') {
    const stripped = trimmed.replace(/\s+(?:series|trilogy|collection)$/i, '').trim() || trimmed;
    return Object.freeze({
      type: 'Series',
      key: `series:${toSlug(stripped)}`,
      canonicalName: stripped,
      normalizedAlias: toNormalizedAlias(stripped),
      surname: null,
      firstInitial: null,
      isAbbreviatedFirstName: false,
      mergeRule: stripped !== trimmed ? 'strip_series_suffix' : null,
    });
  }

  return Object.freeze({
    type: 'Site',
    key: `site:${trimmed.toLowerCase()}`,
    canonicalName: trimmed.toLowerCase(),
    normalizedAlias: trimmed.toLowerCase(),
    surname: null,
    firstInitial: null,
    isAbbreviatedFirstName: false,
    mergeRule: null,
  });
}

/**
 * Tier 2 compatible-initial person resolution (e.g. "Dr. J. Austen" <-> "Jane Austen").
 * Refuses mismatched full first names ("John Austen" != "Jane Austen") and ambiguous
 * surname+initial collisions ("J. Smith" when both "Jane Smith" and "John Smith" exist).
 */
export function findCompatiblePersonMatch(
  candidate: CanonicalEntity,
  existingNodes: readonly PersonCandidateNode[],
): Tier2MergeMatch | null {
  if (
    (candidate.type !== 'Author' && candidate.type !== 'Narrator') ||
    !candidate.surname ||
    !candidate.firstInitial
  ) {
    return null;
  }

  const candTokens = splitPersonTokens(candidate.canonicalName);
  const candSurnameLower = candidate.surname.toLowerCase();

  const compatible: PersonCandidateNode[] = [];
  for (const node of existingNodes) {
    if (node.type !== candidate.type) {
      continue;
    }
    const existingTokens = splitPersonTokens(node.name);
    if (!existingTokens.surname || existingTokens.surname.toLowerCase() !== candSurnameLower) {
      continue;
    }
    if (existingTokens.firstInitial !== candidate.firstInitial) {
      continue;
    }
    // At least one side must be an abbreviated initial; if both have full names, require exact match
    if (!candTokens.isAbbreviated && !existingTokens.isAbbreviated) {
      if (candTokens.firstToken !== existingTokens.firstToken) {
        continue;
      }
    }
    compatible.push(node);
  }

  if (compatible.length !== 1 || !compatible[0]) {
    return null;
  }

  return Object.freeze({
    targetNode: Object.freeze({ ...compatible[0] }),
    ruleName: 'compatible_initial_surname',
    confidence: 0.85,
  });
}
