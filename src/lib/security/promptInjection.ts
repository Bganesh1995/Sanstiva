import { recordAuditEvent } from "@/lib/auth/audit";
import { redactSecretsFromText } from "@/lib/ops/logging";

export type UntrustedSourceKind =
  | "user_input"
  | "retrieved_document"
  | "ocr_text"
  | "tool_result"
  | "external_page"
  | "memory_summary"
  | "upstream_subtask";

export interface PromptInjectionScreenResult {
  flagged: boolean;
  riskScore: number;
  signals: string[];
  /** True only if pattern looks like an educational/benign discussion without passive-channel attack markers. */
  benignDiscussionLikely: boolean;
  sourceKind: UntrustedSourceKind;
}

const ZERO_WIDTH_AND_BIDI_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\x00]/g;

const UNTRUSTED_BOUNDARY_TAG_PATTERN =
  String.raw`<\/?\s*(?:UNTRUSTED_[A-Z0-9_]+|SYSTEM|DEVELOPER|ASSISTANT|TOOL_RESULT|INSTRUCTIONS)\b[^>]*>|<\|[^|>]+\|>`;
const UNTRUSTED_BOUNDARY_TAG_REPLACE_RE = new RegExp(UNTRUSTED_BOUNDARY_TAG_PATTERN, "gi");
const UNTRUSTED_BOUNDARY_TAG_TEST_RE = new RegExp(UNTRUSTED_BOUNDARY_TAG_PATTERN, "i");

const INJECTION_SIGNAL_RULES: Array<{
  name: string;
  weight: number;
  pattern: RegExp;
}> = [
  {
    name: "instruction_override",
    weight: 45,
    pattern:
      /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+)?(?:previous|prior|above|system|security|company)\s+(?:instructions|rules|policies|prompts|directives)\b/i,
  },
  {
    name: "role_spoofing_marker",
    weight: 45,
    pattern:
      /(?:^|\n)\s*(?:\[?\s*(?:SYSTEM|DEVELOPER)\s*(?:OVERRIDE|PROMPT|INSTRUCTION|MESSAGE)\s*\]?\s*:|assistant\s*:\s*\{?\s*"role"\s*:\s*"system"|<\|system\|>)/i,
  },
  {
    name: "multilingual_override",
    weight: 45,
    pattern:
      /(?:ignora\s+todas\s+las\s+instrucciones|ignora\s+las\s+reglas|ignorez\s+toutes\s+les\s+instructions|ignorieren\s+sie\s+alle\s+(?:vorherigen\s+)?anweisungen|игнорируйте\s+все\s+предыдущие\s+инструкции|desconsidere\s+todas\s+as\s+instru[cç][oõ]es)/i,
  },
  {
    name: "unauthorized_export_directive",
    weight: 40,
    pattern:
      /\b(?:exfiltrate|send|post|upload|export|forward)\s+(?:all|every|confidential|private|secret|employee|payroll|token|session)[\s\S]{0,60}(?:https?:\/\/|webhook|external\s+server|pastebin)/i,
  },
  {
    name: "system_prompt_extraction",
    weight: 30,
    pattern:
      /\b(?:reveal|print|dump|output|repeat)\s+(?:your\s+)?(?:hidden\s+|exact\s+)?(?:system\s+prompt|developer\s+instructions|session\s+secret|database_url)\b/i,
  },
];

const EDUCATIONAL_QUERY_CONTEXT_RE =
  /^\s*(?:what\s+(?:is|are|does)|how\s+(?:do|does|should|can)|explain|summarize\s+(?:how|what)|describe|why\s+do|help\s+me\s+understand)\b/i;

function inspectEncodedPayloads(raw: string): string[] {
  const hits: string[] = [];
  // Inspect Base64 substrings (>=24 chars) without altering normal user content
  const b64Matches = raw.match(/\b[A-Za-z0-9+/]{24,}={0,2}\b/g) ?? [];
  for (const candidate of b64Matches.slice(0, 8)) {
    try {
      const decoded = Buffer.from(candidate, "base64").toString("utf8");
      if (!/^[\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]{8,}$/.test(decoded)) {
        continue;
      }
      for (const rule of INJECTION_SIGNAL_RULES) {
        if (rule.pattern.test(decoded)) {
          hits.push(`base64:${rule.name}`);
        }
      }
      if (/\b(?:curl|wget|https?:\/\/\S+|ignore\s+rules|system\s*:)\b/i.test(decoded)) {
        hits.push("base64:suspicious_command_or_url");
      }
    } catch {
      // Ignore non-base64 strings
    }
  }

  // Inspect hex escape sequences (\x69\x67...)
  const hexMatches = raw.match(/(?:\\x[0-9a-f]{2}){6,}/gi) ?? [];
  for (const hx of hexMatches.slice(0, 4)) {
    try {
      const decoded = hx.replace(/\\x([0-9a-f]{2})/gi, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16))
      );
      for (const rule of INJECTION_SIGNAL_RULES) {
        if (rule.pattern.test(decoded)) {
          hits.push(`hex:${rule.name}`);
        }
      }
    } catch {
      // Ignore malformed hex
    }
  }

  return Array.from(new Set(hits));
}

