import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { requestCancelCodingJob } from "@/lib/coding/codingRepo";
import { getSandboxProvider } from "@/lib/coding/sandbox/dockerVmSandbox";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const res = await requestCancelCodingJob({
    actor: auth.session.employee,
    jobId: context.params.id,
  });
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  await getSandboxProvider()
    .cancelJobContainers(context.params.id)
    .catch(() => undefined);
  return NextResponse.json(res, { status: 200 });
}
