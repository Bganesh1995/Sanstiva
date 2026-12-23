import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  listBenchmarkCases,
  listBenchmarkDatasets,
  listBenchmarkJobs,
  listCapabilityProfiles,
  listModelApprovalHistory,
} from "@/lib/benchmarks/benchmarksRepo";
import { ACTIVE_EVAL_DATASET_VERSION } from "@/lib/benchmarks/datasetDefinition";
import { enqueueModelBenchmarkJob } from "@/lib/benchmarks/runner";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const modelId = req.nextUrl.searchParams.get("modelId")?.trim() || undefined;
  const includeCases = req.nextUrl.searchParams.get("includeCases") === "true";

  const [datasets, jobs, profiles, history, cases] = await Promise.all([
    listBenchmarkDatasets(),
    listBenchmarkJobs(25, modelId),
    listCapabilityProfiles(modelId, 25),
    listModelApprovalHistory(modelId, 30),
    includeCases
      ? listBenchmarkCases(ACTIVE_EVAL_DATASET_VERSION, "all")
      : Promise.resolve([]),
  ]);

  return NextResponse.json(
    { datasets, jobs, profiles, history, cases },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:models:benchmark",
  });
  if (!auth.ok) return auth.response;

  let body: {
    modelId?: unknown;
    splitMode?: unknown;
    datasetVersion?: unknown;
    maxDurationMs?: unknown;
    maxTotalTokens?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const modelId = typeof body.modelId === "string" ? body.modelId.trim() : "";
  if (!modelId) {
    return NextResponse.json(
      { error: "modelId is required to queue an evaluation benchmark." },
      { status: 400 }
    );
  }

  const res = await enqueueModelBenchmarkJob({
    actor: auth.session.employee,
    modelId,
    splitMode: body.splitMode === "all" ? "all" : "held_out",
    datasetVersion:
      typeof body.datasetVersion === "string" ? body.datasetVersion : undefined,
    maxDurationMs:
      typeof body.maxDurationMs === "number" ? body.maxDurationMs : undefined,
    maxTotalTokens:
      typeof body.maxTotalTokens === "number" ? body.maxTotalTokens : undefined,
    signal: req.signal,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  return NextResponse.json(
    { job: res.job, profileId: res.profileId },
    { status: 202, headers: { "Cache-Control": "no-store" } }
  );
}
