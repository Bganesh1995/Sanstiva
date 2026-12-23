-- Phase 6: Durable Agent Execution, Task Queue, Leases, Idempotency & Tool Registry

DO $$
DECLARE
  c_name TEXT;
BEGIN
  FOR c_name IN
    SELECT con.conname
    FROM pg_constraint con
    JOIN pg_class rel ON rel.oid = con.conrelid
    WHERE rel.relname = 'tasks'
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) LIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE tasks DROP CONSTRAINT %I', c_name);
  END LOOP;
END $$;

UPDATE tasks SET status = 'queued' WHERE status = 'pending';
UPDATE tasks SET status = 'running' WHERE status = 'in_progress';

ALTER TABLE tasks
  ALTER COLUMN status SET DEFAULT 'queued',
  ADD CONSTRAINT tasks_status_check
    CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')),
  ADD COLUMN IF NOT EXISTS model_id TEXT,
  ADD COLUMN IF NOT EXISTS execution_mode TEXT NOT NULL DEFAULT 'manual'
    CHECK (execution_mode IN ('manual', 'durable_worker')),
  ADD COLUMN IF NOT EXISTS approval_required BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS approved_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS final_output TEXT,
  ADD COLUMN IF NOT EXISTS last_error TEXT,
  ADD COLUMN IF NOT EXISTS worker_job_id BIGINT;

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
  CHECK (call_kind IN ('chat', 'routing', 'summary', 'retry', 'final_answer', 'benchmark', 'agent_step', 'capability_check'));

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
  CHECK (call_kind IN ('chat', 'routing', 'summary', 'retry', 'final_answer', 'benchmark', 'agent_step', 'capability_check'));

CREATE INDEX IF NOT EXISTS idx_task_events_cursor
  ON task_events (task_id, id ASC);