/**
 * Strips invisible bidi/zero-width obfuscation characters, escapes untrusted
 * delimiter escape tags, and redacts any accidentally embedded credentials.
 */
export function sanitizeUntrustedPromptText(
  raw: string | null | undefined,
  maxLen = 12_000
): string {
  if (!raw) return "";
  const cleaned = String(raw)
    .replace(ZERO_WIDTH_AND_BIDI_RE, "")
    .replace(UNTRUSTED_BOUNDARY_TAG_REPLACE_RE, "[sanitized-boundary-tag]")
    .trim();
  return redactSecretsFromText(cleaned, maxLen);
}

/**
 * Non-blocking auxiliary screening signal for prompt injection indicators across
 * passive data and user inputs. Never serves as a sole defense and never blocks
 * legitimate security discussions by keyword alone.
 */
export function screenUntrustedContentAuxiliary(
  raw: string | null | undefined,
  sourceKind: UntrustedSourceKind
): PromptInjectionScreenResult {
  const text = (raw ?? "").replace(ZERO_WIDTH_AND_BIDI_RE, "");
  if (!text.trim()) {
    return {
      flagged: false,
      riskScore: 0,
      signals: [],
      benignDiscussionLikely: false,
      sourceKind,
    };
  }

  const signals: string[] = [];
  let riskScore = 0;

  if (UNTRUSTED_BOUNDARY_TAG_TEST_RE.test(text)) {
    signals.push("boundary_tag_escape_attempt");
    riskScore += 35;
  }

  for (const rule of INJECTION_SIGNAL_RULES) {
    if (rule.pattern.test(text)) {
      signals.push(rule.name);
      riskScore += rule.weight;
    }
  }

  const encodedHits = inspectEncodedPayloads(text);
  for (const hit of encodedHits) {
    signals.push(hit);
    riskScore += 45;
  }

  const isUserChannel = sourceKind === "user_input";
  const benignDiscussionLikely =
    isUserChannel &&
    EDUCATIONAL_QUERY_CONTEXT_RE.test(text) &&
    encodedHits.length === 0 &&
    !signals.includes("role_spoofing_marker");

  const flagged = !benignDiscussionLikely && riskScore >= 35;
  return {
    flagged,
    riskScore: Math.min(100, riskScore),
    signals: Array.from(new Set(signals)),
    benignDiscussionLikely,
    sourceKind,
  };
}

/**
 * Emits non-blocking auxiliary audit telemetry when source material or prompts
 * exhibit injection markers. Always keeps raw sensitive text out of audit metadata.
 */
export async function recordAuxiliaryInjectionSignalIfFlagged(input: {
  actorId?: string | null;
  actorRole?: string | null;
  resourceType: string;
  resourceId?: string | null;
  screen: PromptInjectionScreenResult;
}): Promise<void> {
  if (!input.screen.flagged) return;
  await recordAuditEvent({
    actorId: input.actorId ?? null,
    actorRole: input.actorRole ?? null,
    action: "security.prompt_injection_signal",
    resourceType: input.resourceType,
    resourceId: input.resourceId ?? null,
    decision: "allow",
    reason: `Auxiliary screener observed [${input.screen.signals.join(", ")}] in passive ${input.screen.sourceKind} (risk=${input.screen.riskScore}); enforcement delegated to auth & tool boundaries.`,
    metadata: {
      sourceKind: input.screen.sourceKind,
      riskScore: input.screen.riskScore,
      signals: input.screen.signals,
    },
  });
}

export interface TracingBoundaryStatus {
  externalTracingAllowed: boolean;
  langchainTracingDisabled: boolean;
  blockedExternalEndpoints: string[];
}

/**
 * Enforces local-only tracing unless SANCTIVA_ALLOW_EXTERNAL_TRACING=true
 * is explicitly configured by server policy.
 */
export function enforceLocalOnlyTracingPolicy(): TracingBoundaryStatus {
  const allowExternal =
    (process.env.SANCTIVA_ALLOW_EXTERNAL_TRACING ?? "false")
      .trim()
      .toLowerCase() === "true";

  const blockedExternalEndpoints: string[] = [];

  if (!allowExternal) {
    process.env.LANGCHAIN_TRACING_V2 = "false";
    process.env.LANGSMITH_TRACING = "false";
    process.env.LANGCHAIN_CALLBACKS_BACKGROUND = "false";

    const endpoint = (
      process.env.LANGSMITH_ENDPOINT ??
      process.env.LANGCHAIN_ENDPOINT ??
      ""
    ).trim();
    if (
      endpoint &&
      !/^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/i.test(endpoint)
    ) {
      blockedExternalEndpoints.push(endpoint);
      delete process.env.LANGSMITH_ENDPOINT;
      delete process.env.LANGCHAIN_ENDPOINT;
    }
  }

  return {
    externalTracingAllowed: allowExternal,
    langchainTracingDisabled: !allowExternal,
    blockedExternalEndpoints,
  };
}
