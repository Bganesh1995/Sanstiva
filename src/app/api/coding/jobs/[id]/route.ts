import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { listBrowserVerificationsForJob } from "@/lib/coding/browserVerifier";
import {
  getAuthorizedCodingJob,
  listWorkspaceRevisions,
} from "@/lib/coding/codingRepo";
import { listScopedGitActions } from "@/lib/coding/gitDelivery";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const res = await getAuthorizedCodingJob(auth.session.employee, context.params.id, "read");
  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }

  const [revisions, browserVerifications, gitActions] = await Promise.all([
    listWorkspaceRevisions(context.params.id),
    listBrowserVerificationsForJob(context.params.id),
    listScopedGitActions(context.params.id),
  ]);

  return NextResponse.json(
    {
      ...res,
      revisions,
      browserVerifications,
      gitActions,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
