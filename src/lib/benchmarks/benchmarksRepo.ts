import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import {
  ACTIVE_EVAL_DATASET_DESCRIPTION,
  ACTIVE_EVAL_DATASET_NAME,
  ACTIVE_EVAL_DATASET_VERSION,
  computeEvalDatasetChecksum,
  PHASE9_BENCHMARK_CASES,
} from "./datasetDefinition";
import {
  buildModelConfigFingerprint,
  getPromptAndToolVersionSnapshot,
} from "./fingerprint";
import type {
  BenchmarkCaseDefinition,
  BenchmarkCaseResultRecord,
  BenchmarkJobRecord,
  ModelApprovalHistoryRecord,
  ModelCapabilityProfileRecord,
} from "./types";

interface DbBenchmarkCaseRow {
  id: string;
  dataset_version: string;
  split: "dev" | "held_out";
  category: BenchmarkCaseDefinition["category"];
  title: string;
  is_required_capability: boolean;
  repeats: number;
  prompt: string;
  system_context: string | null;
  tools_json: unknown[] | null;
  response_format_json: { type: "json_object" } | null;
  max_output_tokens: number;
  min_context_limit: number;
  scoring_rule_json: BenchmarkCaseDefinition["scoringRule"];
  expected_summary: string;
}

interface DbProfileRow {
  id: string;
  model_id: string;
  dataset_version: string;
  artifact_revision: string;
  quantization: string;
  runtime_name: string;
  runtime_version: string;
  generation_settings_json: Record<string, unknown>;
  configured_context_limit: number;
  prompt_versions_json: Record<string, number>;
  tool_schema_hash: string;
  hardware_profile_json: ModelCapabilityProfileRecord["hardwareProfile"];
  config_fingerprint: string;
  activation_state: ModelCapabilityProfileRecord["activationState"];
  approved_categories: ModelCapabilityProfileRecord["approvedCategories"];
  restricted_categories: ModelCapabilityProfileRecord["restrictedCategories"];
  required_capabilities_passed: boolean;
  capability_eligibility_json: ModelCapabilityProfileRecord["capabilityEligibility"];
  performance_summary_json: ModelCapabilityProfileRecord["performanceSummary"];
  category_summaries_json: ModelCapabilityProfileRecord["categorySummaries"];
  human_review_status: ModelCapabilityProfileRecord["humanReviewStatus"];
  reviewed_by: string | null;
  review_notes: string | null;
  reviewed_at: Date | string | null;
  benchmark_job_id: string | number | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DbJobRow {
  id: string | number;
  profile_id: string;
  model_id: string;
  dataset_version: string;
  requested_by: string;
  split_mode: "held_out" | "all";
  status: BenchmarkJobRecord["status"];
  total_runs: number;
  completed_runs: number;
  failed_runs: number;
  progress_message: string | null;
  attempt_count: number;
  max_attempts: number;
  max_duration_ms: number;
  max_total_tokens: number;
  used_tokens: number;
  error_message: string | null;
  started_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface DbCaseResultRow {
  id: string | number;
  job_id: string | number;
  profile_id: string;
  case_id: string;
  repeat_index: number;
  category: BenchmarkCaseResultRecord["category"];
  split: BenchmarkCaseResultRecord["split"];
  is_required_capability: boolean;
  status: BenchmarkCaseResultRecord["status"];
  deterministic_score: string | number;
  schema_valid: boolean | null;
  tool_call_valid: boolean | null;
  ttft_ms: number | null;
  latency_ms: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  memory_mb: string | number | null;
  inference_run_id: string | number | null;
  raw_output: string;
  tool_calls_json: unknown[] | null;
  checks_detail_json: BenchmarkCaseResultRecord["checksDetail"];
  requires_human_review: boolean;
  human_review_verdict: BenchmarkCaseResultRecord["humanReviewVerdict"];
  error_message: string | null;
  created_at: Date | string;
}

function toIso(v: Date | string): string {
  return v instanceof Date ? v.toISOString() : String(v);
}

function toOptIso(v: Date | string | null | undefined): string | null {
  return v instanceof Date ? v.toISOString() : v ? String(v) : null;
}

export function mapProfileRow(row: DbProfileRow): ModelCapabilityProfileRecord {
  return {
    id: row.id,
    modelId: row.model_id,
    datasetVersion: row.dataset_version,
    artifactRevision: row.artifact_revision,
    quantization: row.quantization,
    runtimeName: row.runtime_name,
    runtimeVersion: row.runtime_version,
    generationSettings: row.generation_settings_json ?? {},
    configuredContextLimit: row.configured_context_limit,
    promptVersions: row.prompt_versions_json ?? {},
    toolSchemaHash: row.tool_schema_hash,
    hardwareProfile: row.hardware_profile_json,
    configFingerprint: row.config_fingerprint,
    activationState: row.activation_state,
    approvedCategories: Array.isArray(row.approved_categories)
      ? row.approved_categories
      : [],
    restrictedCategories: Array.isArray(row.restricted_categories)
      ? row.restricted_categories
      : [],
    requiredCapabilitiesPassed: Boolean(row.required_capabilities_passed),
    capabilityEligibility: row.capability_eligibility_json,
    performanceSummary: row.performance_summary_json,
    categorySummaries: row.category_summaries_json ?? {},
    humanReviewStatus: row.human_review_status,
    reviewedBy: row.reviewed_by,
    reviewNotes: row.review_notes,
    reviewedAt: toOptIso(row.reviewed_at),
    benchmarkJobId:
      row.benchmark_job_id !== null ? Number(row.benchmark_job_id) : null,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapJobRow(row: DbJobRow): BenchmarkJobRecord {
  return {
    id: Number(row.id),
    profileId: row.profile_id,
    modelId: row.model_id,
    datasetVersion: row.dataset_version,
    requestedBy: row.requested_by,
    splitMode: row.split_mode,
    status: row.status,
    totalRuns: row.total_runs,
    completedRuns: row.completed_runs,
    failedRuns: row.failed_runs,
    progressMessage: row.progress_message,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    maxDurationMs: row.max_duration_ms,
    maxTotalTokens: row.max_total_tokens,
    usedTokens: row.used_tokens,
    errorMessage: row.error_message,
    startedAt: toOptIso(row.started_at),
    completedAt: toOptIso(row.completed_at),
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export function mapCaseResultRow(row: DbCaseResultRow): BenchmarkCaseResultRecord {
  return {
    id: Number(row.id),
    jobId: Number(row.job_id),
    profileId: row.profile_id,
    caseId: row.case_id,
    repeatIndex: row.repeat_index,
    category: row.category,
    split: row.split,
    isRequiredCapability: Boolean(row.is_required_capability),
    status: row.status,
    deterministicScore: Number(row.deterministic_score),
    schemaValid: row.schema_valid,
    toolCallValid: row.tool_call_valid,
    ttftMs: row.ttft_ms,
    latencyMs: row.latency_ms,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    memoryMb: row.memory_mb !== null ? Number(row.memory_mb) : null,
    inferenceRunId:
      row.inference_run_id !== null ? Number(row.inference_run_id) : null,
    rawOutput: row.raw_output,
    toolCallsJson: Array.isArray(row.tool_calls_json) ? row.tool_calls_json : null,
    checksDetail: Array.isArray(row.checks_detail_json)
      ? row.checks_detail_json
      : [],
    requiresHumanReview: Boolean(row.requires_human_review),
    humanReviewVerdict: row.human_review_verdict,
    errorMessage: row.error_message,
    createdAt: toIso(row.created_at),
  };
}

export async function ensureBenchmarkDatasetSeeded(): Promise<void> {
  const checksum = computeEvalDatasetChecksum();
  await dbQuery(
    `INSERT INTO benchmark_datasets (version, name, description, checksum_sha256, is_active)
     VALUES ($1,$2,$3,$4,TRUE)
     ON CONFLICT (version) DO UPDATE SET
       name = EXCLUDED.name,
       description = EXCLUDED.description,
       checksum_sha256 = EXCLUDED.checksum_sha256`,
    [
      ACTIVE_EVAL_DATASET_VERSION,
      ACTIVE_EVAL_DATASET_NAME,
      ACTIVE_EVAL_DATASET_DESCRIPTION,
      checksum,
    ]
  );

  for (const c of PHASE9_BENCHMARK_CASES) {
    await dbQuery(
      `INSERT INTO benchmark_cases (
        id, dataset_version, split, category, title, is_required_capability,
        repeats, prompt, system_context, tools_json, response_format_json,
        max_output_tokens, min_context_limit, scoring_rule_json, expected_summary
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb,$12,$13,$14::jsonb,$15)
      ON CONFLICT (id) DO UPDATE SET
        dataset_version = EXCLUDED.dataset_version,
        split = EXCLUDED.split,
        category = EXCLUDED.category,
        title = EXCLUDED.title,
        is_required_capability = EXCLUDED.is_required_capability,
        repeats = EXCLUDED.repeats,
        prompt = EXCLUDED.prompt,
        system_context = EXCLUDED.system_context,
        tools_json = EXCLUDED.tools_json,
        response_format_json = EXCLUDED.response_format_json,
        max_output_tokens = EXCLUDED.max_output_tokens,
        min_context_limit = EXCLUDED.min_context_limit,
        scoring_rule_json = EXCLUDED.scoring_rule_json,
        expected_summary = EXCLUDED.expected_summary`,
      [
        c.id,
        c.datasetVersion,
        c.split,
        c.category,
        c.title,
        c.isRequiredCapability,
        c.repeats,
        c.prompt,
        c.systemContext,
        c.toolsJson ? JSON.stringify(c.toolsJson) : null,
        c.responseFormatJson ? JSON.stringify(c.responseFormatJson) : null,
        c.maxOutputTokens,
        c.minContextLimit,
        JSON.stringify(c.scoringRule),
        c.expectedSummary,
      ]
    );
  }
}

export async function listBenchmarkCases(
  datasetVersion = ACTIVE_EVAL_DATASET_VERSION,
  splitMode: "held_out" | "all" = "held_out"
): Promise<BenchmarkCaseDefinition[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbBenchmarkCaseRow>(
    `SELECT * FROM benchmark_cases
     WHERE dataset_version = $1
       AND ($2 = 'all' OR split = 'held_out')
     ORDER BY split ASC, category ASC, id ASC`,
    [datasetVersion, splitMode]
  );

  return res.rows.map((row) => ({
    id: row.id,
    datasetVersion: row.dataset_version,
    split: row.split,
    category: row.category,
    title: row.title,
    isRequiredCapability: row.is_required_capability,
    repeats: row.repeats,
    prompt: row.prompt,
    systemContext: row.system_context,
    toolsJson: row.tools_json,
    responseFormatJson: row.response_format_json,
    maxOutputTokens: row.max_output_tokens,
    minContextLimit: row.min_context_limit,
    scoringRule: row.scoring_rule_json,
    expectedSummary: row.expected_summary,
  }));
}

export async function listBenchmarkDatasets(): Promise<
  Array<{
    version: string;
    name: string;
    description: string;
    checksumSha256: string;
    isActive: boolean;
    devCount: number;
    heldOutCount: number;
    createdAt: string;
  }>
> {
  await ensureDatabaseSchema();
  const res = await dbQuery<{
    version: string;
    name: string;
    description: string;
    checksum_sha256: string;
    is_active: boolean;
    dev_count: string;
    held_out_count: string;
    created_at: Date | string;
  }>(
    `SELECT d.*,
       COUNT(c.id) FILTER (WHERE c.split = 'dev') AS dev_count,
       COUNT(c.id) FILTER (WHERE c.split = 'held_out') AS held_out_count
     FROM benchmark_datasets d
     LEFT JOIN benchmark_cases c ON c.dataset_version = d.version
     GROUP BY d.version
     ORDER BY d.created_at DESC`
  );
  return res.rows.map((r) => ({
    version: r.version,
    name: r.name,
    description: r.description,
    checksumSha256: r.checksum_sha256,
    isActive: r.is_active,
    devCount: Number(r.dev_count),
    heldOutCount: Number(r.held_out_count),
    createdAt: toIso(r.created_at),
  }));
}

export async function listCapabilityProfiles(
  modelId?: string,
  limit = 25
): Promise<ModelCapabilityProfileRecord[]> {
  await ensureDatabaseSchema();
  const res = modelId
    ? await dbQuery<DbProfileRow>(
        `SELECT * FROM model_capability_profiles
         WHERE model_id = $1
         ORDER BY created_at DESC LIMIT $2`,
        [modelId, limit]
      )
    : await dbQuery<DbProfileRow>(
        `SELECT * FROM model_capability_profiles
         ORDER BY created_at DESC LIMIT $1`,
        [limit]
      );
  return res.rows.map(mapProfileRow);
}

export async function getCapabilityProfileWithResults(profileId: string): Promise<{
  profile: ModelCapabilityProfileRecord;
  job: BenchmarkJobRecord | null;
  results: BenchmarkCaseResultRecord[];
} | null> {
  await ensureDatabaseSchema();
  const pRes = await dbQuery<DbProfileRow>(
    `SELECT * FROM model_capability_profiles WHERE id = $1 LIMIT 1`,
    [profileId]
  );
  const row = pRes.rows[0];
  if (!row) return null;

  const [jobRes, resultsRes] = await Promise.all([
    row.benchmark_job_id
      ? dbQuery<DbJobRow>(`SELECT * FROM benchmark_jobs WHERE id = $1 LIMIT 1`, [
          Number(row.benchmark_job_id),
        ])
      : Promise.resolve({ rows: [] as DbJobRow[] }),
    dbQuery<DbCaseResultRow>(
      `SELECT * FROM benchmark_case_results
       WHERE profile_id = $1
       ORDER BY category ASC, case_id ASC, repeat_index ASC`,
      [profileId]
    ),
  ]);

  return {
    profile: mapProfileRow(row),
    job: jobRes.rows[0] ? mapJobRow(jobRes.rows[0]) : null,
    results: resultsRes.rows.map(mapCaseResultRow),
  };
}

export async function listBenchmarkJobs(
  limit = 20,
  modelId?: string
): Promise<BenchmarkJobRecord[]> {
  await ensureDatabaseSchema();
  const res = modelId
    ? await dbQuery<DbJobRow>(
        `SELECT * FROM benchmark_jobs WHERE model_id = $1 ORDER BY id DESC LIMIT $2`,
        [modelId, limit]
      )
    : await dbQuery<DbJobRow>(
        `SELECT * FROM benchmark_jobs ORDER BY id DESC LIMIT $1`,
        [limit]
      );
  return res.rows.map(mapJobRow);
}

export async function getBenchmarkJobById(
  jobId: number
): Promise<BenchmarkJobRecord | null> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbJobRow>(
    `SELECT * FROM benchmark_jobs WHERE id = $1 LIMIT 1`,
    [jobId]
  );
  return res.rows[0] ? mapJobRow(res.rows[0]) : null;
}

export async function listModelApprovalHistory(
  modelId?: string,
  limit = 25
): Promise<ModelApprovalHistoryRecord[]> {
  await ensureDatabaseSchema();
  const res = modelId
    ? await dbQuery<{
        id: string | number;
        model_id: string;
        profile_id: string | null;
        previous_state: string;
        next_state: string;
        previous_categories: string[];
        next_categories: string[];
        action: string;
        reason: string;
        actor_id: string | null;
        created_at: Date | string;
      }>(
        `SELECT * FROM model_approval_history WHERE model_id = $1 ORDER BY id DESC LIMIT $2`,
        [modelId, limit]
      )
    : await dbQuery<{
        id: string | number;
        model_id: string;
        profile_id: string | null;
        previous_state: string;
        next_state: string;
        previous_categories: string[];
        next_categories: string[];
        action: string;
        reason: string;
        actor_id: string | null;
        created_at: Date | string;
      }>(`SELECT * FROM model_approval_history ORDER BY id DESC LIMIT $1`, [
        limit,
      ]);

  return res.rows.map((r) => ({
    id: Number(r.id),
    modelId: r.model_id,
    profileId: r.profile_id,
    previousState: r.previous_state,
    nextState: r.next_state,
    previousCategories: Array.isArray(r.previous_categories)
      ? r.previous_categories
      : [],
    nextCategories: Array.isArray(r.next_categories) ? r.next_categories : [],
    action: r.action,
    reason: r.reason,
    actorId: r.actor_id,
    createdAt: toIso(r.created_at),
  }));
}

/**
 * Re-computes live config_fingerprint across model_registry and automatically
 * transitions any previously approved/restricted model whose model artifact,
 * quantization, context limit, endpoint, generation settings, or prompt/tool
 * schema versions drifted to 'stale'.
 */
export async function detectAndMarkConfigDrift(): Promise<string[]> {
  const { promptVersions, toolSchemaHash } =
    await getPromptAndToolVersionSnapshot();

  const res = await dbQuery<{
    id: string;
    file_size_bytes: string | number | null;
    file_mtime_ms: string | number | null;
    artifact_sha256: string | null;
    gguf_header_sha256: string | null;
    quantization: string;
    configured_context_limit: number;
    endpoint_url: string | null;
    generation_defaults: Record<string, unknown>;
    activation_state: string;
    active_profile_id: string | null;
    config_fingerprint: string | null;
    profile_fingerprint: string | null;
    profile_approved_categories: unknown;
  }>(
    `SELECT
       mr.id,
       mr.file_size_bytes,
       mr.file_mtime_ms,
       mr.artifact_sha256,
       mr.gguf_header_sha256,
       mr.quantization,
       mr.configured_context_limit,
       mr.endpoint_url,
       mr.generation_defaults,
       mr.activation_state,
       mr.active_profile_id,
       mr.config_fingerprint,
       mcp.config_fingerprint AS profile_fingerprint,
       mcp.approved_categories AS profile_approved_categories
     FROM model_registry mr
     LEFT JOIN model_capability_profiles mcp ON mcp.id = mr.active_profile_id`
  );

  const staleModels: string[] = [];

  for (const row of res.rows) {
    const artifactRev =
      row.artifact_sha256 ||
      row.gguf_header_sha256 ||
      `${row.file_size_bytes ?? "missing"}:${row.file_mtime_ms ?? "0"}`;

    const currentFp = buildModelConfigFingerprint({
      modelId: row.id,
      artifactRevision: artifactRev,
      quantization: row.quantization || "unknown",
      configuredContextLimit: row.configured_context_limit,
      endpointUrl: row.endpoint_url,
      generationDefaults: row.generation_defaults ?? {
        temperature: 0,
        maxOutputTokens: 512,
      },
      promptVersions,
      toolSchemaHash,
    });

    if (row.config_fingerprint !== currentFp) {
      await dbQuery(
        `UPDATE model_registry SET config_fingerprint = $2, updated_at = NOW() WHERE id = $1`,
        [row.id, currentFp]
      );
    }

    if (
      (row.activation_state === "approved" ||
        row.activation_state === "restricted") &&
      row.profile_fingerprint &&
      row.profile_fingerprint !== currentFp
    ) {
      await dbQuery(
        `UPDATE model_registry
         SET activation_state = 'stale', updated_at = NOW()
         WHERE id = $1`,
        [row.id]
      );
      if (row.active_profile_id) {
        await dbQuery(
          `UPDATE model_capability_profiles
           SET activation_state = 'stale', updated_at = NOW()
           WHERE id = $1 AND activation_state IN ('approved','restricted')`,
          [row.active_profile_id]
        );
      }
      await dbQuery(
        `INSERT INTO model_approval_history (
          model_id, profile_id, previous_state, next_state,
          previous_categories, next_categories, action, reason
        ) VALUES ($1,$2,$3,'stale',$4::jsonb,'[]'::jsonb,'auto_stale_drift',$5)`,
        [
          row.id,
          row.active_profile_id,
          row.activation_state,
          JSON.stringify(row.profile_approved_categories ?? []),
          "Configuration, model artifact, or published prompt/tool schema changed; re-benchmarking required.",
        ]
      );
      staleModels.push(row.id);
    }
  }

  return staleModels;
}
