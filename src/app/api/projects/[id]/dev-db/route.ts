import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  applyProjectMigration,
  createDevDbSnapshot,
  createOrUpdateProjectMigrationDraft,
  DevDatabaseError,
  dryRunProjectMigration,
  getProjectDevDatabaseState,
  provisionProjectDevDatabase,
  restoreDevDbSnapshot,
  rollbackProjectMigration,
} from "@/lib/coding/devDatabase";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const state = await getProjectDevDatabaseState({
      actor: auth.session.employee,
      projectId: context.params.id,
    });
    return NextResponse.json(state, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof DevDatabaseError) {
      return NextResponse.json(
        { error: err.message, ...(err.details ?? {}) },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to load dev DB state." },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400 });
  }

  const action = typeof body.action === "string" ? body.action.trim() : "";
  const projectId = context.params.id;
  const actor = auth.session.employee;

  try {
    if (action === "provision") {
      const devDb = await provisionProjectDevDatabase({ actor, projectId });
      return NextResponse.json({ devDb }, { status: 200 });
    }
    if (action === "draft_migration") {
      const migration = await createOrUpdateProjectMigrationDraft({
        actor,
        projectId,
        version: typeof body.version === "number" ? body.version : undefined,
        title: typeof body.title === "string" ? body.title : "Migration",
        sqlUp: typeof body.sqlUp === "string" ? body.sqlUp : "",
        sqlDown: typeof body.sqlDown === "string" ? body.sqlDown : null,
      });
      return NextResponse.json({ migration }, { status: 201 });
    }
    if (action === "dry_run_migration") {
      const migration = await dryRunProjectMigration({
        actor,
        projectId,
        migrationId: typeof body.migrationId === "string" ? body.migrationId : "",
      });
      return NextResponse.json({ migration }, { status: 200 });
    }
    if (action === "apply_migration") {
      const migration = await applyProjectMigration({
        actor,
        projectId,
        migrationId: typeof body.migrationId === "string" ? body.migrationId : "",
        allowDestructiveOverride: body.allowDestructiveOverride === true,
      });
      return NextResponse.json({ migration }, { status: 200 });
    }
    if (action === "rollback_migration") {
      const migration = await rollbackProjectMigration({
        actor,
        projectId,
        migrationId: typeof body.migrationId === "string" ? body.migrationId : "",
      });
      return NextResponse.json({ migration }, { status: 200 });
    }
    if (action === "snapshot_create") {
      const snapshot = await createDevDbSnapshot({ actor, projectId });
      return NextResponse.json({ snapshot }, { status: 201 });
    }
    if (action === "snapshot_restore") {
      const restored = await restoreDevDbSnapshot({
        actor,
        projectId,
        snapshotRelPath:
          typeof body.snapshotRelPath === "string"
            ? body.snapshotRelPath
            : undefined,
      });
      return NextResponse.json({ restored }, { status: 200 });
    }

    return NextResponse.json(
      { error: `Unsupported dev-db action "${action}".` },
      { status: 400 }
    );
  } catch (err) {
    if (err instanceof DevDatabaseError) {
      return NextResponse.json(
        { error: err.message, ...(err.details ?? {}) },
        { status: err.statusCode }
      );
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Dev DB action failed." },
      { status: 500 }
    );
  }
}
