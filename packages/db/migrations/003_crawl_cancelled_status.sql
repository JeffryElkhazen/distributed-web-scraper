-- Allow admins to cancel running or queued crawls cleanly.
ALTER TABLE crawls
  DROP CONSTRAINT IF EXISTS crawls_status_check;

ALTER TABLE crawls
  ADD CONSTRAINT crawls_status_check
  CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled'));
