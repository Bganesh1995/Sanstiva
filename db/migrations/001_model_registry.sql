CREATE TABLE IF NOT EXISTS model_registry (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  file_path TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  file_size_bytes BIGINT,
  file_mtime_ms BIGINT,
  provenance TEXT NOT NULL DEFAULT 'unknown',
  license_ref TEXT NOT NULL DEFAULT 'unknown',
  architecture TEXT NOT NULL DEFAULT 'unknown',
  quantization TEXT NOT NULL DEFAULT 'unknown',
  tokenizer_info JSONB NOT NULL,
  training_context_length INTEGER,
  configured_context_limit INTEGER NOT NULL,
  is_default_configured BOOLEAN NOT NULL DEFAULT FALSE,
  is_downloaded BOOLEAN NOT NULL DEFAULT FALSE,
  is_validated BOOLEAN NOT NULL DEFAULT FALSE,
  validation_error TEXT,
  is_benchmarked BOOLEAN NOT NULL DEFAULT FALSE,
  capabilities JSONB NOT NULL,
  last_benchmark JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inference_runs (
  id BIGSERIAL PRIMARY KEY,
  model_id TEXT NOT NULL,
  request_type TEXT NOT NULL CHECK (request_type IN ('chat', 'benchmark')),
  status TEXT NOT NULL CHECK (status IN ('completed', 'cancelled', 'failed', 'overloaded', 'timed_out')),
  queue_time_ms INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  generation_duration_ms INTEGER,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  error_code TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_inference_runs_created_at
  ON inference_runs (created_at DESC);
