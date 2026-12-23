import crypto from "crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { getServerConfig, type OidcProviderConfig } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { generateOpaqueToken, generatePkceChallenge, sha256Hex } from "./crypto";
import type { EmployeeRole } from "./types";

interface OidcDiscoveryDoc {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
}

interface OidcTokenResponse {
  access_token?: string;
  id_token?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

const discoveryCache = new Map<string, { doc: OidcDiscoveryDoc; fetchedAt: number }>();

async function fetchOidcDiscovery(issuerUrl: string): Promise<OidcDiscoveryDoc> {
  const cached = discoveryCache.get(issuerUrl);
  if (cached && Date.now() - cached.fetchedAt < 300_000) {
    return cached.doc;
  }

  const wellKnownUrl = `${issuerUrl.replace(/\/+$/, "")}/.well-known/openid-configuration`;
  const res = await fetch(wellKnownUrl, {
    method: "GET",
    headers: { Accept: "application/json" },
    cache: "no-store",
  });

  if (!res.ok) {
    throw new Error(
      `OIDC discovery failed at ${wellKnownUrl} with HTTP ${res.status}`
    );
  }

  const doc = (await res.json()) as OidcDiscoveryDoc;
  if (
    !doc.issuer ||
    !doc.authorization_endpoint ||
    !doc.token_endpoint ||
    !doc.jwks_uri
  ) {
    throw new Error("OIDC discovery document is missing required endpoints.");
  }

  discoveryCache.set(issuerUrl, { doc, fetchedAt: Date.now() });
  return doc;
}

function getOidcConfigOrThrow(): OidcProviderConfig {
  const config = getServerConfig();
  if (config.auth.mode !== "oidc" || !config.auth.oidc) {
    throw new Error("OIDC authentication is not active in current configuration.");
  }
  return config.auth.oidc;
}

function extractStringArrayClaim(
  claims: Record<string, unknown>,
  claimName: string
): string[] {
  const raw = claims[claimName];
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
  }
  if (typeof raw === "string" && raw.trim()) {
    return [raw.trim()];
  }
  return [];
}

export function sanitizeRelativeRedirect(raw: string): string {
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.startsWith("/\\")
  ) {
    return "/";
  }
  return trimmed;
}

export async function createOidcAuthorizationRedirect(
  redirectTo = "/"
): Promise<string> {
  const oidc = getOidcConfigOrThrow();
  await ensureDatabaseSchema();
  const discovery = await fetchOidcDiscovery(oidc.issuerUrl);

  const state = generateOpaqueToken(24);
  const nonce = generateOpaqueToken(24);
  const codeVerifier = generateOpaqueToken(48);
  const codeChallenge = generatePkceChallenge(codeVerifier);
  const safeRedirect = sanitizeRelativeRedirect(redirectTo);
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000);

  await dbQuery(
    `INSERT INTO oidc_auth_states (state_hash, code_verifier, nonce, redirect_to, expires_at)
     VALUES ($1,$2,$3,$4,$5)`,
    [sha256Hex(state), codeVerifier, nonce, safeRedirect, expiresAt.toISOString()]
  );

  const authUrl = new URL(discovery.authorization_endpoint);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", oidc.clientId);
  authUrl.searchParams.set("redirect_uri", oidc.redirectUri);
  authUrl.searchParams.set("scope", oidc.scopes);
  authUrl.searchParams.set("state", state);
  authUrl.searchParams.set("nonce", nonce);
  authUrl.searchParams.set("code_challenge", codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");

  return authUrl.toString();
}

