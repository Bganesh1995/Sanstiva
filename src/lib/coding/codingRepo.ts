import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";
import { getCodingRuntimeConfig } from "@/lib/config";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import {
  resolveWorkspaceAbsoluteRoot,
  restoreWorkspaceToRevisionCommit,
} from "./workspace";
import type {
  CodingAcceptanceCriterion,
  CodingDeliveryStatus,
  CodingExecutionEvidence,
  CodingJobEventRecord,
  CodingJobRecord,
  CodingJobState,
  CodingPreviewRecord,
  CodingProposedPlan,
  CodingRequirementItem,
  CodingWorkspaceRecord,
} from "./types";

interface DbCodingWorkspaceRow {
  id: string;
  project_id: string;
  owner_id: string;
  client_org: string;
  workspace_rel_path: string;
  template_stack: string;
  base_git_commit: string | null;
  head_git_commit: string | null;
  source_type?: CodingWorkspaceRecord["sourceType"];
  source_repo_url?: string | null;
  source_ref?: string | null;
  working_branch?: string;
  preserved_dirty_commit?: string | null;
  protected_baseline_sha?: string | null;
  guidance_summary_json?: CodingWorkspaceRecord["guidanceSummary"];
  status: CodingWorkspaceRecord["status"];
  expires_at: Date | string;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DbCodingJobRow {
  id: string;
  task_id: string | null;
  thread_id: string;
  employee_id: string;
  project_id: string;
  workspace_id: string | null;
  client_org: string;
  prompt_version: number;
  model_id: string | null;
  routing_decision_id: string | null;
  state: CodingJobState;
  user_prompt: string;
  clarification_question: string | null;
  clarification_answer: string | null;
  requirements_json: CodingRequirementItem[];
  acceptance_criteria_json: CodingAcceptanceCriterion[];
  proposed_plan_json: CodingProposedPlan | Record<string, never>;
  execution_evidence_json: Partial<CodingExecutionEvidence>;
  delivery_status_json: Partial<CodingDeliveryStatus>;
  workflow_version: string;
  checkpoint_count: number;
  repair_attempt: number;
  max_repairs: number;
  iteration_count: number;
  max_iterations: number;
  cancel_requested: boolean;
  cancelled_by: string | null;
  error_message: string | null;
  git_revision_start: string | null;
  git_revision_end: string | null;
  source_type?: "scaffold" | "git_import" | "archive_upload";
  working_branch?: string;
  active_revision_id?: string | null;
  protected_review_required?: boolean;
  protected_review_status?: "not_needed" | "pending" | "approved" | "rejected";
  protected_reviewed_by?: string | null;
  protected_reviewed_at?: Date | string | null;
  protected_paths_touched_json?: Array<{ relPath: string; category: string; changeType: string }>;
  test_tamper_detected?: boolean;
  secret_scan_status?: "unscanned" | "clean" | "blocked";
  evidence_valid?: boolean;
  created_at: Date | string;
  updated_at: Date | string;
  completed_at: Date | string | null;
}

interface DbCodingEventRow {
  id: string | number;
  job_id: string;
  actor_id: string | null;
  event_type: string;
  state: CodingJobState;
  step_name: string | null;
  message: string;
  payload_json: Record<string, unknown>;
  created_at: Date | string;
}

interface DbCodingPreviewRow {
  id: string;
  job_id: string;
  workspace_id: string;
  project_id: string;
  owner_id: string;
  status: CodingPreviewRecord["status"];
  target_host: string | null;
  target_port: number | null;
  preview_url: string;
  container_id: string | null;
  blocker_reason: string | null;
  expires_at: Date | string;
  last_accessed_at: Date | string | null;
  stopped_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function toOptIso(val: Date | string | null | undefined): string | null {
  return val instanceof Date ? val.toISOString() : val ? String(val) : null;
}

export function mapWorkspaceRow(row: DbCodingWorkspaceRow): CodingWorkspaceRecord {
  return {
    id: row.id,
    projectId: row.project_id,
    ownerId: row.owner_id,
    clientOrg: row.client_org,
    workspaceRelPath: row.workspace_rel_path,
    templateStack: row.template_stack,
    baseGitCommit: row.base_git_commit,
    headGitCommit: row.head_git_commit,
    sourceType: row.source_type ?? "scaffold",
    sourceRepoUrl: row.source_repo_url ?? null,
    sourceRef: row.source_ref ?? null,
    workingBranch: row.working_branch ?? "main",
    preservedDirtyCommit: row.preserved_dirty_commit ?? null,
    protectedBaselineSha: row.protected_baseline_sha ?? null,
    guidanceSummary: row.guidance_summary_json ?? null,
    status: row.status,
    expiresAt: toIso(row.expires_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapCodingJobRow(row: DbCodingJobRow): CodingJobRecord {
  const ev = row.execution_evidence_json ?? {};
  const del = row.delivery_status_json ?? {};
  const planObj =
    row.proposed_plan_json &&
    typeof row.proposed_plan_json === "object" &&
    "summary" in row.proposed_plan_json
      ? (row.proposed_plan_json as CodingProposedPlan)
      : null;

  return {
    id: row.id,
    taskId: row.task_id,
    threadId: row.thread_id,
    employeeId: row.employee_id,
    projectId: row.project_id,
    workspaceId: row.workspace_id,
    clientOrg: row.client_org,
    promptVersion: Number(row.prompt_version ?? 1),
    modelId: row.model_id,
    routingDecisionId: row.routing_decision_id,
    state: row.state,
    userPrompt: row.user_prompt,
    clarificationQuestion: row.clarification_question,
    clarificationAnswer: row.clarification_answer,
    requirements: Array.isArray(row.requirements_json) ? row.requirements_json : [],
    acceptanceCriteria: Array.isArray(row.acceptance_criteria_json)
      ? row.acceptance_criteria_json
      : [],
    proposedPlan: planObj,
    executionEvidence: {
      changedFiles: Array.isArray(ev.changedFiles) ? ev.changedFiles : [],
      diffStat: typeof ev.diffStat === "string" ? ev.diffStat : "",
      gitRevisionStart: ev.gitRevisionStart ?? row.git_revision_start ?? null,
      gitRevisionEnd: ev.gitRevisionEnd ?? row.git_revision_end ?? null,
      sourceRepoUrl: ev.sourceRepoUrl ?? null,
      sourceRef: ev.sourceRef ?? null,
      commands: Array.isArray(ev.commands) ? ev.commands : [],
      toolCalls: Array.isArray(ev.toolCalls) ? ev.toolCalls : [],
      repairAttempts: Number(ev.repairAttempts ?? row.repair_attempt ?? 0),
      sandboxBackend: ev.sandboxBackend ?? "docker_vm",
      sandboxExecutionEnabled: Boolean(ev.sandboxExecutionEnabled ?? false),
      sandboxBlockerReason: ev.sandboxBlockerReason ?? null,
      lastError: ev.lastError ?? row.error_message ?? null,
    },
    deliveryStatus: {
      summaryMarkdown: typeof del.summaryMarkdown === "string" ? del.summaryMarkdown : "",
      readyForReview: Boolean(del.readyForReview ?? false),
      meetsAcceptanceCriteria: Boolean(del.meetsAcceptanceCriteria ?? false),
      partialWorkPreserved: Boolean(del.partialWorkPreserved ?? false),
      followUpCount: Number(del.followUpCount ?? 0),
      deliveredAt: del.deliveredAt ?? null,
    },
    workflowVersion: row.workflow_version,
    checkpointCount: Number(row.checkpoint_count ?? 0),
    repairAttempt: Number(row.repair_attempt ?? 0),
    maxRepairs: Number(row.max_repairs ?? 2),
    iterationCount: Number(row.iteration_count ?? 0),
    maxIterations: Number(row.max_iterations ?? 10),
    cancelRequested: Boolean(row.cancel_requested),
    cancelledBy: row.cancelled_by,
    errorMessage: row.error_message,
    gitRevisionStart: row.git_revision_start,
    gitRevisionEnd: row.git_revision_end,
    sourceType: row.source_type ?? "scaffold",
    workingBranch: row.working_branch ?? "main",
    activeRevisionId: row.active_revision_id ?? null,
    protectedReviewRequired: Boolean(row.protected_review_required ?? false),
    protectedReviewStatus: row.protected_review_status ?? "not_needed",
    protectedReviewedBy: row.protected_reviewed_by ?? null,
    protectedReviewedAt: toOptIso(row.protected_reviewed_at),
    protectedPathsTouched: Array.isArray(row.protected_paths_touched_json)
      ? row.protected_paths_touched_json
      : [],
    testTamperDetected: Boolean(row.test_tamper_detected ?? false),
    secretScanStatus: row.secret_scan_status ?? "unscanned",
    evidenceValid: Boolean(row.evidence_valid ?? true),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    completedAt: toOptIso(row.completed_at),
  };
}

export function mapPreviewRow(row: DbCodingPreviewRow): CodingPreviewRecord {
  return {
    id: row.id,
    jobId: row.job_id,
    workspaceId: row.workspace_id,
    projectId: row.project_id,
    ownerId: row.owner_id,
    status: row.status,
    targetHost: row.target_host,
    targetPort: row.target_port !== null ? Number(row.target_port) : null,
    previewUrl: row.preview_url,
    containerId: row.container_id,
    blockerReason: row.blocker_reason,
    expiresAt: toIso(row.expires_at),
    lastAccessedAt: toOptIso(row.last_accessed_at),
    stoppedAt: toOptIso(row.stopped_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function recordCodingJobEvent(input: {
  jobId: string;
  actorId?: string | null;
  eventType: string;
  state: CodingJobState;
  stepName?: string | null;
  message: string;
  payload?: Record<string, unknown>;
}): Promise<void> {
  await ensureDatabaseSchema();
  await dbQuery(
    `INSERT INTO coding_job_events (job_id, actor_id, event_type, state, step_name, message, payload_json)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
    [
      input.jobId,
      input.actorId ?? null,
      input.eventType,
      input.state,
      input.stepName ?? null,
      input.message,
      JSON.stringify(input.payload ?? {}),
    ]
  );
}

export async function createCodingJob(input: {
  actor: AuthenticatedEmployee;
  projectId: string;
  userPrompt: string;
  clientOrg?: string;
  preferredModelId?: string | null;
  sourceType?: "scaffold" | "git_import" | "archive_upload";
  sourceRepoUrl?: string | null;
  sourceRef?: string | null;
  preInitializedWorkspace?: {
    workspaceId: string;
    workspaceRelPath: string;
    baseGitCommit: string;
    workingBranch: string;
    guidanceSummary: CodingWorkspaceRecord["guidanceSummary"];
  } | null;
  maxTotalTokens?: number;
  maxDurationMs?: number;
}): Promise<
  | { ok: true; job: CodingJobRecord }
  | { ok: false; status: 400 | 403 | 404; error: string }
> {
  await ensureDatabaseSchema();
  const prompt = input.userPrompt.trim();
  if (prompt.length < 4 || prompt.length > 6000) {
    return {
      ok: false,
      status: 400,
      error: "Coding prompt must be 4-6000 characters.",
    };
  }

  const projectAuth = await getAuthorizedProject(input.actor, input.projectId, "write");
  if (!projectAuth.ok) {
    return projectAuth;
  }

  const jobId = `cjob_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const taskId = `task_code_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const threadId = `cg_${jobId}`;
  // Derive organization/client boundary strictly from authoritative PostgreSQL project record
  // unless internal project optionally tags a departmental sub-namespace.
  const projectRow = projectAuth.data.project;
  const clientOrg =
    projectRow.organizationType === "client"
      ? projectRow.clientOrgId
      : input.clientOrg?.trim().slice(0, 80) ||
        projectRow.department ||
        input.actor.department ||
        "internal";
  const sourceType = input.sourceType ?? "scaffold";
  const workingBranch =
    input.preInitializedWorkspace?.workingBranch || `sanctiva/${jobId}`;

  const promptRes = await dbQuery<{ published_version: number | null }>(
    `SELECT published_version FROM prompt_templates WHERE role_key = 'developer'`
  );
  const promptVersion = promptRes.rows[0]?.published_version ?? 1;

  const pool = getPgPool();
  const client = await pool.connect();
  let createdRow: DbCodingJobRow;
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO tasks (
        id, project_id, owner_id, assigned_agent, title, description,
        status, visibility, department, max_total_tokens, max_steps, max_duration_ms,
        execution_mode, model_id, langgraph_thread_id, workflow_version
      ) VALUES ($1,$2,$3,'developer',$4,$5,'queued','private',$6,$7,24,$8,'durable_worker',$9,$10,'coding-v1')`,
      [
        taskId,
        input.projectId,
        input.actor.id,
        `Coding Job: ${prompt.slice(0, 80)}`,
        prompt.slice(0, 1000),
        input.actor.department,
        input.maxTotalTokens ?? 24_000,
        input.maxDurationMs ?? 300_000,
        input.preferredModelId ?? null,
        threadId,
      ]
    );

    if (input.preInitializedWorkspace) {
      const pre = input.preInitializedWorkspace;
      await client.query(
        `INSERT INTO coding_workspaces (
          id, project_id, owner_id, client_org, workspace_rel_path,
          base_git_commit, head_git_commit, source_type, source_repo_url, source_ref,
          working_branch, guidance_summary_json
        ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11::jsonb)`,
        [
          pre.workspaceId,
          input.projectId,
          input.actor.id,
          clientOrg,
          pre.workspaceRelPath,
          pre.baseGitCommit,
          sourceType,
          input.sourceRepoUrl ?? null,
          input.sourceRef ?? null,
          workingBranch,
          JSON.stringify(pre.guidanceSummary ?? {}),
        ]
      );
    }

    const jobRes = await client.query<DbCodingJobRow>(
      `INSERT INTO coding_jobs (
        id, task_id, thread_id, employee_id, project_id, workspace_id, client_org,
        prompt_version, model_id, state, user_prompt,
        requirements_json, acceptance_criteria_json, proposed_plan_json,
        execution_evidence_json, delivery_status_json,
        source_type, working_branch, git_revision_start
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,'queued',$10,
        $11::jsonb,'[]'::jsonb,'{}'::jsonb,$12::jsonb,'{}'::jsonb,
        $13,$14,$15
      ) RETURNING *`,
      [
        jobId,
        taskId,
        threadId,
        input.actor.id,
        input.projectId,
        input.preInitializedWorkspace?.workspaceId ?? null,
        clientOrg,
        promptVersion,
        input.preferredModelId ?? null,
        prompt,
        JSON.stringify([
          {
            id: "req-1",
            description: prompt,
            priority: "must",
            source: "user_prompt",
          },
        ]),
        JSON.stringify({
          sourceRepoUrl: input.sourceRepoUrl ?? null,
          sourceRef: input.sourceRef ?? null,
        }),
        sourceType,
        workingBranch,
        input.preInitializedWorkspace?.baseGitCommit ?? null,
      ]
    );
    createdRow = jobRes.rows[0];

    await client.query(
      `INSERT INTO coding_job_queue (job_id, employee_id, status, max_attempts)
       VALUES ($1,$2,'queued',3)`,
      [jobId, input.actor.id]
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await recordCodingJobEvent({
    jobId,
    actorId: input.actor.id,
    eventType: "job_queued",
    state: "queued",
    stepName: "queue",
    message: `Coding job queued for project "${projectAuth.data.project.name}".`,
    payload: { taskId, threadId, clientOrg },
  });

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "coding.job_created",
    resourceType: "coding_job",
    resourceId: jobId,
    decision: "allow",
    reason: `Created coding job for project ${input.projectId}.`,
    metadata: { taskId, threadId },
  });

  return { ok: true, job: mapCodingJobRow(createdRow) };
}

export async function getAuthorizedCodingJob(
  actor: AuthenticatedEmployee,
  jobId: string,
  requiredPermission: "read" | "write" = "read"
): Promise<
  | {
      ok: true;
      job: CodingJobRecord;
      workspace: CodingWorkspaceRecord | null;
      preview: CodingPreviewRecord | null;
      events: CodingJobEventRecord[];
    }
  | { ok: false; status: 403 | 404; error: string }
> {
  await ensureDatabaseSchema();
  const jobRes = await dbQuery<DbCodingJobRow>(
    `SELECT * FROM coding_jobs WHERE id = $1 LIMIT 1`,
    [jobId]
  );
  const row = jobRes.rows[0];
  if (!row) {
    return { ok: false, status: 404, error: "Coding job not found." };
  }

  // Strict server-side ownership & project ACL check
  if (row.employee_id !== actor.id && actor.role !== "admin") {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: `coding.job_${requiredPermission}`,
      resourceType: "coding_job",
      resourceId: jobId,
      decision: "deny",
      reason: "Employee does not own this coding job or workspace thread.",
    });
    return {
      ok: false,
      status: 403,
      error: "Access denied: coding job and LangGraph thread belong to another employee.",
    };
  }

  const projAuth = await getAuthorizedProject(actor, row.project_id, requiredPermission);
  if (!projAuth.ok) {
    return { ok: false, status: projAuth.status === 404 ? 404 : 403, error: projAuth.error };
  }

  const [wsRes, prvRes, evRes] = await Promise.all([
    row.workspace_id
      ? dbQuery<DbCodingWorkspaceRow>(
          `SELECT * FROM coding_workspaces WHERE id = $1 LIMIT 1`,
          [row.workspace_id]
        )
      : Promise.resolve({ rows: [] as DbCodingWorkspaceRow[] }),
    dbQuery<DbCodingPreviewRow>(
      `SELECT * FROM coding_previews WHERE job_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [jobId]
    ),
    dbQuery<DbCodingEventRow>(
      `SELECT * FROM coding_job_events WHERE job_id = $1 ORDER BY id ASC LIMIT 200`,
      [jobId]
    ),
  ]);

  return {
    ok: true,
    job: mapCodingJobRow(row),
    workspace: wsRes.rows[0] ? mapWorkspaceRow(wsRes.rows[0]) : null,
    preview: prvRes.rows[0] ? mapPreviewRow(prvRes.rows[0]) : null,
    events: evRes.rows.map((e) => ({
      id: Number(e.id),
      jobId: e.job_id,
      actorId: e.actor_id,
      eventType: e.event_type,
      state: e.state,
      stepName: e.step_name,
      message: e.message,
      payload: e.payload_json ?? {},
      createdAt: toIso(e.created_at),
    })),
  };
}

export async function listCodingJobsForProject(
  actor: AuthenticatedEmployee,
  projectId?: string | null
): Promise<CodingJobRecord[]> {
  await ensureDatabaseSchema();
  if (projectId) {
    const auth = await getAuthorizedProject(actor, projectId, "read");
    if (!auth.ok) return [];
    const res = await dbQuery<DbCodingJobRow>(
      `SELECT * FROM coding_jobs
       WHERE project_id = $1 AND ($2 = 'admin' OR employee_id = $3)
       ORDER BY updated_at DESC LIMIT 50`,
      [projectId, actor.role, actor.id]
    );
    return res.rows.map(mapCodingJobRow);
  }

  const res = await dbQuery<DbCodingJobRow>(
    `SELECT * FROM coding_jobs
     WHERE ($1 = 'admin' OR employee_id = $2)
     ORDER BY updated_at DESC LIMIT 50`,
    [actor.role, actor.id]
  );
  return res.rows.map(mapCodingJobRow);
}

export async function ensureWorkspaceRecordForJob(input: {
  jobId: string;
  projectId: string;
  ownerId: string;
  clientOrg: string;
  workspaceRelPath: string;
  baseGitCommit: string;
  sourceType?: "scaffold" | "git_import" | "archive_upload";
  sourceRepoUrl?: string | null;
  sourceRef?: string | null;
  workingBranch?: string;
  preservedDirtyCommit?: string | null;
  guidanceSummary?: CodingWorkspaceRecord["guidanceSummary"];
}): Promise<CodingWorkspaceRecord> {
  await ensureDatabaseSchema();
  const existing = await dbQuery<DbCodingWorkspaceRow>(
    `SELECT w.*
     FROM coding_workspaces w
     JOIN coding_jobs j ON j.workspace_id = w.id
     WHERE j.id = $1
     LIMIT 1`,
    [input.jobId]
  );
  if (existing.rows[0]) {
    return mapWorkspaceRow(existing.rows[0]);
  }

  const wsId = `cws_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
  const pool = getPgPool();
  const client = await pool.connect();
  let row: DbCodingWorkspaceRow;
  try {
    await client.query("BEGIN");
    const ins = await client.query<DbCodingWorkspaceRow>(
      `INSERT INTO coding_workspaces (
        id, project_id, owner_id, client_org, workspace_rel_path,
        base_git_commit, head_git_commit, source_type, source_repo_url, source_ref,
        working_branch, preserved_dirty_commit, guidance_summary_json
      ) VALUES ($1,$2,$3,$4,$5,$6,$6,$7,$8,$9,$10,$11,$12::jsonb) RETURNING *`,
      [
        wsId,
        input.projectId,
        input.ownerId,
        input.clientOrg,
        input.workspaceRelPath,
        input.baseGitCommit,
        input.sourceType ?? "scaffold",
        input.sourceRepoUrl ?? null,
        input.sourceRef ?? null,
        input.workingBranch ?? `sanctiva/${input.jobId}`,
        input.preservedDirtyCommit ?? null,
        JSON.stringify(input.guidanceSummary ?? {}),
      ]
    );
    row = ins.rows[0];
    await client.query(
      `UPDATE coding_jobs
       SET workspace_id = $2,
           working_branch = COALESCE($4, working_branch),
           git_revision_start = COALESCE(git_revision_start, $3),
           updated_at = NOW()
       WHERE id = $1`,
      [input.jobId, wsId, input.baseGitCommit, input.workingBranch ?? null]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
  return mapWorkspaceRow(row);
}

export async function updateCodingJobProgress(input: {
  jobId: string;
  state?: CodingJobState;
  modelId?: string | null;
  routingDecisionId?: string | null;
  clarificationQuestion?: string | null;
  requirements?: CodingRequirementItem[];
  acceptanceCriteria?: CodingAcceptanceCriterion[];
  proposedPlan?: CodingProposedPlan | null;
  executionEvidence?: CodingExecutionEvidence;
  deliveryStatus?: CodingDeliveryStatus;
  repairAttempt?: number;
  iterationCount?: number;
  checkpointIncrement?: number;
  gitRevisionEnd?: string | null;
  errorMessage?: string | null;
  completed?: boolean;
}): Promise<void> {
  await ensureDatabaseSchema();
  await dbQuery(
    `UPDATE coding_jobs
     SET state = COALESCE($2, state),
         model_id = COALESCE($3, model_id),
         routing_decision_id = COALESCE($4, routing_decision_id),
         clarification_question = CASE WHEN $5::boolean THEN $6 ELSE clarification_question END,
         requirements_json = COALESCE($7::jsonb, requirements_json),
         acceptance_criteria_json = COALESCE($8::jsonb, acceptance_criteria_json),
         proposed_plan_json = COALESCE($9::jsonb, proposed_plan_json),
         execution_evidence_json = COALESCE($10::jsonb, execution_evidence_json),
         delivery_status_json = COALESCE($11::jsonb, delivery_status_json),
         repair_attempt = COALESCE($12, repair_attempt),
         iteration_count = COALESCE($13, iteration_count),
         checkpoint_count = checkpoint_count + COALESCE($14, 0),
         git_revision_end = COALESCE($15, git_revision_end),
         error_message = CASE WHEN $16::boolean THEN $17 ELSE error_message END,
         completed_at = CASE WHEN $18::boolean THEN NOW() ELSE completed_at END,
         updated_at = NOW()
     WHERE id = $1`,
    [
      input.jobId,
      input.state ?? null,
      input.modelId ?? null,
      input.routingDecisionId ?? null,
      input.clarificationQuestion !== undefined,
      input.clarificationQuestion ?? null,
      input.requirements ? JSON.stringify(input.requirements) : null,
      input.acceptanceCriteria ? JSON.stringify(input.acceptanceCriteria) : null,
      input.proposedPlan ? JSON.stringify(input.proposedPlan) : null,
      input.executionEvidence ? JSON.stringify(input.executionEvidence) : null,
      input.deliveryStatus ? JSON.stringify(input.deliveryStatus) : null,
      input.repairAttempt ?? null,
      input.iterationCount ?? null,
      input.checkpointIncrement ?? 0,
      input.gitRevisionEnd ?? null,
      input.errorMessage !== undefined,
      input.errorMessage ?? null,
      Boolean(input.completed),
    ]
  );
}

export async function submitClarificationAndRequeue(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  answer: string;
}): Promise<{ ok: true; job: CodingJobRecord } | { ok: false; status: 400 | 403 | 404 | 409; error: string }> {
  const answer = input.answer.trim();
  if (answer.length < 2 || answer.length > 4000) {
    return { ok: false, status: 400, error: "Clarification answer must be 2-4000 characters." };
  }

  const auth = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!auth.ok) return auth;
  if (auth.job.state !== "clarifying") {
    return {
      ok: false,
      status: 409,
      error: `Job is in "${auth.job.state}" state and is not waiting for clarification.`,
    };
  }

  const nextReqs: CodingRequirementItem[] = [
    ...auth.job.requirements,
    {
      id: `req-${auth.job.requirements.length + 1}`,
      description: `Clarification: ${answer}`,
      priority: "must",
      source: "clarification",
    },
  ];

  const pool = getPgPool();
  const client = await pool.connect();
  let updated: DbCodingJobRow;
  try {
    await client.query("BEGIN");
    const res = await client.query<DbCodingJobRow>(
      `UPDATE coding_jobs
       SET state = 'queued',
           clarification_answer = $2,
           requirements_json = $3::jsonb,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [input.jobId, answer, JSON.stringify(nextReqs)]
    );
    updated = res.rows[0];
    await client.query(
      `UPDATE coding_job_queue
       SET status = 'queued',
           available_at = NOW(),
           lease_owner = NULL,
           lease_expires_at = NULL,
           updated_at = NOW()
       WHERE job_id = $1`,
      [input.jobId]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await recordCodingJobEvent({
    jobId: input.jobId,
    actorId: input.actor.id,
    eventType: "clarification_answered",
    state: "queued",
    stepName: "resume",
    message: "Employee provided clarification; re-queued coding job.",
  });

  return { ok: true, job: mapCodingJobRow(updated) };
}

export async function submitFollowupIteration(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  followupPrompt: string;
  linkedPreviewId?: string | null;
}): Promise<{ ok: true; job: CodingJobRecord } | { ok: false; status: 400 | 403 | 404 | 409; error: string }> {
  const prompt = input.followupPrompt.trim();
  if (prompt.length < 4 || prompt.length > 4000) {
    return { ok: false, status: 400, error: "Follow-up instruction must be 4-4000 characters." };
  }
  const auth = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!auth.ok) return auth;
  if (
    auth.job.state === "queued" ||
    auth.job.state === "building" ||
    auth.job.state === "testing"
  ) {
    return { ok: false, status: 409, error: "Job is already actively executing." };
  }

  const linkedPreviewId = input.linkedPreviewId?.trim() || auth.preview?.id || null;
  if (linkedPreviewId && auth.preview && auth.preview.id !== linkedPreviewId) {
    return {
      ok: false,
      status: 409,
      error: "Provided previewId does not belong to this coding job/project.",
    };
  }

  const nextReqs: CodingRequirementItem[] = [
    ...auth.job.requirements,
    {
      id: `req-${auth.job.requirements.length + 1}`,
      description: `Follow-up: ${prompt}`,
      priority: "must",
      source: "followup",
    },
  ];
  const nextFollowCount = auth.job.deliveryStatus.followUpCount + 1;

  const pool = getPgPool();
  const client = await pool.connect();
  let updated: DbCodingJobRow;
  try {
    await client.query("BEGIN");
    // Invalidate outdated evidence whenever follow-up changes are requested
    await client.query(
      `UPDATE coding_workspace_revisions SET evidence_valid = FALSE, updated_at = NOW() WHERE job_id = $1`,
      [input.jobId]
    );
    await client.query(
      `UPDATE coding_browser_verifications SET evidence_valid = FALSE WHERE job_id = $1`,
      [input.jobId]
    );
    const res = await client.query<DbCodingJobRow>(
      `UPDATE coding_jobs
       SET state = 'queued',
           user_prompt = $2,
           requirements_json = $3::jsonb,
           repair_attempt = 0,
           evidence_valid = FALSE,
           delivery_status_json = jsonb_set(delivery_status_json, '{followUpCount}', to_jsonb($4::int), true),
           error_message = NULL,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [
        input.jobId,
        `${auth.job.userPrompt}\n\nFollow-up change request #${nextFollowCount}: ${prompt}`,
        JSON.stringify(nextReqs),
        nextFollowCount,
      ]
    );
    updated = res.rows[0];
    await client.query(
      `UPDATE coding_job_queue
       SET status = 'queued',
           attempt_count = 0,
           available_at = NOW(),
           lease_owner = NULL,
           lease_expires_at = NULL,
           error_message = NULL,
           updated_at = NOW()
       WHERE job_id = $1`,
      [input.jobId]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }

  await recordCodingJobEvent({
    jobId: input.jobId,
    actorId: input.actor.id,
    eventType: "followup_queued",
    state: "queued",
    stepName: "followup",
    message: `Queued follow-up iteration #${nextFollowCount}.`,
  });

  return { ok: true, job: mapCodingJobRow(updated) };
}

export async function requestCancelCodingJob(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
}): Promise<{ ok: true; job: CodingJobRecord } | { ok: false; status: 403 | 404 | 409; error: string }> {
  const auth = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!auth.ok) return auth;
  if (
    auth.job.state === "completed" ||
    auth.job.state === "failed" ||
    auth.job.state === "cancelled"
  ) {
    return { ok: false, status: 409, error: `Job is already in terminal state "${auth.job.state}".` };
  }

  const res = await dbQuery<DbCodingJobRow>(
    `UPDATE coding_jobs
     SET cancel_requested = TRUE,
         cancelled_by = $2,
         state = 'cancelled',
         error_message = 'Cancelled by employee request.',
         completed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [input.jobId, input.actor.id]
  );
  await dbQuery(
    `UPDATE coding_job_queue
     SET status = 'cancelled',
         completed_at = NOW(),
         lease_owner = NULL,
         lease_expires_at = NULL,
         updated_at = NOW()
     WHERE job_id = $1`,
    [input.jobId]
  );

  await recordCodingJobEvent({
    jobId: input.jobId,
    actorId: input.actor.id,
    eventType: "job_cancelled",
    state: "cancelled",
    stepName: "cancel",
    message: "Coding job cancelled cleanly; any active sandbox execution is stopped.",
  });

  return { ok: true, job: mapCodingJobRow(res.rows[0]) };
}

export async function recoverExpiredCodingLeases(): Promise<number> {
  await ensureDatabaseSchema();
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const expired = await client.query<{
      job_id: string;
      attempt_count: number;
      max_attempts: number;
    }>(
      `SELECT job_id, attempt_count, max_attempts
       FROM coding_job_queue
       WHERE status = 'running' AND lease_expires_at < NOW()
       FOR UPDATE SKIP LOCKED`
    );

    let count = 0;
    for (const row of expired.rows) {
      count += 1;
      if (row.attempt_count >= row.max_attempts) {
        await client.query(
          `UPDATE coding_job_queue
           SET status = 'failed', completed_at = NOW(), error_message = 'Worker lease expired after max attempts.', updated_at = NOW()
           WHERE job_id = $1`,
          [row.job_id]
        );
        await client.query(
          `UPDATE coding_jobs
           SET state = 'failed', error_message = 'Worker lease expired after max attempts.', completed_at = NOW(), updated_at = NOW()
           WHERE id = $1`,
          [row.job_id]
        );
      } else {
        await client.query(
          `UPDATE coding_job_queue
           SET status = 'queued', lease_owner = NULL, lease_expires_at = NULL, available_at = NOW() + INTERVAL '2 seconds', updated_at = NOW()
           WHERE job_id = $1`,
          [row.job_id]
        );
        await client.query(
          `UPDATE coding_jobs
           SET state = 'queued', updated_at = NOW()
           WHERE id = $1 AND state NOT IN ('cancelled', 'completed', 'failed')`,
          [row.job_id]
        );
      }
    }
    await client.query("COMMIT");
    return count;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function claimNextCodingJob(
  workerId: string,
  leaseSeconds = 60
): Promise<CodingJobRecord | null> {
  await ensureDatabaseSchema();
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const qRes = await client.query<{ job_id: string }>(
      `SELECT q.job_id
       FROM coding_job_queue q
       JOIN coding_jobs j ON j.id = q.job_id
       WHERE q.status = 'queued'
         AND q.available_at <= NOW()
         AND j.cancel_requested = FALSE
       ORDER BY q.available_at ASC, q.created_at ASC
       LIMIT 1
       FOR UPDATE OF q SKIP LOCKED`
    );
    const jobId = qRes.rows[0]?.job_id;
    if (!jobId) {
      await client.query("COMMIT");
      return null;
    }

    await client.query(
      `UPDATE coding_job_queue
       SET status = 'running',
           attempt_count = attempt_count + 1,
           lease_owner = $2,
           lease_expires_at = NOW() + ($3 || ' seconds')::interval,
           heartbeat_at = NOW(),
           started_at = COALESCE(started_at, NOW()),
           updated_at = NOW()
       WHERE job_id = $1`,
      [jobId, workerId, String(leaseSeconds)]
    );

    const jobRes = await client.query<DbCodingJobRow>(
      `UPDATE coding_jobs
       SET state = CASE WHEN state = 'queued' THEN 'planned' ELSE state END,
           updated_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [jobId]
    );
    await client.query("COMMIT");
    return jobRes.rows[0] ? mapCodingJobRow(jobRes.rows[0]) : null;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function renewCodingJobLease(
  jobId: string,
  workerId: string,
  leaseSeconds = 60
): Promise<{ stillOwned: boolean; cancelRequested: boolean }> {
  const res = await dbQuery<{ cancel_requested: boolean }>(
    `UPDATE coding_job_queue q
     SET heartbeat_at = NOW(),
         lease_expires_at = NOW() + ($3 || ' seconds')::interval,
         updated_at = NOW()
     FROM coding_jobs j
     WHERE q.job_id = $1
       AND j.id = q.job_id
       AND q.lease_owner = $2
       AND q.status = 'running'
     RETURNING j.cancel_requested`,
    [jobId, workerId, String(leaseSeconds)]
  );
  if (!res.rows[0]) {
    return { stillOwned: false, cancelRequested: true };
  }
  return { stillOwned: true, cancelRequested: Boolean(res.rows[0].cancel_requested) };
}

export async function finalizeCodingQueueState(input: {
  jobId: string;
  queueStatus: "completed" | "clarifying" | "failed" | "cancelled";
  errorMessage?: string | null;
}): Promise<void> {
  await dbQuery(
    `UPDATE coding_job_queue
     SET status = $2,
         lease_owner = NULL,
         lease_expires_at = NULL,
         error_message = $3,
         completed_at = CASE WHEN $2 IN ('completed', 'failed', 'cancelled') THEN NOW() ELSE NULL END,
         updated_at = NOW()
     WHERE job_id = $1`,
    [input.jobId, input.queueStatus, input.errorMessage ?? null]
  );
}

export async function upsertCodingPreviewRecord(input: {
  previewId?: string;
  jobId: string;
  workspaceId: string;
  projectId: string;
  ownerId: string;
  status: CodingPreviewRecord["status"];
  targetHost: string | null;
  targetPort: number | null;
  containerId: string | null;
  blockerReason: string | null;
  ttlMinutes?: number;
}): Promise<CodingPreviewRecord> {
  await ensureDatabaseSchema();
  const id = input.previewId || `prv_${input.jobId.replace(/^cjob_/, "")}`;
  const cfg = getCodingRuntimeConfig();
  const previewUrl = `${cfg.previewOrigin.replace(/\/+$/, "")}/api/coding/previews/${id}/`;
  const ttlMin = Math.max(5, Math.min(480, input.ttlMinutes ?? 120));

  const res = await dbQuery<DbCodingPreviewRow>(
    `INSERT INTO coding_previews (
      id, job_id, workspace_id, project_id, owner_id, status,
      target_host, target_port, preview_url, container_id, blocker_reason, expires_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, NOW() + ($12 || ' minutes')::interval)
    ON CONFLICT (id) DO UPDATE SET
      status = EXCLUDED.status,
      target_host = EXCLUDED.target_host,
      target_port = EXCLUDED.target_port,
      preview_url = EXCLUDED.preview_url,
      container_id = EXCLUDED.container_id,
      blocker_reason = EXCLUDED.blocker_reason,
      expires_at = EXCLUDED.expires_at,
      updated_at = NOW()
    RETURNING *`,
    [
      id,
      input.jobId,
      input.workspaceId,
      input.projectId,
      input.ownerId,
      input.status,
      input.targetHost,
      input.targetPort,
      previewUrl,
      input.containerId,
      input.blockerReason,
      String(ttlMin),
    ]
  );
  return mapPreviewRow(res.rows[0]);
}

export async function getAuthorizedCodingPreview(
  actor: AuthenticatedEmployee,
  previewId: string
): Promise<
  | { ok: true; preview: CodingPreviewRecord; expired: false }
  | { ok: false; status: 403 | 404 | 410; error: string }
> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbCodingPreviewRow>(
    `SELECT * FROM coding_previews WHERE id = $1 LIMIT 1`,
    [previewId]
  );
  const row = res.rows[0];
  if (!row) {
    return { ok: false, status: 404, error: "Preview not found." };
  }

  // Re-verify live project ACLs + owner/admin access
  if (row.owner_id !== actor.id && actor.role !== "admin") {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "coding.preview_access",
      resourceType: "coding_job",
      resourceId: row.job_id,
      decision: "deny",
      reason: "Unauthorized cross-employee preview access blocked.",
    });
    return { ok: false, status: 403, error: "Forbidden: preview belongs to another employee." };
  }

  const projAuth = await getAuthorizedProject(actor, row.project_id, "read");
  if (!projAuth.ok) {
    return { ok: false, status: projAuth.status === 404 ? 404 : 403, error: projAuth.error };
  }

  if (row.status === "expired" || new Date(row.expires_at).getTime() <= Date.now()) {
    await dbQuery(
      `UPDATE coding_previews SET status = 'expired', updated_at = NOW() WHERE id = $1`,
      [previewId]
    );
    return { ok: false, status: 410, error: "Preview has expired and been deprovisioned." };
  }

  await dbQuery(
    `UPDATE coding_previews SET last_accessed_at = NOW(), updated_at = NOW() WHERE id = $1`,
    [previewId]
  );

  return { ok: true, preview: mapPreviewRow(row), expired: false };
}

// =========================================================================
// Phase 12: Evidence Invalidation, Revision History, Protected Review & Restore
// =========================================================================

export interface WorkspaceRevisionRecord {
  id: string;
  jobId: string;
  workspaceId: string;
  projectId: string;
  employeeId: string;
  iterationNumber: number;
  branchName: string;
  baseCommit: string;
  commitSha: string;
  promptOrFeedback: string;
  linkedPreviewId: string | null;
  changedFiles: string[];
  diffStat: string;
  protectedPathsTouched: Array<{ relPath: string; category: string; changeType: string }>;
  testTamperDetails: string[];
  requiresReview: boolean;
  reviewStatus: "not_needed" | "pending" | "approved" | "rejected";
  testEvidence: Record<string, unknown>;
  evidenceValid: boolean;
  secretScan: Record<string, unknown>;
  restoredFromRevisionId: string | null;
  createdAt: string;
}

export async function invalidateOutdatedEvidence(
  jobId: string,
  reason: string
): Promise<void> {
  await ensureDatabaseSchema();
  await dbQuery(
    `UPDATE coding_jobs SET evidence_valid = FALSE, updated_at = NOW() WHERE id = $1`,
    [jobId]
  );
  await dbQuery(
    `UPDATE coding_workspace_revisions SET evidence_valid = FALSE, updated_at = NOW() WHERE job_id = $1`,
    [jobId]
  );
  await dbQuery(
    `UPDATE coding_browser_verifications SET evidence_valid = FALSE WHERE job_id = $1`,
    [jobId]
  );
  await recordCodingJobEvent({
    jobId,
    eventType: "evidence_invalidated",
    state: "building",
    stepName: "evidence",
    message: reason,
  }).catch(() => undefined);
}

export async function recordWorkspaceRevision(input: {
  jobId: string;
  workspaceId: string;
  projectId: string;
  employeeId: string;
  branchName: string;
  baseCommit: string;
  commitSha: string;
  promptOrFeedback: string;
  linkedPreviewId?: string | null;
  changedFiles: string[];
  diffStat: string;
  protectedPathsTouched: Array<{ relPath: string; category: string; changeType: string }>;
  testTamperDetails: string[];
  requiresReview: boolean;
  testEvidence: Record<string, unknown>;
  evidenceValid: boolean;
  secretScan: Record<string, unknown>;
  restoredFromRevisionId?: string | null;
}): Promise<WorkspaceRevisionRecord> {
  await ensureDatabaseSchema();
  const countRes = await dbQuery<{ next_iter: number }>(
    `SELECT COALESCE(MAX(iteration_number), 0) + 1 AS next_iter FROM coding_workspace_revisions WHERE job_id = $1`,
    [input.jobId]
  );
  const iter = Number(countRes.rows[0]?.next_iter ?? 1);
  const id = `crev_${crypto.randomUUID().replace(/-/g, "").slice(0, 14)}`;
  const reviewStatus = input.requiresReview ? "pending" : "not_needed";
  const secretStatus =
    (input.secretScan as { status?: string })?.status === "blocked" ? "blocked" : "clean";

  const res = await dbQuery<{
    id: string;
    job_id: string;
    workspace_id: string;
    project_id: string;
    employee_id: string;
    iteration_number: number;
    branch_name: string;
    base_commit: string;
    commit_sha: string;
    prompt_or_feedback: string;
    linked_preview_id: string | null;
    changed_files_json: string[];
    diff_stat: string;
    protected_paths_touched_json: WorkspaceRevisionRecord["protectedPathsTouched"];
    test_tamper_details_json: string[];
    requires_review: boolean;
    review_status: WorkspaceRevisionRecord["reviewStatus"];
    test_evidence_json: Record<string, unknown>;
    evidence_valid: boolean;
    secret_scan_json: Record<string, unknown>;
    restored_from_revision_id: string | null;
    created_at: Date | string;
  }>(
    `INSERT INTO coding_workspace_revisions (
      id, job_id, workspace_id, project_id, employee_id, iteration_number,
      branch_name, base_commit, commit_sha, prompt_or_feedback, linked_preview_id,
      changed_files_json, diff_stat, protected_paths_touched_json,
      test_tamper_details_json, requires_review, review_status,
      test_evidence_json, evidence_valid, secret_scan_json, restored_from_revision_id
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14::jsonb,$15::jsonb,$16,$17,$18::jsonb,$19,$20::jsonb,$21
    ) RETURNING *`,
    [
      id,
      input.jobId,
      input.workspaceId,
      input.projectId,
      input.employeeId,
      iter,
      input.branchName,
      input.baseCommit,
      input.commitSha,
      input.promptOrFeedback.slice(0, 1000),
      input.linkedPreviewId ?? null,
      JSON.stringify(input.changedFiles),
      input.diffStat,
      JSON.stringify(input.protectedPathsTouched),
      JSON.stringify(input.testTamperDetails),
      input.requiresReview,
      reviewStatus,
      JSON.stringify(input.testEvidence),
      input.evidenceValid,
      JSON.stringify(input.secretScan),
      input.restoredFromRevisionId ?? null,
    ]
  );

  await dbQuery(
    `UPDATE coding_jobs
     SET active_revision_id = $2,
         git_revision_end = $3,
         protected_review_required = $4,
         protected_review_status = CASE WHEN $4 THEN 'pending' ELSE 'not_needed' END,
         protected_paths_touched_json = $5::jsonb,
         test_tamper_detected = $6,
         secret_scan_status = $7,
         evidence_valid = $8,
         updated_at = NOW()
     WHERE id = $1`,
    [
      input.jobId,
      id,
      input.commitSha,
      input.requiresReview,
      JSON.stringify(input.protectedPathsTouched),
      input.testTamperDetails.length > 0,
      secretStatus,
      input.evidenceValid,
    ]
  );

  const r = res.rows[0];
  return {
    id: r.id,
    jobId: r.job_id,
    workspaceId: r.workspace_id,
    projectId: r.project_id,
    employeeId: r.employee_id,
    iterationNumber: r.iteration_number,
    branchName: r.branch_name,
    baseCommit: r.base_commit,
    commitSha: r.commit_sha,
    promptOrFeedback: r.prompt_or_feedback,
    linkedPreviewId: r.linked_preview_id,
    changedFiles: r.changed_files_json ?? [],
    diffStat: r.diff_stat,
    protectedPathsTouched: r.protected_paths_touched_json ?? [],
    testTamperDetails: r.test_tamper_details_json ?? [],
    requiresReview: Boolean(r.requires_review),
    reviewStatus: r.review_status,
    testEvidence: r.test_evidence_json ?? {},
    evidenceValid: Boolean(r.evidence_valid),
    secretScan: r.secret_scan_json ?? {},
    restoredFromRevisionId: r.restored_from_revision_id,
    createdAt: toIso(r.created_at),
  };
}

export async function listWorkspaceRevisions(
  jobId: string
): Promise<WorkspaceRevisionRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<{
    id: string;
    job_id: string;
    workspace_id: string;
    project_id: string;
    employee_id: string;
    iteration_number: number;
    branch_name: string;
    base_commit: string;
    commit_sha: string;
    prompt_or_feedback: string;
    linked_preview_id: string | null;
    changed_files_json: string[];
    diff_stat: string;
    protected_paths_touched_json: WorkspaceRevisionRecord["protectedPathsTouched"];
    test_tamper_details_json: string[];
    requires_review: boolean;
    review_status: WorkspaceRevisionRecord["reviewStatus"];
    test_evidence_json: Record<string, unknown>;
    evidence_valid: boolean;
    secret_scan_json: Record<string, unknown>;
    restored_from_revision_id: string | null;
    created_at: Date | string;
  }>(
    `SELECT * FROM coding_workspace_revisions WHERE job_id = $1 ORDER BY iteration_number DESC, created_at DESC LIMIT 30`,
    [jobId]
  );
  return res.rows.map((r) => ({
    id: r.id,
    jobId: r.job_id,
    workspaceId: r.workspace_id,
    projectId: r.project_id,
    employeeId: r.employee_id,
    iterationNumber: r.iteration_number,
    branchName: r.branch_name,
    baseCommit: r.base_commit,
    commitSha: r.commit_sha,
    promptOrFeedback: r.prompt_or_feedback,
    linkedPreviewId: r.linked_preview_id,
    changedFiles: r.changed_files_json ?? [],
    diffStat: r.diff_stat,
    protectedPathsTouched: r.protected_paths_touched_json ?? [],
    testTamperDetails: r.test_tamper_details_json ?? [],
    requiresReview: Boolean(r.requires_review),
    reviewStatus: r.review_status,
    testEvidence: r.test_evidence_json ?? {},
    evidenceValid: Boolean(r.evidence_valid),
    secretScan: r.secret_scan_json ?? {},
    restoredFromRevisionId: r.restored_from_revision_id,
    createdAt: toIso(r.created_at),
  }));
}

export async function reviewProtectedChanges(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  decision: "approved" | "rejected";
  notes?: string;
}): Promise<
  | { ok: true; reviewStatus: "approved" | "rejected" }
  | { ok: false; status: 403 | 404 | 409; error: string }
> {
  const auth = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!auth.ok) return auth;
  if (!auth.job.protectedReviewRequired) {
    return {
      ok: false,
      status: 409,
      error: "This coding job does not have pending protected-file review requirements.",
    };
  }
  if (input.decision === "approved" && auth.job.testTamperDetected && input.actor.role !== "admin") {
    return {
      ok: false,
      status: 403,
      error: "Test-tampering modifications require administrator override review.",
    };
  }

  await dbQuery(
    `UPDATE coding_jobs
     SET protected_review_status = $2,
         protected_reviewed_by = $3,
         protected_reviewed_at = NOW(),
         test_tamper_detected = CASE WHEN $2 = 'approved' THEN FALSE ELSE test_tamper_detected END,
         updated_at = NOW()
     WHERE id = $1`,
    [input.jobId, input.decision, input.actor.id]
  );
  await dbQuery(
    `UPDATE coding_workspace_revisions
     SET review_status = $2, updated_at = NOW()
     WHERE job_id = $1 AND review_status = 'pending'`,
    [input.jobId, input.decision]
  );

  await recordCodingJobEvent({
    jobId: input.jobId,
    actorId: input.actor.id,
    eventType: `protected_review_${input.decision}`,
    state: auth.job.state,
    stepName: "review",
    message: `Protected changes ${input.decision} by ${input.actor.displayName}${input.notes ? `: ${input.notes}` : "."}`,
  });

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: `coding.protected_review_${input.decision}`,
    resourceType: "coding_job",
    resourceId: input.jobId,
    decision: "allow",
    reason: input.notes?.trim() || `Protected changes ${input.decision}.`,
  });

