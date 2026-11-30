-- Allow tracking when a retried Dead-Letter Queue job later succeeds.

ALTER TABLE dlq_jobs
  DROP CONSTRAINT IF EXISTS dlq_jobs_status_check;

ALTER TABLE dlq_jobs
  ADD CONSTRAINT dlq_jobs_status_check
  CHECK (status IN ('failed', 'retried', 'resolved'));

ALTER TABLE dlq_jobs
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ;

-- Backfill already-retried DLQ rows whose URL has since been crawled into documents.
UPDATE dlq_jobs d
SET status = 'resolved',
    resolved_at = COALESCE(d.resolved_at, NOW())
WHERE d.status = 'retried'
  AND EXISTS (
    SELECT 1
    FROM documents doc
    WHERE doc.url = d.url
  );
