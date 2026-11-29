import { z } from 'zod';

export const httpUrlSchema = z
  .string()
  .trim()
  .url('must be a valid URL')
  .refine((value) => {
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'must use http:// or https:// protocol');

export const headingBlockSchema = z.object({
  type: z.literal('heading'),
  level: z.number().int().min(1).max(6),
  text: z.string().trim().min(1),
});

export const paragraphBlockSchema = z.object({
  type: z.literal('paragraph'),
  text: z.string().trim().min(1),
});

export const listBlockSchema = z.object({
  type: z.literal('list'),
  ordered: z.boolean(),
  items: z.array(z.string().trim().min(1)).min(1),
});

export const tableBlockSchema = z.object({
  type: z.literal('table'),
  headers: z.array(z.string().trim()),
  rows: z.array(z.array(z.string().trim())).min(1),
});

export const contentBlockSchema = z.discriminatedUnion('type', [
  headingBlockSchema,
  paragraphBlockSchema,
  listBlockSchema,
  tableBlockSchema,
]);

export const extractedLinkSchema = z.object({
  targetUrl: httpUrlSchema,
  linkText: z.string().trim().max(500),
});

export const sha256HexSchema = z
  .string()
  .regex(/^[a-f0-9]{64}$/i, 'contentHash must be a 64-character SHA-256 hex digest');

export const cleanedDocumentInputSchema = z.object({
  url: httpUrlSchema,
  site: z.string().trim().min(1).max(100),
  title: z.string().trim().min(1, 'title must not be empty').max(500),
  blocks: z.array(contentBlockSchema).min(1, 'blocks must contain at least one content block'),
  siteFields: z.record(z.unknown()).default({}),
  contentHash: sha256HexSchema,
  crawledAt: z.string().datetime({ offset: true }),
  etag: z.string().trim().min(1).optional(),
  lastModified: z.string().trim().min(1).optional(),
  links: z.array(extractedLinkSchema).default([]),
});

export type ContentBlock = z.infer<typeof contentBlockSchema>;
export type ExtractedLink = z.infer<typeof extractedLinkSchema>;
export type CleanedDocumentInput = z.infer<typeof cleanedDocumentInputSchema>;

export type DocumentValidationResult =
  | { readonly ok: true; readonly data: Readonly<CleanedDocumentInput> }
  | { readonly ok: false; readonly reasons: readonly string[] };

export function validateCleanedDocument(input: unknown): DocumentValidationResult {
  const parsed = cleanedDocumentInputSchema.safeParse(input);
  if (!parsed.success) {
    const reasons = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'document'}: ${issue.message}`,
    );
    return Object.freeze({ ok: false, reasons: Object.freeze(reasons) });
  }

  return Object.freeze({
    ok: true,
    data: Object.freeze({ ...parsed.data }),
  });
}

export function buildSearchableText(blocks: readonly ContentBlock[]): string {
  const parts: string[] = [];

  for (const block of blocks) {
    switch (block.type) {
      case 'heading':
      case 'paragraph':
        parts.push(block.text);
        break;
      case 'list':
        parts.push(block.items.join(' '));
        break;
      case 'table':
        if (block.headers.length > 0) {
          parts.push(block.headers.join(' '));
        }
        for (const row of block.rows) {
          parts.push(row.join(' '));
        }
        break;
    }
  }

  return parts.join('\n').trim();
}
