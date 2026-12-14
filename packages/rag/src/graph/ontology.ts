import { z } from 'zod';

export const KG_NODE_TYPES = Object.freeze([
  'Book',
  'Author',
  'Narrator',
  'Genre',
  'Series',
  'Site',
] as const);

export const kgNodeTypeSchema = z.enum(KG_NODE_TYPES);
export type KgNodeType = z.infer<typeof kgNodeTypeSchema>;

export const KG_EDGE_TYPES = Object.freeze([
  'WROTE',
  'NARRATED',
  'IN_GENRE',
  'IN_SERIES',
  'FOLLOWS',
  'MENTIONS',
  'PUBLISHED_ON',
  'LINKS_TO',
] as const);

export const kgEdgeTypeSchema = z.enum(KG_EDGE_TYPES);
export type KgEdgeType = z.infer<typeof kgEdgeTypeSchema>;

export interface EdgeEndpointConstraint {
  readonly from: KgNodeType;
  readonly to: KgNodeType;
}

/**
 * Allowed `(srcType -> dstType)` pairs for every fixed edge type in `graph/ontology.md`.
 */
export const ALLOWED_EDGE_PAIRS: Readonly<Record<KgEdgeType, readonly EdgeEndpointConstraint[]>> =
  Object.freeze({
    WROTE: Object.freeze([Object.freeze({ from: 'Author', to: 'Book' })]),
    NARRATED: Object.freeze([Object.freeze({ from: 'Narrator', to: 'Book' })]),
    IN_GENRE: Object.freeze([Object.freeze({ from: 'Book', to: 'Genre' })]),
    IN_SERIES: Object.freeze([Object.freeze({ from: 'Book', to: 'Series' })]),
    FOLLOWS: Object.freeze([Object.freeze({ from: 'Book', to: 'Book' })]),
    MENTIONS: Object.freeze([
      Object.freeze({ from: 'Book', to: 'Book' }),
      Object.freeze({ from: 'Book', to: 'Author' }),
    ]),
    PUBLISHED_ON: Object.freeze([Object.freeze({ from: 'Book', to: 'Site' })]),
    LINKS_TO: Object.freeze([Object.freeze({ from: 'Book', to: 'Book' })]),
  });

export function isAllowedEdgePair(
  edgeType: KgEdgeType,
  srcType: KgNodeType,
  dstType: KgNodeType,
): boolean {
  const allowed = ALLOWED_EDGE_PAIRS[edgeType];
  return allowed.some((pair) => pair.from === srcType && pair.to === dstType);
}

export const kgEntityRefSchema = z.object({
  type: kgNodeTypeSchema,
  name: z.string().trim().min(1, 'entity name must not be empty').max(300),
});

export const kgExtractedNodeSchema = z.object({
  type: kgNodeTypeSchema,
  name: z.string().trim().min(1, 'node name must not be empty').max(300),
  props: z.record(z.unknown()).optional(),
  span: z.string().trim().min(1, 'supporting span must not be empty').max(1000),
});

export const kgExtractedEdgeSchema = z.object({
  type: kgEdgeTypeSchema,
  from: kgEntityRefSchema,
  to: kgEntityRefSchema,
  props: z.record(z.unknown()).optional(),
  span: z.string().trim().min(1, 'supporting span must not be empty').max(1000),
});

export const kgExtractionPayloadSchema = z.object({
  nodes: z.array(kgExtractedNodeSchema).optional(),
  edges: z.array(kgExtractedEdgeSchema).optional(),
});

export type KgExtractedNode = Readonly<{
  type: KgNodeType;
  name: string;
  props: Readonly<Record<string, unknown>>;
  span: string;
}>;

export type KgExtractedEdge = Readonly<{
  type: KgEdgeType;
  from: Readonly<z.infer<typeof kgEntityRefSchema>>;
  to: Readonly<z.infer<typeof kgEntityRefSchema>>;
  props: Readonly<Record<string, unknown>>;
  span: string;
}>;

export type KgExtractionPayload = Readonly<{
  nodes: readonly KgExtractedNode[];
  edges: readonly KgExtractedEdge[];
}>;

export type KgValidationResult =
  | { readonly ok: true; readonly data: KgExtractionPayload }
  | { readonly ok: false; readonly reasons: readonly string[] };

/**
 * Validates an extracted KG JSON payload strictly against the fixed ontology
 * and allowed `(edgeType, from.type, to.type)` rules.
 */
export function validateKgExtractionPayload(input: unknown): KgValidationResult {
  const parsed = kgExtractionPayloadSchema.safeParse(input);
  if (!parsed.success) {
    const reasons = parsed.error.issues.map(
      (issue) => `${issue.path.join('.') || 'payload'}: ${issue.message}`,
    );
    return Object.freeze({ ok: false, reasons: Object.freeze(reasons) });
  }

  const rawNodes = parsed.data.nodes ?? [];
  const rawEdges = parsed.data.edges ?? [];
  const reasons: string[] = [];

  rawEdges.forEach((edge, idx) => {
    if (!isAllowedEdgePair(edge.type, edge.from.type, edge.to.type)) {
      reasons.push(
        `edges.${idx}: edge type "${edge.type}" does not allow ${edge.from.type} -> ${edge.to.type}`,
      );
    }
  });

  if (reasons.length > 0) {
    return Object.freeze({ ok: false, reasons: Object.freeze(reasons) });
  }

  const frozenNodes = Object.freeze(
    rawNodes.map((n) =>
      Object.freeze({
        type: n.type,
        name: n.name,
        props: Object.freeze({ ...(n.props ?? {}) }),
        span: n.span,
      }),
    ),
  );

  const frozenEdges = Object.freeze(
    rawEdges.map((e) =>
      Object.freeze({
        type: e.type,
        from: Object.freeze({ ...e.from }),
        to: Object.freeze({ ...e.to }),
        props: Object.freeze({ ...(e.props ?? {}) }),
        span: e.span,
      }),
    ),
  );

  return Object.freeze({
    ok: true,
    data: Object.freeze({
      nodes: frozenNodes,
      edges: frozenEdges,
    }),
  });
}
