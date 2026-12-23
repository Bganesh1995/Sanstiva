import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { AuthenticatedEmployee } from "@/lib/auth/types";

export class CrossProjectBoundaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrossProjectBoundaryError";
  }
}

export function normalizeClientOrgId(raw?: string | null): string {
  const cleaned = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return cleaned || "sanctiva-internal";
}

/**
 * Prevents model output or client request payloads from overriding the server-authenticated
 * project/client ownership boundary.
 */
export async function assertSameProjectAndClientBoundary(input: {
  actor?: AuthenticatedEmployee | null;
  expectedProjectId: string;
  expectedClientOrgId: string | null;
  suppliedProjectId?: string | null;
  suppliedClientOrgId?: string | null;
  contextLabel: string;
}): Promise<void> {
  const expectedProj = input.expectedProjectId.trim();
  const expectedOrg = normalizeClientOrgId(input.expectedClientOrgId);

  if (
    input.suppliedProjectId &&
    input.suppliedProjectId.trim() !== expectedProj
  ) {
    const reason = `Blocked mismatched project boundary (${input.contextLabel}): supplied "${input.suppliedProjectId}" != authorized "${expectedProj}".`;
    if (input.actor) {
      await recordAuditEvent({
        actorId: input.actor.id,
        actorRole: input.actor.role,
        action: "security.project_boundary_violation",
        resourceType: "project",
        resourceId: expectedProj,
        decision: "deny",
        reason,
      });
    }
    throw new CrossProjectBoundaryError(reason);
  }

  if (
    input.suppliedClientOrgId &&
    normalizeClientOrgId(input.suppliedClientOrgId) !== expectedOrg
  ) {
    const reason = `Blocked mismatched client boundary (${input.contextLabel}): supplied "${input.suppliedClientOrgId}" != authorized "${expectedOrg}".`;
    if (input.actor) {
      await recordAuditEvent({
        actorId: input.actor.id,
        actorRole: input.actor.role,
        action: "security.client_boundary_violation",
        resourceType: "project",
        resourceId: expectedProj,
        decision: "deny",
        reason,
      });
    }
    throw new CrossProjectBoundaryError(reason);
  }
}

/**
 * Policy-scoped in-memory cache that binds every entry to actorId + projectId +
 * clientOrgId + accessPolicyDigest so cached artifacts/queries never leak across tenants.
 */
export class ScopedPolicyCache<T> {
  private readonly store = new Map<
    string,
    { projectId: string; clientOrgId: string; expiresAtMs: number; value: T }
  >();

  private buildScopedKey(input: {
    actorId: string;
    projectId: string;
    clientOrgId: string;
    policyDigest: string;
    key: string;
  }): string {
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify([
          input.actorId,
          input.projectId,
          normalizeClientOrgId(input.clientOrgId),
          input.policyDigest,
          input.key,
        ])
      )
      .digest("hex");
  }

  get(input: {
    actorId: string;
    projectId: string;
    clientOrgId: string;
    policyDigest: string;
    key: string;
  }): T | null {
    const fullKey = this.buildScopedKey(input);
    const entry = this.store.get(fullKey);
    if (!entry) return null;
    if (entry.expiresAtMs <= Date.now()) {
      this.store.delete(fullKey);
      return null;
    }
    if (
      entry.projectId !== input.projectId ||
      entry.clientOrgId !== normalizeClientOrgId(input.clientOrgId)
    ) {
      return null;
    }
    return entry.value;
  }

  set(
    input: {
      actorId: string;
      projectId: string;
      clientOrgId: string;
      policyDigest: string;
      key: string;
      ttlMs?: number;
    },
    value: T
  ): void {
    const fullKey = this.buildScopedKey(input);
    this.store.set(fullKey, {
      projectId: input.projectId,
      clientOrgId: normalizeClientOrgId(input.clientOrgId),
      expiresAtMs: Date.now() + Math.max(1000, input.ttlMs ?? 60_000),
      value,
    });
  }

  invalidateProject(projectId: string): number {
    let removed = 0;
    this.store.forEach((entry, k) => {
      if (entry.projectId === projectId) {
        this.store.delete(k);
        removed += 1;
      }
    });
    return removed;
  }
}

export const projectScopedCache = new ScopedPolicyCache<unknown>();
