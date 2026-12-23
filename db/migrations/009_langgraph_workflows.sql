-- Phase 10B: LangGraph TypeScript Durable Workflow Integration & Checkpoint Ownership

CREATE SCHEMA IF NOT EXISTS langgraph;

CREATE TABLE IF NOT EXISTS langgraph_workflow_threads (
  thread_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  workflow_name TEXT NOT NULL,
  workflow_version TEXT NOT NULL,
  schema_version INTEGER NOT NULL DEFAULT 1,
  execution_engine TEXT NOT NULL CHECK (execution_engine IN ('langgraph', 'legacy')) DEFAULT 'langgraph',
  status TEXT NOT NULL CHECK (
    status IN (
      'running',
      'awaiting_approval',
      'completed',
      'failed',
      'cancelled',
      'incompatible_checkpoint'
    )
  ) DEFAULT 'running',
  current_node TEXT,
  last_checkpoint_id TEXT,
  interrupt_payload JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_langgraph_threads_owner
  ON langgraph_workflow_threads (owner_id, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_langgraph_threads_status
  ON langgraph_workflow_threads (status, updated_at DESC);

ALTER TABLE tasks
  ADD COLUMN IF NOT EXISTS workflow_version TEXT,
  ADD COLUMN IF NOT EXISTS langgraph_thread_id TEXT;
