import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  removeResourceGrant,
  upsertResourceGrant,
} from "@/lib/persistence/grantsRepo";
import { parseGrantPermission } from "@/lib/persistence/validation";

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    granteeType?: unknown;
    granteeId?: unknown;
    permission?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (
    body.granteeType !== "employee" &&
    body.granteeType !== "group" &&
    body.granteeType !== "department"
  ) {
    return NextResponse.json(
      { error: "granteeType must be employee, group, or department." },
      { status: 400 }
    );
  }

  const granteeId =
    typeof body.granteeId === "string" ? body.granteeId.trim() : "";
  const permission = parseGrantPermission(body.permission);
  if (!granteeId || !permission) {
    return NextResponse.json(
      { error: "granteeId and valid permission (read|write|admin) are required." },
      { status: 400 }
    );
  }

  const result = await upsertResourceGrant({
    actor: auth.session.employee,
    resourceType: "conversation",
    resourceId: context.params.id,
    granteeType: body.granteeType,
    granteeId,
    permission,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json({ grant: result.grant }, { status: 201 });
}

export async function DELETE(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const grantIdRaw = req.nextUrl.searchParams.get("grantId");
  const grantId = Number(grantIdRaw);
  if (!Number.isInteger(grantId) || grantId <= 0) {
    return NextResponse.json(
      { error: "Valid grantId query parameter is required." },
      { status: 400 }
    );
  }

  const result = await removeResourceGrant({
    actor: auth.session.employee,
    resourceType: "conversation",
    resourceId: context.params.id,
    grantId,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  return NextResponse.json({ removed: true });
}
