import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";

export interface PilotWorkflowRolloutRecord {
  workflowName: string;
  displayName: string;
  executionEngine: "langgraph" | "legacy" | "experimental";
  pilotEnabled: boolean;
  pilotScope: "disabled" | "limited_pilot" | "experimental";
  allowedDepartments: string[];
  allowedEmployeeIds: string[];
  pilotChecksPassed: boolean;
  lastVerifiedAt: string | null;
  verificationSummary: Record<string, unknown> | null;
  activatedBy: string | null;
  activationNotes: string | null;
  activatedAt: string | null;
  updatedAt: string;
}

interface DbPilotRow {
  workflow_name: string;
  display_name: string;
  execution_engine: "langgraph" | "legacy" | "experimental";
  pilot_enabled: boolean;
  pilot_scope: "disabled" | "limited_pilot" | "experimental";
  allowed_departments_json: unknown;
  allowed_employee_ids_json: unknown;
  pilot_checks_passed: boolean;
  last_verified_at: Date | string | null;
  verification_summary_json: Record<string, unknown> | null;
  activated_by: string | null;
  activation_notes: string | null;
  activated_at: Date | string | null;
  updated_at: Date | string;
}

function toOptIso(v: Date | string | null | undefined): string | null {
  return v instanceof Date ? v.toISOString() : v ? String(v) : null;
}

function toStringArray(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    : [];
}

function mapPilotRow(row: DbPilotRow): PilotWorkflowRolloutRecord {
  return {
    workflowName: row.workflow_name,
    displayName: row.display_name,
    executionEngine: row.execution_engine,
    pilotEnabled: Boolean(row.pilot_enabled),
    pilotScope: row.pilot_scope,
    allowedDepartments: toStringArray(row.allowed_departments_json),
    allowedEmployeeIds: toStringArray(row.allowed_employee_ids_json),
    pilotChecksPassed: Boolean(row.pilot_checks_passed),
    lastVerifiedAt: toOptIso(row.last_verified_at),
    verificationSummary: row.verification_summary_json ?? null,
    activatedBy: row.activated_by,
    activationNotes: row.activation_notes,
    activatedAt: toOptIso(row.activated_at),
    updatedAt: toOptIso(row.updated_at) ?? new Date().toISOString(),
  };
}

export async function listPilotWorkflowRollouts(): Promise<PilotWorkflowRolloutRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbPilotRow>(
    `SELECT * FROM pilot_workflow_rollouts ORDER BY workflow_name ASC`
  );
  return res.rows.map(mapPilotRow);
}

export async function getPilotWorkflowRollout(
  workflowName: string
): Promise<PilotWorkflowRolloutRecord | null> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbPilotRow>(
    `SELECT * FROM pilot_workflow_rollouts WHERE workflow_name = $1 LIMIT 1`,
    [workflowName]
  );
  return res.rows[0] ? mapPilotRow(res.rows[0]) : null;
}

export async function recordPilotVerificationOutcome(input: {
  actor: AuthenticatedEmployee;
  workflowName: string;
  passed: boolean;
  summary: Record<string, unknown>;
}): Promise<PilotWorkflowRolloutRecord | null> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbPilotRow>(
    `UPDATE pilot_workflow_rollouts
     SET pilot_checks_passed = $2,
         last_verified_at = NOW(),
         verification_summary_json = $3::jsonb,
         updated_at = NOW()
     WHERE workflow_name = $1
     RETURNING *`,
    [input.workflowName, input.passed, JSON.stringify(input.summary)]
  );
  if (!res.rows[0]) return null;

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "pilot.verification_recorded",
    resourceType: "system",
    resourceId: `pilot:${input.workflowName}`,
    decision: input.passed ? "allow" : "deny",
    reason: `Recorded Phase 10F readiness verification (${input.passed ? "PASSED" : "FAILED"}) for ${input.workflowName}.`,
  });

  return mapPilotRow(res.rows[0]);
}

export async function setPilotWorkflowActivation(input: {
  actor: AuthenticatedEmployee;
  workflowName: string;
  enable: boolean;
  allowedDepartments?: string[];
  allowedEmployeeIds?: string[];
  notes?: string;
}): Promise<
  | { ok: true; rollout: PilotWorkflowRolloutRecord }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  await ensureDatabaseSchema();
  const existing = await getPilotWorkflowRollout(input.workflowName);
  if (!existing) {
    return {
      ok: false,
      status: 404,
      error: `Workflow rollout "${input.workflowName}" not found.`,
    };
  }

  if (existing.executionEngine === "experimental") {
    return {
      ok: false,
      status: 409,
      error: `Workflow "${input.workflowName}" is marked experimental and cannot be enabled for pilot execution.`,
    };
  }

  if (input.enable && !existing.pilotChecksPassed) {
    return {
      ok: false,
      status: 409,
      error: `Cannot activate "${input.workflowName}" for pilot: required verification checks have not passed yet.`,
    };
  }

  const depts =
    input.allowedDepartments !== undefined
      ? input.allowedDepartments.map((d) => d.trim().toLowerCase()).filter(Boolean)
      : existing.allowedDepartments;
  const empIds =
    input.allowedEmployeeIds !== undefined
      ? input.allowedEmployeeIds.map((e) => e.trim()).filter(Boolean)
      : existing.allowedEmployeeIds;

  const upd = await dbQuery<DbPilotRow>(
    `UPDATE pilot_workflow_rollouts
     SET pilot_enabled = $2,
         pilot_scope = CASE WHEN $2 THEN 'limited_pilot' ELSE 'disabled' END,
         allowed_departments_json = $3::jsonb,
         allowed_employee_ids_json = $4::jsonb,
         activated_by = CASE WHEN $2 THEN $5 ELSE activated_by END,
         activated_at = CASE WHEN $2 THEN NOW() ELSE activated_at END,
         activation_notes = COALESCE(NULLIF($6, ''), activation_notes),
         updated_at = NOW()
     WHERE workflow_name = $1
     RETURNING *`,
    [
      input.workflowName,
      input.enable,
      JSON.stringify(depts),
      JSON.stringify(empIds),
      input.actor.id,
      (input.notes ?? "").trim().slice(0, 400),
    ]
  );

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: input.enable ? "pilot.workflow_activated" : "pilot.workflow_disabled",
    resourceType: "system",
    resourceId: `pilot:${input.workflowName}`,
    decision: "allow",
    reason: input.enable
      ? `Administrator activated "${input.workflowName}" for limited pilot (depts=${depts.join(",") || "all"}).`
      : `Administrator disabled "${input.workflowName}" pilot (rolled back to legacy executor).`,
    metadata: { allowedDepartments: depts, allowedEmployeeIds: empIds },
  });

  return { ok: true, rollout: mapPilotRow(upd.rows[0]) };
}

export function isActorInPilotScope(input: {
  rollout: PilotWorkflowRolloutRecord;
  actorId: string;
  actorDepartment: string | null | undefined;
}): boolean {
  if (!input.rollout.pilotEnabled || input.rollout.pilotScope !== "limited_pilot") {
    return false;
  }
  const hasEmpList = input.rollout.allowedEmployeeIds.length > 0;
  const hasDeptList = input.rollout.allowedDepartments.length > 0;
  if (!hasEmpList && !hasDeptList) return true;
  if (hasEmpList && input.rollout.allowedEmployeeIds.includes(input.actorId)) {
    return true;
  }
  if (
    hasDeptList &&
    input.actorDepartment &&
    input.rollout.allowedDepartments.includes(input.actorDepartment.toLowerCase())
  ) {
    return true;
  }
  return false;
}
