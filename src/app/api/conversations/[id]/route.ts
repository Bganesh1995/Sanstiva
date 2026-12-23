import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  deleteConversation,
  getAuthorizedConversation,
  updateConversation,
} from "@/lib/persistence/conversationsRepo";
import { parseVisibility } from "@/lib/persistence/validation";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const result = await getAuthorizedConversation(
    auth.session.employee,
    context.params.id,
    "read"
  );

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      conversation: result.data.conversation,
      messages: result.data.messages,
      grants: result.grants,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function PATCH(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { title?: unknown; visibility?: unknown; department?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const visibility =
    body.visibility === undefined ? undefined : parseVisibility(body.visibility);
  if (body.visibility !== undefined && !visibility) {
    return NextResponse.json(
      { error: "visibility must be private, department, or shared." },
      { status: 400 }
    );
  }

  const result = await updateConversation(auth.session.employee, context.params.id, {
    title: typeof body.title === "string" ? body.title : undefined,
    visibility: visibility ?? undefined,
    department: typeof body.department === "string" ? body.department : undefined,
  });

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({ conversation: result.data, grants: result.grants });
}

export async function DELETE(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const result = await deleteConversation(auth.session.employee, context.params.id);
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({ deleted: true });
}
