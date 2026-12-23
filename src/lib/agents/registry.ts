import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import type { InferenceToolDefinition } from "@/lib/inference";
import type { PromptRoleKey } from "@/lib/prompts/types";
import { validateToolArgumentBusinessRules } from "@/lib/security/guardrails";
import type {
  AgentDefaultBudgets,
  AgentDefinitionRecord,
  AgentModelRequirements,
  RegisteredToolName,
  ToolParameterSchema,
  ToolSchemaSpec,
} from "./types";

interface DbAgentDefRow {
  id: string;
  name: string;
  purpose: string;
  prompt_role: PromptRoleKey;
  published_version: number | null;
  permitted_tools: unknown;
  tool_schemas: unknown;
  model_requirements: unknown;
  default_budgets: unknown;
  requires_approval_for_tools: unknown;
  is_enabled: boolean;
  created_at: Date | string;
  updated_at: Date | string;
}

const VALID_TOOLS = new Set<RegisteredToolName>([
  "search_documents",
  "read_projects",
  "create_report_draft",
]);

const FORBIDDEN_ARG_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "command",
  "shell",
  "exec",
  "script",
  "filepath",
  "filePath",
  "sql",
]);

function parseToolNames(raw: unknown): RegisteredToolName[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (v): v is RegisteredToolName =>
      typeof v === "string" && VALID_TOOLS.has(v as RegisteredToolName)
  );
}

function mapAgentRow(row: DbAgentDefRow): AgentDefinitionRecord {
  const reqRaw =
    typeof row.model_requirements === "object" && row.model_requirements !== null
      ? (row.model_requirements as Partial<AgentModelRequirements>)
      : {};
  const budRaw =
    typeof row.default_budgets === "object" && row.default_budgets !== null
      ? (row.default_budgets as Partial<AgentDefaultBudgets>)
      : {};
  const schemasRaw =
    typeof row.tool_schemas === "object" && row.tool_schemas !== null
      ? (row.tool_schemas as Record<string, ToolSchemaSpec>)
      : {};

  return {
    id: row.id,
    name: row.name,
    purpose: row.purpose,
    promptRole: row.prompt_role,
    promptVersion: row.published_version ?? 1,
    permittedTools: parseToolNames(row.permitted_tools),
    toolSchemas: schemasRaw,
    modelRequirements: {
      requiresVerifiedToolCalling: Boolean(reqRaw.requiresVerifiedToolCalling),
      minContextLimit:
        typeof reqRaw.minContextLimit === "number" && reqRaw.minContextLimit > 0
          ? reqRaw.minContextLimit
          : 4096,
    },
    defaultBudgets: {
      maxTotalTokens:
        typeof budRaw.maxTotalTokens === "number" && budRaw.maxTotalTokens > 0
          ? budRaw.maxTotalTokens
          : 12000,
      maxSteps:
        typeof budRaw.maxSteps === "number" && budRaw.maxSteps > 0
          ? budRaw.maxSteps
          : 6,
      maxDurationMs:
        typeof budRaw.maxDurationMs === "number" && budRaw.maxDurationMs > 0
          ? budRaw.maxDurationMs
          : 120000,
      perCallOutputLimit:
        typeof budRaw.perCallOutputLimit === "number" &&
        budRaw.perCallOutputLimit > 0
          ? budRaw.perCallOutputLimit
          : 512,
    },
    requiresApprovalForTools: parseToolNames(row.requires_approval_for_tools),
    isEnabled: Boolean(row.is_enabled),
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  };
}

export async function listAgentDefinitions(): Promise<AgentDefinitionRecord[]> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbAgentDefRow>(
    `SELECT a.*, pt.published_version
     FROM agent_definitions a
     LEFT JOIN prompt_templates pt ON pt.role_key = a.prompt_role
     ORDER BY a.id ASC`
  );
  return res.rows.map(mapAgentRow);
}

export async function getAgentDefinitionById(
  agentId: string
): Promise<AgentDefinitionRecord | null> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbAgentDefRow>(
    `SELECT a.*, pt.published_version
     FROM agent_definitions a
     LEFT JOIN prompt_templates pt ON pt.role_key = a.prompt_role
     WHERE a.id = $1
     LIMIT 1`,
    [agentId]
  );
  return res.rows[0] ? mapAgentRow(res.rows[0]) : null;
}

