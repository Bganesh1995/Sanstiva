import crypto from "crypto";
import fs from "fs";
import os from "os";
import { dbQuery } from "@/lib/db/pool";
import { ACTIVE_EVAL_DATASET_VERSION } from "./datasetDefinition";
import type { HardwareProfileSnapshot } from "./types";

export function computeGgufHeaderSha256(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const fd = fs.openSync(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(65536);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
      return crypto
        .createHash("sha256")
        .update(buf.subarray(0, bytesRead))
        .digest("hex");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

export async function computeFullFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

export async function getPromptAndToolVersionSnapshot(): Promise<{
  promptVersions: Record<string, number>;
  toolSchemaHash: string;
}> {
  const [promptRes, agentRes] = await Promise.all([
    dbQuery<{ role_key: string; published_version: number | null }>(
      `SELECT role_key, published_version FROM prompt_templates ORDER BY role_key ASC`
    ),
    dbQuery<{
      id: string;
      permitted_tools: unknown;
      tool_schemas: unknown;
      model_requirements: unknown;
    }>(
      `SELECT id, permitted_tools, tool_schemas, model_requirements
       FROM agent_definitions
       WHERE is_enabled = TRUE
       ORDER BY id ASC`
    ),
  ]);

  const promptVersions: Record<string, number> = {};
  for (const row of promptRes.rows) {
    promptVersions[row.role_key] = row.published_version ?? 1;
  }

  const toolSchemaHash = crypto
    .createHash("sha256")
    .update(JSON.stringify(agentRes.rows))
    .digest("hex");

  return { promptVersions, toolSchemaHash };
}

export function buildModelConfigFingerprint(input: {
  modelId: string;
  artifactRevision: string;
  quantization: string;
  configuredContextLimit: number;
  endpointUrl: string | null;
  generationDefaults: Record<string, unknown>;
  promptVersions: Record<string, number>;
  toolSchemaHash: string;
  datasetVersion?: string;
}): string {
  const canonical = {
    modelId: input.modelId,
    artifactRevision: input.artifactRevision,
    quantization: input.quantization,
    configuredContextLimit: input.configuredContextLimit,
    endpointUrl: input.endpointUrl?.trim() || "default",
    generationDefaults: input.generationDefaults,
    promptVersions: Object.keys(input.promptVersions)
      .sort()
      .reduce<Record<string, number>>((acc, k) => {
        acc[k] = input.promptVersions[k];
        return acc;
      }, {}),
    toolSchemaHash: input.toolSchemaHash,
    datasetVersion: input.datasetVersion ?? ACTIVE_EVAL_DATASET_VERSION,
  };

  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonical))
    .digest("hex");
}

export function collectLocalHardwareSnapshot(
  configuredAccelerator?: string | null
): HardwareProfileSnapshot {
  const cpus = os.cpus();
  return {
    platform: `${os.platform()} ${os.release()}`,
    arch: os.arch(),
    cpuModel: cpus[0]?.model?.trim() || "unknown-cpu",
    cpuCores: cpus.length,
    totalMemoryMb: Math.round(os.totalmem() / (1024 * 1024)),
    configuredAccelerator:
      configuredAccelerator?.trim() ||
      process.env.SANCTIVA_HARDWARE_PROFILE?.trim() ||
      "local-host-gpu-or-cpu",
    memoryMeasurementStatus: "unavailable",
  };
}
