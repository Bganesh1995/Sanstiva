-- Phase 13: Project Boundaries (Internal vs Client), Isolated Development Databases,
-- Project-Scoped Secret References, and Dependency/License Audit Evidence.

-- 1. Explicit organization/client ownership on projects
ALTER TABLE projects
  ADD COLUMN IF NOT EXISTS organization_type TEXT NOT NULL DEFAULT 'internal'
    CHECK (organization_type IN ('internal', 'client')),
  ADD COLUMN IF NOT EXISTS client_org_id TEXT NOT NULL DEFAULT 'sanctiva-internal',
  ADD COLUMN IF NOT EXISTS client_org_name TEXT NOT NULL DEFAULT 'Sanctiva Internal';

CREATE INDEX IF NOT EXISTS idx_projects_org_scope
  ON projects (organization_type, client_org_id, owner_id);

-- 2. Bind documents & conversations explicitly to project/client boundaries when scoped
ALTER TABLE documents
  ADD COLUMN IF NOT EXISTS project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS client_org_id TEXT;

CREATE INDEX IF NOT EXISTS idx_documents_project_scope
  ON documents (project_id, client_org_id)
  WHERE project_id IS NOT NULL;

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS client_org_id TEXT;

CREATE INDEX IF NOT EXISTS idx_conversations_project_scope
  ON conversations (project_id, client_org_id)
  WHERE project_id IS NOT NULL;

-- 3. Project-isolated PostgreSQL development databases & restricted DB roles (13C)
CREATE TABLE IF NOT EXISTS project_dev_databases (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  client_org_id TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  db_name TEXT NOT NULL UNIQUE,
  db_role TEXT NOT NULL UNIQUE,
  encrypted_password TEXT NOT NULL,
  key_iv TEXT NOT NULL,
  key_tag TEXT NOT NULL,
  secret_fingerprint TEXT NOT NULL,
  is_disposable BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL CHECK (status IN ('provisioned', 'migrated', 'error', 'destroyed')) DEFAULT 'provisioned',
  last_migrated_version INTEGER NOT NULL DEFAULT 0,
  last_snapshot_path TEXT,
  last_snapshot_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_dev_dbs_project
  ON project_dev_databases (project_id, client_org_id);

-- 4. Versioned, inspectable development database migrations
CREATE TABLE IF NOT EXISTS project_dev_migrations (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  dev_db_id TEXT NOT NULL REFERENCES project_dev_databases(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  sql_up TEXT NOT NULL,
  sql_down TEXT,
  checksum_sha256 TEXT NOT NULL,
  destructive_ops_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  reversibility_assessment TEXT NOT NULL
    CHECK (reversibility_assessment IN ('safely_reversible', 'reversible_with_data_loss_risk', 'irreversible'))
    DEFAULT 'safely_reversible',
  dry_run_passed BOOLEAN NOT NULL DEFAULT FALSE,
  dry_run_summary TEXT,
  status TEXT NOT NULL CHECK (status IN ('draft', 'dry_run_passed', 'applied', 'rolled_back', 'failed')) DEFAULT 'draft',
  applied_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  applied_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (dev_db_id, version)
);

CREATE INDEX IF NOT EXISTS idx_project_dev_migrations_lookup
  ON project_dev_migrations (project_id, version ASC);

-- 5. Project-scoped runtime secret references (13D)
CREATE TABLE IF NOT EXISTS project_secret_references (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  client_org_id TEXT NOT NULL,
  env_key TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN ('dev_runtime', 'dev_db', 'integration_tool')) DEFAULT 'dev_runtime',
  encrypted_value TEXT NOT NULL,
  key_iv TEXT NOT NULL,
  key_tag TEXT NOT NULL,
  secret_fingerprint TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (project_id, env_key)
);

CREATE INDEX IF NOT EXISTS idx_project_secret_refs_project
  ON project_secret_references (project_id, client_org_id)
  WHERE revoked_at IS NULL;

-- 6. Dependency & license scanner evidence records (13D)
CREATE TABLE IF NOT EXISTS coding_dependency_audits (
  id TEXT PRIMARY KEY,
  job_id TEXT REFERENCES coding_jobs(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  client_org_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('evidence_clean', 'warnings_found', 'blocked')),
  findings_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  licenses_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  disclaimer TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_coding_dep_audits_project
  ON coding_dependency_audits (project_id, created_at DESC);
