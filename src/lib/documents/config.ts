import fs from "fs";
import path from "path";
import { ConfigValidationError } from "@/lib/config";
import type { EmbeddingModelConfig } from "./types";

export interface KnowledgeRuntimeConfig {
  qdrantBaseUrl: string;
  qdrantCollectionName: string;
  embeddingBaseUrl: string;
  embeddingModelId: string;
  embeddingDimensions: number;
  embeddingFilePath: string;
  documentsStoragePath: string;
  maxFileBytes: number;
  workerMaxChunksPerDoc: number;
  workerPollIntervalMs: number;
  embeddingModelMeta: EmbeddingModelConfig;
}

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === "localhost" ||
    lower === "127.0.0.1" ||
    lower === "::1" ||
    lower === "[::1]" ||
    lower.endsWith(".local") ||
    lower.endsWith(".internal")
  ) {
    return true;
  }

  // Docker Compose / local single-label hostnames (e.g., sanctiva-knowledge)
  if (!lower.includes(".") && /^[a-z0-9-]+$/i.test(lower)) {
    return true;
  }

  if (lower.startsWith("10.") || lower.startsWith("192.168.")) {
    return true;
  }

  const octets = lower.split(".");
  if (octets.length === 4 && octets[0] === "172") {
    const second = Number(octets[1]);
    if (second >= 16 && second <= 31) {
      return true;
    }
  }

  return false;
}

function validatePrivateHttpUrl(rawUrl: string, envName: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigValidationError(`Invalid URL configured for ${envName}.`);
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigValidationError(`${envName} must use http:// or https://.`);
  }

  if (!isPrivateOrLocalHostname(parsed.hostname)) {
    throw new ConfigValidationError(
      `${envName} host "${parsed.hostname}" is not a private/local address. External knowledge or embedding services are blocked.`
    );
  }

  return parsed.toString().replace(/\/+$/, "");
}

function parseBoundedInt(
  rawValue: string | undefined,
  envName: string,
  fallback: number,
  min: number,
  max: number
): number {
  if (!rawValue || rawValue.trim() === "") {
    return fallback;
  }
  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ConfigValidationError(
      `${envName} must be an integer between ${min} and ${max}.`
    );
  }
  return parsed;
}

function loadEmbeddingModelMetadata(): EmbeddingModelConfig {
  const configPath = path.resolve(process.cwd(), "config", "embeddings.json");
  if (!fs.existsSync(configPath)) {
    throw new ConfigValidationError(
      `Missing embedding configuration at ${configPath}.`
    );
  }

  let parsed: Partial<EmbeddingModelConfig>;
  try {
    parsed = JSON.parse(
      fs.readFileSync(configPath, "utf-8")
    ) as Partial<EmbeddingModelConfig>;
  } catch (err) {
    throw new ConfigValidationError(
      `Invalid config/embeddings.json: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  if (
    !parsed.id ||
    !parsed.filename ||
    !parsed.relativePath ||
    typeof parsed.dimensions !== "number" ||
    parsed.dimensions <= 0
  ) {
    throw new ConfigValidationError(
      "config/embeddings.json must specify valid id, filename, relativePath, and positive dimensions."
    );
  }

  return {
    id: parsed.id,
    name: parsed.name ?? parsed.id,
    filename: parsed.filename,
    relativePath: parsed.relativePath,
    source: parsed.source ?? "local-gguf",
    license: parsed.license ?? "Apache-2.0",
    architecture: parsed.architecture ?? "unknown",
    quantization: parsed.quantization ?? "unknown",
    dimensions: parsed.dimensions,
    contextLength: parsed.contextLength ?? 2048,
    pooling: parsed.pooling ?? "mean",
    documentPrefix: parsed.documentPrefix ?? "",
    queryPrefix: parsed.queryPrefix ?? "",
    hardwarePlacement: parsed.hardwarePlacement ?? "CPU-only local server",
  };
}

export function validateKnowledgeConfig(): KnowledgeRuntimeConfig {
  const meta = loadEmbeddingModelMetadata();

  const qdrantBaseUrl = validatePrivateHttpUrl(
    process.env.QDRANT_BASE_URL?.trim() || "http://127.0.0.1:6333",
    "QDRANT_BASE_URL"
  );

  const qdrantCollectionName =
    process.env.QDRANT_COLLECTION_NAME?.trim() || "sanctiva_documents";
  if (!/^[a-z0-9][a-z0-9_-]{1,62}$/i.test(qdrantCollectionName)) {
    throw new ConfigValidationError(
      "QDRANT_COLLECTION_NAME must contain 2-63 alphanumeric, underscore, or hyphen characters."
    );
  }

  const embeddingBaseUrl = validatePrivateHttpUrl(
    process.env.EMBEDDING_BASE_URL?.trim() || "http://127.0.0.1:8081",
    "EMBEDDING_BASE_URL"
  );

  const embeddingModelId =
    process.env.EMBEDDING_MODEL_ID?.trim() || meta.id;
  if (!embeddingModelId) {
    throw new ConfigValidationError("EMBEDDING_MODEL_ID cannot be empty.");
  }

  const embeddingDimensions = parseBoundedInt(
    process.env.EMBEDDING_DIMENSIONS,
    "EMBEDDING_DIMENSIONS",
    meta.dimensions,
    64,
    4096
  );

  if (embeddingDimensions !== meta.dimensions) {
    throw new ConfigValidationError(
      `EMBEDDING_DIMENSIONS (${embeddingDimensions}) does not match config/embeddings.json (${meta.dimensions}).`
    );
  }

  const modelsRoot = path.resolve(
    process.env.SANCTIVA_MODELS_PATH?.trim() ||
      path.resolve(process.cwd(), "models")
  );
  const embeddingFilePath = path.resolve(modelsRoot, meta.relativePath);
  if (
    embeddingFilePath !== modelsRoot &&
    !embeddingFilePath.startsWith(modelsRoot + path.sep)
  ) {
    throw new ConfigValidationError(
      "Embedding model relativePath escapes SANCTIVA_MODELS_PATH."
    );
  }

  const documentsStoragePath = path.resolve(
    process.env.SANCTIVA_DOCUMENTS_PATH?.trim() ||
      path.resolve(process.cwd(), "documents")
  );

  const maxFileBytes = parseBoundedInt(
    process.env.DOCUMENT_MAX_FILE_BYTES,
    "DOCUMENT_MAX_FILE_BYTES",
    15 * 1024 * 1024,
    1024,
    50 * 1024 * 1024
  );

  const workerMaxChunksPerDoc = parseBoundedInt(
    process.env.DOCUMENT_WORKER_MAX_CHUNKS,
    "DOCUMENT_WORKER_MAX_CHUNKS",
    250,
    5,
    2000
  );

  const workerPollIntervalMs = parseBoundedInt(
    process.env.DOCUMENT_WORKER_POLL_INTERVAL_MS,
    "DOCUMENT_WORKER_POLL_INTERVAL_MS",
    1500,
    300,
    30000
  );

  return {
    qdrantBaseUrl,
    qdrantCollectionName,
    embeddingBaseUrl,
    embeddingModelId,
    embeddingDimensions,
    embeddingFilePath,
    documentsStoragePath,
    maxFileBytes,
    workerMaxChunksPerDoc,
    workerPollIntervalMs,
    embeddingModelMeta: meta,
  };
}

export function getKnowledgeConfig(): KnowledgeRuntimeConfig {
  return validateKnowledgeConfig();
}
