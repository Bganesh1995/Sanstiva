import crypto from "crypto";
import fs from "fs";
import path from "path";
import { enforceLocalOnlyTracingPolicy } from "@/lib/security/promptInjection";

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

export interface VaultModelEntry {
  id: string;
  name: string;
  filename: string;
  configuredContextLimit: number;
  provenance?: string;
  licenseRef?: string;
}

export interface ModelsRegistryConfig {
  vaultPath: string;
  defaultModel: string;
  models: VaultModelEntry[];
}

export interface OidcProviderConfig {
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
  groupsClaim: string;
  roleClaim: string;
  departmentClaim: string;
  adminGroup: string;
  adminRole: string;
}

export interface AuthRuntimeConfig {
  mode: "oidc" | "dev";
  allowDevAuth: boolean;
  sessionTtlSeconds: number;
  sessionSecret: string;
  oidc: OidcProviderConfig | null;
}

export type SandboxBackendType = "docker_vm" | "remote_vm" | "disabled";

export interface CodingRuntimeConfig {
  workspacesRoot: string;
  sandboxBackend: SandboxBackendType;
  remoteSandboxUrl?: string;
  dependencyAllowlist: string[];
  previewOrigin: string;
}

export interface SanctivaServerConfig {
  databaseUrl: string;
  inferenceProvider: "llama.cpp";
  llamaCppBaseUrl: string;
  defaultModelAlias?: string;
  requestTimeoutMs: number;
  readinessTimeoutMs: number;
  maxQueueSize: number;
  queueTimeoutMs: number;
  defaultContextLimit: number;
  modelsVaultPath: string;
  modelsRegistry: ModelsRegistryConfig;
  auth: AuthRuntimeConfig;
  coding: CodingRuntimeConfig;
}

const PRIVATE_SERVICE_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "::1",
  "sanctiva-brain",
  "sanctiva-db",
  "sanctiva-knowledge",
  "host.docker.internal",
]);

export function isPrivateOrLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (PRIVATE_SERVICE_HOSTNAMES.has(normalized)) {
    return true;
  }

  const ipv4Parts = normalized.split(".");
  if (ipv4Parts.length === 4 && ipv4Parts.every((part) => /^\d+$/.test(part))) {
    const octets = ipv4Parts.map(Number);
    if (octets.some((n) => n < 0 || n > 255)) return false;
    if (octets[0] === 10 || octets[0] === 127) return true;
    if (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) return true;
    if (octets[0] === 192 && octets[1] === 168) return true;
  }

  return false;
}

export function validatePrivateInferenceEndpointUrl(rawUrl: string): string {
  return validateHttpUrl(rawUrl.trim(), "MODEL_ENDPOINT_URL", true);
}

function parseBoundedInt(
  raw: string | undefined,
  defaultValue: number,
  name: string,
  min: number,
  max: number
): number {
  if (raw === undefined || raw.trim() === "") {
    return defaultValue;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new ConfigValidationError(
      `Invalid ${name}="${raw}". Expected an integer between ${min} and ${max}.`
    );
  }
  return parsed;
}

function validateHttpUrl(
  rawUrl: string,
  envName: string,
  requirePrivateHost: boolean
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigValidationError(
      `Invalid ${envName}="${rawUrl}". Must be a valid http:// or https:// URL.`
    );
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigValidationError(
      `Invalid ${envName} protocol "${parsed.protocol}". Only http: and https: are supported.`
    );
  }

  if (parsed.username || parsed.password) {
    throw new ConfigValidationError(
      `${envName} must not contain embedded credentials.`
    );
  }

  if (requirePrivateHost && !isPrivateOrLocalHostname(parsed.hostname)) {
    throw new ConfigValidationError(
      `Blocked external ${envName} host "${parsed.hostname}". Company data must remain local or within a private network.`
    );
  }

  return rawUrl.replace(/\/+$/, "");
}

function validateDatabaseUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new ConfigValidationError(
      `Invalid DATABASE_URL. Must be a valid postgresql:// connection string.`
    );
  }

  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new ConfigValidationError(
      `Invalid DATABASE_URL protocol "${parsed.protocol}". Expected postgres:// or postgresql://.`
    );
  }

  if (!isPrivateOrLocalHostname(parsed.hostname)) {
    throw new ConfigValidationError(
      `Blocked non-local DATABASE_URL host "${parsed.hostname}". PostgreSQL must remain local or on a private network.`
    );
  }

  return rawUrl;
}

