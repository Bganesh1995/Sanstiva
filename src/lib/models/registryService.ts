import fs from "fs";
import path from "path";
import { getServerConfig } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import {
  detectAndMarkConfigDrift,
  mapProfileRow,
} from "@/lib/benchmarks/benchmarksRepo";
import { computeGgufHeaderSha256 } from "@/lib/benchmarks/fingerprint";
import type {
  ModelActivationState,
  ModelCapabilityProfileRecord,
} from "@/lib/benchmarks/types";
import { getInferenceReadiness } from "@/lib/inference";
import { inspectGgufFile } from "./ggufParser";
import { redactSecretsFromText } from "@/lib/ops/logging";
import type { InferenceCallKind } from "@/lib/prompts/types";
import type {
  InferenceRunTelemetry,
  ModelBenchmarkSummary,
  ModelCapabilities,
  ModelRegistryEntry,
  SyncVaultSummary,
  TokenizerMetadata,
} from "./types";
export type { SyncVaultSummary } from "./types";

interface DbModelRow {
  id: string;
  display_name: string;
  file_path: string;
  file_name: string;
  file_size_bytes: string | number | null;
  file_mtime_ms: string | number | null;
  provenance: string;
  license_ref: string;
  architecture: string;
  quantization: string;
  tokenizer_info: TokenizerMetadata;
  training_context_length: number | null;
  configured_context_limit: number;
  is_default_configured: boolean;
  is_downloaded: boolean;
  is_validated: boolean;
  validation_error: string | null;
  is_benchmarked: boolean;
  capabilities: ModelCapabilities;
  last_benchmark: ModelBenchmarkSummary | null;
  endpoint_url: string | null;
  artifact_sha256: string | null;
  gguf_header_sha256: string | null;
  data_location_policy: "local_only" | "private_network";
  hardware_tier: string;
  generation_defaults: { temperature?: number; maxOutputTokens?: number } | null;
  activation_state: ModelActivationState;
  active_profile_id: string | null;
  config_fingerprint: string | null;
  updated_at: Date | string;
}

interface DbInferenceRunRow {
  id: string | number;
  model_id: string;
  request_type: "chat" | "benchmark";
  call_kind?: string;
  prompt_role?: string | null;
  prompt_version?: number | null;
  task_id?: string | null;
  estimated_prompt_tokens?: number | null;
  tokenizer_source?: string | null;
  status: "completed" | "cancelled" | "failed" | "overloaded" | "timed_out";
  queue_time_ms: number;
  ttft_ms: number | null;
  generation_duration_ms: number | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  error_code: string | null;
  error_message: string | null;
  created_at: Date | string;
  completed_at: Date | string | null;
}

export function createUntestedCapabilities(): ModelCapabilities {
  const untested = {
    status: "unavailable" as const,
    testedAt: null,
    detail: "Unavailable until tested against a loaded model",
  };
  return {
    textGeneration: { ...untested },
    streaming: { ...untested },
    toolCalling: {
      status: "unavailable",
      testedAt: null,
      detail: "Unavailable — tool calling not tested",
    },
    structuredOutput: {
      status: "unavailable",
      testedAt: null,
      detail: "Unavailable — structured output not tested",
    },
  };
}

function normalizeMatchKey(value: string): string {
  return value.toLowerCase().replace(/\.gguf$/i, "").replace(/[^a-z0-9]+/g, "");
}

function doesLoadedModelMatch(
  entry: { id: string; fileName: string; filePath: string; displayName: string },
  loadedId: string
): boolean {
  const candidates = [entry.id, entry.fileName, entry.filePath, entry.displayName];
  if (candidates.some((c) => c === loadedId)) return true;

  const normLoaded = normalizeMatchKey(loadedId);
  return candidates.some((c) => {
    const normCand = normalizeMatchKey(c);
    return normCand.length > 0 && normLoaded === normCand;
  });
}

function defaultTokenizerMetadata(): TokenizerMetadata {
  return {
    model: "unknown",
    pre: "unknown",
    vocabSize: null,
    bosTokenId: null,
    eosTokenId: null,
    chatTemplatePresent: false,
  };
}

