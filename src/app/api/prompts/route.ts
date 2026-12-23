import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { SANCTIVA_AUTHORIZATION_POLICY } from "@/lib/auth/policy";
import {
  createPromptVersion,
  listPromptTemplates,
  parsePromptRoleKey,
} from "@/lib/prompts/promptsRepo";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const templates = await listPromptTemplates();
    return NextResponse.json(
      {
        templates,
        canPublish: auth.session.employee.role === "admin",
        policy: SANCTIVA_AUTHORIZATION_POLICY,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Failed to list prompt templates.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:prompts:manage",
  });
  if (!auth.ok) return auth.response;

  let body: {
    roleKey?: unknown;
    systemInstructions?: unknown;
    changeNotes?: unknown;
    publishImmediately?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const roleKey = parsePromptRoleKey(body.roleKey);
  if (!roleKey) {
    return NextResponse.json(
      {
        error:
          "roleKey must be one of coordinator, knowledge, project, reporting, or developer.",
      },
      { status: 400 }
    );
  }

  const systemInstructions =
    typeof body.systemInstructions === "string"
      ? body.systemInstructions.trim()
      : "";
  if (systemInstructions.length < 10) {
    return NextResponse.json(
      { error: "systemInstructions must be at least 10 characters." },
      { status: 400 }
    );
  }

  try {
    const created = await createPromptVersion({
      actor: auth.session.employee,
      roleKey,
      systemInstructions,
      changeNotes:
        typeof body.changeNotes === "string" ? body.changeNotes : undefined,
      publishImmediately: Boolean(body.publishImmediately),
    });
    const templates = await listPromptTemplates();
    return NextResponse.json(
      { version: created, templates },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Failed to save prompt version.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}
