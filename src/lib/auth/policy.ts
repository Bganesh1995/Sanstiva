import type {
  AuthenticatedEmployee,
  GrantPermission,
  ResourceGrantRecord,
  ResourceVisibility,
} from "./types";

export const SANCTIVA_AUTHORIZATION_POLICY = {
  version: "phase4-v1",
  summary:
    "Resource access enforces ownership, department/shared visibility, and explicit resource grants. Administrators are authorized for platform governance (employee directory, audit log inspection, model benchmarking, prompt template publishing) and do NOT bypass private employee conversation or task isolation without an explicit resource grant.",
  adminOperations: [
    "admin:employees:read",
    "admin:audit:read",
    "admin:models:benchmark",
    "admin:models:approve",
    "admin:prompts:manage",
    "admin:routing:manage",
    "admin:telemetry:read",
    "admin:logs:manage",
  ],
  adminBypassPrivateResources: false,
} as const;

export type AdminOperation = (typeof SANCTIVA_AUTHORIZATION_POLICY.adminOperations)[number];

const PERMISSION_LEVEL: Record<GrantPermission, number> = {
  read: 1,
  write: 2,
  admin: 3,
};

export interface PolicyDecision {
  allowed: boolean;
  reason: string;
  rule: string;
}

export function authorizeAdminOperation(
  actor: AuthenticatedEmployee,
  operation: AdminOperation
): PolicyDecision {
  if (actor.role !== "admin") {
    return {
      allowed: false,
      rule: "policy:admin_role_required",
      reason: `Operation "${operation}" requires role="admin"; employee "${actor.id}" has role="${actor.role}".`,
    };
  }

  return {
    allowed: true,
    rule: "policy:admin_explicit_capability",
    reason: `Administrator "${actor.id}" authorized for "${operation}" under explicit policy ${SANCTIVA_AUTHORIZATION_POLICY.version}.`,
  };
}

export interface ProtectedResourceMeta {
  ownerId: string;
  visibility: ResourceVisibility;
  department: string | null;
}

export function authorizeResourceAccess(
  actor: AuthenticatedEmployee,
  resource: ProtectedResourceMeta,
  requiredPermission: GrantPermission,
  grants: ResourceGrantRecord[]
): PolicyDecision {
  // 1. Resource owner always holds full permissions
  if (resource.ownerId === actor.id) {
    return {
      allowed: true,
      rule: "resource:owner",
      reason: "Access allowed by resource ownership.",
    };
  }

  // 2. Check explicit grants (employee, group, or department)
  const requiredLevel = PERMISSION_LEVEL[requiredPermission];
  for (const grant of grants) {
    let matchesTarget = false;
    if (grant.granteeType === "employee" && grant.granteeId === actor.id) {
      matchesTarget = true;
    } else if (
      grant.granteeType === "department" &&
      grant.granteeId.toLowerCase() === actor.department.toLowerCase()
    ) {
      matchesTarget = true;
    } else if (
      grant.granteeType === "group" &&
      actor.groups.some((g) => g.toLowerCase() === grant.granteeId.toLowerCase())
    ) {
      matchesTarget = true;
    }

    if (matchesTarget && PERMISSION_LEVEL[grant.permission] >= requiredLevel) {
      return {
        allowed: true,
        rule: `resource:grant:${grant.granteeType}`,
        reason: `Access allowed by explicit ${grant.granteeType} grant (${grant.permission}).`,
      };
    }
  }

  // 3. Visibility rules (read-only unless explicitly granted write/admin)
  if (requiredPermission === "read") {
    if (resource.visibility === "shared") {
      return {
        allowed: true,
        rule: "resource:visibility_shared",
        reason: "Read access allowed because resource visibility is shared.",
      };
    }

    if (resource.visibility === "department" && resource.department) {
      const targetDept = resource.department.toLowerCase();
      if (
        actor.department.toLowerCase() === targetDept ||
        actor.groups.some((g) => g.toLowerCase() === targetDept)
      ) {
        return {
          allowed: true,
          rule: "resource:visibility_department",
          reason: `Read access allowed by department membership (${resource.department}).`,
        };
      }
    }
  }

  // 4. Explicit policy enforcement: administrators do NOT bypass private resources
  if (actor.role === "admin" && !SANCTIVA_AUTHORIZATION_POLICY.adminBypassPrivateResources) {
    return {
      allowed: false,
      rule: "policy:no_admin_private_bypass",
      reason:
        "Access denied: explicit policy forbids administrator access to another employee's private or ungranted resource without an explicit grant.",
    };
  }

  return {
    allowed: false,
    rule: "resource:denied",
    reason: `Employee "${actor.id}" lacks "${requiredPermission}" permission on this resource.`,
  };
}