function sanitizeCapabilities(raw: unknown): ModelCapabilities {
  const defaults = createUntestedCapabilities();
  if (typeof raw !== "object" || raw === null) return defaults;
  const obj = raw as Partial<ModelCapabilities>;
  return {
    textGeneration: obj.textGeneration ?? defaults.textGeneration,
    streaming: obj.streaming ?? defaults.streaming,
    toolCalling: obj.toolCalling ?? defaults.toolCalling,
    structuredOutput: obj.structuredOutput ?? defaults.structuredOutput,
  };
}

function mapDbRowToEntry(
  row: DbModelRow,
  loadedModelIds: string[],
  inferenceHealthy: boolean,
  activeProfile?: ModelCapabilityProfileRecord | null
): ModelRegistryEntry {
  const matchedLoaded = loadedModelIds.some((loadedId) =>
    doesLoadedModelMatch(
      {
        id: row.id,
        fileName: row.file_name,
        filePath: row.file_path,
        displayName: row.display_name,
      },
      loadedId
    )
  );

  const genDef = row.generation_defaults ?? {};
  return {
    id: row.id,
    displayName: row.display_name,
    filePath: row.file_path,
    fileName: row.file_name,
    fileSizeBytes:
      row.file_size_bytes !== null ? Number(row.file_size_bytes) : null,
    fileMtimeMs: row.file_mtime_ms !== null ? Number(row.file_mtime_ms) : null,
    provenance: row.provenance || "unknown",
    licenseRef: row.license_ref || "unknown",
    architecture: row.architecture || "unknown",
    quantization: row.quantization || "unknown",
    tokenizerInfo: row.tokenizer_info ?? defaultTokenizerMetadata(),
    trainingContextLength: row.training_context_length,
    configuredContextLimit: row.configured_context_limit,
    isDefaultConfigured: row.is_default_configured,
    downloaded: row.is_downloaded,
    validated: row.is_validated,
    validationError: row.validation_error,
    loaded: matchedLoaded,
    healthy: matchedLoaded && inferenceHealthy,
    benchmarked: row.is_benchmarked,
    capabilities: sanitizeCapabilities(row.capabilities),
    lastBenchmark: row.last_benchmark,
    endpointUrl: row.endpoint_url ?? null,
    artifactSha256: row.artifact_sha256 ?? null,
    ggufHeaderSha256: row.gguf_header_sha256 ?? null,
    dataLocationPolicy: row.data_location_policy ?? "local_only",
    hardwareTier: row.hardware_tier || "local-gpu-workstation",
    generationDefaults: {
      temperature: typeof genDef.temperature === "number" ? genDef.temperature : 0,
      maxOutputTokens:
        typeof genDef.maxOutputTokens === "number" ? genDef.maxOutputTokens : 512,
    },
    activationState: row.activation_state ?? "registered",
    activeProfileId: row.active_profile_id ?? null,
    configFingerprint: row.config_fingerprint ?? null,
    activeProfile: activeProfile ?? null,
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  };
}

function resolveModelsRegistryJsonPath(): string {
  return path.resolve(process.cwd(), "config", "models.json");
}

function pruneModelsFromConfigFile(
  removeIds: Set<string>,
  fallbackModels: Array<{ id: string; name: string; filename: string; configuredContextLimit: number }> = []
): string[] {
  if (removeIds.size === 0) return [];
  const registryPath = resolveModelsRegistryJsonPath();
  if (!fs.existsSync(registryPath)) return [];

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(fs.readFileSync(registryPath, "utf-8")) as Record<string, unknown>;
  } catch {
    return [];
  }
  if (!Array.isArray(parsed.models)) return [];

  const existingModels = parsed.models as Array<Record<string, unknown>>;
  const prunedIds: string[] = [];
  let nextModels = existingModels.filter((entry) => {
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (id && removeIds.has(id)) {
      prunedIds.push(id);
      return false;
    }
    return true;
  });

  if (prunedIds.length === 0) return [];

  // Keep config/models.json non-empty so loadModelsRegistry() invariant stays valid.
  if (nextModels.length === 0) {
    const replacement = fallbackModels.find((m) => !removeIds.has(m.id));
    if (!replacement) {
      return [];
    }
    nextModels = [replacement];
  }

  const currentDefault =
    typeof parsed.defaultModel === "string" ? parsed.defaultModel.trim() : "";
  const hasDefault = nextModels.some(
    (entry) => typeof entry.id === "string" && entry.id.trim() === currentDefault
  );
  const nextDefault = hasDefault
    ? currentDefault
    : String((nextModels[0] as Record<string, unknown>).id ?? "");

  const updated = {
    ...parsed,
    defaultModel: nextDefault,
    models: nextModels,
  };
  fs.writeFileSync(registryPath, JSON.stringify(updated, null, 2) + "\n", "utf-8");
  return prunedIds;
}

