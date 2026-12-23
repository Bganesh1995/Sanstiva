import { PostgresSaver } from "@langchain/langgraph-checkpoint-postgres";
import { getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { enforceLocalOnlyTracingPolicy } from "@/lib/security/promptInjection";

const CREDENTIAL_KEY_RE =
  /(password|secret|cookie|csrf|code_verifier|authorization|api_?key|private_?key|session_id|session_?token|access_?token|refresh_?token|id_?token|credential)/i;

const CREDENTIAL_VALUE_PATTERNS: RegExp[] = [
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/i,
  /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@/i,
  /sanctiva_(?:session|csrf)=[^;\s]+/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
];

const globalForCheckpointer = globalThis as typeof globalThis & {
  __sanctivaPgCheckpointer?: PostgresSaver;
  __sanctivaPgCheckpointerReady?: Promise<PostgresSaver>;
};

/**
 * Ensures LangGraph's PostgreSQL checkpoint tables exist inside the `langgraph`
 * schema using Sanctiva's shared pg Pool.
 */
export async function getLangGraphCheckpointer(): Promise<PostgresSaver> {
  enforceLocalOnlyTracingPolicy();
  if (!globalForCheckpointer.__sanctivaPgCheckpointerReady) {
    globalForCheckpointer.__sanctivaPgCheckpointerReady = (async () => {
      await ensureDatabaseSchema();
      const pool = getPgPool();
      await pool.query(`CREATE SCHEMA IF NOT EXISTS langgraph;`);
      const saver =
        globalForCheckpointer.__sanctivaPgCheckpointer ??
        new PostgresSaver(pool, undefined, { schema: "langgraph" });
      await saver.setup();
      globalForCheckpointer.__sanctivaPgCheckpointer = saver;
      return saver;
    })().catch((err) => {
      globalForCheckpointer.__sanctivaPgCheckpointerReady = undefined;
      throw err;
    });
  }
  return globalForCheckpointer.__sanctivaPgCheckpointerReady;
}

/**
 * Guards checkpoint state so credentials, session tokens, or DB URLs are never
 * persisted into LangGraph checkpoints.
 */
export function assertNoCredentialsInCheckpointState(
  value: unknown,
  path = "state",
  depth = 0
): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value === "string") {
    for (const pat of CREDENTIAL_VALUE_PATTERNS) {
      if (pat.test(value)) {
        throw new Error(
          `Blocked credential-like value from checkpoint state at "${path}".`
        );
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, idx) =>
      assertNoCredentialsInCheckpointState(item, `${path}[${idx}]`, depth + 1)
    );
    return;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (CREDENTIAL_KEY_RE.test(k)) {
        throw new Error(
          `Blocked prohibited credential key "${k}" from checkpoint state at "${path}".`
        );
      }
      assertNoCredentialsInCheckpointState(v, `${path}.${k}`, depth + 1);
    }
  }
}

/**
 * Defense-in-depth sanitizer for read responses returned from thread state.
 */
export function sanitizeThreadStateForRead(
  input: Record<string, unknown>,
  depth = 0
): Record<string, unknown> {
  if (depth > 6) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    if (CREDENTIAL_KEY_RE.test(k)) continue;
    if (typeof v === "string") {
      let cleaned = v;
      for (const pat of CREDENTIAL_VALUE_PATTERNS) {
        cleaned = cleaned.replace(pat, "[REDACTED]");
      }
      out[k] = cleaned;
    } else if (Array.isArray(v)) {
      out[k] = v.map((item) =>
        typeof item === "object" && item !== null
          ? sanitizeThreadStateForRead(item as Record<string, unknown>, depth + 1)
          : item
      );
    } else if (typeof v === "object" && v !== null) {
      out[k] = sanitizeThreadStateForRead(v as Record<string, unknown>, depth + 1);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}
