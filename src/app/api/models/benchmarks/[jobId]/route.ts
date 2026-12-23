import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  getBenchmarkJobById,
  getCapabilityProfileWithResults,
} from "@/lib/benchmarks/benchmarksRepo";

export async function GET(
  req: NextRequest,
  context: { params: { jobId: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const jobId = Number(context.params.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return NextResponse.json({ error: "Invalid benchmark job ID." }, { status: 400 });
  }

  const job = await getBenchmarkJobById(jobId);
  if (!job) {
    return NextResponse.json({ error: `Benchmark job #${jobId} not found.` }, { status: 404 });
  }

  const profileDetail = await getCapabilityProfileWithResults(job.profileId);
  return NextResponse.json(
    {
      job,
      profile: profileDetail?.profile ?? null,
      results: profileDetail?.results ?? [],
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
