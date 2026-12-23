import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  createConversation,
  listAccessibleConversations,
} from "@/lib/persistence/conversationsRepo";
import { parseVisibility } from "@/lib/persistence/validation";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const conversations = await listAccessibleConversations(auth.session.employee);
    return NextResponse.json(
      { conversations },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Failed to list conversations.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    title?: unknown;
    visibility?: unknown;
    department?: unknown;
    modelId?: unknown;
    projectId?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const visibility =
    body.visibility === undefined ? "private" : parseVisibility(body.visibility);
  if (!visibility) {
    return NextResponse.json(
      { error: "visibility must be private, department, or shared." },
      { status: 400 }
    );
  }

  try {
    const conversation = await createConversation(auth.session.employee, {
      title: typeof body.title === "string" ? body.title : undefined,
      visibility,
      department: typeof body.department === "string" ? body.department : null,
      modelId: typeof body.modelId === "string" ? body.modelId : null,
      projectId: typeof body.projectId === "string" ? body.projectId : null,
    });

    return NextResponse.json({ conversation }, { status: 201 });
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Failed to create conversation.";
    const status = /permission denied|forbidden/i.test(detail) ? 403 : /not found/i.test(detail) ? 404 : 500;
    return NextResponse.json({ error: detail }, { status });
  }
}