function loadModelsRegistry(defaultContextLimit: number): ModelsRegistryConfig {
  const registryPath = path.resolve(process.cwd(), "config", "models.json");
  if (!fs.existsSync(registryPath)) {
    throw new ConfigValidationError(
      `Missing required model registry file at ${registryPath}.`
    );
  }

  let rawJson: unknown;
  try {
    const content = fs.readFileSync(registryPath, "utf-8");
    rawJson = JSON.parse(content);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new ConfigValidationError(
      `Failed to parse ${registryPath} as valid JSON: ${detail}`
    );
  }

  if (typeof rawJson !== "object" || rawJson === null) {
    throw new ConfigValidationError(
      `Invalid ${registryPath}: root value must be a JSON object.`
    );
  }

  const record = rawJson as Record<string, unknown>;
  if (typeof record.defaultModel !== "string" || !record.defaultModel.trim()) {
    throw new ConfigValidationError(
      `Invalid ${registryPath}: "defaultModel" must be a non-empty string.`
    );
  }

  if (!Array.isArray(record.models) || record.models.length === 0) {
    throw new ConfigValidationError(
      `Invalid ${registryPath}: "models" must be a non-empty array.`
    );
  }

  const models: VaultModelEntry[] = record.models.map((entry, idx) => {
    if (typeof entry !== "object" || entry === null) {
      throw new ConfigValidationError(
        `Invalid ${registryPath}: models[${idx}] must be an object.`
      );
    }
    const item = entry as Record<string, unknown>;
    if (
      typeof item.id !== "string" ||
      typeof item.name !== "string" ||
      typeof item.filename !== "string" ||
      !item.id.trim() ||
      !item.filename.trim()
    ) {
      throw new ConfigValidationError(
        `Invalid ${registryPath}: models[${idx}] must include non-empty id, name, and filename.`
      );
    }

    const ctxLimitRaw = item.configuredContextLimit ?? item.contextWindow;
    const configuredContextLimit =
      typeof ctxLimitRaw === "number" && Number.isInteger(ctxLimitRaw) && ctxLimitRaw > 0
        ? ctxLimitRaw
        : defaultContextLimit;

    return {
      id: item.id.trim(),
      name: item.name.trim(),
      filename: item.filename.trim(),
      configuredContextLimit,
      provenance:
        typeof item.provenance === "string" && item.provenance.trim()
          ? item.provenance.trim()
          : undefined,
      licenseRef:
        typeof item.licenseRef === "string" && item.licenseRef.trim()
          ? item.licenseRef.trim()
          : undefined,
    };
  });

  return {
    vaultPath:
      typeof record.vaultPath === "string" && record.vaultPath.trim()
        ? record.vaultPath.trim()
        : path.resolve(process.cwd(), "models"),
    defaultModel: record.defaultModel.trim(),
    models,
  };
}

const globalForDevSecret = globalThis as typeof globalThis & {
  __sanctivaEphemeralDevSecret?: string;
};

