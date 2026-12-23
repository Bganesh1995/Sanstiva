import type { AuthenticatedEmployee, EmployeeRole } from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import type { EmployeeDirectoryItem } from "./types";

interface DbEmployeeRow {
  id: string;
  email: string;
  display_name: string;
  role: EmployeeRole;
  department: string;
  is_active: boolean;
  last_login_at: Date | string | null;
}

export async function listEmployeesWithGroups(): Promise<EmployeeDirectoryItem[]> {
  await ensureDatabaseSchema();
  const [empRes, grpRes] = await Promise.all([
    dbQuery<DbEmployeeRow>(
      `SELECT id, email, display_name, role, department, is_active, last_login_at
       FROM employees
       ORDER BY display_name ASC`
    ),
    dbQuery<{ employee_id: string; group_name: string }>(
      `SELECT employee_id, group_name FROM employee_groups ORDER BY group_name ASC`
    ),
  ]);

  const groupsByEmployee = new Map<string, string[]>();
  for (const row of grpRes.rows) {
    const list = groupsByEmployee.get(row.employee_id) ?? [];
    list.push(row.group_name);
    groupsByEmployee.set(row.employee_id, list);
  }

  return empRes.rows.map((row) => ({
    id: row.id,
    displayName: row.display_name,
    email: row.email,
    role: row.role,
    department: row.department,
    groups: groupsByEmployee.get(row.id) ?? [],
    isActive: row.is_active,
    lastLoginAt:
      row.last_login_at instanceof Date
        ? row.last_login_at.toISOString()
        : row.last_login_at
        ? String(row.last_login_at)
        : null,
  }));
}

export async function getActiveEmployeeById(
  employeeId: string
): Promise<AuthenticatedEmployee | null> {
  await ensureDatabaseSchema();
  const [empRes, grpRes] = await Promise.all([
    dbQuery<DbEmployeeRow>(
      `SELECT id, email, display_name, role, department, is_active, last_login_at
       FROM employees
       WHERE id = $1
       LIMIT 1`,
      [employeeId]
    ),
    dbQuery<{ group_name: string }>(
      `SELECT group_name FROM employee_groups WHERE employee_id = $1 ORDER BY group_name ASC`,
      [employeeId]
    ),
  ]);

  const row = empRes.rows[0];
  if (!row || !row.is_active) {
    return null;
  }

  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    department: row.department,
    groups: grpRes.rows.map((g) => g.group_name),
    authMethod: row.id.startsWith("dev-") ? "dev" : "oidc",
  };
}