export async function syncModelRegistryWithDisk(options?: {
  pruneMissingConfigEntries?: boolean;
}): Promise<SyncVaultSummary> {
  await ensureDatabaseSchema();
  const config = getServerConfig();
  const vaultDir = path.resolve(config.modelsVaultPath);

  const [existingRes, activeBenchRes] = await Promise.all([
    dbQuery<DbModelRow>("SELECT * FROM model_registry"),
    dbQuery<{ model_id: string }>(
      `SELECT DISTINCT model_id
       FROM benchmark_jobs
       WHERE status IN ('queued', 'running')`
    ),
  ]);
  const activeBenchmarkModelIds = new Set(activeBenchRes.rows.map((r) => r.model_id));

  const existingById = new Map<string, DbModelRow>();
  const existingByPath = new Map<string, DbModelRow>();
  for (const row of existingRes.rows) {
    existingById.set(row.id, row);
    existingByPath.set(path.resolve(row.file_path), row);
  }

  const configuredByFile = new Map<
    string,
    (typeof config.modelsRegistry.models)[number]
  >();
  for (const cfgModel of config.modelsRegistry.models) {
    configuredByFile.set(cfgModel.filename.toLowerCase(), cfgModel);
  }

  const diskFiles = new Map<string, { fileName: string; fullPath: string; size: number; mtimeMs: number }>();
  // Finish the scan before reconciling so an unavailable vault cannot look empty.
  for (const entryName of fs.readdirSync(vaultDir)) {
    if (!entryName.toLowerCase().endsWith(".gguf")) continue;
    const fullPath = path.resolve(vaultDir, entryName);
    const stat = fs.statSync(fullPath);
    if (!stat.isFile()) continue;
    diskFiles.set(entryName.toLowerCase(), {
      fileName: entryName,
      fullPath,
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
    });
  }

  const seenIds = new Set<string>();
  const addedIds: string[] = [];
  const updatedIds: string[] = [];
  const removedIds: string[] = [];
  const missingProtectedIds: string[] = [];
  const missingConfigIdsToPrune: string[] = [];

  // 1. Upsert configured models from config/models.json ONLY when present on disk or protected
  for (const cfgModel of config.modelsRegistry.models) {
    const resolvedPath = path.resolve(vaultDir, cfgModel.filename);
    const diskFile = diskFiles.get(cfgModel.filename.toLowerCase());
    const existing = existingById.get(cfgModel.id);
    const isDefault = cfgModel.id === config.modelsRegistry.defaultModel;

    if (!diskFile) {
      const isProtectedOrRunning =
        Boolean(existing) &&
        (existing!.activation_state === "approved" ||
          existing!.activation_state === "restricted" ||
          existing!.active_profile_id !== null ||
          activeBenchmarkModelIds.has(cfgModel.id));

      if (isProtectedOrRunning) {
        seenIds.add(cfgModel.id);
        missingProtectedIds.push(cfgModel.id);
        await dbQuery(
          `UPDATE model_registry SET
            file_path = $2,
            file_name = $3,
            file_size_bytes = NULL,
            file_mtime_ms = NULL,
            artifact_sha256 = NULL,
            gguf_header_sha256 = NULL,
            is_default_configured = $4,
            is_downloaded = FALSE,
            is_validated = FALSE,
            validation_error = $5,
            activation_state = CASE
              WHEN activation_state IN ('approved', 'restricted') THEN 'stale'
              ELSE activation_state
            END,
            updated_at = NOW()
          WHERE id = $1`,
          [
            cfgModel.id,
            resolvedPath,
            cfgModel.filename,
            isDefault,
            `Model file not found at ${resolvedPath}`,
          ]
        );
      } else {
        // Cleanly drop missing unapproved entries so deleted .gguf files never linger as ghost cards.
        if (existing) {
          await dbQuery("DELETE FROM model_registry WHERE id = $1", [cfgModel.id]);
          removedIds.push(cfgModel.id);
        }
        missingConfigIdsToPrune.push(cfgModel.id);
      }
      continue;
    }

    seenIds.add(cfgModel.id);

    const fileUnchanged =
      existing &&
      existing.is_downloaded &&
      Number(existing.file_size_bytes) === diskFile.size &&
      Number(existing.file_mtime_ms) === diskFile.mtimeMs;

    if (fileUnchanged) {
      await dbQuery(
        `UPDATE model_registry SET
          display_name = $2,
          is_default_configured = $3,
          updated_at = NOW()
        WHERE id = $1`,
        [cfgModel.id, cfgModel.name, isDefault]
      );
      continue;
    }

    const gguf = inspectGgufFile(diskFile.fullPath);
    const ggufHeaderSha256 = computeGgufHeaderSha256(diskFile.fullPath);
    const provenance =
      gguf.provenance !== "unknown"
        ? gguf.provenance
        : cfgModel.provenance ?? "unknown";
    const licenseRef =
      gguf.licenseRef !== "unknown"
        ? gguf.licenseRef
        : cfgModel.licenseRef ?? "unknown";

    await dbQuery(
      `INSERT INTO model_registry (
        id, display_name, file_path, file_name, file_size_bytes, file_mtime_ms,
        provenance, license_ref, architecture, quantization, tokenizer_info,
        training_context_length, configured_context_limit, is_default_configured,
        is_downloaded, is_validated, validation_error, is_benchmarked, capabilities,
        last_benchmark, gguf_header_sha256, artifact_sha256, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,TRUE,$15,$16,FALSE,$17::jsonb,NULL,$18,NULL,NOW())
      ON CONFLICT (id) DO UPDATE SET
        display_name = EXCLUDED.display_name,
        file_path = EXCLUDED.file_path,
        file_name = EXCLUDED.file_name,
        file_size_bytes = EXCLUDED.file_size_bytes,
        file_mtime_ms = EXCLUDED.file_mtime_ms,
        provenance = EXCLUDED.provenance,
        license_ref = EXCLUDED.license_ref,
        architecture = EXCLUDED.architecture,
        quantization = EXCLUDED.quantization,
        tokenizer_info = EXCLUDED.tokenizer_info,
        training_context_length = EXCLUDED.training_context_length,
        configured_context_limit = CASE
          WHEN model_registry.configured_context_limit IS NULL THEN EXCLUDED.configured_context_limit
          ELSE model_registry.configured_context_limit
        END,
        is_default_configured = EXCLUDED.is_default_configured,
        is_downloaded = TRUE,
        is_validated = EXCLUDED.is_validated,
        validation_error = EXCLUDED.validation_error,
        is_benchmarked = FALSE,
        capabilities = EXCLUDED.capabilities,
        last_benchmark = NULL,
        gguf_header_sha256 = EXCLUDED.gguf_header_sha256,
        artifact_sha256 = NULL,
        activation_state = CASE
          WHEN model_registry.activation_state IN ('approved', 'restricted') THEN 'stale'
          ELSE model_registry.activation_state
        END,
        updated_at = NOW()`,
      [
        cfgModel.id,
        cfgModel.name,
        diskFile.fullPath,
        diskFile.fileName,
        diskFile.size,
        diskFile.mtimeMs,
        provenance,
        licenseRef,
        gguf.architecture,
        gguf.quantization,
        JSON.stringify(gguf.tokenizerInfo),
        gguf.trainingContextLength,
        cfgModel.configuredContextLimit,
        isDefault,
        gguf.valid,
        gguf.validationError,
        JSON.stringify(createUntestedCapabilities()),
        ggufHeaderSha256,
      ]
    );
    if (existing) {
      updatedIds.push(cfgModel.id);
    } else {
      addedIds.push(cfgModel.id);
    }
  }

  // 2. Discover any untracked .gguf files present in vault folder
  const discoveredFallbacks: Array<{
    id: string;
    name: string;
    filename: string;
    configuredContextLimit: number;
  }> = [];

  for (const [lowerName, diskFile] of Array.from(diskFiles.entries())) {
    if (configuredByFile.has(lowerName)) continue;

    const existing = existingByPath.get(diskFile.fullPath);
    const derivedId =
      existing?.id ??
      diskFile.fileName
        .replace(/\.gguf$/i, "")
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-");
    seenIds.add(derivedId);

    const ggufNameFallback = diskFile.fileName.replace(/\.gguf$/i, "");
    discoveredFallbacks.push({
      id: derivedId,
      name: existing?.display_name || ggufNameFallback,
      filename: diskFile.fileName,
      configuredContextLimit:
        existing?.configured_context_limit ?? config.defaultContextLimit,
    });

    const fileUnchanged =
      existing &&
      existing.is_downloaded &&
      Number(existing.file_size_bytes) === diskFile.size &&
      Number(existing.file_mtime_ms) === diskFile.mtimeMs;

    if (fileUnchanged) continue;

    const gguf = inspectGgufFile(diskFile.fullPath);
    const ggufHeaderSha256 = computeGgufHeaderSha256(diskFile.fullPath);
    const displayName = gguf.ggufName || ggufNameFallback;

    await dbQuery(
      `INSERT INTO model_registry (
        id, display_name, file_path, file_name, file_size_bytes, file_mtime_ms,
        provenance, license_ref, architecture, quantization, tokenizer_info,
        training_context_length, configured_context_limit, is_default_configured,
        is_downloaded, is_validated, validation_error, is_benchmarked, capabilities,
        last_benchmark, gguf_header_sha256, artifact_sha256, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,FALSE,TRUE,$14,$15,FALSE,$16::jsonb,NULL,$17,NULL,NOW())
      ON CONFLICT (id) DO UPDATE SET
        display_name = EXCLUDED.display_name,
        file_path = EXCLUDED.file_path,
        file_name = EXCLUDED.file_name,
        file_size_bytes = EXCLUDED.file_size_bytes,
        file_mtime_ms = EXCLUDED.file_mtime_ms,
        provenance = EXCLUDED.provenance,
        license_ref = EXCLUDED.license_ref,
        architecture = EXCLUDED.architecture,
        quantization = EXCLUDED.quantization,
        tokenizer_info = EXCLUDED.tokenizer_info,
        training_context_length = EXCLUDED.training_context_length,
        is_downloaded = TRUE,
        is_validated = EXCLUDED.is_validated,
        validation_error = EXCLUDED.validation_error,
        is_benchmarked = FALSE,
        capabilities = EXCLUDED.capabilities,
        last_benchmark = NULL,
        gguf_header_sha256 = EXCLUDED.gguf_header_sha256,
        artifact_sha256 = NULL,
        activation_state = CASE
          WHEN model_registry.activation_state IN ('approved', 'restricted') THEN 'stale'
          ELSE model_registry.activation_state
        END,
        updated_at = NOW()`,
      [
        derivedId,
        displayName,
        diskFile.fullPath,
        diskFile.fileName,
        diskFile.size,
        diskFile.mtimeMs,
        gguf.provenance,
        gguf.licenseRef,
        gguf.architecture,
        gguf.quantization,
        JSON.stringify(gguf.tokenizerInfo),
        gguf.trainingContextLength,
        config.defaultContextLimit,
        gguf.valid,
        gguf.validationError,
        JSON.stringify(createUntestedCapabilities()),
        ggufHeaderSha256,
      ]
    );
    if (existing) {
      updatedIds.push(derivedId);
    } else {
      addedIds.push(derivedId);
    }
  }

  // 3. Handle any DB rows whose files are no longer on disk and not active in config
  for (const row of existingRes.rows) {
    if (seenIds.has(row.id) || missingConfigIdsToPrune.includes(row.id)) continue;
    const isProtectedOrRunning =
      row.activation_state === "approved" ||
      row.activation_state === "restricted" ||
      row.active_profile_id !== null ||
      activeBenchmarkModelIds.has(row.id);

    if (isProtectedOrRunning) {
      missingProtectedIds.push(row.id);
      await dbQuery(
        `UPDATE model_registry SET
          is_downloaded = FALSE,
          is_validated = FALSE,
          is_default_configured = FALSE,
          activation_state = CASE
            WHEN activation_state IN ('approved', 'restricted') THEN 'stale'
            ELSE activation_state
          END,
          validation_error = 'File removed from vault and not present in configuration',
          updated_at = NOW()
        WHERE id = $1`,
        [row.id]
      );
    } else {
      await dbQuery("DELETE FROM model_registry WHERE id = $1", [row.id]);
      removedIds.push(row.id);
    }
  }

  const prunedConfigIds =
    options?.pruneMissingConfigEntries && missingConfigIdsToPrune.length > 0
      ? pruneModelsFromConfigFile(
          new Set(missingConfigIdsToPrune),
          discoveredFallbacks
        )
      : [];

  return {
    vaultPath: vaultDir,
    totalDiskFiles: diskFiles.size,
    addedIds,
    updatedIds,
    removedIds,
    missingProtectedIds,
    prunedConfigIds,
  };
}