function getAuthRuntimeConfig(): AuthRuntimeConfig {
  const isBuildPhase = process.env.NEXT_PHASE === "phase-production-build";
  const isProduction = process.env.NODE_ENV === "production";
  const authModeRaw = (process.env.AUTH_MODE ?? (isProduction ? "oidc" : "")).trim().toLowerCase();
  const allowDevFlag = (process.env.ALLOW_DEV_AUTH ?? "false").trim().toLowerCase() === "true";

  // Hard security invariant: dev auth cannot silently or explicitly remain enabled in production.
  if (isProduction && !isBuildPhase && (authModeRaw === "dev" || allowDevFlag)) {
    throw new ConfigValidationError(
      "Development authentication (AUTH_MODE=dev or ALLOW_DEV_AUTH=true) is strictly forbidden when NODE_ENV=production."
    );
  }

  const sessionTtlSeconds = parseBoundedInt(
    process.env.SESSION_TTL_SECONDS,
    28_800,
    "SESSION_TTL_SECONDS",
    60,
    604_800
  );

  if (isBuildPhase) {
    return {
      mode: "oidc",
      allowDevAuth: false,
      sessionTtlSeconds,
      sessionSecret: "build-time-placeholder-never-used-at-runtime-32bytes",
      oidc: null,
    };
  }

  if (authModeRaw === "dev") {
    if (!allowDevFlag) {
      throw new ConfigValidationError(
        "AUTH_MODE=dev requires ALLOW_DEV_AUTH=true and NODE_ENV!==production."
      );
    }

    const devSecret =
      process.env.SESSION_SECRET?.trim() ||
      globalForDevSecret.__sanctivaEphemeralDevSecret ||
      (globalForDevSecret.__sanctivaEphemeralDevSecret = crypto
        .randomBytes(32)
        .toString("hex"));

    return {
      mode: "dev",
      allowDevAuth: true,
      sessionTtlSeconds,
      sessionSecret: devSecret,
      oidc: null,
    };
  }

  if (authModeRaw !== "oidc") {
    throw new ConfigValidationError(
      `Invalid or missing AUTH_MODE="${authModeRaw || "(unset)"}". Set AUTH_MODE=oidc (recommended/production) or AUTH_MODE=dev with ALLOW_DEV_AUTH=true in non-production development.`
    );
  }

  const sessionSecret = process.env.SESSION_SECRET?.trim() ?? "";
  if (
    sessionSecret.length < 32 ||
    sessionSecret.startsWith("replace-with-")
  ) {
    throw new ConfigValidationError(
      "SESSION_SECRET must be at least 32 characters and non-placeholder when AUTH_MODE=oidc."
    );
  }

  const issuerRaw = process.env.OIDC_ISSUER_URL?.trim() ?? "";
  const clientId = process.env.OIDC_CLIENT_ID?.trim() ?? "";
  const clientSecret = process.env.OIDC_CLIENT_SECRET?.trim() ?? "";
  const redirectUriRaw = process.env.OIDC_REDIRECT_URI?.trim() ?? "";

  if (!issuerRaw || !clientId || !clientSecret || !redirectUriRaw) {
    throw new ConfigValidationError(
      "AUTH_MODE=oidc requires OIDC_ISSUER_URL, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET, and OIDC_REDIRECT_URI."
    );
  }

  if (clientSecret.startsWith("replace-with-")) {
    throw new ConfigValidationError(
      "OIDC_CLIENT_SECRET must be set to a real identity provider secret."
    );
  }

  const issuerUrl = validateHttpUrl(issuerRaw, "OIDC_ISSUER_URL", false);
  const redirectUri = validateHttpUrl(redirectUriRaw, "OIDC_REDIRECT_URI", false);

  return {
    mode: "oidc",
    allowDevAuth: false,
    sessionTtlSeconds,
    sessionSecret,
    oidc: {
      issuerUrl,
      clientId,
      clientSecret,
      redirectUri,
      scopes: process.env.OIDC_SCOPES?.trim() || "openid profile email",
      groupsClaim: process.env.OIDC_GROUPS_CLAIM?.trim() || "groups",
      roleClaim: process.env.OIDC_ROLE_CLAIM?.trim() || "roles",
      departmentClaim: process.env.OIDC_DEPARTMENT_CLAIM?.trim() || "department",
      adminGroup: process.env.OIDC_ADMIN_GROUP?.trim() || "sanctiva-admins",
      adminRole: process.env.OIDC_ADMIN_ROLE?.trim() || "admin",
    },
  };
}

