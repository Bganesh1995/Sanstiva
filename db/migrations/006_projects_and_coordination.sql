-- Phase 7: Authorized Local Projects, Specialist Agents, and Durable Request Coordination

-- 1. Extend resource_grants to protect 'project' records explicitly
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
  CHECK (resource_type IN ('conversation', 'task', 'document', 'project'));

-- 2. Extend inference_runs and token_reservations call_kind checks for coordinator stages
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
    'summary',
    'retry',
    'final_answer',
    'benchmark',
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
    'summary',
    'retry',
    'final_answer',
    'benchmark',
    'agent_step',
    'capability_check',
    'coordination_plan',
    'coordination_verify',
    'coordination_synthesis'
  ));

-- 3. Authorized Local Projects (replacing static demo project inventory)
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('active', 'at_risk', 'blocked', 'completed', 'on_hold')) DEFAULT 'active',
  visibility TEXT NOT NULL CHECK (visibility IN ('private', 'department', 'shared')) DEFAULT 'private',
  department TEXT,
  target_date TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_projects_owner_updated
  ON projects (owner_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_projects_visibility_dept
  ON projects (visibility, department);

-- Link tasks cleanly to projects and support due_date for overdue detection
ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS due_date TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_tasks_project_due
  ON tasks (project_id, due_date);

-- 4. Durable Request Coordination Runs, Subtasks & Events (strictly isolated by run_id)
CREATE TABLE IF NOT EXISTS coordination_runs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  prompt TEXT NOT NULL,
  model_id TEXT,
  status TEXT NOT NULL CHECK (status IN (
    'planning',
    'awaiting_clarification',
    'queued',
    'running',
    'completed',
    'failed',
    'cancelled'
  )) DEFAULT 'planning',
  complexity_mode TEXT CHECK (complexity_mode IN ('direct', 'simple_workflow', 'structured_plan')),
  clarification_question TEXT,
  clarification_answer TEXT,
  plan_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  validation_report JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_report JSONB NOT NULL DEFAULT '{}'::jsonb,
  sources_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  final_answer TEXT,
  draft_id TEXT,
  max_total_tokens INTEGER NOT NULL DEFAULT 16000,
  used_tokens INTEGER NOT NULL DEFAULT 0,
  reserved_tokens INTEGER NOT NULL DEFAULT 0,
  max_steps INTEGER NOT NULL DEFAULT 8,
  used_steps INTEGER NOT NULL DEFAULT 0,
  max_duration_ms INTEGER NOT NULL DEFAULT 240000,
  attempt_count INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 3,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  available_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancel_requested_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_coordination_runs_owner_created
  ON coordination_runs (owner_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_coordination_runs_claim
  ON coordination_runs (status, available_at ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_coordination_runs_lease
  ON coordination_runs (status, lease_expires_at ASC);

CREATE TABLE IF NOT EXISTS coordination_subtasks (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES coordination_runs(id) ON DELETE CASCADE,
  step_key TEXT NOT NULL,
  title TEXT NOT NULL,
  agent_id TEXT NOT NULL REFERENCES agent_definitions(id),
  depends_on JSONB NOT NULL DEFAULT '[]'::jsonb,
  instruction TEXT NOT NULL,
  requires_tools BOOLEAN NOT NULL DEFAULT TRUE,
  estimated_tokens INTEGER NOT NULL DEFAULT 2000,
  status TEXT NOT NULL CHECK (status IN (
    'pending',
    'queued',
    'running',
    'completed',
    'failed',
    'cancelled',
    'skipped'
  )) DEFAULT 'pending',
  task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  result_summary TEXT,
  evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  sources_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  used_tokens INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  UNIQUE (run_id, step_key)
);

CREATE INDEX IF NOT EXISTS idx_coordination_subtasks_run
  ON coordination_subtasks (run_id, id ASC);

CREATE TABLE IF NOT EXISTS coordination_events (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES coordination_runs(id) ON DELETE CASCADE,
  actor_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_coordination_events_cursor
  ON coordination_events (run_id, id ASC);

-- Link report_drafts optionally back to coordination runs
ALTER TABLE report_drafts
  ADD COLUMN IF NOT EXISTS coordination_run_id TEXT REFERENCES coordination_runs(id) ON DELETE SET NULL;

-- Track optional coordination run heartbeat in agent_worker_heartbeats
ALTER TABLE agent_worker_heartbeats
  ADD COLUMN IF NOT EXISTS current_coordination_run_id TEXT REFERENCES coordination_runs(id) ON DELETE SET NULL;

-- 5. Register canonical specialist agents ('knowledge', 'project', 'reporting')
--    and update read_projects schema on existing agents to support projectId & includeOverdueOnly.
INSERT INTO agent_definitions (
  id, name, purpose, prompt_role, permitted_tools, tool_schemas,
  model_requirements, default_budgets, requires_approval_for_tools, is_enabled
)
VALUES
  (
    'knowledge',
    'Knowledge Specialist Agent',
    'Searches authorized company documents and extracts passage citations with document IDs, versions, and page/section references.',
    'knowledge',
    '["search_documents"]'::jsonb,
    '{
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
    '{"maxTotalTokens":8000,"maxSteps":4,"maxDurationMs":90000,"perCallOutputLimit":512}'::jsonb,
    '[]'::jsonb,
    TRUE
  ),
  (
    'project',
    'Project Specialist Agent',
    'Reads authorized local project records and task tracking data to determine project status, blockers, and overdue tasks.',
    'project',
    '["read_projects"]'::jsonb,
    '{
      "read_projects": {
        "description": "Read authorized project and task records visible to the requesting employee, including due dates and overdue flags.",
        "required": [],
        "properties": {
          "projectId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific project ID to inspect" },
          "taskId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific task UUID to inspect" },
          "query": { "type": "string", "minLength": 1, "maxLength": 200, "description": "Optional title/description keyword filter" },
          "includeOverdueOnly": { "type": "boolean", "description": "When true, filter tasks to only overdue active tasks" },
          "limit": { "type": "integer", "min": 1, "max": 20, "description": "Maximum project/task records to return" }
        }
      }
    }'::jsonb,
    '{"requiresVerifiedToolCalling":true,"minContextLimit":4096}'::jsonb,
    '{"maxTotalTokens":8000,"maxSteps":4,"maxDurationMs":90000,"perCallOutputLimit":512}'::jsonb,
    '[]'::jsonb,
    TRUE
  ),
  (
    'reporting',
    'Reporting Specialist Agent',
    'Drafts clear, evidence-backed private Markdown updates and executive reports without sending any external messages.',
    'reporting',
    '["read_projects","search_documents","create_report_draft"]'::jsonb,
    '{
      "read_projects": {
        "description": "Read authorized project and task records visible to the requesting employee, including due dates and overdue flags.",
        "required": [],
        "properties": {
          "projectId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific project ID to inspect" },
          "taskId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific task UUID to inspect" },
          "query": { "type": "string", "minLength": 1, "maxLength": 200, "description": "Optional title/description keyword filter" },
          "includeOverdueOnly": { "type": "boolean", "description": "When true, filter tasks to only overdue active tasks" },
          "limit": { "type": "integer", "minLength": 1, "max": 20, "description": "Maximum project/task records to return" }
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
      },
      "create_report_draft": {
        "description": "Persist a private structured Markdown report draft owned by the requesting employee (idempotent, never sends anything).",
        "required": ["title","contentMarkdown"],
        "properties": {
          "title": { "type": "string", "minLength": 3, "maxLength": 160, "description": "Concise title for the private report draft" },
          "contentMarkdown": { "type": "string", "minLength": 20, "maxLength": 8000, "description": "Structured Markdown report body grounded in verified tool evidence" },
          "citations": { "type": "array", "itemType": "string", "maxItems": 10, "description": "Source document/project/task citation references" }
        }
      }
    }'::jsonb,
    '{"requiresVerifiedToolCalling":true,"minContextLimit":4096}'::jsonb,
    '{"maxTotalTokens":10000,"maxSteps":5,"maxDurationMs":120000,"perCallOutputLimit":768}'::jsonb,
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

-- Upgrade read_projects schema on legacy Phase 6 specialist IDs cleanly while preserving their behaviors
UPDATE agent_definitions
SET tool_schemas = jsonb_set(
      tool_schemas,
      '{read_projects}',
      '{
        "description": "Read authorized project and task records visible to the requesting employee, including due dates and overdue flags.",
        "required": [],
        "properties": {
          "projectId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific project ID to inspect" },
          "taskId": { "type": "string", "minLength": 1, "maxLength": 120, "description": "Optional specific task UUID to inspect" },
          "query": { "type": "string", "minLength": 1, "maxLength": 200, "description": "Optional title/description keyword filter" },
          "includeOverdueOnly": { "type": "boolean", "description": "When true, filter tasks to only overdue active tasks" },
          "limit": { "type": "integer", "min": 1, "max": 20, "description": "Maximum project/task records to return" }
        }
      }'::jsonb,
      true
    ),
    updated_at = NOW()
WHERE id IN ('knowledge-analyst', 'project-coordinator', 'report-drafter');
