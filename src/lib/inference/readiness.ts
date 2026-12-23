import { execFile } from "child_process";
import fs from "fs";
import path from "path";
import type { InferenceModelInfo, InferenceReadinessStatus } from "./types";

interface OpenAIModelsResponse {
  object?: string;
  data?: Array<{
    id?: unknown;
    owned_by?: unknown;
    created?: unknown;
  }>;
}

interface LlamaHealthPayload {
  status?: string;
  error?: {
    message?: string;
    type?: string;
  };
}

function linkTimeoutAndSignal(
  timeoutMs: number,
  externalSignal?: AbortSignal
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Readiness probe timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener("abort", onExternalAbort);
    },
  };
}

export async function fetchLlamaCppModels(
  baseUrl: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<InferenceModelInfo[]> {
  const { signal, cleanup, didTimeout } = linkTimeoutAndSignal(timeoutMs, externalSignal);

  try {
    const res = await fetch(`${baseUrl}/v1/models`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal,
    });

    if (!res.ok) {
      throw new Error(`/v1/models returned HTTP ${res.status}`);
    }

    const payload = (await res.json()) as OpenAIModelsResponse;
    if (!Array.isArray(payload.data)) {
      return [];
    }

    return payload.data
      .filter((item) => typeof item.id === "string" && item.id.trim().length > 0)
      .map((item) => ({
        id: (item.id as string).trim(),
        ownedBy: typeof item.owned_by === "string" ? item.owned_by : "llama.cpp",
        created: typeof item.created === "number" ? item.created : undefined,
      }));
  } catch (err) {
    if (didTimeout()) {
      throw new Error(`Timed out querying ${baseUrl}/v1/models after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    cleanup();
  }
}

/**
 * Provider-specific llama.cpp readiness check kept separate from chat execution.
 * Checks llama.cpp /health and verifies loaded models via /v1/models.
 */
export async function checkLlamaCppReadiness(
  baseUrl: string,
  timeoutMs: number,
  externalSignal?: AbortSignal
): Promise<InferenceReadinessStatus> {
  const start = Date.now();
  const checkedAt = new Date().toISOString();
  const { signal, cleanup, didTimeout } = linkTimeoutAndSignal(timeoutMs, externalSignal);

  try {
    const healthRes = await fetch(`${baseUrl}/health`, {
      method: "GET",
      headers: { Accept: "application/json" },
      cache: "no-store",
      redirect: "error",
      signal,
    });

    const latencyMs = Date.now() - start;

    let healthBody: LlamaHealthPayload | null = null;
    try {
      healthBody = (await healthRes.json()) as LlamaHealthPayload;
    } catch {
      healthBody = null;
    }

    if (healthRes.status === 503) {
      return {
        status: "loading",
        provider: "llama.cpp",
        ready: false,
        latencyMs,
        endpoint: baseUrl,
        loadedModels: [],
        activeModel: null,
        message:
          healthBody?.error?.message ||
          "llama.cpp server is running but still loading the model.",
        checkedAt,
      };
    }

    if (!healthRes.ok) {
      return {
        status: "error",
        provider: "llama.cpp",
        ready: false,
        latencyMs,
        endpoint: baseUrl,
        loadedModels: [],
        activeModel: null,
        message:
          healthBody?.error?.message ||
          `llama.cpp /health returned HTTP ${healthRes.status}.`,
        checkedAt,
      };
    }

    const loadedModels = await fetchLlamaCppModels(baseUrl, timeoutMs, externalSignal);
    if (loadedModels.length === 0) {
      return {
        status: "error",
        provider: "llama.cpp",
        ready: false,
        latencyMs: Date.now() - start,
        endpoint: baseUrl,
        loadedModels: [],
        activeModel: null,
        message: "llama.cpp server is reachable, but no loaded model was reported by /v1/models.",
        checkedAt,
      };
    }

    return {
      status: "operational",
      provider: "llama.cpp",
      ready: true,
      latencyMs: Date.now() - start,
      endpoint: baseUrl,
      loadedModels,
      activeModel: loadedModels[0].id,
      message: `llama.cpp ready with ${loadedModels[0].id}`,
      checkedAt,
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    const rawDetail = err instanceof Error ? err.message : String(err);
    const message = didTimeout()
      ? `Inference readiness check timed out after ${timeoutMs}ms (${baseUrl}).`
      : `Inference server unavailable at ${baseUrl}: ${rawDetail}`;

    return {
      status: "offline",
      provider: "llama.cpp",
      ready: false,
      latencyMs,
      endpoint: baseUrl,
      loadedModels: [],
      activeModel: null,
      message,
      checkedAt,
    };
  } finally {
    cleanup();
  }
}

let cachedBinaryVersion: string | null = null;

export async function detectLlamaCppRuntimeVersion(
  baseUrl: string,
  timeoutMs = 2000,
  externalSignal?: AbortSignal
): Promise<string> {
  try {
    const { signal, cleanup } = linkTimeoutAndSignal(timeoutMs, externalSignal);
    try {
      const res = await fetch(`${baseUrl}/props`, {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        redirect: "error",
        signal,
      });
      if (res.ok) {
        const props = (await res.json()) as {
          build_info?: string;
          model_alias?: string;
        };
        if (typeof props.build_info === "string" && props.build_info.trim()) {
          return props.build_info.trim();
        }
      }
    } finally {
      cleanup();
    }
  } catch {
    // Fallback to local binary metadata if HTTP /props unavailable
  }

  if (cachedBinaryVersion !== null) {
    return cachedBinaryVersion;
  }

  const binPath = path.resolve(process.cwd(), ".tools", "llama-cpp", "llama-server.exe");
  if (fs.existsSync(binPath)) {
    const ver = await new Promise<string | null>((resolve) => {
      execFile(binPath, ["--version"], { timeout: 2000 }, (_err, stdout, stderr) => {
        const combined = `${stdout || ""}\n${stderr || ""}`.trim();
        const match = combined.match(/version:\s*([^\r\n]+)/i);
        resolve(match ? match[1].trim() : null);
      });
    });
    if (ver) {
      cachedBinaryVersion = ver;
      return ver;
    }
  }

  return "llama.cpp-http-unknown";
}
