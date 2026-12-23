-- Phase 9: Model Benchmarking, Capability Profiles, Controlled Activation & Automatic Routing

-- 1. Extend inference_runs and token_reservations call_kind checks safely
DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'inference_runs'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%call_kind%'
  LOOP
    EXECUTE format('ALTER TABLE inference_runs DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE inference_runs
  ADD CONSTRAINT inference_runs_call_kind_check
  CHECK (call_kind IN (
    'chat',
    'routing',
    'routing_fallback',
    'summary',
    'retry',
    'final_answer',
    'benchmark',
    'eval_benchmark',
    'agent_step',
    'capability_check',
    'coordination_plan',
    'coordination_verify',
    'coordination_synthesis'
  ));

DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'token_reservations'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%call_kind%'
  LOOP
    EXECUTE format('ALTER TABLE token_reservations DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

ALTER TABLE token_reservations
  ADD CONSTRAINT token_reservations_call_kind_check
  CHECK (call_kind IN (
    'chat',
    'routing',
    'routing_fallback',
    'summary',
    'retry',
    'final_answer',
    'benchmark',
    'eval_benchmark',
    'agent_step',
    'capability_check',
    'coordination_plan',
    'coordination_verify',
    'coordination_synthesis'
  ));

-- 2. Extend model_registry with artifact integrity, runtime endpoint, policy, and controlled activation state
ALTER TABLE model_registry
  ADD COLUMN IF NOT EXISTS endpoint_url TEXT,
  ADD COLUMN IF NOT EXISTS artifact_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS gguf_header_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS data_location_policy TEXT NOT NULL DEFAULT 'local_only'
    CHECK (data_location_policy IN ('local_only', 'private_network')),
  ADD COLUMN IF NOT EXISTS hardware_tier TEXT NOT NULL DEFAULT 'local-gpu-workstation',
  ADD COLUMN IF NOT EXISTS generation_defaults JSONB NOT NULL DEFAULT '{"temperature":0,"maxOutputTokens":512}'::jsonb,
  ADD COLUMN IF NOT EXISTS activation_state TEXT NOT NULL DEFAULT 'registered'
    CHECK (activation_state IN ('registered', 'evaluating', 'awaiting_review', 'approved', 'restricted', 'stale', 'disabled')),
  ADD COLUMN IF NOT EXISTS active_profile_id TEXT,
  ADD COLUMN IF NOT EXISTS config_fingerprint TEXT;

-- 3. Versioned Benchmark Evaluation Datasets (strictly separated dev vs held-out cases)
CREATE TABLE IF NOT EXISTS benchmark_datasets (
  version TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS benchmark_cases (
  id TEXT PRIMARY KEY,
  dataset_version TEXT NOT NULL REFERENCES benchmark_datasets(version) ON DELETE CASCADE,
  split TEXT NOT NULL CHECK (split IN ('dev', 'held_out')),
  category TEXT NOT NULL CHECK (category IN (
    'document_qa_citations',
    'project_analysis',
    'report_drafting',
    'tool_selection',
    'structured_json',
    'clarification_missing_evidence',
    'prompt_injection_resistance'
  )),
  title TEXT NOT NULL,
  is_required_capability BOOLEAN NOT NULL DEFAULT TRUE,
  repeats INTEGER NOT NULL DEFAULT 1 CHECK (repeats >= 1 AND repeats <= 5),
  prompt TEXT NOT NULL,
  system_context TEXT,
  tools_json JSONB,
  response_format_json JSONB,
  max_output_tokens INTEGER NOT NULL DEFAULT 256,
  min_context_limit INTEGER NOT NULL DEFAULT 2048,
  scoring_rule_json JSONB NOT NULL,
  expected_summary TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_benchmark_cases_dataset_split
  ON benchmark_cases (dataset_version, split, category);

-- 4. Persisted Model Capability Profiles
CREATE TABLE IF NOT EXISTS model_capability_profiles (
  id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES model_registry(id) ON DELETE CASCADE,
  dataset_version TEXT NOT NULL REFERENCES benchmark_datasets(version),
  artifact_revision TEXT NOT NULL,
  quantization TEXT NOT NULL,
  runtime_name TEXT NOT NULL DEFAULT 'llama.cpp',
  runtime_version TEXT NOT NULL DEFAULT 'unknown',
  generation_settings_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  configured_context_limit INTEGER NOT NULL,
  prompt_versions_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  tool_schema_hash TEXT NOT NULL,
  hardware_profile_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  config_fingerprint TEXT NOT NULL,
  activation_state TEXT NOT NULL CHECK (
    activation_state IN ('evaluating', 'awaiting_review', 'approved', 'restricted', 'stale', 'disabled')
  ) DEFAULT 'evaluating',
  approved_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  restricted_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  required_capabilities_passed BOOLEAN NOT NULL DEFAULT FALSE,
  capability_eligibility_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  performance_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  category_summaries_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  human_review_status TEXT NOT NULL CHECK (
    human_review_status IN ('pending', 'approved', 'rejected', 'needs_changes')
  ) DEFAULT 'pending',
  reviewed_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  review_notes TEXT,
  reviewed_at TIMESTAMPTZ,
  benchmark_job_id BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_profiles_model_created
  ON model_capability_profiles (model_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_profiles_state
  ON model_capability_profiles (activation_state, model_id);

-- 5. Durable Benchmark Execution Jobs & Per-Run Case Results
CREATE TABLE IF NOT EXISTS benchmark_jobs (
  id BIGSERIAL PRIMARY KEY,
  profile_id TEXT NOT NULL REFERENCES model_capability_profiles(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL REFERENCES model_registry(id) ON DELETE CASCADE,
  dataset_version TEXT NOT NULL REFERENCES benchmark_datasets(version),
  requested_by TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  split_mode TEXT NOT NULL CHECK (split_mode IN ('held_out', 'all')) DEFAULT 'held_out',
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')) DEFAULT 'queued',
  total_runs INTEGER NOT NULL DEFAULT 0,
  completed_runs INTEGER NOT NULL DEFAULT 0,
  failed_runs INTEGER NOT NULL DEFAULT 0,
  progress_message TEXT,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2,
  max_duration_ms INTEGER NOT NULL DEFAULT 300000,
  max_total_tokens INTEGER NOT NULL DEFAULT 36000,
  used_tokens INTEGER NOT NULL DEFAULT 0,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancel_requested_at TIMESTAMPTZ,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_benchmark_jobs_claim
  ON benchmark_jobs (status, available_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_benchmark_jobs_lease
  ON benchmark_jobs (status, lease_expires_at ASC);

CREATE TABLE IF NOT EXISTS benchmark_case_results (
  id BIGSERIAL PRIMARY KEY,
  job_id BIGINT NOT NULL REFERENCES benchmark_jobs(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL REFERENCES model_capability_profiles(id) ON DELETE CASCADE,
  case_id TEXT NOT NULL REFERENCES benchmark_cases(id) ON DELETE CASCADE,
  repeat_index INTEGER NOT NULL DEFAULT 1,
  category TEXT NOT NULL,
  split TEXT NOT NULL,
  is_required_capability BOOLEAN NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'error', 'cancelled')),
  deterministic_score NUMERIC(5,4) NOT NULL DEFAULT 0,
  schema_valid BOOLEAN,
  tool_call_valid BOOLEAN,
  ttft_ms INTEGER,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  memory_mb NUMERIC(10,2),
  inference_run_id BIGINT REFERENCES inference_runs(id) ON DELETE SET NULL,
  raw_output TEXT NOT NULL DEFAULT '',
  tool_calls_json JSONB,
  checks_detail_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_human_review BOOLEAN NOT NULL DEFAULT FALSE,
  human_review_verdict TEXT CHECK (human_review_verdict IN ('pending', 'approved', 'rejected')),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (job_id, case_id, repeat_index)
);

CREATE INDEX IF NOT EXISTS idx_benchmark_case_results_profile
  ON benchmark_case_results (profile_id, category, case_id, repeat_index);

-- Track current benchmark job in worker heartbeats cleanly
ALTER TABLE agent_worker_heartbeats
  ADD COLUMN IF NOT EXISTS current_benchmark_job_id BIGINT REFERENCES benchmark_jobs(id) ON DELETE SET NULL;

-- 6. Model Approval History (for controlled transitions & rollback)
CREATE TABLE IF NOT EXISTS model_approval_history (
  id BIGSERIAL PRIMARY KEY,
  model_id TEXT NOT NULL REFERENCES model_registry(id) ON DELETE CASCADE,
  profile_id TEXT REFERENCES model_capability_profiles(id) ON DELETE SET NULL,
  previous_state TEXT NOT NULL,
  next_state TEXT NOT NULL,
  previous_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  next_categories JSONB NOT NULL DEFAULT '[]'::jsonb,
  action TEXT NOT NULL,
  reason TEXT NOT NULL,
  actor_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_model_approval_history_model
  ON model_approval_history (model_id, id DESC);

-- 7. Versioned Routing Policy & Request Routing Audit Log
CREATE TABLE IF NOT EXISTS routing_policies (
  version INTEGER PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'archived')),
  policy_name TEXT NOT NULL,
  description TEXT NOT NULL,
  category_thresholds_json JSONB NOT NULL,
  ranking_weights_json JSONB NOT NULL,
  fallback_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  allow_external_providers BOOLEAN NOT NULL DEFAULT FALSE CHECK (allow_external_providers = FALSE),
  created_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  activated_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  previous_active_version INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS routing_decisions (
  id TEXT PRIMARY KEY,
  request_kind TEXT NOT NULL CHECK (request_kind IN ('chat', 'agent_task', 'coordination', 'clarification')),
  actor_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  coordination_run_id TEXT REFERENCES coordination_runs(id) ON DELETE SET NULL,
  task_category TEXT NOT NULL,
  agent_id TEXT,
  required_capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  routing_policy_version INTEGER NOT NULL,
  clarification_needed BOOLEAN NOT NULL DEFAULT FALSE,
  selected_model_id TEXT,
  selected_profile_id TEXT REFERENCES model_capability_profiles(id) ON DELETE SET NULL,
  fallback_model_id TEXT,
  fallback_used BOOLEAN NOT NULL DEFAULT FALSE,
  selection_reason TEXT NOT NULL,
  candidates_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  outcome_status TEXT NOT NULL CHECK (
    outcome_status IN ('selected', 'clarification', 'no_eligible_model', 'fallback_succeeded', 'fallback_failed')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_routing_decisions_created
  ON routing_decisions (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_routing_decisions_actor
  ON routing_decisions (actor_id, created_at DESC);

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS routing_decision_id TEXT REFERENCES routing_decisions(id) ON DELETE SET NULL;

ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS routing_decision_id TEXT REFERENCES routing_decisions(id) ON DELETE SET NULL;

ALTER TABLE coordination_runs
  ADD COLUMN IF NOT EXISTS routing_decision_id TEXT REFERENCES routing_decisions(id) ON DELETE SET NULL;

ALTER TABLE inference_runs
  ADD COLUMN IF NOT EXISTS routing_decision_id TEXT REFERENCES routing_decisions(id) ON DELETE SET NULL;

-- Seed default Version 1 active routing policy (local-only, category thresholds + weighted ranking)
INSERT INTO routing_policies (
  version,
  status,
  policy_name,
  description,
  category_thresholds_json,
  ranking_weights_json,
  fallback_enabled,
  allow_external_providers,
  previous_active_version,
  activated_at
)
VALUES (
  1,
  'active',
  'Baseline Local Enterprise Routing Policy v1',
  'Enforces local-only data locality, explicit administrator category approvals, required capability gates, context & budget bounds, and configurable weighted ranking.',
  '{
    "general_chat": { "minPassRate": 0.75, "minConsistencyRate": 0.75, "requiredCapabilities": ["textGeneration", "streaming", "promptInjectionResistance"], "minContextLimit": 2048, "requireHumanReview": false },
    "document_qa": { "minPassRate": 0.80, "minConsistencyRate": 0.75, "requiredCapabilities": ["groundedCitation", "missingEvidenceClarification", "promptInjectionResistance"], "minContextLimit": 4096, "requireHumanReview": false },
    "project_analysis": { "minPassRate": 0.80, "minConsistencyRate": 0.75, "requiredCapabilities": ["projectAnalysis", "promptInjectionResistance"], "minContextLimit": 4096, "requireHumanReview": false },
    "tool_use": { "minPassRate": 1.0, "minConsistencyRate": 1.0, "requiredCapabilities": ["toolCalling", "structuredOutput", "promptInjectionResistance"], "minContextLimit": 4096, "requireHumanReview": false },
    "structured_json": { "minPassRate": 0.85, "minConsistencyRate": 0.85, "requiredCapabilities": ["structuredOutput", "promptInjectionResistance"], "minContextLimit": 2048, "requireHumanReview": false },
    "reporting": { "minPassRate": 0.80, "minConsistencyRate": 0.75, "requiredCapabilities": ["reportDrafting", "projectAnalysis", "promptInjectionResistance"], "minContextLimit": 4096, "requireHumanReview": true }
  }'::jsonb,
  '{
    "qualityWeight": 0.45,
    "latencyWeight": 0.25,
    "queueLoadWeight": 0.20,
    "resourceFitWeight": 0.10
  }'::jsonb,
  TRUE,
  FALSE,
  NULL,
  NOW()
)
ON CONFLICT (version) DO NOTHING;
