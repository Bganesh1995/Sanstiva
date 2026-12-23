import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { listBenchmarkJobs } from "@/lib/benchmarks/benchmarksRepo";
import { ConfigValidationError } from "@/lib/config";
import { DatabaseError } from "@/lib/db/pool";
import { getSchedulerRuntimeStatus } from "@/lib/inference";
import {
  listModelRegistryWithRuntimeState,
  listRecentInferenceRuns,
} from "@/lib/models/registryService";
import { getRoutingPolicyByVersion } from "@/lib/routing/policyRepo";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const [{ models, readiness }, recentRuns, routingPolicy, benchmarkJobs] =
      await Promise.all([
        listModelRegistryWithRuntimeState(req.signal),
        listRecentInferenceRuns(20),
        getRoutingPolicyByVersion(),
        listBenchmarkJobs(15),
      ]);

    return NextResponse.json(
      {
        databaseReady: true,
        models,
        readiness,
        scheduler: getSchedulerRuntimeStatus(),
        recentRuns,
        routingPolicy,
        benchmarkJobs,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      return NextResponse.json(
        { error: err.message, code: "CONFIG_ERROR", databaseReady: false },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (err instanceof DatabaseError) {
      return NextResponse.json(
        { error: err.message, code: "DATABASE_UNAVAILABLE", databaseReady: false },
        { status: err.statusCode, headers: { "Cache-Control": "no-store" } }
      );
    }
    const message =
      err instanceof Error ? err.message : "Failed to load persistent model registry.";
    return NextResponse.json(
      { error: message, code: "INTERNAL_ERROR", databaseReady: false },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