export async function removeModelRegistryEntry(input: {
  modelId: string;
  deleteFile?: boolean;
}): Promise<
  | {
      ok: true;
      modelId: string;
      deletedFile: boolean;
      prunedFromConfig: boolean;
    }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  await ensureDatabaseSchema();
  const config = getServerConfig();
  const vaultDir = path.resolve(config.modelsVaultPath);

  const rowRes = await dbQuery<DbModelRow>(
    "SELECT * FROM model_registry WHERE id = $1",
    [input.modelId]
  );
  const row = rowRes.rows[0];
  if (!row) {
    return { ok: false, status: 404, error: `Model "${input.modelId}" not found.` };
  }

  const activeJobRes = await dbQuery<{ id: number }>(
    `SELECT id FROM benchmark_jobs WHERE model_id = $1 AND status IN ('queued', 'running') LIMIT 1`,
    [input.modelId]
  );
  if (activeJobRes.rows.length > 0) {
    return {
      ok: false,
      status: 409,
      error: "Cannot remove a model while an evaluation benchmark job is queued or running.",
    };
  }

  if (
    (row.activation_state === "approved" || row.activation_state === "restricted") &&
    row.is_downloaded
  ) {
    return {
      ok: false,
      status: 409,
      error:
        "Disable this model in Review / Approve before removing it from Sanctiva.",
    };
  }

  let deletedFile = false;
  if (input.deleteFile && row.file_name) {
    const safeName = path.basename(row.file_name);
    if (!safeName || !safeName.toLowerCase().endsWith(".gguf")) {
      return { ok: false, status: 400, error: "Unsafe model filename on record." };
    }
    const targetPath = path.resolve(vaultDir, safeName);
    if (!targetPath.startsWith(vaultDir + path.sep)) {
      return { ok: false, status: 400, error: "Model file path escapes vault directory." };
    }

    if (fs.existsSync(targetPath)) {
      const lstat = fs.lstatSync(targetPath);
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        return { ok: false, status: 400, error: "Refusing to unlink non-regular vault file." };
      }
      try {
        fs.unlinkSync(targetPath);
        deletedFile = true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          status: 409,
          error: `Could not delete ${safeName} from disk (${msg}). Stop any running llama-server using this file first.`,
        };
      }
    }
  }

  // Find replacement candidates in case this was listed as defaultModel in config/models.json
  const remainingRes = await dbQuery<{
    id: string;
    display_name: string;
    file_name: string;
    configured_context_limit: number;
  }>(
    `SELECT id, display_name, file_name, configured_context_limit
     FROM model_registry
     WHERE id <> $1 AND is_downloaded = TRUE
     ORDER BY is_default_configured DESC, display_name ASC`,
    [input.modelId]
  );

  const prunedIds = pruneModelsFromConfigFile(
    new Set([input.modelId]),
    remainingRes.rows.map((r) => ({
      id: r.id,
      name: r.display_name,
      filename: r.file_name,
      configuredContextLimit: r.configured_context_limit,
    }))
  );

  await dbQuery("DELETE FROM model_registry WHERE id = $1", [input.modelId]);

  return {
    ok: true,
    modelId: input.modelId,
    deletedFile,
    prunedFromConfig: prunedIds.length > 0,
  };
}

