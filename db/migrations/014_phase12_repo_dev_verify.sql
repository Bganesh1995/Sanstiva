-- Phase 12: Safe Repository Import, Protected Development Loop, Isolated Browser Verification,
-- Git Diff/Secret Scan Delivery Actions, and Feedback/Revision Restoration.

-- 1. Control-plane-only repository credentials (scoped strictly to project + repo_identifier, encrypted at rest)
CREATE TABLE IF NOT EXISTS coding_repository_credentials (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  repo_identifier TEXT NOT NULL,
  auth_kind TEXT NOT NULL CHECK (auth_kind IN ('token', 'ssh_key')) DEFAULT 'token',
  encrypted_secret TEXT NOT NULL,
  key_iv TEXT NOT NULL,
  key_tag TEXT NOT NULL,
  secret_fingerprint TEXT NOT NULL,
  scopes_json JSONB NOT NULL DEFAULT '["read","branch_push"]'::jsonb,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, owner_id, repo_identifier)
);

CREATE INDEX IF NOT EXISTS idx_coding_repo_creds_lookup
  ON coding_repository_credentials (project_id, owner_id, repo_identifier)
  WHERE revoked_at IS NULL;

-- 2. Extend coding_workspaces for imported repos, uploads, working branch, dirty edit preservation & untrusted guidance
ALTER TABLE coding_workspaces
  ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'scaffold'
    CHECK (source_type IN ('scaffold', 'git_import', 'archive_upload')),
  ADD COLUMN IF NOT EXISTS source_repo_url TEXT,
  ADD COLUMN IF NOT EXISTS source_ref TEXT,
  ADD COLUMN IF NOT EXISTS working_branch TEXT NOT NULL DEFAULT 'main',
  ADD COLUMN IF NOT EXISTS preserved_dirty_commit TEXT,
  ADD COLUMN IF NOT EXISTS protected_baseline_sha TEXT,
  ADD COLUMN IF NOT EXISTS guidance_summary_json JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 3. Extend coding_jobs with branch, protected review, tamper, secret scan, and evidence validity state
ALTER TABLE coding_jobs
  ADD COLUMN IF NOT EXISTS source_type TEXT NOT NULL DEFAULT 'scaffold'
    CHECK (source_type IN ('scaffold', 'git_import', 'archive_upload')),
  ADD COLUMN IF NOT EXISTS working_branch TEXT NOT NULL DEFAULT 'main',
  ADD COLUMN IF NOT EXISTS active_revision_id TEXT,
  ADD COLUMN IF NOT EXISTS protected_review_required BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS protected_review_status TEXT NOT NULL DEFAULT 'not_needed'
    CHECK (protected_review_status IN ('not_needed', 'pending', 'approved', 'rejected')),
  ADD COLUMN IF NOT EXISTS protected_reviewed_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS protected_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS protected_paths_touched_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS test_tamper_detected BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS secret_scan_status TEXT NOT NULL DEFAULT 'unscanned'
    CHECK (secret_scan_status IN ('unscanned', 'clean', 'blocked')),
  ADD COLUMN IF NOT EXISTS evidence_valid BOOLEAN NOT NULL DEFAULT TRUE;

-- 4. Workspace iteration & Git revision history (supports restore & evidence invalidation)
CREATE TABLE IF NOT EXISTS coding_workspace_revisions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES coding_jobs(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES coding_workspaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  iteration_number INTEGER NOT NULL,
  branch_name TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  prompt_or_feedback TEXT NOT NULL,
  linked_preview_id TEXT,
  changed_files_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  diff_stat TEXT NOT NULL DEFAULT '',
  protected_paths_touched_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  test_tamper_details_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_review BOOLEAN NOT NULL DEFAULT FALSE,
  review_status TEXT NOT NULL DEFAULT 'not_needed'
    CHECK (review_status IN ('not_needed', 'pending', 'approved', 'rejected')),
  test_evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  evidence_valid BOOLEAN NOT NULL DEFAULT TRUE,
  secret_scan_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  restored_from_revision_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_coding_ws_revisions_job
  ON coding_workspace_revisions (job_id, iteration_number DESC, created_at DESC);

-- 5. Isolated headless browser verification journeys & commit-labeled screenshots
CREATE TABLE IF NOT EXISTS coding_browser_verifications (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES coding_jobs(id) ON DELETE CASCADE,
  preview_id TEXT,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  tested_commit TEXT NOT NULL,
  journey_name TEXT NOT NULL,
  target_url TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'blocked')),
  steps_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  blocked_requests_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  screenshots_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  console_errors_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  evidence_valid BOOLEAN NOT NULL DEFAULT TRUE,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_coding_browser_verifications_job
  ON coding_browser_verifications (job_id, created_at DESC);

-- 6. Scoped Git delivery actions (push, pull_request, merge, publish — never auto-merge/push to protected branches)
CREATE TABLE IF NOT EXISTS coding_git_actions (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES coding_jobs(id) ON DELETE CASCADE,
  workspace_id TEXT NOT NULL REFERENCES coding_workspaces(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  requester_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  action_type TEXT NOT NULL CHECK (action_type IN ('local_commit', 'push', 'pull_request', 'merge', 'publish')),
  source_branch TEXT NOT NULL,
  target_branch TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending_approval', 'approved', 'executed', 'rejected', 'blocked')) DEFAULT 'pending_approval',
  approved_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  executed_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  executed_at TIMESTAMPTZ,
  blocker_reason TEXT,
  result_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_coding_git_actions_job
  ON coding_git_actions (job_id, created_at DESC);
