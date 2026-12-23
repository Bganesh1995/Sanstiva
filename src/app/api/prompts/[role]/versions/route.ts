import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  listPromptVersions,
  parsePromptRoleKey,
} from "@/lib/prompts/promptsRepo";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: { role: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const roleKey = parsePromptRoleKey(context.params.role);
  if (!roleKey) {
    return NextResponse.json(
      { error: "Unknown prompt role. Expected coordinator, knowledge, project, or reporting." },
      { status: 400 }
    );
  }

  try {
    const versions = await listPromptVersions(roleKey);
    return NextResponse.json(
      { roleKey, versions },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Failed to load prompt versions.";
    return NextResponse.json({ error: detail }, { status: 500 });
  }
}
