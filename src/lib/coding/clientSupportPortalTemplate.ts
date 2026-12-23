import type { TemplateFileEntry } from "./scaffoldTemplate";

export function isFullstackSupportPortalPrompt(prompt: string): boolean {
  const p = prompt.toLowerCase();
  return (
    (/\b(support\s+portal|ticketing|helpdesk|ticket)\b/.test(p) &&
      /\b(auth|login|role|postgres|database|backend|admin|full[\s-]?stack)\b/.test(p)) ||
    /\bclient\s+support\s+portal\b/.test(p)
  );
}

export function getClientSupportPortalInitialMigrationSql(): {
  title: string;
  sqlUp: string;
  sqlDown: string;
} {
  const sqlUp = `-- Migration 001: Client Support Portal core schema (isolated project dev DB)
CREATE TABLE IF NOT EXISTS portal_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('customer', 'employee', 'admin')),
  password_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  priority TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high', 'urgent')) DEFAULT 'medium',
  status TEXT NOT NULL CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')) DEFAULT 'open',
  assigned_employee_id TEXT REFERENCES portal_users(id) ON DELETE SET NULL,
  internal_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_support_tickets_owner
  ON support_tickets (owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ticket_comments (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  body TEXT NOT NULL,
  is_internal_only BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS portal_audit_events (
  id TEXT PRIMARY KEY,
  actor_user_id TEXT,
  action TEXT NOT NULL,
  resource_type TEXT NOT NULL,
  resource_id TEXT,
  decision TEXT NOT NULL CHECK (decision IN ('allow', 'deny')),
  detail TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`;

  const sqlDown = `DROP TABLE IF EXISTS portal_audit_events;
DROP TABLE IF EXISTS ticket_comments;
DROP TABLE IF EXISTS support_tickets;
DROP TABLE IF EXISTS portal_users;`;

  return {
    title: "Client Support Portal schema (users, tickets, comments, audit)",
    sqlUp,
    sqlDown,
  };
}