export async function listModelRegistryWithRuntimeState(
  signal?: AbortSignal,
  options?: { registryAlreadySynced?: boolean }
): Promise<{
  models: ModelRegistryEntry[];
  readiness: Awaited<ReturnType<typeof getInferenceReadiness>>;
}> {
  if (!options?.registryAlreadySynced) await syncModelRegistryWithDisk();
  await detectAndMarkConfigDrift();

  const [dbRes, profileRes, defaultReadiness] = await Promise.all([
    dbQuery<DbModelRow>(
      `SELECT * FROM model_registry ORDER BY is_default_configured DESC, is_downloaded DESC, display_name ASC`
    ),
    dbQuery<Parameters<typeof mapProfileRow>[0]>(
      `SELECT mcp.*
       FROM model_capability_profiles mcp
       JOIN model_registry mr ON mr.active_profile_id = mcp.id`
    ),
    getInferenceReadiness(signal),
  ]);

  const profileByModelId = new Map<string, ModelCapabilityProfileRecord>();
  for (const pRow of profileRes.rows) {
    profileByModelId.set(pRow.model_id, mapProfileRow(pRow));
  }

  // Query readiness for any model configured with a dedicated local private endpoint_url
  const distinctEndpoints = Array.from(
    new Set(
      dbRes.rows
        .map((r) => r.endpoint_url?.trim())
        .filter((u): u is string => Boolean(u))
    )
  );
  const endpointReadinessMap = new Map<
    string,
    Awaited<ReturnType<typeof getInferenceReadiness>>
  >();
  await Promise.all(
    distinctEndpoints.map(async (ep) => {
      try {
        endpointReadinessMap.set(ep, await getInferenceReadiness(signal, ep));
      } catch {
        // Offline / blocked endpoint leaves model unloaded & unhealthy
      }
    })
  );

  const models = dbRes.rows.map((row) => {
    const customEp = row.endpoint_url?.trim();
    const epReadiness = customEp
      ? endpointReadinessMap.get(customEp)
      : defaultReadiness;
    const loadedIds = epReadiness ? epReadiness.loadedModels.map((m) => m.id) : [];
    const healthy = epReadiness ? epReadiness.ready : false;
    return mapDbRowToEntry(
      row,
      loadedIds,
      healthy,
      profileByModelId.get(row.id) ?? null
    );
  });

  return { models, readiness: defaultReadiness };
}

