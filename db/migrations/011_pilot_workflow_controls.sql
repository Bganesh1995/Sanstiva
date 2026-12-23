-- Phase 10F: Administrator-Controlled Limited Pilot Rollout Governance

CREATE TABLE IF NOT EXISTS pilot_workflow_rollouts (
  workflow_name TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  execution_engine TEXT NOT NULL CHECK (execution_engine IN ('langgraph', 'legacy', 'experimental')),
  pilot_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  pilot_scope TEXT NOT NULL CHECK (pilot_scope IN ('disabled', 'limited_pilot', 'experimental')) DEFAULT 'disabled',
  allowed_departments_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  allowed_employee_ids_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  pilot_checks_passed BOOLEAN NOT NULL DEFAULT FALSE,
  last_verified_at TIMESTAMPTZ,
  verification_summary_json JSONB,
  activated_by TEXT REFERENCES employees(id) ON DELETE SET NULL,
  activation_notes TEXT,
  activated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO pilot_workflow_rollouts (
  workflow_name, display_name, execution_engine,
  pilot_enabled, pilot_scope, allowed_departments_json, allowed_employee_ids_json,
  pilot_checks_passed, activation_notes
)
VALUES
  (
    'project_report_workflow',
    'LangGraph Project Report Workflow (project-report-v1)',
    'langgraph',
    FALSE,
    'disabled',
    '["engineering"]'::jsonb,
    '[]'::jsonb,
    FALSE,
    'Awaiting Phase 10F validation pass and explicit administrator pilot activation.'
  ),
  (
    'coordination_multi_agent_langgraph',
    'LangGraph Multi-Agent Coordination (Experimental)',
    'experimental',
    FALSE,
    'experimental',
    '[]'::jsonb,
    '[]'::jsonb,
    FALSE,
    'Multi-agent coordination continues using CoordinatorEngine (Phase 7); LangGraph migration remains experimental/disabled.'
  )
ON CONFLICT (workflow_name) DO NOTHING;
