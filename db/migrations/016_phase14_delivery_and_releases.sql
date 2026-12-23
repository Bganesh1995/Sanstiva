-- Phase 14: Reproducible Delivery Packages, Authorized Deployment Targets,
-- Deterministic Release Pipeline, DB Migration/Recovery Evidence, and Operations Retention.

-- 1. Reproducible Delivery Packages (14A)
CREATE TABLE IF NOT EXISTS coding_delivery_packages (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES coding_jobs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  client_org_id TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  git_commit_sha TEXT NOT NULL,
  branch_name TEXT NOT NULL,
  package_rel_path TEXT NOT NULL,
  package_sha256 TEXT NOT NULL,
  package_bytes BIGINT NOT NULL,
  lockfile_present BOOLEAN NOT NULL DEFAULT FALSE,
  runtime_requirements_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  manifest_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  reproducible_build_verified BOOLEAN NOT NULL DEFAULT FALSE,
  reproducible_build_summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('ready', 'repro_verified', 'blocked')) DEFAULT 'ready',
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '30 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_coding_delivery_packages_lookup
  ON coding_delivery_packages (project_id, job_id, created_at DESC);

-- 2. Project-Scoped Deployment Targets (14B/14C)
-- Production targets remain disabled until explicitly authorized by an administrator.
CREATE TABLE IF NOT EXISTS deployment_targets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  client_org_id TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  provider_kind TEXT NOT NULL CHECK (provider_kind IN ('local_staging', 'configured_webhook')) DEFAULT 'local_staging',
  environment TEXT NOT NULL CHECK (environment IN ('staging', 'production')) DEFAULT 'staging',
  endpoint_url TEXT NOT NULL,
  encrypted_credential TEXT,
  key_iv TEXT,
  key_tag TEXT,
  secret_fingerprint TEXT,
  approved_config_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, environment, name)
);

CREATE INDEX IF NOT EXISTS idx_deployment_targets_scope
  ON deployment_targets (project_id, client_org_id, environment);

-- 3. Deterministic Releases & Approval Audit Trail (14B/14C/14D/14E)
CREATE TABLE IF NOT EXISTS coding_releases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  client_org_id TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES coding_jobs(id) ON DELETE CASCADE,
  delivery_package_id TEXT NOT NULL REFERENCES coding_delivery_packages(id) ON DELETE CASCADE,
  target_id TEXT NOT NULL REFERENCES deployment_targets(id) ON DELETE CASCADE,
  environment TEXT NOT NULL CHECK (environment IN ('staging', 'production')),
  git_commit_sha TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL,
  approved_config_sha256 TEXT NOT NULL,
  payload_digest_sha256 TEXT NOT NULL,
  requested_by TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  approved_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  approved_at TIMESTAMPTZ,
  executed_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  executed_at TIMESTAMPTZ,
  stopped_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  stopped_at TIMESTAMPTZ,
  rolled_back_from_release_id TEXT,
  previous_healthy_release_id TEXT,
  pipeline_stage TEXT NOT NULL CHECK (pipeline_stage IN (
    'proposed',
    'checks_passed',
    'awaiting_approval',
    'approved',
    'deploying',
    'smoke_testing',
    'deployed',
    'rolled_back',
    'stopped',
    'failed',
    'rejected',
    'blocked'
  )) DEFAULT 'awaiting_approval',
  checks_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  smoke_test_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  migration_plan_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  recovery_evidence_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  runtime_status_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  bounded_logs_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  alert_level TEXT NOT NULL CHECK (alert_level IN ('none', 'warning', 'critical')) DEFAULT 'none',
  alert_message TEXT,
  elapsed_ms INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_coding_releases_project
  ON coding_releases (project_id, client_org_id, environment, created_at DESC);

-- 4. Artifact, Preview & Sandbox Retention + Orphaned Resource Audit (14E)
CREATE TABLE IF NOT EXISTS coding_retention_runs (
  id TEXT PRIMARY KEY,
  actor_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
  expired_previews INTEGER NOT NULL DEFAULT 0,
  expired_packages INTEGER NOT NULL DEFAULT 0,
  expired_workspaces INTEGER NOT NULL DEFAULT 0,
  orphaned_resources_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  failed_cleanups_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  alert_level TEXT NOT NULL CHECK (alert_level IN ('none', 'warning', 'critical')) DEFAULT 'none',
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