export async function getModelRegistryEntryById(
  modelId: string,
  signal?: AbortSignal
): Promise<{
  model: ModelRegistryEntry | null;
  readiness: Awaited<ReturnType<typeof getInferenceReadiness>>;
}> {
  const { models, readiness } = await listModelRegistryWithRuntimeState(signal);
  const match =
    models.find(
      (m) =>
        m.id === modelId ||
        normalizeMatchKey(m.id) === normalizeMatchKey(modelId) ||
        normalizeMatchKey(m.fileName) === normalizeMatchKey(modelId)
    ) ?? null;
  return { model: match, readiness };
}

export async function recordInferenceRun(input: {
  modelId: string;
  requestType: "chat" | "benchmark";
  callKind?: InferenceCallKind;
  status: "completed" | "cancelled" | "failed" | "overloaded" | "timed_out";
  queueTimeMs: number;
  ttftMs: number | null;
  generationDurationMs: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  taskId?: string | null;
  conversationId?: string | null;
  routingDecisionId?: string | null;
  promptRole?: string | null;
  promptVersion?: number | null;
  promptVersionId?: number | null;
  estimatedPromptTokens?: number | null;
  tokenizerSource?: string | null;
}): Promise<number | null> {
  try {
    await ensureDatabaseSchema();
    const res = await dbQuery<{ id: string | number }>(
      `INSERT INTO inference_runs (
        model_id, request_type, call_kind, status, queue_time_ms, ttft_ms,
        generation_duration_ms, prompt_tokens, completion_tokens, total_tokens,
        error_code, error_message, task_id, conversation_id, routing_decision_id,
        prompt_role, prompt_version, prompt_version_id, estimated_prompt_tokens,
        tokenizer_source, completed_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,NOW())
      RETURNING id`,
      [
        input.modelId,
        input.requestType,
        input.callKind ?? input.requestType,
        input.status,
        Math.max(0, Math.round(input.queueTimeMs)),
        input.ttftMs,
        input.generationDurationMs,
        input.promptTokens,
        input.completionTokens,
        input.totalTokens,
        input.errorCode ?? null,
        input.errorMessage ? redactSecretsFromText(input.errorMessage, 500) : null,
        input.taskId ?? null,
        input.conversationId ?? null,
        input.routingDecisionId ?? null,
        input.promptRole ?? null,
        input.promptVersion ?? null,
        input.promptVersionId ?? null,
        input.estimatedPromptTokens ?? null,
        input.tokenizerSource ?? null,
      ]
    );
    return res.rows[0] ? Number(res.rows[0].id) : null;
  } catch (err) {
    console.error("[Sanctiva Telemetry] Failed to persist inference run:", err);
    return null;
  }
}