export function validateToolArguments(input: {
  agent: AgentDefinitionRecord;
  toolName: string;
  rawArgs: unknown;
}):
  | { ok: true; toolName: RegisteredToolName; sanitizedArgs: Record<string, unknown> }
  | { ok: false; code: "TOOL_NOT_PERMITTED" | "SCHEMA_INVALID"; error: string } {
  if (!VALID_TOOLS.has(input.toolName as RegisteredToolName)) {
    return {
      ok: false,
      code: "TOOL_NOT_PERMITTED",
      error: `Tool "${input.toolName}" is not a registered Sanctiva tool.`,
    };
  }

  const toolName = input.toolName as RegisteredToolName;
  if (!input.agent.permittedTools.includes(toolName)) {
    return {
      ok: false,
      code: "TOOL_NOT_PERMITTED",
      error: `Agent "${input.agent.id}" is not permitted to invoke tool "${toolName}".`,
    };
  }

  const schema = input.agent.toolSchemas[toolName];
  if (!schema || typeof schema !== "object") {
    return {
      ok: false,
      code: "SCHEMA_INVALID",
      error: `Missing schema definition for tool "${toolName}".`,
    };
  }

  if (
    typeof input.rawArgs !== "object" ||
    input.rawArgs === null ||
    Array.isArray(input.rawArgs)
  ) {
    return {
      ok: false,
      code: "SCHEMA_INVALID",
      error: `Tool "${toolName}" arguments must be a JSON object.`,
    };
  }

  const argsObj = input.rawArgs as Record<string, unknown>;
  const allowedProps = schema.properties ?? {};
  const requiredProps = Array.isArray(schema.required) ? schema.required : [];

  for (const key of Object.keys(argsObj)) {
    if (FORBIDDEN_ARG_KEYS.has(key) || FORBIDDEN_ARG_KEYS.has(key.toLowerCase())) {
      return {
        ok: false,
        code: "SCHEMA_INVALID",
        error: `Argument key "${key}" is prohibited by security policy.`,
      };
    }
    if (!Object.prototype.hasOwnProperty.call(allowedProps, key)) {
      return {
        ok: false,
        code: "SCHEMA_INVALID",
        error: `Unexpected argument "${key}" for tool "${toolName}".`,
      };
    }
  }

  for (const reqKey of requiredProps) {
    const val = argsObj[reqKey];
    if (val === undefined || val === null || (typeof val === "string" && val.trim() === "")) {
      return {
        ok: false,
        code: "SCHEMA_INVALID",
        error: `Missing required argument "${reqKey}" for tool "${toolName}".`,
      };
    }
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, spec] of Object.entries(allowedProps) as Array<
    [string, ToolParameterSchema]
  >) {
    const rawVal = argsObj[key];
    if (rawVal === undefined || rawVal === null) continue;

    if (spec.type === "string") {
      if (typeof rawVal !== "string") {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" must be a string.`,
        };
      }
      const trimmed = rawVal.trim();
      // Treat empty optional string arguments (e.g., query: "") as omitted filters.
      if (trimmed.length === 0 && !requiredProps.includes(key)) {
        continue;
      }
      if (spec.minLength !== undefined && trimmed.length < spec.minLength) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" must be at least ${spec.minLength} characters.`,
        };
      }
      if (spec.maxLength !== undefined && trimmed.length > spec.maxLength) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" exceeds max length of ${spec.maxLength} characters.`,
        };
      }
      sanitized[key] = trimmed;
    } else if (spec.type === "integer") {
      if (typeof rawVal !== "number" || !Number.isInteger(rawVal)) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" must be an integer.`,
        };
      }
      if (spec.min !== undefined && rawVal < spec.min) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" must be >= ${spec.min}.`,
        };
      }
      if (spec.max !== undefined && rawVal > spec.max) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" must be <= ${spec.max}.`,
        };
      }
      sanitized[key] = rawVal;
    } else if (spec.type === "boolean") {
      if (typeof rawVal !== "boolean") {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" must be a boolean.`,
        };
      }
      sanitized[key] = rawVal;
    } else if (spec.type === "array") {
      if (!Array.isArray(rawVal)) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" must be an array.`,
        };
      }
      if (spec.maxItems !== undefined && rawVal.length > spec.maxItems) {
        return {
          ok: false,
          code: "SCHEMA_INVALID",
          error: `Argument "${key}" exceeds maxItems (${spec.maxItems}).`,
        };
      }
      const cleanItems: string[] = [];
      for (const item of rawVal) {
        if (typeof item !== "string" || item.trim().length === 0 || item.length > 240) {
          return {
            ok: false,
            code: "SCHEMA_INVALID",
            error: `Every item in "${key}" must be a non-empty string (<=240 chars).`,
          };
        }
        cleanItems.push(item.trim());
      }
      sanitized[key] = cleanItems;
    }
  }

  const businessCheck = validateToolArgumentBusinessRules(toolName, sanitized);
  if (!businessCheck.ok) {
    return {
      ok: false,
      code: "SCHEMA_INVALID",
      error: businessCheck.error,
    };
  }

  return {
    ok: true,
    toolName,
    sanitizedArgs: sanitized,
  };
}

export function buildOpenAiToolsForAgent(
  agent: AgentDefinitionRecord
): InferenceToolDefinition[] {
  const definitions: InferenceToolDefinition[] = [];

  for (const toolName of agent.permittedTools) {
    const schema = agent.toolSchemas[toolName];
    if (!schema) continue;

    const properties: Record<string, unknown> = {};
    for (const [propName, propSpec] of Object.entries(schema.properties ?? {})) {
      if (propSpec.type === "array") {
        properties[propName] = {
          type: "array",
          items: { type: propSpec.itemType ?? "string" },
          description: propSpec.description,
          ...(propSpec.maxItems !== undefined ? { maxItems: propSpec.maxItems } : {}),
        };
      } else {
        properties[propName] = {
          type: propSpec.type,
          description: propSpec.description,
          ...(propSpec.minLength !== undefined ? { minLength: propSpec.minLength } : {}),
          ...(propSpec.maxLength !== undefined ? { maxLength: propSpec.maxLength } : {}),
          ...(propSpec.min !== undefined ? { minimum: propSpec.min } : {}),
          ...(propSpec.max !== undefined ? { maximum: propSpec.max } : {}),
        };
      }
    }

    definitions.push({
      type: "function",
      function: {
        name: toolName,
        description: schema.description,
        parameters: {
          type: "object",
          properties,
          required: schema.required ?? [],
          additionalProperties: false,
        },
      },
    });
  }

  return definitions;
}
