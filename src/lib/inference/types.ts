export type InferenceRole = "system" | "user" | "assistant" | "tool";

export interface InferenceToolCall {
  id: string;
  type: "function";
  function: {
    name: string;
    arguments: string;
  };
}

export interface InferenceToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<string, unknown>;
      required?: string[];
      additionalProperties?: boolean;
    };
  };
}

export interface InferenceMessage {
  role: InferenceRole;
  content: string;
  tool_calls?: InferenceToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface InferenceChatRequest {
  model?: string;
  messages: InferenceMessage[];
  temperature?: number;
  maxTokens?: number;
  enforceLoadedMatch?: boolean;
  tools?: InferenceToolDefinition[];
  toolChoice?:
    | "auto"
    | "none"
    | "required"
    | { type: "function"; function: { name: string } };
  responseFormat?: { type: "json_object" };
}

export interface InferenceModelInfo {
  id: string;
  ownedBy: string;
  created?: number;
}

export type ReadinessState = "operational" | "loading" | "offline" | "error";

export interface InferenceReadinessStatus {
  status: ReadinessState;
  provider: "llama.cpp";
  ready: boolean;
  latencyMs: number;
  endpoint: string;
  loadedModels: InferenceModelInfo[];
  activeModel: string | null;
  message: string;
  checkedAt: string;
}

export interface InferenceStreamChunk {
  token: string;
  finishReason?: string | null;
  model?: string;
  toolCallDeltas?: Array<{
    index: number;
    id?: string;
    name?: string;
    argumentsDelta?: string;
  }>;
}

export interface InferenceUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
}

export interface InferenceRunMetrics {
  model: string;
  status: "completed" | "cancelled" | "failed" | "overloaded" | "timed_out";
  queueTimeMs: number;
  ttftMs: number | null;
  generationDurationMs: number | null;
  usage: InferenceUsage;
  errorCode?: string;
  errorMessage?: string;
}

export type InferenceErrorCode =
  | "UNAVAILABLE"
  | "MODEL_LOADING"
  | "NO_MODELS_LOADED"
  | "MODEL_NOT_LOADED"
  | "OVERLOADED"
  | "QUEUE_TIMEOUT"
  | "TIMEOUT"
  | "CANCELLED"
  | "UPSTREAM_ERROR"
  | "INVALID_REQUEST";

export class InferenceError extends Error {
  readonly code: InferenceErrorCode;
  readonly statusCode: number;

  constructor(code: InferenceErrorCode, statusCode: number, message: string) {
    super(message);
    this.name = "InferenceError";
    this.code = code;
    this.statusCode = statusCode;
  }
}

/**
 * Cross-chunk/HMR-safe InferenceError type guard (handles globalThis singleton boundary).
 */
export function isInferenceError(err: unknown): err is InferenceError {
  if (err instanceof InferenceError) return true;
  if (!(err instanceof Error) || err.name !== "InferenceError") return false;
  const candidate = err as Partial<InferenceError>;
  return (
    typeof candidate.code === "string" && typeof candidate.statusCode === "number"
  );
}

export interface InferenceStreamOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  maxQueueSize?: number;
  queueTimeoutMs?: number;
}

export interface InferenceProviderAdapter {
  readonly providerName: "llama.cpp";
  listModels(signal?: AbortSignal): Promise<InferenceModelInfo[]>;
  streamChatCompletion(
    request: InferenceChatRequest,
    options?: InferenceStreamOptions
  ): Promise<{
    model: string;
    queueTimeMs: number;
    stream: ReadableStream<InferenceStreamChunk>;
    metricsPromise: Promise<InferenceRunMetrics>;
  }>;
}
