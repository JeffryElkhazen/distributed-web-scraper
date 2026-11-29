-- ============================================================================
-- Distributed Web Scraper — Phase 1 Initial PostgreSQL Schema
-- Preserves page structure (JSONB content blocks, tables, links), full version
-- history, raw HTML snapshots, idempotent worker writes, DLQ, and real FTS.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Users (RBAC: admin | viewer)
CREATE TABLE IF NOT EXISTS users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin', 'viewer')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Crawl runs (full or incremental)
CREATE TABLE IF NOT EXISTS crawls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('full', 'incremental')),
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')) DEFAULT 'queued',
  seed_url TEXT NOT NULL,
  max_depth INTEGER NOT NULL DEFAULT 3 CHECK (max_depth >= 0),
  max_pages INTEGER NOT NULL DEFAULT 200 CHECK (max_pages > 0),
  pages_fetched INTEGER NOT NULL DEFAULT 0,
  pages_unchanged INTEGER NOT NULL DEFAULT 0,
  pages_updated INTEGER NOT NULL DEFAULT 0,
  pages_failed INTEGER NOT NULL DEFAULT 0,
  created_by UUID REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finished_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_crawls_site_started ON crawls (site, started_at DESC);

-- 3. Raw fetched pages (HTML, HTTP status, fetch time, caching headers)
CREATE TABLE IF NOT EXISTS raw_pages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  crawl_id UUID NOT NULL REFERENCES crawls(id) ON DELETE CASCADE,
  site TEXT NOT NULL,
  url TEXT NOT NULL,
  status_code INTEGER NOT NULL,
  raw_html TEXT NOT NULL,
  content_hash CHAR(64) NOT NULL,
  etag TEXT,
  last_modified TEXT,
  fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_raw_pages_crawl_url UNIQUE (crawl_id, url)
);

CREATE INDEX IF NOT EXISTS idx_raw_pages_url ON raw_pages (url);
CREATE INDEX IF NOT EXISTS idx_raw_pages_crawl_id ON raw_pages (crawl_id);

-- 4. Current logical documents (with Full-Text Search vector & soft-removal)
CREATE TABLE IF NOT EXISTS documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  site TEXT NOT NULL,
  url TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('active', 'removed')) DEFAULT 'active',
  current_version INTEGER NOT NULL DEFAULT 1 CHECK (current_version >= 1),
  title TEXT NOT NULL,
  content_blocks JSONB NOT NULL,
  site_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  content_hash CHAR(64) NOT NULL,
  etag TEXT,
  last_modified TEXT,
  searchable_text TEXT NOT NULL DEFAULT '',
  search_vector tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('english', coalesce(searchable_text, '')), 'B')
  ) STORED,
  latest_raw_page_id UUID REFERENCES raw_pages(id) ON DELETE SET NULL,
  last_seen_crawl_id UUID REFERENCES crawls(id) ON DELETE SET NULL,
  first_crawled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_crawled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_documents_site_status ON documents (site, status);
CREATE INDEX IF NOT EXISTS idx_documents_search_vector ON documents USING GIN (search_vector);

-- 5. Immutable append-only document version history
CREATE TABLE IF NOT EXISTS document_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_number INTEGER NOT NULL CHECK (version_number >= 1),
  crawl_id UUID REFERENCES crawls(id) ON DELETE SET NULL,
  raw_page_id UUID REFERENCES raw_pages(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  content_blocks JSONB NOT NULL,
  site_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
  content_hash CHAR(64) NOT NULL,
  crawled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_document_versions_doc_ver UNIQUE (document_id, version_number)
);

CREATE INDEX IF NOT EXISTS idx_document_versions_doc_id
  ON document_versions (document_id, version_number DESC);

-- 6. Extracted page links (source page -> target URL + anchor text)
CREATE TABLE IF NOT EXISTS page_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  source_document_id UUID NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  source_url TEXT NOT NULL,
  target_url TEXT NOT NULL,
  link_text TEXT NOT NULL DEFAULT '',
  crawl_id UUID REFERENCES crawls(id) ON DELETE SET NULL,
  discovered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_page_links_source_target UNIQUE (source_document_id, target_url)
);

CREATE INDEX IF NOT EXISTS idx_page_links_target_url ON page_links (target_url);

-- 7. Dead-Letter Queue (permanently failed URLs after N retries; retryable by admin)
CREATE TABLE IF NOT EXISTS dlq_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  crawl_id UUID REFERENCES crawls(id) ON DELETE SET NULL,
  site TEXT NOT NULL,
  url TEXT NOT NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  attempts INTEGER NOT NULL CHECK (attempts >= 1),
  last_error TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('failed', 'retried')) DEFAULT 'failed',
  failed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retried_at TIMESTAMPTZ,
  CONSTRAINT uq_dlq_jobs_crawl_url UNIQUE (crawl_id, url)
);

CREATE INDEX IF NOT EXISTS idx_dlq_jobs_status_failed ON dlq_jobs (status, failed_at DESC);