export function buildClientSupportPortalFiles(input: {
  projectName: string;
  clientOrg: string;
  description: string;
}): TemplateFileEntry[] {
  const safeName =
    input.projectName
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "client-support-portal";

  const migration = getClientSupportPortalInitialMigrationSql();

  return [
    {
      path: "package.json",
      content:
        JSON.stringify(
          {
            name: safeName,
            version: "0.1.0",
            private: true,
            license: "MIT",
            scripts: {
              dev: "next dev -p 3105 -H 127.0.0.1",
              build: "next build",
              start: "next start -p 3105 -H 127.0.0.1",
              typecheck: "tsc --noEmit",
              test: "vitest run",
            },
            dependencies: {
              jose: "^5.9.6",
              next: "15.5.0",
              pg: "^8.13.1",
              react: "^19.1.0",
              "react-dom": "^19.1.0",
              zod: "^3.24.1",
            },
            devDependencies: {
              "@types/node": "^20.17.0",
              "@types/pg": "^8.11.10",
              "@types/react": "^19.1.0",
              "@types/react-dom": "^19.1.0",
              typescript: "^5.8.2",
              vitest: "^3.2.4",
            },
          },
          null,
          2
        ) + "\n",
    },
    {
      path: "tsconfig.json",
      content:
        JSON.stringify(
          {
            compilerOptions: {
              target: "ES2022",
              lib: ["dom", "dom.iterable", "esnext"],
              allowJs: false,
              skipLibCheck: true,
              strict: true,
              noEmit: true,
              esModuleInterop: true,
              module: "esnext",
              moduleResolution: "bundler",
              resolveJsonModule: true,
              isolatedModules: true,
              jsx: "preserve",
              incremental: true,
              plugins: [{ name: "next" }],
              paths: { "@/*": ["./src/*"] },
            },
            include: ["next-env.d.ts", "**/*.ts", "**/*.tsx"],
            exclude: ["node_modules"],
          },
          null,
          2
        ) + "\n",
    },
    {
      path: "next.config.mjs",
      content: `/** @type {import('next').NextConfig} */
const nextConfig = {
  poweredByHeader: false,
};

export default nextConfig;
`,
    },
    {
      path: "env.example",
      content: `# Isolated project development database (injected at runtime by Sanctiva control plane)
DATABASE_URL=postgresql://127.0.0.1:5432/sanctiva_dev_example
# Dedicated generated-app signing key (separate from Sanctiva platform SESSION_SECRET)
APP_SESSION_SECRET=<INJECTED_AT_RUNTIME>
`,
    },
    {
      path: "db/migrations/001_support_portal.sql",
      content: migration.sqlUp + "\n",
    },
    {
      path: "db/migrations/001_support_portal.down.sql",
      content: migration.sqlDown + "\n",
    },
    {
      path: "db/seed.ts",
      content: `import { Pool } from "pg";
import { hashPortalPassword } from "../src/lib/auth";

export interface SyntheticPortalSeedResult {
  usersSeeded: number;
  ticketsSeeded: number;
}

export async function seedSyntheticSupportPortal(pool: Pool): Promise<SyntheticPortalSeedResult> {
  // Strictly synthetic accounts for isolated development & testing only
  const demoUsers = [
    {
      id: "usr_cust_alice",
      email: "alice.customer@synthetic.example",
      displayName: "Alice Rivera (Customer)",
      role: "customer",
      password: "Synthetic-Customer-Pass!1",
    },
    {
      id: "usr_cust_bob",
      email: "bob.customer@synthetic.example",
      displayName: "Bob Chen (Customer)",
      role: "customer",
      password: "Synthetic-Customer-Pass!2",
    },
    {
      id: "usr_emp_dana",
      email: "dana.support@synthetic.example",
      displayName: "Dana Patel (Support Agent)",
      role: "employee",
      password: "Synthetic-Support-Pass!1",
    },
    {
      id: "usr_admin_morgan",
      email: "morgan.admin@synthetic.example",
      displayName: "Morgan Lee (Portal Admin)",
      role: "admin",
      password: "Synthetic-Admin-Pass!1",
    },
  ];

  for (const u of demoUsers) {
    const hash = hashPortalPassword(u.password);
    await pool.query(
      \`INSERT INTO portal_users (id, email, display_name, role, password_hash)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO NOTHING\`,
      [u.id, u.email, u.displayName, u.role, hash]
    );
  }

  await pool.query(
    \`INSERT INTO support_tickets (id, owner_user_id, title, description, priority, status, internal_notes)
     VALUES
       ('tkt_demo_alice_1', 'usr_cust_alice', 'SSO SAML metadata refresh request', 'Need updated IdP certificate before cutover.', 'high', 'open', 'Internal triage: schedule rotation window.'),
       ('tkt_demo_bob_1', 'usr_cust_bob', 'Export billing CSV timeout', 'Large CSV export timed out after 30s.', 'medium', 'in_progress', 'Internal triage: verify batch cursor limit.')
     ON CONFLICT (id) DO NOTHING\`
  );

  return { usersSeeded: demoUsers.length, ticketsSeeded: 2 };
}
`,
    },
    {
      path: "src/lib/db.ts",
      content: `import { Pool } from "pg";

let pool: Pool | null = null;

export function getPortalDbPool(): Pool {
  if (pool) return pool;
  const connUrl = process.env.DATABASE_URL?.trim();
  if (!connUrl) {
    throw new Error("DATABASE_URL is missing. Must point to isolated project dev DB.");
  }
  const parsed = new URL(connUrl);
  const dbName = parsed.pathname.replace(/^\\/+/, "");
  if (dbName === "sanctiva" || !dbName.startsWith("sanctiva_dev_")) {
    throw new Error("Security guard: refusing non-isolated database target.");
  }
  pool = new Pool({ connectionString: connUrl, max: 10 });
  return pool;
}
`,
    },
    {
      path: "src/lib/auth.ts",
      content: `import crypto from "crypto";
import { SignJWT, jwtVerify } from "jose";

export type PortalRole = "customer" | "employee" | "admin";

export interface PortalSessionClaims {
  userId: string;
  email: string;
  displayName: string;
  role: PortalRole;
}

export const PORTAL_SESSION_COOKIE = "support_portal_session";
const PORTAL_JWT_ISSUER = "urn:client-support-portal";

function getSigningKey(): Uint8Array {
  const secret = process.env.APP_SESSION_SECRET?.trim();
  if (!secret || secret.length < 16) {
    throw new Error("APP_SESSION_SECRET must be injected at runtime (>= 16 chars).");
  }
  return new TextEncoder().encode(secret);
}

export function hashPortalPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return \`scrypt$\${salt}$\${derived}\`;
}

export function verifyPortalPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export async function signPortalSessionJwt(claims: PortalSessionClaims): Promise<string> {
  return new SignJWT({
    email: claims.email,
    displayName: claims.displayName,
    role: claims.role,
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.userId)
    .setIssuer(PORTAL_JWT_ISSUER)
    .setIssuedAt()
    .setExpirationTime("8h")
    .sign(getSigningKey());
}

export async function verifyPortalSessionJwt(token: string): Promise<PortalSessionClaims | null> {
  try {
    const { payload } = await jwtVerify(token, getSigningKey(), {
      issuer: PORTAL_JWT_ISSUER,
    });
    const userId = payload.sub;
    const role = payload.role;
    const email = payload.email;
    const displayName = payload.displayName;
    if (
      typeof userId !== "string" ||
      typeof email !== "string" ||
      typeof displayName !== "string" ||
      (role !== "customer" && role !== "employee" && role !== "admin")
    ) {
      return null;
    }
    return { userId, email, displayName, role };
  } catch {
    return null;
  }
}

export function canAccessTicket(
  actor: PortalSessionClaims,
  ticketOwnerId: string
): boolean {
  if (actor.role === "admin" || actor.role === "employee") return true;
  return actor.userId === ticketOwnerId;
}

export function canAccessAdminEndpoint(actor: PortalSessionClaims): boolean {
  return actor.role === "admin";
}
`,
    },
    {
      path: "src/lib/validation.ts",
      content: `import { z } from "zod";

export const LoginSchema = z.object({
  email: z.string().email().max(160),
  password: z.string().min(8).max(160),
});

export const CreateTicketSchema = z.object({
  title: z.string().trim().min(3).max(140),
  description: z.string().trim().min(5).max(4000),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
});

export const UpdateTicketSchema = z.object({
  title: z.string().trim().min(3).max(140).optional(),
  description: z.string().trim().min(5).max(4000).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  status: z.enum(["open", "in_progress", "resolved", "closed"]).optional(),
  internalNotes: z.string().max(4000).nullable().optional(),
});
`,
    },
    {
      path: "src/app/api/health/route.ts",
      content: `import { NextResponse } from "next/server";
import { getPortalDbPool } from "@/lib/db";

export async function GET() {
  try {
    const pool = getPortalDbPool();
    await pool.query("SELECT 1");
    return NextResponse.json({
      ok: true,
      service: "client-support-portal",
      clientOrg: ${JSON.stringify(input.clientOrg)},
      dbConnected: true,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "DB check failed" },
      { status: 500 }
    );
  }
}
`,
    },
    {
      path: "src/app/api/auth/login/route.ts",
      content: `import { NextRequest, NextResponse } from "next/server";
import { PORTAL_SESSION_COOKIE, signPortalSessionJwt, verifyPortalPassword } from "@/lib/auth";
import { getPortalDbPool } from "@/lib/db";
import { LoginSchema } from "@/lib/validation";

export async function POST(req: NextRequest) {
  const parsed = LoginSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid credentials payload.", issues: parsed.error.issues }, { status: 400 });
  }
  const pool = getPortalDbPool();
  const res = await pool.query<{
    id: string;
    email: string;
    display_name: string;
    role: "customer" | "employee" | "admin";
    password_hash: string;
  }>(
    "SELECT id, email, display_name, role, password_hash FROM portal_users WHERE LOWER(email) = LOWER($1)",
    [parsed.data.email]
  );
  const user = res.rows[0];
  if (!user || !verifyPortalPassword(parsed.data.password, user.password_hash)) {
    return NextResponse.json({ error: "Invalid email or password." }, { status: 401 });
  }
  const token = await signPortalSessionJwt({
    userId: user.id,
    email: user.email,
    displayName: user.display_name,
    role: user.role,
  });
  const resp = NextResponse.json({
    user: { id: user.id, email: user.email, displayName: user.display_name, role: user.role },
  });
  resp.cookies.set(PORTAL_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 8 * 3600,
  });
  return resp;
}
`,
    },
    {
      path: "src/app/api/tickets/route.ts",
      content: `import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { canAccessTicket, PORTAL_SESSION_COOKIE, verifyPortalSessionJwt } from "@/lib/auth";
import { getPortalDbPool } from "@/lib/db";
import { CreateTicketSchema } from "@/lib/validation";

async function authenticate(req: NextRequest) {
  const token = req.cookies.get(PORTAL_SESSION_COOKIE)?.value;
  if (!token) return null;
  return verifyPortalSessionJwt(token);
}

export async function GET(req: NextRequest) {
  const session = await authenticate(req);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const pool = getPortalDbPool();
  const rows =
    session.role === "customer"
      ? await pool.query(
          "SELECT id, owner_user_id, title, description, priority, status, created_at, updated_at FROM support_tickets WHERE owner_user_id = $1 ORDER BY created_at DESC",
          [session.userId]
        )
      : await pool.query(
          "SELECT id, owner_user_id, title, description, priority, status, internal_notes, created_at, updated_at FROM support_tickets ORDER BY created_at DESC"
        );
  const visible = rows.rows.filter((t: { owner_user_id: string }) =>
    canAccessTicket(session, t.owner_user_id)
  );
  return NextResponse.json({ tickets: visible });
}

export async function POST(req: NextRequest) {
  const session = await authenticate(req);
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = CreateTicketSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation error", issues: parsed.error.issues }, { status: 400 });
  }
  const pool = getPortalDbPool();
  const ticketId = \`tkt_\${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}\`;
  const created = await pool.query(
    \`INSERT INTO support_tickets (id, owner_user_id, title, description, priority, status)
     VALUES ($1, $2, $3, $4, $5, 'open')
     RETURNING id, owner_user_id, title, description, priority, status, created_at, updated_at\`,
    [ticketId, session.userId, parsed.data.title, parsed.data.description, parsed.data.priority]
  );
  return NextResponse.json({ ticket: created.rows[0] }, { status: 201 });
}
`,
    },
    {
      path: "src/app/api/tickets/[id]/route.ts",
      content: `import { NextRequest, NextResponse } from "next/server";
import { canAccessTicket, PORTAL_SESSION_COOKIE, verifyPortalSessionJwt } from "@/lib/auth";
import { getPortalDbPool } from "@/lib/db";
import { UpdateTicketSchema } from "@/lib/validation";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const token = req.cookies.get(PORTAL_SESSION_COOKIE)?.value;
  const session = token ? await verifyPortalSessionJwt(token) : null;
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const pool = getPortalDbPool();
  const res = await pool.query("SELECT * FROM support_tickets WHERE id = $1", [id]);
  const ticket = res.rows[0];
  if (!ticket) return NextResponse.json({ error: "Ticket not found" }, { status: 404 });
  if (!canAccessTicket(session, ticket.owner_user_id)) {
    return NextResponse.json({ error: "Forbidden: cross-user ticket access denied." }, { status: 403 });
  }
  if (session.role === "customer") {
    const { internal_notes: _hidden, ...publicTicket } = ticket;
    return NextResponse.json({ ticket: publicTicket });
  }
  return NextResponse.json({ ticket });
}

export async function PATCH(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const token = req.cookies.get(PORTAL_SESSION_COOKIE)?.value;
  const session = token ? await verifyPortalSessionJwt(token) : null;
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await context.params;
  const parsed = UpdateTicketSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Validation error", issues: parsed.error.issues }, { status: 400 });
  }

  const pool = getPortalDbPool();
  const existingRes = await pool.query("SELECT * FROM support_tickets WHERE id = $1", [id]);
  const existing = existingRes.rows[0];
  if (!existing) return NextResponse.json({ error: "Ticket not found" }, { status: 404 });
  if (!canAccessTicket(session, existing.owner_user_id)) {
    return NextResponse.json({ error: "Forbidden: cannot modify another user's ticket." }, { status: 403 });
  }
  if (session.role === "customer" && parsed.data.internalNotes !== undefined) {
    return NextResponse.json({ error: "Forbidden: customers cannot edit internal notes." }, { status: 403 });
  }

  const updated = await pool.query(
    \`UPDATE support_tickets
     SET title = COALESCE($2, title),
         description = COALESCE($3, description),
         priority = COALESCE($4, priority),
         status = COALESCE($5, status),
         internal_notes = CASE WHEN $6::boolean THEN $7 ELSE internal_notes END,
         updated_at = NOW()
     WHERE id = $1
     RETURNING *\`,
    [
      id,
      parsed.data.title ?? null,
      parsed.data.description ?? null,
      parsed.data.priority ?? null,
      parsed.data.status ?? null,
      session.role !== "customer" && parsed.data.internalNotes !== undefined,
      parsed.data.internalNotes ?? null,
    ]
  );
  return NextResponse.json({ ticket: updated.rows[0] });
}
`,
    },
    {
      path: "src/app/api/admin/overview/route.ts",
      content: `import { NextRequest, NextResponse } from "next/server";
import { canAccessAdminEndpoint, PORTAL_SESSION_COOKIE, verifyPortalSessionJwt } from "@/lib/auth";
import { getPortalDbPool } from "@/lib/db";

export async function GET(req: NextRequest) {
  const token = req.cookies.get(PORTAL_SESSION_COOKIE)?.value;
  const session = token ? await verifyPortalSessionJwt(token) : null;
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!canAccessAdminEndpoint(session)) {
    return NextResponse.json({ error: "Forbidden: admin role required." }, { status: 403 });
  }
  const pool = getPortalDbPool();
  const stats = await pool.query(\`
    SELECT COUNT(*)::int AS total_tickets,
           COUNT(*) FILTER (WHERE status = 'open')::int AS open_tickets,
           COUNT(*) FILTER (WHERE status = 'resolved')::int AS resolved_tickets
    FROM support_tickets
  \`);
  const users = await pool.query(
    "SELECT id, email, display_name, role, created_at FROM portal_users ORDER BY created_at ASC"
  );
  return NextResponse.json({ summary: stats.rows[0], users: users.rows });
}
`,
    },
    {
      path: "src/app/page.tsx",
      content: `"use client";
import React, { useState } from "react";

export default function SupportPortalHome() {
  const [email, setEmail] = useState("alice.customer@synthetic.example");
  const [status, setStatus] = useState("Sign in via /api/auth/login to inspect tickets.");
  return (
    <main style={{ maxWidth: 880, margin: "2rem auto", fontFamily: "system-ui, sans-serif" }}>
      <h1>${input.projectName} — Client Support Portal</h1>
      <p>Client Scope: ${input.clientOrg}</p>
      <p>${input.description || "Role-scoped ticketing and support workspace."}</p>
      <label>
        Demo Account Email:{" "}
        <input value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <button onClick={() => setStatus(\`Ready for server-side login as \${email}\`)}>
        Prepare Sign-In
      </button>
      <p>{status}</p>
    </main>
  );
}
`,
    },
    {
      path: "tests/support-portal.test.ts",
      content: `import { describe, expect, it } from "vitest";
import {
  canAccessAdminEndpoint,
  canAccessTicket,
  hashPortalPassword,
  verifyPortalPassword,
} from "../src/lib/auth";
import { CreateTicketSchema } from "../src/lib/validation";

describe("Client Support Portal authorization and validation", () => {
  it("hashes and verifies passwords with scrypt", () => {
    const hash = hashPortalPassword("Synthetic-Pass!99");
    expect(verifyPortalPassword("Synthetic-Pass!99", hash)).toBe(true);
    expect(verifyPortalPassword("Wrong-Pass", hash)).toBe(false);
  });

  it("enforces cross-user ticket and admin boundaries", () => {
    const alice = { userId: "u1", email: "a@example.com", displayName: "Alice", role: "customer" as const };
    const emp = { userId: "u2", email: "e@example.com", displayName: "Dana", role: "employee" as const };
    const admin = { userId: "u3", email: "adm@example.com", displayName: "Morgan", role: "admin" as const };

    expect(canAccessTicket(alice, "u1")).toBe(true);
    expect(canAccessTicket(alice, "u999")).toBe(false);
    expect(canAccessTicket(emp, "u1")).toBe(true);
    expect(canAccessAdminEndpoint(alice)).toBe(false);
    expect(canAccessAdminEndpoint(emp)).toBe(false);
    expect(canAccessAdminEndpoint(admin)).toBe(true);
  });

  it("validates ticket payloads with Zod", () => {
    expect(CreateTicketSchema.safeParse({ title: "OK title", description: "Detailed issue report" }).success).toBe(true);
    expect(CreateTicketSchema.safeParse({ title: "x", description: "no" }).success).toBe(false);
  });
});
`,
    },
    {
      path: "README.md",
      content: `# ${input.projectName} — Client Support Portal

**Client Organization Scope:** \`${input.clientOrg}\`

## Architecture & Security Boundaries
- **Isolated PostgreSQL Dev DB:** Uses a project-dedicated \`sanctiva_dev_*\` database and restricted \`NOSUPERUSER NOCREATEDB NOCREATEROLE\` PostgreSQL role injected at runtime as \`DATABASE_URL\`. Never connects to Sanctiva's control-plane database.
- **Maintained Authentication & Independent Identity:** Uses \`jose\` (HS256 signed JWT in \`support_portal_session\` HTTP-only cookie) and \`crypto.scryptSync\` salted password hashing signed with runtime-injected \`APP_SESSION_SECRET\` — completely separate from Sanctiva's employee identity and \`SESSION_SECRET\`.
- **Server-Side RBAC:**
  - \`customer\`: may create tickets and read/update only their own tickets (\`403 Forbidden\` on cross-user access and \`internal_notes\`).
  - \`employee\`: may view and triage support tickets across the portal, but denied \`403 Forbidden\` on \`/api/admin/*\`.
  - \`admin\`: full support ticket administration plus \`/api/admin/overview\`.

## Local Setup & Operating Instructions
1. Provision the isolated project dev database via Sanctiva **Project Coding Studio -> Development Database & Migrations**.
2. Dry-run and apply \`db/migrations/001_support_portal.sql\` through the migration review panel (confirming \`safely_reversible\` / \`destructiveOps\` status before applying).
3. Run synthetic seed data (\`db/seed.ts\`) — contains only \`.synthetic.example\` users and demo tickets.
4. Start preview inside an isolated sandbox with runtime-injected secrets (\`DATABASE_URL\`, \`APP_SESSION_SECRET\`).
`,
    },
    {
      path: "docs/OPERATING_RUNBOOK.md",
      content: `# Operating Runbook — ${input.projectName} (${input.clientOrg})

## 1. Secret Management
- Store third-party or runtime credentials ONLY in Sanctiva **Scoped Project Secrets** (\`dev_runtime\` / \`dev_db\`).
- Never store \`NEXT_PUBLIC_*\` secrets or commit \`.env\` files to Git.

## 2. Database Migrations & Rollback
- All schema changes live in \`db/migrations/*.sql\` with corresponding \`.down.sql\` scripts.
- Run \`dryRunProjectMigration\` on an isolated disposable PostgreSQL scratch database before applying.
- Capture a dev database snapshot before applying any migration flagged \`reversible_with_data_loss_risk\` or \`irreversible\`.

## 3. Recovery
- Restore a prior dev database snapshot from Sanctiva **Dev DB Snapshot & Recovery** using the restricted project DB role.
`,
    },
  ];
}
