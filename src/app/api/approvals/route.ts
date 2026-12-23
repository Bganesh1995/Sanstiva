import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  createControlledActionRequest,
  listControlledActionsForEmployee,
} from "@/lib/approvals/approvalsService";
import type { ControlledActionType } from "@/lib/approvals/types";

const VALID_ACTIONS = new Set<ControlledActionType>([
  "delete_project",
  "delete_document",
  "dispatch_internal_webhook",
  "archive_completed_tasks",
]);

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const approvals = await listControlledActionsForEmployee(auth.session.employee);
  return NextResponse.json(
    { approvals },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    actionType?: unknown;
    resourceId?: unknown;
    reason?: unknown;
    webhookUrl?: unknown;
    deliveryNote?: unknown;
    ttlSeconds?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (
    typeof body.actionType !== "string" ||
    !VALID_ACTIONS.has(body.actionType as ControlledActionType)
  ) {
    return NextResponse.json(
      {
        error:
          "actionType must be delete_project, delete_document, dispatch_internal_webhook, or archive_completed_tasks.",
      },
      { status: 400 }
    );
  }

  const resourceId = typeof body.resourceId === "string" ? body.resourceId.trim() : "";
  if (!resourceId) {
    return NextResponse.json({ error: "resourceId is required." }, { status: 400 });
  }

  const result = await createControlledActionRequest(auth.session.employee, {
    actionType: body.actionType as ControlledActionType,
    resourceId,
    reason: typeof body.reason === "string" ? body.reason : undefined,
    webhookUrl: typeof body.webhookUrl === "string" ? body.webhookUrl : undefined,
    deliveryNote:
      typeof body.deliveryNote === "string" ? body.deliveryNote : undefined,
    ttlSeconds: typeof body.ttlSeconds === "number" ? body.ttlSeconds : undefined,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json({ approval: result.approval }, { status: 201 });
}
