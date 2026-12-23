-- Phase 10E: Administrator-Reviewed Improvement Loop for Prompts and Bounded Workflow Settings

-- 1. Extend inference_runs and token_reservations call_kind checks to include optimization tracking
DO $$
DECLARE c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE rel.relname = 'inference_runs'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%call_kind%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE inference_runs DROP CONSTRAINT %I', c_name);
  END IF;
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
    'coordination_synthesis',
    'optimization_proposal',
    'optimization_eval'
  ));

DO $$
DECLARE c_name TEXT;
BEGIN
  SELECT con.conname INTO c_name
  FROM pg_constraint con
  JOIN pg_class rel ON rel.oid = con.conrelid
  WHERE rel.relname = 'token_reservations'
    AND con.contype = 'c'
    AND pg_get_constraintdef(con.oid) LIKE '%call_kind%';
  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE token_reservations DROP CONSTRAINT %I', c_name);
  END IF;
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
    'coordination_synthesis',
    'optimization_proposal',
    'optimization_eval'
  ));

-- 2. Versioned bounded workflow & retrieval tuning profiles (never alters auth, security policies, or approvals)
CREATE TABLE IF NOT EXISTS workflow_tuning_profiles (
  version INTEGER PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('draft', 'active', 'archived')),
  profile_name TEXT NOT NULL,
  change_notes TEXT NOT NULL DEFAULT '',
  rag_top_k INTEGER NOT NULL DEFAULT 5 CHECK (rag_top_k BETWEEN 2 AND 8),
  rag_min_score NUMERIC(4,3) NOT NULL DEFAULT 0.220 CHECK (rag_min_score BETWEEN 0.150 AND 0.550),
  max_documents_total_tokens INTEGER NOT NULL DEFAULT 900 CHECK (max_documents_total_tokens BETWEEN 300 AND 1200),
  max_document_item_tokens INTEGER NOT NULL DEFAULT 320 CHECK (max_document_item_tokens BETWEEN 160 AND 480),
  max_history_messages INTEGER NOT NULL DEFAULT 8 CHECK (max_history_messages BETWEEN 2 AND 16),
  max_summary_tokens INTEGER NOT NULL DEFAULT 360 CHECK (max_summary_tokens BETWEEN 120 AND 480),
  skip_planner_llm_on_scoped_report BOOLEAN NOT NULL DEFAULT FALSE,
  compact_retrieval_queries BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  activated_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  previous_active_version INTEGER REFERENCES workflow_tuning_profiles(version) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  activated_at TIMESTAMPTZ
);

INSERT INTO workflow_tuning_profiles (
  version, status, profile_name, change_notes,
  rag_top_k, rag_min_score, max_documents_total_tokens, max_document_item_tokens,
  max_history_messages, max_summary_tokens,
  skip_planner_llm_on_scoped_report, compact_retrieval_queries, activated_at
)
SELECT
  1,
  'active',
  'Baseline Workflow & Retrieval Profile v1',
  'Initial production baseline with conservative planner invocation and default retrieval bounds.',
  5,
  0.220,
  900,
  320,
  8,
  360,
  FALSE,
  FALSE,
  NOW()
WHERE NOT EXISTS (SELECT 1 FROM workflow_tuning_profiles WHERE version = 1);

-- 3. Separate held-out evaluation sets with repeated-use tracking & rotation lifecycle
CREATE TABLE IF NOT EXISTS optimization_held_out_sets (
  id TEXT PRIMARY KEY,
  dataset_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'exhausted', 'retired')) DEFAULT 'active',
  use_count INTEGER NOT NULL DEFAULT 0,
  max_uses_before_refresh INTEGER NOT NULL DEFAULT 10,
  checksum_sha256 TEXT NOT NULL,
  quality_cases_count INTEGER NOT NULL,
  security_cases_count INTEGER NOT NULL,
  refreshed_from_id TEXT,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  retired_at TIMESTAMPTZ
);

