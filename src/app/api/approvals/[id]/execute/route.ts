import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { executeControlledAction } from "@/lib/approvals/approvalsService";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let verification:
    | {
        actionType?: string;
        resourceId?: string;
        payload?: Record<string, unknown>;
      }
    | undefined;
  try {
    const raw = (await req.json()) as {
      actionType?: unknown;
      resourceId?: unknown;
      payload?: unknown;
    };
    if (raw && typeof raw === "object") {
      verification = {
        actionType:
          typeof raw.actionType === "string" ? raw.actionType : undefined,
        resourceId:
          typeof raw.resourceId === "string" ? raw.resourceId : undefined,
        payload:
          typeof raw.payload === "object" &&
          raw.payload !== null &&
          !Array.isArray(raw.payload)
            ? (raw.payload as Record<string, unknown>)
            : undefined,
      };
    }
  } catch {
    // Empty body allowed when verifying against stored bound approval row
  }

  const res = await executeControlledAction(
    auth.session.employee,
    context.params.id,
    verification
  );

  if (!res.ok) {
    return NextResponse.json(
      { error: res.error, code: res.code },
      { status: res.status }
    );
  }

  return NextResponse.json({ approval: res.approval });
}
