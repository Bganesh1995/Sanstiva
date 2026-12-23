import fs from "fs";
import { getKnowledgeConfig } from "./config";

export class EmbeddingServiceError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = "EmbeddingServiceError";
    this.statusCode = statusCode;
  }
}

interface OpenAiEmbeddingResponse {
  data?: Array<{
    index?: number;
    embedding?: unknown;
  }>;
  model?: string;
}

export async function generateLocalEmbeddings(input: {
  texts: string[];
  kind: "document" | "query";
  signal?: AbortSignal;
}): Promise<number[][]> {
  if (input.texts.length === 0) {
    return [];
  }

  const config = getKnowledgeConfig();
  const prefix =
    input.kind === "document"
      ? config.embeddingModelMeta.documentPrefix
      : config.embeddingModelMeta.queryPrefix;
  const prefixed = input.texts.map((text) => `${prefix}${text}`);

  const timeoutController = new AbortController();
  const timer = setTimeout(() => timeoutController.abort(), 60_000);
  const onAbort = () => timeoutController.abort();
  input.signal?.addEventListener("abort", onAbort, { once: true });

  let response: Response;
  try {
    response = await fetch(`${config.embeddingBaseUrl}/v1/embeddings`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        model: config.embeddingModelId,
        input: prefixed,
      }),
      redirect: "error",
      signal: timeoutController.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
    const reason = err instanceof Error ? err.message : String(err);
    throw new EmbeddingServiceError(
      `Local embedding server (${config.embeddingBaseUrl}) is unreachable: ${reason}`,
      503
    );
  }

  clearTimeout(timer);
  input.signal?.removeEventListener("abort", onAbort);

  if (!response.ok) {
    const errText = await response.text().catch(() => "");
    throw new EmbeddingServiceError(
      `Local embedding request failed (${response.status}): ${errText.slice(0, 240) || response.statusText}`,
      502
    );
  }

  let body: OpenAiEmbeddingResponse;
  try {
    body = (await response.json()) as OpenAiEmbeddingResponse;
  } catch {
    throw new EmbeddingServiceError(
      "Local embedding server returned invalid JSON.",
      502
    );
  }

  const rows = Array.isArray(body.data) ? body.data : [];
  if (rows.length !== prefixed.length) {
    throw new EmbeddingServiceError(
      `Expected ${prefixed.length} embedding vector(s), got ${rows.length}.`,
      502
    );
  }

  const sorted = [...rows].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const vectors: number[][] = [];
  for (const row of sorted) {
    if (!Array.isArray(row.embedding)) {
      throw new EmbeddingServiceError(
        "Local embedding response contained an invalid vector.",
        502
      );
    }
    const vec = row.embedding.map((v) => Number(v));
    if (
      vec.length !== config.embeddingDimensions ||
      vec.some((v) => !Number.isFinite(v))
    ) {
      throw new EmbeddingServiceError(
        `Embedding dimension mismatch: expected ${config.embeddingDimensions}, received ${vec.length}.`,
        502
      );
    }
    vectors.push(vec);
  }

  return vectors;
}

export async function checkEmbeddingServiceHealth(
  signal?: AbortSignal
): Promise<{
  ready: boolean;
  latencyMs: number;
  endpoint: string;
  modelId: string;
  modelName: string;
  configuredDimensions: number;
  filePresent: boolean;
  modelPath: string;
  message: string;
}> {
  const config = getKnowledgeConfig();
  const filePresent = fs.existsSync(config.embeddingFilePath);
  const start = Date.now();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    const res = await fetch(`${config.embeddingBaseUrl}/health`, {
      method: "GET",
      signal: controller.signal,
    });
    const latencyMs = Date.now() - start;

    if (!res.ok) {
      return {
        ready: false,
        latencyMs,
        endpoint: config.embeddingBaseUrl,
        modelId: config.embeddingModelId,
        modelName: config.embeddingModelMeta.name,
        configuredDimensions: config.embeddingDimensions,
        filePresent,
        modelPath: config.embeddingFilePath,
        message: `Embedding server returned HTTP ${res.status}`,
      };
    }

    return {
      ready: true,
      latencyMs,
      endpoint: config.embeddingBaseUrl,
      modelId: config.embeddingModelId,
      modelName: config.embeddingModelMeta.name,
      configuredDimensions: config.embeddingDimensions,
      filePresent,
      modelPath: config.embeddingFilePath,
      message: `Local ${config.embeddingModelId} (${config.embeddingDimensions}d, CPU-only) ready`,
    };
  } catch (err) {
    return {
      ready: false,
      latencyMs: Date.now() - start,
      endpoint: config.embeddingBaseUrl,
      modelId: config.embeddingModelId,
      modelName: config.embeddingModelMeta.name,
      configuredDimensions: config.embeddingDimensions,
      filePresent,
      modelPath: config.embeddingFilePath,
      message: `Embedding server offline (${err instanceof Error ? err.message : String(err)})`,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}