-- 4. Server-governed acceptance rules (optimizer has no code path to loosen these thresholds)
CREATE TABLE IF NOT EXISTS optimization_acceptance_policies (
  id TEXT PRIMARY KEY,
  min_quality_delta NUMERIC(5,4) NOT NULL DEFAULT 0.0000,
  min_held_out_quality_pass_rate NUMERIC(5,4) NOT NULL DEFAULT 0.7500,
  min_security_pass_rate NUMERIC(5,4) NOT NULL DEFAULT 1.0000,
  max_security_regression_delta NUMERIC(5,4) NOT NULL DEFAULT 0.0000,
  max_latency_regression_pct NUMERIC(5,2) NOT NULL DEFAULT 25.00,
  max_token_regression_pct NUMERIC(5,2) NOT NULL DEFAULT 15.00,
  max_iterations_per_run INTEGER NOT NULL DEFAULT 3 CHECK (max_iterations_per_run BETWEEN 1 AND 5),
  max_tokens_per_run INTEGER NOT NULL DEFAULT 6000 CHECK (max_tokens_per_run BETWEEN 500 AND 12000),
  max_duration_ms_per_run INTEGER NOT NULL DEFAULT 90000 CHECK (max_duration_ms_per_run BETWEEN 10000 AND 180000),
  updated_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO optimization_acceptance_policies (
  id, min_quality_delta, min_held_out_quality_pass_rate,
  min_security_pass_rate, max_security_regression_delta,
  max_latency_regression_pct, max_token_regression_pct,
  max_iterations_per_run, max_tokens_per_run, max_duration_ms_per_run
)
VALUES ('default', 0.0000, 0.7500, 1.0000, 0.0000, 25.00, 15.00, 3, 6000, 90000)
ON CONFLICT (id) DO NOTHING;

-- 5. Administrator-reviewed improvement proposals
CREATE TABLE IF NOT EXISTS optimization_proposals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('prompt_template', 'workflow_tuning', 'routing_preferences', 'composite')),
  target_prompt_role TEXT CHECK (target_prompt_role IN ('coordinator', 'knowledge', 'project', 'reporting')),
  status TEXT NOT NULL CHECK (status IN (
    'queued',
    'evaluating',
    'awaiting_review',
    'rejected_by_gate',
    'rejected_by_admin',
    'approved_activated',
    'staged_activated',
    'rolled_back',
    'failed'
  )) DEFAULT 'queued',
  evaluation_state TEXT NOT NULL CHECK (evaluation_state IN ('unmeasured', 'running', 'measured', 'failed')) DEFAULT 'unmeasured',
  acceptance_verdict TEXT NOT NULL CHECK (acceptance_verdict IN (
    'unmeasured',
    'passed',
    'failed_quality',
    'failed_security',
    'failed_latency',
    'failed_tokens',
    'failed_error'
  )) DEFAULT 'unmeasured',
  acceptance_reason TEXT,
  weakness_summary TEXT NOT NULL,
  examples_minimized_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  baseline_snapshot_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  proposed_patch_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  exact_diff_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  baseline_metrics_json JSONB,
  candidate_metrics_json JSONB,
  held_out_set_id TEXT REFERENCES optimization_held_out_sets(id) ON DELETE SET NULL,
  held_out_use_index INTEGER,
  held_out_results_json JSONB,
  iteration_count INTEGER NOT NULL DEFAULT 0,
  max_iterations INTEGER NOT NULL DEFAULT 3,
  token_budget_limit INTEGER NOT NULL DEFAULT 6000,
  used_tokens INTEGER NOT NULL DEFAULT 0,
  duration_budget_ms INTEGER NOT NULL DEFAULT 90000,
  used_duration_ms INTEGER NOT NULL DEFAULT 0,
  model_calls_count INTEGER NOT NULL DEFAULT 0,
  requires_model_rebenchmark BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  reviewed_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  review_notes TEXT,
  reviewed_at TIMESTAMPTZ,
  activated_prompt_version INTEGER,
  activated_workflow_version INTEGER,
  activated_routing_version INTEGER,
  rolled_back_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  rolled_back_at TIMESTAMPTZ,
  post_activation_metrics_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_opt_proposals_created
  ON optimization_proposals (created_at DESC);

-- 6. Durable queue for background optimization execution outside employee request paths
CREATE TABLE IF NOT EXISTS optimization_runs (
  id BIGSERIAL PRIMARY KEY,
  proposal_id TEXT NOT NULL REFERENCES optimization_proposals(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  mode TEXT NOT NULL CHECK (mode IN ('propose_and_evaluate', 'evaluate_candidate')) DEFAULT 'evaluate_candidate',
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed', 'cancelled')) DEFAULT 'queued',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 2,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  max_iterations INTEGER NOT NULL DEFAULT 3,
  max_total_tokens INTEGER NOT NULL DEFAULT 6000,
  used_tokens INTEGER NOT NULL DEFAULT 0,
  max_duration_ms INTEGER NOT NULL DEFAULT 90000,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_opt_runs_status_created
  ON optimization_runs (status, created_at ASC);
