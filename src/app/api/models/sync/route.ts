import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent, requireAuthenticatedSession } from "@/lib/auth";
import { ConfigValidationError } from "@/lib/config";
import {
  listModelRegistryWithRuntimeState,
  syncModelRegistryWithDisk,
} from "@/lib/models/registryService";

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:models:approve",
  });
  if (!auth.ok) return auth.response;

  try {
    const summary = await syncModelRegistryWithDisk({
      pruneMissingConfigEntries: true,
    });
    const { models, readiness } = await listModelRegistryWithRuntimeState(
      req.signal,
      { registryAlreadySynced: summary.prunedConfigIds.length === 0 }
    );

    await recordAuditEvent({
      actorId: auth.session.employee.id,
      actorRole: auth.session.employee.role,
      action: "model.vault_synced",
      resourceType: "model",
      resourceId: "vault",
      decision: "allow",
      reason: `Synced models vault: ${summary.totalDiskFiles} GGUF file(s) on disk, ${summary.addedIds.length} added, ${summary.removedIds.length} removed.`,
      metadata: { ...summary },
    });

    return NextResponse.json(
      { ok: true, summary, models, readiness },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      return NextResponse.json(
        { error: err.message, code: "CONFIG_ERROR" },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to sync models vault.";
    return NextResponse.json(
      { error: message, code: "SYNC_FAILED" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
