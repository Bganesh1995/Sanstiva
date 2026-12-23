import {
  getServerConfig,
  validatePrivateInferenceEndpointUrl,
} from "@/lib/config";
import type { InferenceMessage } from "@/lib/inference";
import type { TokenCountResult, TokenizerSource } from "@/lib/prompts/types";

interface LlamaTokenizeResponse {
  tokens?: unknown;
}

const HEURISTIC_BYTES_PER_TOKEN = 3.2;
const MESSAGE_FRAMING_TOKENS = 6;
const CHAT_PRIMING_TOKENS = 4;

export function estimateTokensHeuristic(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(Buffer.byteLength(text, "utf8") / HEURISTIC_BYTES_PER_TOKEN));
}

export async function countTokensForText(
  text: string,
  options?: {
    signal?: AbortSignal;
    allowRemoteTokenizer?: boolean;
    timeoutMs?: number;
    endpointUrl?: string | null;
  }
): Promise<TokenCountResult> {
  if (!text) {
    return {
      tokens: 0,
      exact: true,
      source: "llama.cpp:/tokenize",
      label: "Exact (empty input)",
    };
  }

  if (options?.allowRemoteTokenizer !== false) {
    try {
      const config = getServerConfig();
      const baseUrl =
        options?.endpointUrl && options.endpointUrl.trim()
          ? validatePrivateInferenceEndpointUrl(options.endpointUrl)
          : config.llamaCppBaseUrl;
      const timeoutMs = options?.timeoutMs ?? Math.min(config.readinessTimeoutMs, 2_000);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      const onExternalAbort = () => controller.abort(options?.signal?.reason);

      if (options?.signal) {
        if (options.signal.aborted) {
          clearTimeout(timer);
          throw new Error("aborted");
        }
        options.signal.addEventListener("abort", onExternalAbort, { once: true });
      }

      try {
        const res = await fetch(`${baseUrl}/tokenize`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ content: text, add_special: false }),
          cache: "no-store",
          redirect: "error",
          signal: controller.signal,
        });

        if (res.ok) {
          const payload = (await res.json()) as LlamaTokenizeResponse;
          if (Array.isArray(payload.tokens)) {
            return {
              tokens: payload.tokens.length,
              exact: true,
              source: "llama.cpp:/tokenize",
              label: "Exact (model tokenizer)",
            };
          }
        }
      } finally {
        clearTimeout(timer);
        options?.signal?.removeEventListener("abort", onExternalAbort);
      }
    } catch {
      // Fall back cleanly to labeled heuristic estimate when tokenizer endpoint is unavailable
    }
  }

  return {
    tokens: estimateTokensHeuristic(text),
    exact: false,
    source: "heuristic-estimate",
    label: "Estimated (heuristic fallback — model tokenizer unavailable)",
  };
}

export async function countChatMessagesTokens(
  messages: InferenceMessage[],
  options?: {
    signal?: AbortSignal;
    allowRemoteTokenizer?: boolean;
    endpointUrl?: string | null;
  }
): Promise<TokenCountResult> {
  if (messages.length === 0) {
    return {
      tokens: 0,
      exact: true,
      source: "llama.cpp:/tokenize",
      label: "Exact (empty conversation)",
    };
  }

  const counts = await Promise.all(
    messages.map((m) => {
      const serialized =
        (m.content ?? "") +
        (m.tool_calls ? JSON.stringify(m.tool_calls) : "");
      return countTokensForText(serialized, options);
    })
  );

  let allExact = true;
  let totalTokens = CHAT_PRIMING_TOKENS;
  for (let i = 0; i < messages.length; i++) {
    totalTokens += counts[i].tokens + MESSAGE_FRAMING_TOKENS;
    if (!counts[i].exact) {
      allExact = false;
    }
  }

  const source: TokenizerSource = allExact
    ? "llama.cpp:/tokenize"
    : "heuristic-estimate";

  return {
    tokens: totalTokens,
    exact: allExact,
    source,
    label: allExact
      ? "Exact (model tokenizer + chat framing)"
      : "Estimated (heuristic fallback — model tokenizer unavailable)",
  };
}

export async function boundTextByTokens(
  text: string,
  maxTokens: number,
  options?: {
    signal?: AbortSignal;
    allowRemoteTokenizer?: boolean;
    endpointUrl?: string | null;
  }
): Promise<{
  text: string;
  bounded: boolean;
  originalTokens: TokenCountResult;
  finalTokens: TokenCountResult;
}> {
  const initialCount = await countTokensForText(text, options);
  if (initialCount.tokens <= maxTokens) {
    return {
      text,
      bounded: false,
      originalTokens: initialCount,
      finalTokens: initialCount,
    };
  }

  const noticeReserve = 24;
  const targetContentTokens = Math.max(16, maxTokens - noticeReserve);
  const ratio = Math.min(0.95, Math.max(0.05, targetContentTokens / initialCount.tokens));
  let cutChars = Math.max(32, Math.floor(text.length * ratio));
  let candidate = text.slice(0, cutChars).trimEnd();
  let finalCount = await countTokensForText(candidate, options);

  // Tighten up to 4 quick steps if dense Unicode or short tokens pushed over budget
  let attempts = 0;
  while (finalCount.tokens > targetContentTokens && cutChars > 24 && attempts < 4) {
    cutChars = Math.max(
      24,
      Math.floor(cutChars * (targetContentTokens / Math.max(1, finalCount.tokens)) * 0.92)
    );
    candidate = text.slice(0, cutChars).trimEnd();
    finalCount = await countTokensForText(candidate, options);
    attempts++;
  }

  const boundedText = `${candidate}\n[BOUNDED OUTPUT: kept ${finalCount.tokens} of ${initialCount.tokens} ${
    initialCount.exact ? "tokens" : "estimated tokens"
  }]`;
  const withNoticeCount = await countTokensForText(boundedText, options);

  return {
    text: boundedText,
    bounded: true,
    originalTokens: initialCount,
    finalTokens: withNoticeCount,
  };
}