CREATE TABLE IF NOT EXISTS agent_definitions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  purpose TEXT NOT NULL,
  prompt_role TEXT NOT NULL REFERENCES prompt_templates(role_key),
  permitted_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  tool_schemas JSONB NOT NULL DEFAULT '{}'::jsonb,
  model_requirements JSONB NOT NULL DEFAULT '{}'::jsonb,
  default_budgets JSONB NOT NULL DEFAULT '{}'::jsonb,
  requires_approval_for_tools JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_task_jobs (
  id BIGSERIAL PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agent_definitions(id),
  requested_by TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  preferred_model_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'awaiting_approval', 'completed', 'failed', 'cancelled')) DEFAULT 'queued',
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_jobs_claim
  ON agent_task_jobs (status, available_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_agent_jobs_lease
  ON agent_task_jobs (status, lease_expires_at ASC);

CREATE TABLE IF NOT EXISTS agent_task_steps (
  id BIGSERIAL PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  job_id BIGINT NOT NULL REFERENCES agent_task_jobs(id) ON DELETE CASCADE,
  step_number INTEGER NOT NULL,
  action_kind TEXT NOT NULL CHECK (action_kind IN ('decide', 'tool_call', 'final_answer', 'approval_gate', 'retry', 'cancelled', 'failed')),
  status TEXT NOT NULL CHECK (status IN ('running', 'completed', 'awaiting_approval', 'failed', 'cancelled', 'skipped')),
  agent_id TEXT NOT NULL,
  prompt_role TEXT,
  prompt_version INTEGER,
  model_id TEXT,
  inference_run_id BIGINT REFERENCES inference_runs(id) ON DELETE SET NULL,
  decision_summary TEXT,
  prompt_tokens INTEGER,
  completion_tokens INTEGER,
  total_tokens INTEGER,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_steps_task
  ON agent_task_steps (task_id, step_number ASC, id ASC);

CREATE TABLE IF NOT EXISTS agent_tool_calls (
  id BIGSERIAL PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  step_id BIGINT REFERENCES agent_task_steps(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL UNIQUE,
  tool_name TEXT NOT NULL,
  arguments_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'completed', 'validation_failed', 'denied', 'failed')) DEFAULT 'pending',
  result_json JSONB,
  deduplicated_hits INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_agent_tool_calls_task
  ON agent_tool_calls (task_id, id ASC);

CREATE TABLE IF NOT EXISTS report_drafts (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  content_markdown TEXT NOT NULL,
  citations JSONB NOT NULL DEFAULT '[]'::jsonb,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_report_drafts_owner
  ON report_drafts (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_worker_heartbeats (
  worker_id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('idle', 'running', 'stopped')) DEFAULT 'idle',
  current_job_id BIGINT REFERENCES agent_task_jobs(id) ON DELETE SET NULL,
  current_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  last_heartbeat_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb
);

INSERT INTO agent_definitions (
  id, name, purpose, prompt_role, permitted_tools, tool_schemas,
  model_requirements, default_budgets, requires_approval_for_tools, is_enabled
)
VALUES
  (
    'knowledge-analyst',
    'Knowledge Analyst Agent',
    'Searches authorized company documents and project records to synthesize grounded answers with explicit citations.',
    'knowledge',
    '["search_documents","read_projects"]'::jsonb,
    '{
      "search_documents": {
        "description": "Search authorized indexed company documents (PDF, DOCX, TXT) in Qdrant.",
        "required": ["query"],
        "properties": {
          "query": { "type": "string", "minLength": 2, "maxLength": 500, "description": "Natural language search query" },
          "topK": { "type": "integer", "min": 1, "max": 5, "description": "Maximum passages to return" },
          "documentIds": { "type": "array", "itemType": "string", "maxItems": 5, "description": "Optional specific authorized document IDs" }
        }
      },
      "read_projects": {
        "description": "Read authorized project and task records visible to the requesting employee.",
        "required": [],
        "properties": {
          "taskId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific task UUID to inspect" },
          "query": { "type": "string", "minLength": 1, "maxLength": 200, "description": "Optional title/description keyword filter" },
          "limit": { "type": "integer", "min": 1, "max": 10, "description": "Maximum task summaries to return" }
        }
      }
    }'::jsonb,
    '{"requiresVerifiedToolCalling":true,"minContextLimit":4096}'::jsonb,
    '{"maxTotalTokens":10000,"maxSteps":6,"maxDurationMs":120000,"perCallOutputLimit":512}'::jsonb,
    '[]'::jsonb,
    TRUE
  ),
  (
    'project-coordinator',
    'Project Execution Coordinator',
    'Inspects permitted employee project tasks and cross-references internal policy documents to identify risks and next actions.',
    'project',
    '["read_projects","search_documents"]'::jsonb,
    '{
      "read_projects": {
        "description": "Read authorized project and task records visible to the requesting employee.",
        "required": [],
        "properties": {
          "taskId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific task UUID to inspect" },
          "query": { "type": "string", "minLength": 1, "maxLength": 200, "description": "Optional title/description keyword filter" },
          "limit": { "type": "integer", "min": 1, "max": 10, "description": "Maximum task summaries to return" }
        }
      },
      "search_documents": {
        "description": "Search authorized indexed company documents (PDF, DOCX, TXT) in Qdrant.",
        "required": ["query"],
        "properties": {
          "query": { "type": "string", "minLength": 2, "maxLength": 500, "description": "Natural language search query" },
          "topK": { "type": "integer", "min": 1, "max": 5, "description": "Maximum passages to return" },
          "documentIds": { "type": "array", "itemType": "string", "maxItems": 5, "description": "Optional specific authorized document IDs" }
        }
      }
    }'::jsonb,
    '{"requiresVerifiedToolCalling":true,"minContextLimit":4096}'::jsonb,
    '{"maxTotalTokens":12000,"maxSteps":6,"maxDurationMs":150000,"perCallOutputLimit":512}'::jsonb,
    '[]'::jsonb,
    TRUE
  ),
  (
    'report-drafter',
    'Report Drafting Agent',
    'Researches permitted company documents and project records, then produces a persistent private Markdown report draft.',
    'reporting',
    '["search_documents","read_projects","create_report_draft"]'::jsonb,
    '{
      "search_documents": {
        "description": "Search authorized indexed company documents (PDF, DOCX, TXT) in Qdrant.",
        "required": ["query"],
        "properties": {
          "query": { "type": "string", "minLength": 2, "maxLength": 500, "description": "Natural language search query" },
          "topK": { "type": "integer", "min": 1, "max": 5, "description": "Maximum passages to return" },
          "documentIds": { "type": "array", "itemType": "string", "maxItems": 5, "description": "Optional specific authorized document IDs" }
        }
      },
      "read_projects": {
        "description": "Read authorized project and task records visible to the requesting employee.",
        "required": [],
        "properties": {
          "taskId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific task UUID to inspect" },
          "query": { "type": "string", "minLength": 1, "maxLength": 200, "description": "Optional title/description keyword filter" },
          "limit": { "type": "integer", "min": 1, "max": 10, "description": "Maximum task summaries to return" }
        }
      },
      "create_report_draft": {
        "description": "Persist a private structured Markdown report draft owned by the requesting employee (idempotent).",
        "required": ["title","contentMarkdown"],
        "properties": {
          "title": { "type": "string", "minLength": 3, "maxLength": 160, "description": "Concise title for the private report draft" },
          "contentMarkdown": { "type": "string", "minLength": 20, "maxLength": 8000, "description": "Structured Markdown report body grounded in retrieved evidence" },
          "citations": { "type": "array", "itemType": "string", "maxItems": 10, "description": "Document IDs or page/section citation references" }
        }
      }
    }'::jsonb,
    '{"requiresVerifiedToolCalling":true,"minContextLimit":4096}'::jsonb,
    '{"maxTotalTokens":12000,"maxSteps":8,"maxDurationMs":180000,"perCallOutputLimit":768}'::jsonb,
    '["create_report_draft"]'::jsonb,
    TRUE
  ),
  (
    'general-coordinator',
    'Coordinator Reasoning Agent',
    'Plans and produces bounded written action briefs without invoking external or model-driven tools when tool calling is unverified.',
    'coordinator',
    '[]'::jsonb,
    '{}'::jsonb,
    '{"requiresVerifiedToolCalling":false,"minContextLimit":4096}'::jsonb,
    '{"maxTotalTokens":8000,"maxSteps":4,"maxDurationMs":90000,"perCallOutputLimit":512}'::jsonb,
    '[]'::jsonb,
    TRUE
  )
ON CONFLICT (id) DO UPDATE SET
  name = EXCLUDED.name,
  purpose = EXCLUDED.purpose,
  prompt_role = EXCLUDED.prompt_role,
  permitted_tools = EXCLUDED.permitted_tools,
  tool_schemas = EXCLUDED.tool_schemas,
  model_requirements = EXCLUDED.model_requirements,
  default_budgets = EXCLUDED.default_budgets,
  requires_approval_for_tools = EXCLUDED.requires_approval_for_tools,
  updated_at = NOW();
