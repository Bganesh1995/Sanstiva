import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { cancelBenchmarkJob } from "@/lib/benchmarks/runner";

export async function POST(
  req: NextRequest,
  context: { params: { jobId: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:models:benchmark",
  });
  if (!auth.ok) return auth.response;

  const jobId = Number(context.params.jobId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return NextResponse.json({ error: "Invalid benchmark job ID." }, { status: 400 });
  }

  const res = await cancelBenchmarkJob({
    actor: auth.session.employee,
    jobId,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  return NextResponse.json(
    { status: res.status },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