export async function listRecentInferenceRuns(
  limit = 15
): Promise<InferenceRunTelemetry[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbInferenceRunRow>(
    `SELECT * FROM inference_runs ORDER BY created_at DESC, id DESC LIMIT $1`,
    [limit]
  );

  return res.rows.map((row) => ({
    id: Number(row.id),
    modelId: row.model_id,
    requestType: row.request_type,
    callKind: row.call_kind,
    promptRole: row.prompt_role ?? null,
    promptVersion: row.prompt_version ?? null,
    taskId: row.task_id ?? null,
    estimatedPromptTokens: row.estimated_prompt_tokens ?? null,
    tokenizerSource: row.tokenizer_source ?? null,
    status: row.status,
    queueTimeMs: row.queue_time_ms,
    ttftMs: row.ttft_ms,
    generationDurationMs: row.generation_duration_ms,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    completedAt:
      row.completed_at instanceof Date
        ? row.completed_at.toISOString()
        : row.completed_at
        ? String(row.completed_at)
        : null,
  }));
}

export async function recordBenchmarkResult(
  modelId: string,
  summary: ModelBenchmarkSummary,
  streamVerified: boolean,
  capabilityProbes?: {
    toolCalling?: { status: "verified" | "unavailable" | "failed"; detail: string };
    structuredOutput?: { status: "verified" | "unavailable" | "failed"; detail: string };
  }
): Promise<void> {
  await ensureDatabaseSchema();
  const existing = await dbQuery<DbModelRow>(
    "SELECT capabilities FROM model_registry WHERE id = $1",
    [modelId]
  );

  const currentCaps = sanitizeCapabilities(existing.rows[0]?.capabilities);
  const testedAt = summary.benchmarkedAt ?? new Date().toISOString();

  // Only verify capabilities actually exercised and passed by bounded probes.
  const nextCaps: ModelCapabilities = {
    textGeneration: {
      status: summary.error ? "failed" : "verified",
      testedAt,
      detail: summary.error
        ? `Failed benchmark: ${summary.error}`
        : `Verified via bounded /v1/chat/completions benchmark (${summary.completionTokens ?? "n/a"} tokens)`,
    },
    streaming: {
      status: summary.error ? "failed" : streamVerified ? "verified" : "unavailable",
      testedAt,
      detail: summary.error
        ? `Streaming check failed: ${summary.error}`
        : streamVerified
        ? `Verified SSE token streaming (TTFT ${summary.ttftMs ?? "n/a"}ms)`
        : "No streamed token chunks observed",
    },
    toolCalling: capabilityProbes?.toolCalling
      ? {
          status: capabilityProbes.toolCalling.status,
          testedAt,
          detail: capabilityProbes.toolCalling.detail,
        }
      : currentCaps.toolCalling,
    structuredOutput: capabilityProbes?.structuredOutput
      ? {
          status: capabilityProbes.structuredOutput.status,
          testedAt,
          detail: capabilityProbes.structuredOutput.detail,
        }
      : currentCaps.structuredOutput,
  };

  await dbQuery(
    `UPDATE model_registry SET
      is_benchmarked = $2,
      last_benchmark = $3::jsonb,
      capabilities = $4::jsonb,
      updated_at = NOW()
    WHERE id = $1`,
    [
      modelId,
      summary.error === null,
      JSON.stringify(summary),
      JSON.stringify(nextCaps),
    ]
  );
}
