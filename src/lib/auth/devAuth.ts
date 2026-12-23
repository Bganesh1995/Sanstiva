import { getServerConfig } from "@/lib/config";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import type { EmployeeRole } from "./types";

export interface DevEmployeePersona {
  id: string;
  email: string;
  displayName: string;
  role: EmployeeRole;
  department: string;
  groups: string[];
}

export const DEV_EMPLOYEE_PERSONAS: DevEmployeePersona[] = [
  {
    id: "dev-demo-admin",
    email: "admin@example.test",
    displayName: "Demo Administrator",
    role: "admin",
    department: "engineering",
    groups: ["sanctiva-admins", "platform-engineering"],
  },
  {
    id: "dev-demo-engineer",
    email: "engineer@example.test",
    displayName: "Demo Engineer",
    role: "employee",
    department: "engineering",
    groups: ["platform-engineering"],
  },
  {
    id: "dev-demo-researcher",
    email: "researcher@example.test",
    displayName: "Demo Researcher",
    role: "employee",
    department: "research",
    groups: ["applied-research"],
  },
];

export function assertDevAuthEnabled(): void {
  const config = getServerConfig();
  if (
    process.env.NODE_ENV === "production" ||
    config.auth.mode !== "dev" ||
    !config.auth.allowDevAuth
  ) {
    throw new Error(
      "Development authentication is disabled. Configure OIDC authentication for production."
    );
  }
}

export async function ensureDevEmployeesSeeded(): Promise<DevEmployeePersona[]> {
  assertDevAuthEnabled();
  await ensureDatabaseSchema();

  for (const persona of DEV_EMPLOYEE_PERSONAS) {
    await dbQuery(
      `INSERT INTO employees (id, oidc_subject, email, display_name, role, department, is_active)
       VALUES ($1, NULL, $2, $3, $4, $5, TRUE)
       ON CONFLICT (id) DO UPDATE SET
         email = EXCLUDED.email,
         display_name = EXCLUDED.display_name,
         role = EXCLUDED.role,
         department = EXCLUDED.department,
         is_active = TRUE,
         updated_at = NOW()`,
      [
        persona.id,
        persona.email,
        persona.displayName,
        persona.role,
        persona.department,
      ]
    );

    await dbQuery(`DELETE FROM employee_groups WHERE employee_id = $1`, [
      persona.id,
    ]);

    for (const grp of persona.groups) {
      await dbQuery(
        `INSERT INTO employee_groups (employee_id, group_name) VALUES ($1, $2)
         ON CONFLICT (employee_id, group_name) DO NOTHING`,
        [persona.id, grp]
      );
    }
  }

  return DEV_EMPLOYEE_PERSONAS;
}
