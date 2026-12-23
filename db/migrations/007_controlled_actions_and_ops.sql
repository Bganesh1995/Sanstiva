-- Phase 8: Controlled Action Approvals, Payload/Expiration Binding, & Log Retention

-- 1. Action approvals for external or destructive operations
CREATE TABLE IF NOT EXISTS action_approvals (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL CHECK (
    action_type IN (
      'delete_project',
      'delete_document',
      'dispatch_internal_webhook',
      'archive_completed_tasks'
    )
  ),
  resource_type TEXT NOT NULL,
  resource_id TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  payload_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN (
      'pending_approval',
      'approved',
      'executing',
      'executed',
      'rejected',
      'expired',
      'failed'
    )
  ) DEFAULT 'pending_approval',
  expires_at TIMESTAMPTZ NOT NULL,
  approved_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  approved_binding_sha256 TEXT,
  rejected_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  rejected_at TIMESTAMPTZ,
  executed_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  executed_at TIMESTAMPTZ,
  execution_result_json JSONB,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_action_approvals_requester_created
  ON action_approvals (requester_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_action_approvals_status_expires
  ON action_approvals (status, expires_at ASC);

-- 2. Cryptographic payload & expiration binding for Phase 6 agent tool-call approvals
ALTER TABLE agent_tool_calls
  ADD COLUMN IF NOT EXISTS approved_payload_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS approval_expires_at TIMESTAMPTZ;

-- 3. Retention pruning ledger
CREATE TABLE IF NOT EXISTS log_retention_runs (
  id BIGSERIAL PRIMARY KEY,
  actor_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  policy_json JSONB NOT NULL,
  deleted_counts_json JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
