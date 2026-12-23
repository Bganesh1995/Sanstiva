import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  listPromptVersions,
  parsePromptRoleKey,
  publishPromptVersion,
} from "@/lib/prompts/promptsRepo";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: { role: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, {
    requireCsrf: true,
    adminOperation: "admin:prompts:manage",
  });
  if (!auth.ok) return auth.response;

  const roleKey = parsePromptRoleKey(context.params.role);
  if (!roleKey) {
    return NextResponse.json(
      { error: "Unknown prompt role." },
      { status: 400 }
    );
  }

  let body: { version?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const version = Number(body.version);
  if (!Number.isInteger(version) || version <= 0) {
    return NextResponse.json(
      { error: "version must be a positive integer." },
      { status: 400 }
    );
  }

  const result = await publishPromptVersion({
    actor: auth.session.employee,
    roleKey,
    version,
  });

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status });
  }

  const versions = await listPromptVersions(roleKey);
  return NextResponse.json(
    {
      template: result.template,
      publishedVersion: result.publishedVersion,
      versions,
    },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}
