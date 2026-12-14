-- ============================================================================
-- Distributed Web Scraper — Phase 2 Knowledge Graph Schema (Track 1)
-- Plain PostgreSQL relational graph tables (kg_node, kg_alias, kg_edge,
-- kg_evidence, kg_merge_audit) with strict fixed-ontology CHECK constraints
-- and pgvector optional embeddings for question-to-entity matching.
-- ============================================================================

-- 1. Knowledge Graph Nodes (6 fixed entity types)
CREATE TABLE IF NOT EXISTS kg_node (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('Book', 'Author', 'Narrator', 'Genre', 'Series', 'Site')),
  key TEXT NOT NULL,
  name TEXT NOT NULL,
  props JSONB NOT NULL DEFAULT '{}'::jsonb,
  embedding vector(768),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_kg_node_type_key UNIQUE (type, key)
);

CREATE INDEX IF NOT EXISTS idx_kg_node_type_name
  ON kg_node (type, name);

CREATE INDEX IF NOT EXISTS idx_kg_node_embedding_hnsw
  ON kg_node USING hnsw (embedding vector_cosine_ops)
  WHERE embedding IS NOT NULL;

-- 2. Entity Aliases (surface forms merged into canonical kg_node rows)
CREATE TABLE IF NOT EXISTS kg_alias (
  node_id BIGINT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  alias TEXT NOT NULL,
  normalized_alias TEXT NOT NULL,
  PRIMARY KEY (node_id, alias)
);

CREATE INDEX IF NOT EXISTS idx_kg_alias_normalized
  ON kg_alias (normalized_alias);

-- 3. Knowledge Graph Edges (8 fixed relation types; free-form names forbidden)
CREATE TABLE IF NOT EXISTS kg_edge (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL CHECK (
    type IN (
      'WROTE',
      'NARRATED',
      'IN_GENRE',
      'IN_SERIES',
      'FOLLOWS',
      'MENTIONS',
      'PUBLISHED_ON',
      'LINKS_TO'
    )
  ),
  src_id BIGINT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  dst_id BIGINT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  props JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_kg_edge_type_src_dst_props UNIQUE (type, src_id, dst_id, props)
);

CREATE INDEX IF NOT EXISTS idx_kg_edge_src_type
  ON kg_edge (src_id, type);

CREATE INDEX IF NOT EXISTS idx_kg_edge_dst_type
  ON kg_edge (dst_id, type);

-- 4. Provenance Evidence (links every node or edge back to exact chunk, version & span)
CREATE TABLE IF NOT EXISTS kg_evidence (
  id BIGSERIAL PRIMARY KEY,
  node_id BIGINT REFERENCES kg_node(id) ON DELETE CASCADE,
  edge_id BIGINT REFERENCES kg_edge(id) ON DELETE CASCADE,
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version INTEGER NOT NULL CHECK (document_version >= 1),
  chunk_id UUID REFERENCES document_chunks(id) ON DELETE SET NULL,
  source_url TEXT NOT NULL,
  span TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_kg_evidence_target CHECK ((node_id IS NULL) <> (edge_id IS NULL))
);

CREATE INDEX IF NOT EXISTS idx_kg_evidence_doc_ver
  ON kg_evidence (document_id, document_version);

CREATE INDEX IF NOT EXISTS idx_kg_evidence_node_id
  ON kg_evidence (node_id)
  WHERE node_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_kg_evidence_edge_id
  ON kg_evidence (edge_id)
  WHERE edge_id IS NOT NULL;

-- 5. Entity Resolution Merge Audit (supports hand-checking 20+ merges)
CREATE TABLE IF NOT EXISTS kg_merge_audit (
  id BIGSERIAL PRIMARY KEY,
  node_id BIGINT NOT NULL REFERENCES kg_node(id) ON DELETE CASCADE,
  entity_type TEXT NOT NULL,
  canonical_name TEXT NOT NULL,
  merged_alias TEXT NOT NULL,
  rule_name TEXT NOT NULL,
  source_url TEXT NOT NULL,
  confidence NUMERIC(4, 3) NOT NULL DEFAULT 1.0,
  hand_checked BOOLEAN NOT NULL DEFAULT FALSE,
  is_correct BOOLEAN,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_kg_merge_audit_node_alias_rule UNIQUE (node_id, merged_alias, rule_name)
);
