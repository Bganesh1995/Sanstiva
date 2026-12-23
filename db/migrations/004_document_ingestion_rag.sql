CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  filename TEXT NOT NULL,
  file_type TEXT NOT NULL CHECK (file_type IN ('pdf', 'docx', 'txt')),
  mime_type TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  sha256 TEXT NOT NULL,
  storage_rel_path TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'department', 'shared')) DEFAULT 'private',
  department TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'processing', 'indexed', 'failed')) DEFAULT 'pending',
  extraction_status TEXT NOT NULL CHECK (extraction_status IN ('pending', 'extracted', 'ocr_unavailable', 'failed')) DEFAULT 'pending',
  error_message TEXT,
  page_count INTEGER,
  section_count INTEGER,
  chunk_count INTEGER NOT NULL DEFAULT 0,
  embedding_model_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  indexed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_documents_owner
  ON documents (owner_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_documents_status
  ON documents (status, updated_at DESC);

CREATE TABLE IF NOT EXISTS document_chunks (
  id BIGSERIAL PRIMARY KEY,
  point_id TEXT NOT NULL UNIQUE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  chunk_index INTEGER NOT NULL,
  page_number INTEGER,
  section_title TEXT,
  content TEXT NOT NULL,
  char_count INTEGER NOT NULL,
  token_estimate INTEGER NOT NULL,
  embedding_model_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (document_id, version, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_doc_ver
  ON document_chunks (document_id, version, chunk_index ASC);

CREATE INDEX IF NOT EXISTS idx_document_chunks_point
  ON document_chunks (point_id);

CREATE TABLE IF NOT EXISTS document_ingestion_jobs (
  id BIGSERIAL PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('queued', 'processing', 'completed', 'failed')) DEFAULT 'queued',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_doc_jobs_queue
  ON document_ingestion_jobs (status, available_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS worker_heartbeats (
  worker_id TEXT PRIMARY KEY,
  worker_kind TEXT NOT NULL DEFAULT 'documents',
  status TEXT NOT NULL CHECK (status IN ('idle', 'processing', 'stopped')) DEFAULT 'idle',
  current_job_id BIGINT REFERENCES document_ingestion_jobs(id) ON DELETE SET NULL,
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS citations JSONB;

DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'resource_grants'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%resource_type%'
  LOOP
    EXECUTE format('ALTER TABLE resource_grants DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE resource_grants
  ADD CONSTRAINT resource_grants_resource_type_check
  CHECK (resource_type IN ('conversation', 'task', 'document'));