  return { ok: true, reviewStatus: input.decision };
}

export async function restoreJobToRevision(input: {
  actor: AuthenticatedEmployee;
  jobId: string;
  revisionId: string;
}): Promise<
  | { ok: true; revision: WorkspaceRevisionRecord }
  | { ok: false; status: 403 | 404 | 409; error: string }
> {
  const auth = await getAuthorizedCodingJob(input.actor, input.jobId, "write");
  if (!auth.ok) return auth;
  if (!auth.workspace) {
    return { ok: false, status: 409, error: "Workspace does not exist yet." };
  }

  const revs = await listWorkspaceRevisions(input.jobId);
  const target = revs.find((r) => r.id === input.revisionId);
  if (!target) {
    return { ok: false, status: 404, error: `Revision "${input.revisionId}" not found for job.` };
  }

  const absRoot = resolveWorkspaceAbsoluteRoot(auth.workspace.workspaceRelPath);
  const gitRes = restoreWorkspaceToRevisionCommit({
    workspaceRoot: absRoot,
    targetCommitSha: target.commitSha,
    targetRevisionId: target.id,
  });

  // Invalidate prior evidence since workspace files changed cleanly via restoration
  await invalidateOutdatedEvidence(
    input.jobId,
    `Restored workspace to revision #${target.iterationNumber} (${target.commitSha.slice(0, 8)}); outdated build/test/browser evidence invalidated.`
  );

  const createdRev = await recordWorkspaceRevision({
    jobId: input.jobId,
    workspaceId: auth.workspace.id,
    projectId: auth.job.projectId,
    employeeId: input.actor.id,
    branchName: auth.workspace.workingBranch,
    baseCommit: auth.job.gitRevisionStart ?? target.baseCommit,
    commitSha: gitRes.commitSha,
    promptOrFeedback: `Restored to iteration #${target.iterationNumber} (${target.commitSha.slice(0, 8)})`,
    linkedPreviewId: auth.preview?.id ?? null,
    changedFiles: gitRes.changedFiles,
    diffStat: gitRes.diffStat,
    protectedPathsTouched: [],
    testTamperDetails: [],
    requiresReview: false,
    testEvidence: { restoredFrom: target.id },
    evidenceValid: false,
    secretScan: { status: "unscanned" },
    restoredFromRevisionId: target.id,
  });

  await recordCodingJobEvent({
    jobId: input.jobId,
    actorId: input.actor.id,
    eventType: "revision_restored",
    state: auth.job.state,
    stepName: "restore",
    message: `Restored workspace to iteration #${target.iterationNumber} (${target.commitSha.slice(0, 8)}).`,
  });

  return { ok: true, revision: createdRev };
}
