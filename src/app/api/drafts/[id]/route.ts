import { NextRequest, NextResponse } from "next/server";
import { recordAuditEvent, requireAuthenticatedSession } from "@/lib/auth";
import { mapReportDraftRow } from "@/lib/agents/tools";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  await ensureDatabaseSchema();
  const res = await dbQuery<{
    id: string;
    owner_id: string;
    task_id: string | null;
    idempotency_key: string;
    title: string;
    content_markdown: string;
    citations: unknown;
    visibility: "private";
    created_at: Date | string;
    updated_at: Date | string;
  }>(`SELECT * FROM report_drafts WHERE id = $1 LIMIT 1`, [context.params.id]);

  const row = res.rows[0];
  if (!row) {
    return NextResponse.json({ error: "Report draft not found." }, { status: 404 });
  }

  if (row.owner_id !== auth.session.employee.id) {
    await recordAuditEvent({
      actorId: auth.session.employee.id,
      actorRole: auth.session.employee.role,
      action: "report_draft.access_denied",
      resourceType: "report_draft",
      resourceId: context.params.id,
      decision: "deny",
      reason: "Private report drafts are restricted strictly to their owner.",
    });
    return NextResponse.json(
      { error: "Access denied: private report draft belongs to another employee." },
      { status: 403 }
    );
  }

  return NextResponse.json(
    { draft: mapReportDraftRow(row) },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