export async function handleOidcCallbackCode(params: {
  code: string;
  state: string;
}): Promise<{ employeeId: string; role: EmployeeRole; redirectTo: string }> {
  const oidc = getOidcConfigOrThrow();
  await ensureDatabaseSchema();

  const stateHash = sha256Hex(params.state);
  const stateRes = await dbQuery<{
    code_verifier: string;
    nonce: string;
    redirect_to: string;
  }>(
    `UPDATE oidc_auth_states
     SET used_at = NOW()
     WHERE state_hash = $1
       AND used_at IS NULL
       AND expires_at > NOW()
     RETURNING code_verifier, nonce, redirect_to`,
    [stateHash]
  );

  const authState = stateRes.rows[0];
  if (!authState) {
    throw new Error("Invalid, expired, or already used OIDC login state.");
  }

  const discovery = await fetchOidcDiscovery(oidc.issuerUrl);

  const formBody = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.code,
    redirect_uri: oidc.redirectUri,
    client_id: oidc.clientId,
    client_secret: oidc.clientSecret,
    code_verifier: authState.code_verifier,
  });

  const tokenRes = await fetch(discovery.token_endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: formBody.toString(),
    cache: "no-store",
  });

  const tokenPayload = (await tokenRes.json()) as OidcTokenResponse;
  if (!tokenRes.ok || !tokenPayload.id_token) {
    throw new Error(
      tokenPayload.error_description ||
        tokenPayload.error ||
        `OIDC token exchange failed (HTTP ${tokenRes.status}).`
    );
  }

  const jwks = createRemoteJWKSet(new URL(discovery.jwks_uri));
  const { payload } = await jwtVerify(tokenPayload.id_token, jwks, {
    issuer: discovery.issuer,
    audience: oidc.clientId,
  });

  if (payload.nonce !== authState.nonce) {
    throw new Error("OIDC id_token nonce verification failed.");
  }

  const subject = typeof payload.sub === "string" ? payload.sub.trim() : "";
  if (!subject) {
    throw new Error("OIDC id_token missing required sub claim.");
  }

  const rawClaims = payload as Record<string, unknown>;
  const emailRaw =
    typeof rawClaims.email === "string" ? rawClaims.email.trim().toLowerCase() : "";
  if (!emailRaw) {
    throw new Error("OIDC id_token missing required email claim.");
  }

  const displayName =
    (typeof rawClaims.name === "string" && rawClaims.name.trim()) ||
    (typeof rawClaims.preferred_username === "string" &&
      rawClaims.preferred_username.trim()) ||
    emailRaw;

  const department =
    (typeof rawClaims[oidc.departmentClaim] === "string" &&
      (rawClaims[oidc.departmentClaim] as string).trim().toLowerCase()) ||
    "general";

  const groups = extractStringArrayClaim(rawClaims, oidc.groupsClaim);
  const roles = extractStringArrayClaim(rawClaims, oidc.roleClaim);

  const isAdmin =
    groups.some((g) => g.toLowerCase() === oidc.adminGroup.toLowerCase()) ||
    roles.some((r) => r.toLowerCase() === oidc.adminRole.toLowerCase());
  const role: EmployeeRole = isAdmin ? "admin" : "employee";

  const canonicalId = `oidc-${crypto
    .createHash("sha256")
    .update(subject)
    .digest("hex")
    .slice(0, 24)}`;

  const empRes = await dbQuery<{ id: string }>(
    `INSERT INTO employees (id, oidc_subject, email, display_name, role, department, is_active)
     VALUES ($1,$2,$3,$4,$5,$6,TRUE)
     ON CONFLICT (oidc_subject) DO UPDATE SET
       email = EXCLUDED.email,
       display_name = EXCLUDED.display_name,
       role = EXCLUDED.role,
       department = EXCLUDED.department,
       updated_at = NOW()
     RETURNING id`,
    [canonicalId, subject, emailRaw, displayName, role, department]
  );

  const employeeId = empRes.rows[0].id;

  await dbQuery(`DELETE FROM employee_groups WHERE employee_id = $1`, [employeeId]);
  for (const grp of groups) {
    await dbQuery(
      `INSERT INTO employee_groups (employee_id, group_name) VALUES ($1, $2)
       ON CONFLICT (employee_id, group_name) DO NOTHING`,
      [employeeId, grp]
    );
  }

  return { employeeId, role, redirectTo: authState.redirect_to };
}
