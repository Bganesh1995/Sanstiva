import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { ConfigValidationError, getServerConfig } from "@/lib/config";
import { checkDatabaseHealth } from "@/lib/db/pool";
import { getInferenceReadiness, getSchedulerRuntimeStatus } from "@/lib/inference";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const config = getServerConfig();
    const [readiness, database] = await Promise.all([
      getInferenceReadiness(req.signal),
      checkDatabaseHealth(),
    ]);

    return NextResponse.json(
      {
        status: readiness.status,
        ready: readiness.ready,
        provider: readiness.provider,
        latencyMs: readiness.latencyMs,
        endpoint: readiness.endpoint,
        loadedModels: readiness.loadedModels,
        activeModel: readiness.activeModel,
        message: readiness.message,
        database,
        scheduler: getSchedulerRuntimeStatus(),
        modelsVaultPath: config.modelsVaultPath,
        error: readiness.ready ? undefined : readiness.message,
        checkedAt: readiness.checkedAt,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      return NextResponse.json(
        {
          status: "error",
          ready: false,
          provider: "llama.cpp",
          latencyMs: 0,
          loadedModels: [],
          activeModel: null,
          database: { ready: false, latencyMs: 0, message: err.message },
          message: err.message,
          error: err.message,
          checkedAt: new Date().toISOString(),
        },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    const message =
      err instanceof Error ? err.message : "Failed to probe inference readiness.";
    return NextResponse.json(
      {
        status: "offline",
        ready: false,
        provider: "llama.cpp",
        latencyMs: 0,
        loadedModels: [],
        activeModel: null,
        database: { ready: false, latencyMs: 0, message: "Database check skipped" },
        message,
        error: message,
        checkedAt: new Date().toISOString(),
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  }
}
