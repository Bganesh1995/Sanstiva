export type EmployeeRole = "employee" | "admin";

export type ResourceType = "conversation" | "task" | "document" | "project";

export type ResourceVisibility = "private" | "department" | "shared";

export type GrantPermission = "read" | "write" | "admin";

export interface AuthenticatedEmployee {
  id: string;
  email: string;
  displayName: string;
  role: EmployeeRole;
  department: string;
  groups: string[];
  authMethod: "oidc" | "dev";
}

export interface AuthenticatedSession {
  sessionIdHash: string;
  employee: AuthenticatedEmployee;
  csrfTokenHash: string;
  expiresAt: string;
}

export interface ResourceGrantRecord {
  id: number;
  resourceType: ResourceType;
  resourceId: string;
  granteeType: "employee" | "group" | "department";
  granteeId: string;
  permission: GrantPermission;
  grantedBy: string;
  createdAt: string;
}

export interface AuditRecordEntry {
  id: number;
  actorId: string | null;
  actorRole: string | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  decision: "allow" | "deny" | "error";
  reason: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}
