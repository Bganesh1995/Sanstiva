import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { listAgentDefinitions } from "@/lib/agents/registry";
import { getAgentWorkerHeartbeatStatus } from "@/lib/agents/tasksQueueRepo";
import { listPrivateReportDraftsForEmployee } from "@/lib/agents/tools";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const [agents, worker, drafts] = await Promise.all([
      listAgentDefinitions(),
      getAgentWorkerHeartbeatStatus(),
      listPrivateReportDraftsForEmployee(auth.session.employee),
    ]);

    return NextResponse.json(
      { agents, worker, drafts },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const detail =
      err instanceof Error ? err.message : "Failed to load agent registry.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}
