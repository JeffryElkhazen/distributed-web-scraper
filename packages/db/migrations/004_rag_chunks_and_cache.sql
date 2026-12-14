-- ============================================================================
-- Distributed Web Scraper — Phase 2 RAG Chunks, pgvector, Cache & Usage Logs
-- Adds pgvector extension, hybrid-searchable document_chunks (HNSW + GIN),
-- content-hash model_cache, and token/cost telemetry in model_usage_logs.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Versioned, structure-aware document chunks for Hybrid Retrieval (FTS + Vector)
CREATE TABLE IF NOT EXISTS document_chunks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  document_version INTEGER NOT NULL CHECK (document_version >= 1),
  site TEXT NOT NULL,
  source_url TEXT NOT NULL,
  title TEXT NOT NULL,
  chunk_profile TEXT NOT NULL CHECK (chunk_profile IN ('compact', 'broad')),
  chunk_index INTEGER NOT NULL CHECK (chunk_index >= 0),
  heading_path TEXT[] NOT NULL DEFAULT '{}'::text[],
  block_types TEXT[] NOT NULL DEFAULT '{}'::text[],
  content_text TEXT NOT NULL,
  token_count INTEGER NOT NULL CHECK (token_count >= 0),
  content_hash CHAR(64) NOT NULL,
  embedding_model TEXT NOT NULL,
  embedding vector(768) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  search_vector tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(content_text, '')), 'B')
  ) STORED,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_document_chunks_doc_ver_profile_idx
    UNIQUE (document_id, document_version, chunk_profile, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_active_profile_site
  ON document_chunks (chunk_profile, site, is_active)
  WHERE is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_document_chunks_doc_profile
  ON document_chunks (document_id, chunk_profile, document_version);

CREATE INDEX IF NOT EXISTS idx_document_chunks_search_vector
  ON document_chunks USING GIN (search_vector);

CREATE INDEX IF NOT EXISTS idx_document_chunks_embedding_hnsw
  ON document_chunks USING hnsw (embedding vector_cosine_ops);

-- 2. Persistent content-hash cache so unchanged text is never embedded/extracted twice
CREATE TABLE IF NOT EXISTS model_cache (
  cache_key CHAR(64) PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('embed', 'chat_text', 'chat_json')),
  prompt_version TEXT NOT NULL,
  content_hash CHAR(64) NOT NULL,
  response_json JSONB,
  embedding vector(768),
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_hit_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  hit_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_model_cache_content_hash
  ON model_cache (content_hash, operation, model);

-- 3. Persistent token, latency, and cost telemetry across worker & API calls
CREATE TABLE IF NOT EXISTS model_usage_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('embed', 'chat_text', 'chat_json')),
  job_type TEXT NOT NULL DEFAULT 'general',
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(12, 8) NOT NULL DEFAULT 0,
  hosted_equivalent_cost_usd NUMERIC(12, 8) NOT NULL DEFAULT 0,
  cached BOOLEAN NOT NULL DEFAULT FALSE,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_model_usage_logs_op_model
  ON model_usage_logs (operation, model, created_at DESC);