export function validateServerConfig(): SanctivaServerConfig {
  const providerRaw = (process.env.INFERENCE_PROVIDER ?? "llama.cpp").trim();
  if (providerRaw !== "llama.cpp") {
    throw new ConfigValidationError(
      `Unsupported INFERENCE_PROVIDER="${providerRaw}". Expected INFERENCE_PROVIDER="llama.cpp".`
    );
  }

  const databaseUrlRaw = (
    process.env.DATABASE_URL ??
    "postgresql://sanctiva@127.0.0.1:5432/sanctiva"
  ).trim();
  const databaseUrl = validateDatabaseUrl(databaseUrlRaw);

  const baseUrlRaw = (
    process.env.LLAMA_CPP_BASE_URL ?? "http://127.0.0.1:8080"
  ).trim();
  const llamaCppBaseUrl = validateHttpUrl(baseUrlRaw, "LLAMA_CPP_BASE_URL", true);

  const requestTimeoutMs = parseBoundedInt(
    process.env.INFERENCE_REQUEST_TIMEOUT_MS,
    120_000,
    "INFERENCE_REQUEST_TIMEOUT_MS",
    1_000,
    600_000
  );

  const readinessTimeoutMs = parseBoundedInt(
    process.env.INFERENCE_READINESS_TIMEOUT_MS,
    3_000,
    "INFERENCE_READINESS_TIMEOUT_MS",
    250,
    30_000
  );

  const maxQueueSize = parseBoundedInt(
    process.env.INFERENCE_MAX_QUEUE_SIZE,
    4,
    "INFERENCE_MAX_QUEUE_SIZE",
    0,
    64
  );

  const queueTimeoutMs = parseBoundedInt(
    process.env.INFERENCE_QUEUE_TIMEOUT_MS,
    30_000,
    "INFERENCE_QUEUE_TIMEOUT_MS",
    500,
    300_000
  );

  const defaultContextLimit = 4096;
  const modelsRegistry = loadModelsRegistry(defaultContextLimit);
  const modelsVaultPath = (
    process.env.SANCTIVA_MODELS_PATH ??
    modelsRegistry.vaultPath ??
    path.resolve(process.cwd(), "models")
  ).trim();

  if (!modelsVaultPath) {
    throw new ConfigValidationError(
      "SANCTIVA_MODELS_PATH must resolve to a non-empty directory path."
    );
  }

  const defaultModelAlias = process.env.LLAMA_CPP_DEFAULT_MODEL?.trim() || undefined;
  enforceLocalOnlyTracingPolicy();
  const auth = getAuthRuntimeConfig();

  const publicUrlRaw = process.env.SANCTIVA_PUBLIC_URL?.trim();
  if (publicUrlRaw) {
    validateHttpUrl(publicUrlRaw, "SANCTIVA_PUBLIC_URL", false);
  }
  const webhookAllowlistRaw = process.env.CONTROLLED_WEBHOOK_ALLOWLIST?.trim();
  if (webhookAllowlistRaw) {
    for (const hostEntry of webhookAllowlistRaw.split(",").map((s) => s.trim()).filter(Boolean)) {
      if (hostEntry.includes("://") || hostEntry.includes("@")) {
        throw new ConfigValidationError(
          `Invalid CONTROLLED_WEBHOOK_ALLOWLIST entry "${hostEntry}". Specify hostname[:port] only without scheme or credentials.`
        );
      }
    }
  }

  const coding = getCodingRuntimeConfig();

  return {
    databaseUrl,
    inferenceProvider: "llama.cpp",
    llamaCppBaseUrl,
    defaultModelAlias,
    requestTimeoutMs,
    readinessTimeoutMs,
    maxQueueSize,
    queueTimeoutMs,
    defaultContextLimit,
    modelsVaultPath,
    modelsRegistry,
    auth,
    coding,
  };
}

export function getCodingRuntimeConfig(): CodingRuntimeConfig {
  const workspacesRoot = path.resolve(
    (
      process.env.SANCTIVA_WORKSPACES_ROOT ??
      path.resolve(process.cwd(), "workspaces")
    ).trim()
  );
  const backendRaw = (process.env.SANCTIVA_SANDBOX_BACKEND ?? "docker_vm").trim();
  if (backendRaw !== "docker_vm" && backendRaw !== "remote_vm" && backendRaw !== "disabled") {
    throw new ConfigValidationError(
      `Invalid SANCTIVA_SANDBOX_BACKEND="${backendRaw}". Expected "docker_vm", "remote_vm", or "disabled".`
    );
  }
  const remoteRaw = process.env.SANCTIVA_REMOTE_SANDBOX_URL?.trim();
  const remoteSandboxUrl = remoteRaw
    ? validateHttpUrl(remoteRaw, "SANCTIVA_REMOTE_SANDBOX_URL", true)
    : undefined;
  const allowlistRaw =
    process.env.SANCTIVA_SANDBOX_DEPENDENCY_ALLOWLIST?.trim() ?? "registry.npmjs.org";
  const dependencyAllowlist = allowlistRaw
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const previewOriginRaw = (
    process.env.SANCTIVA_PREVIEW_ORIGIN ?? "http://localhost:3005"
  ).trim();
  const previewOrigin = validateHttpUrl(previewOriginRaw, "SANCTIVA_PREVIEW_ORIGIN", false);

  return {
    workspacesRoot,
    sandboxBackend: backendRaw,
    remoteSandboxUrl,
    dependencyAllowlist,
    previewOrigin,
  };
}

export function getServerConfig(): SanctivaServerConfig {
  return validateServerConfig();
}
