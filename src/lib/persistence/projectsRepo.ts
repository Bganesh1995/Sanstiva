import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import { authorizeResourceAccess } from "@/lib/auth/policy";
import type {
  AuthenticatedEmployee,
  GrantPermission,
  ResourceVisibility,
} from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { normalizeClientOrgId } from "@/lib/coding/projectIsolation";
import { listResourceGrants } from "./grantsRepo";
import { listAccessibleTasks } from "./tasksRepo";
import type {
  ProjectOrganizationType,
  ProjectRecord,
  ProjectStatus,
  RepoAccessResult,
  TaskRecord,
} from "./types";

interface DbProjectRow {
  id: string;
  owner_id: string;
  owner_name?: string;
  name: string;
  description: string;
  status: ProjectStatus;
  visibility: ResourceVisibility;
  department: string | null;
  organization_type?: ProjectOrganizationType;
  client_org_id?: string;
  client_org_name?: string;
  target_date: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function toIso(val: Date | string): string {
  return val instanceof Date ? val.toISOString() : String(val);
}

function toOptIso(val: Date | string | null | undefined): string | null {
  return val instanceof Date ? val.toISOString() : val ? String(val) : null;
}

export function mapProjectRow(
  row: DbProjectRow,
  tasks: TaskRecord[] = []
): ProjectRecord {
  const projectTasks = tasks.filter((t) => t.projectId === row.id);
  const overdueTaskCount = projectTasks.filter((t) => t.isOverdue).length;
  const completedTaskCount = projectTasks.filter(
    (t) => t.status === "completed"
  ).length;
  const activeTaskCount = projectTasks.filter(
    (t) => t.status !== "completed" && t.status !== "cancelled"
  ).length;

  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    name: row.name,
    description: row.description,
    status: row.status,
    visibility: row.visibility,
    department: row.department,
    organizationType: row.organization_type ?? "internal",
    clientOrgId: row.client_org_id ?? "sanctiva-internal",
    clientOrgName: row.client_org_name ?? "Sanctiva Internal",
    targetDate: toOptIso(row.target_date),
    taskCount: projectTasks.length,
    overdueTaskCount,
    completedTaskCount,
    activeTaskCount,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

export async function listAccessibleProjects(
  actor: AuthenticatedEmployee
): Promise<ProjectRecord[]> {
  await ensureDatabaseSchema();

  const [projRes, accessibleTasks] = await Promise.all([
    dbQuery<DbProjectRow>(
      `SELECT DISTINCT p.*, e.display_name AS owner_name
       FROM projects p
       LEFT JOIN employees e ON e.id = p.owner_id
       LEFT JOIN resource_grants rg
         ON rg.resource_type = 'project' AND rg.resource_id = p.id
       WHERE p.owner_id = $1
          OR p.visibility = 'shared'
          OR (
            p.visibility = 'department'
            AND (
              LOWER(p.department) = LOWER($2)
              OR LOWER(p.department) = ANY($3::text[])
            )
          )
          OR (rg.grantee_type = 'employee' AND rg.grantee_id = $1)
          OR (rg.grantee_type = 'department' AND LOWER(rg.grantee_id) = LOWER($2))
          OR (rg.grantee_type = 'group' AND LOWER(rg.grantee_id) = ANY($3::text[]))
       ORDER BY p.updated_at DESC`,
      [actor.id, actor.department, actor.groups.map((g) => g.toLowerCase())]
    ),
    listAccessibleTasks(actor),
  ]);

  return projRes.rows.map((row) => mapProjectRow(row, accessibleTasks));
}

export async function createProject(
  actor: AuthenticatedEmployee,
  input: {
    name: string;
    description?: string;
    status?: ProjectStatus;
    visibility?: ResourceVisibility;
    department?: string | null;
    organizationType?: ProjectOrganizationType;
    clientOrgName?: string | null;
    targetDate?: string | null;
  }
): Promise<
  | { ok: true; project: ProjectRecord }
  | { ok: false; status: 400; error: string }
> {
  await ensureDatabaseSchema();
  const cleanName = input.name.trim().slice(0, 160);
  if (cleanName.length < 2) {
    return {
      ok: false,
      status: 400,
      error: "Project name must be at least 2 characters.",
    };
  }

  let parsedTargetDate: string | null = null;
  if (input.targetDate) {
    const ms = Date.parse(input.targetDate);
    if (!Number.isFinite(ms)) {
      return {
        ok: false,
        status: 400,
        error: "Invalid targetDate ISO timestamp.",
      };
    }
    parsedTargetDate = new Date(ms).toISOString();
  }

  const organizationType: ProjectOrganizationType =
    input.organizationType === "client" ? "client" : "internal";
  const visibility: ResourceVisibility =
    input.visibility ?? "private";
  if (organizationType === "client" && visibility === "shared") {
    return {
      ok: false,
      status: 400,
      error: "Client-owned projects cannot have company-wide 'shared' visibility.",
    };
  }

  const clientOrgName =
    organizationType === "client"
      ? (input.clientOrgName?.trim().slice(0, 120) || `${cleanName} Client`)
      : (input.clientOrgName?.trim().slice(0, 120) || "Sanctiva Internal");
  const clientOrgId =
    organizationType === "client"
      ? normalizeClientOrgId(clientOrgName)
      : "sanctiva-internal";

  const id = `proj_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const status: ProjectStatus = input.status ?? "active";
  const department =
    visibility === "department"
      ? input.department?.trim() || actor.department
      : null;

  const res = await dbQuery<DbProjectRow>(
    `INSERT INTO projects (
       id, owner_id, name, description, status, visibility, department,
       organization_type, client_org_id, client_org_name, target_date
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::timestamptz)
     RETURNING *`,
    [
      id,
      actor.id,
      cleanName,
      (input.description ?? "").trim().slice(0, 4000),
      status,
      visibility,
      department,
      organizationType,
      clientOrgId,
      clientOrgName,
      parsedTargetDate,
    ]
  );

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "project.create",
    resourceType: "project",
    resourceId: id,
    decision: "allow",
    reason: `Created ${visibility} project "${cleanName}"`,
  });

  return {
    ok: true,
    project: {
      ...mapProjectRow(res.rows[0], []),
      ownerName: actor.displayName,
    },
  };
}

export async function getAuthorizedProject(
  actor: AuthenticatedEmployee,
  projectId: string,
  requiredPermission: GrantPermission = "read"
): Promise<
  RepoAccessResult<{
    project: ProjectRecord;
    tasks: TaskRecord[];
  }>
> {
  await ensureDatabaseSchema();
  const res = await dbQuery<DbProjectRow>(
    `SELECT p.*, e.display_name AS owner_name
     FROM projects p
     LEFT JOIN employees e ON e.id = p.owner_id
     WHERE p.id = $1
     LIMIT 1`,
    [projectId]
  );

  const row = res.rows[0];
  if (!row) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "project.lookup_missing",
      resourceType: "project",
      resourceId: projectId,
      decision: "deny",
      reason: "Project ID does not exist.",
    });
    return { ok: false, status: 404, error: "Project not found." };
  }

  const grants = await listResourceGrants("project", projectId);
  const decision = authorizeResourceAccess(
    actor,
    {
      ownerId: row.owner_id,
      visibility: row.visibility,
      department: row.department,
    },
    requiredPermission,
    grants
  );

  if (!decision.allowed) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "project.access_denied",
      resourceType: "project",
      resourceId: projectId,
      decision: "deny",
      reason: decision.reason,
      metadata: { requiredPermission, rule: decision.rule },
    });
    return { ok: false, status: 403, error: decision.reason };
  }

  const accessibleTasks = await listAccessibleTasks(actor);
  const projectTasks = accessibleTasks.filter((t) => t.projectId === projectId);

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action:
      requiredPermission === "read"
        ? "project.read"
        : `project.${requiredPermission}`,
    resourceType: "project",
    resourceId: projectId,
    decision: "allow",
    reason: decision.reason,
  });

  return {
    ok: true,
    data: {
      project: mapProjectRow(row, projectTasks),
      tasks: projectTasks,
    },
    grants,
  };
}

export async function updateProject(
  actor: AuthenticatedEmployee,
  projectId: string,
  updates: {
    name?: string;
    description?: string;
    status?: ProjectStatus;
    visibility?: ResourceVisibility;
    department?: string | null;
    targetDate?: string | null;
  }
): Promise<RepoAccessResult<{ project: ProjectRecord; tasks: TaskRecord[] }>> {
  const requiredPerm: GrantPermission =
    updates.visibility !== undefined ? "admin" : "write";
  const auth = await getAuthorizedProject(actor, projectId, requiredPerm);
  if (!auth.ok) return auth;

  const current = auth.data.project;
  const nextName = updates.name?.trim().slice(0, 160) || current.name;
  const nextDescription =
    updates.description !== undefined
      ? updates.description.trim().slice(0, 4000)
      : current.description;
  const nextStatus = updates.status ?? current.status;
  const nextVisibility = updates.visibility ?? current.visibility;
  const nextDepartment =
    nextVisibility === "department"
      ? updates.department?.trim() || current.department || actor.department
      : null;

  let nextTargetDate = current.targetDate;
  if (updates.targetDate !== undefined) {
    if (updates.targetDate === null || updates.targetDate === "") {
      nextTargetDate = null;
    } else {
      const ms = Date.parse(updates.targetDate);
      if (!Number.isFinite(ms)) {
        nextTargetDate = current.targetDate;
      } else {
        nextTargetDate = new Date(ms).toISOString();
      }
    }
  }

  const updated = await dbQuery<DbProjectRow>(
    `UPDATE projects
     SET name = $2,
         description = $3,
         status = $4,
         visibility = $5,
         department = $6,
         target_date = $7::timestamptz,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [
      projectId,
      nextName,
      nextDescription,
      nextStatus,
      nextVisibility,
      nextDepartment,
      nextTargetDate,
    ]
  );

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "project.updated",
    resourceType: "project",
    resourceId: projectId,
    decision: "allow",
    reason: `Updated project (${nextStatus})`,
  });

  return {
    ok: true,
    data: {
      project: {
        ...mapProjectRow(updated.rows[0], auth.data.tasks),
        ownerName: current.ownerName,
      },
      tasks: auth.data.tasks,
    },
    grants: auth.grants,
  };
}

export async function deleteProject(
  actor: AuthenticatedEmployee,
  projectId: string
): Promise<{ ok: true } | { ok: false; status: 403 | 404; error: string }> {
  const auth = await getAuthorizedProject(actor, projectId, "admin");
  if (!auth.ok) return auth;

  await dbQuery(`DELETE FROM projects WHERE id = $1`, [projectId]);
  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "project.deleted",
    resourceType: "project",
    resourceId: projectId,
    decision: "allow",
    reason: "Deleted project.",
  });
  return { ok: true };
}
