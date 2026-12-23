import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  listScopedRepoCredentials,
  storeScopedRepoCredential,
} from "@/lib/coding/repoImport";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const projectId = req.nextUrl.searchParams.get("projectId")?.trim();
  if (!projectId) {
    return NextResponse.json({ error: "projectId query param is required." }, { status: 400 });
  }
  const credentials = await listScopedRepoCredentials(auth.session.employee, projectId);
  return NextResponse.json(
    { credentials },
    { status: 200, headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    projectId?: unknown;
    repoUrl?: unknown;
    authKind?: unknown;
    secretValue?: unknown;
    scopes?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const res = await storeScopedRepoCredential({
    actor: auth.session.employee,
    projectId: typeof body.projectId === "string" ? body.projectId : "",
    repoUrl: typeof body.repoUrl === "string" ? body.repoUrl : "",
    authKind: body.authKind === "ssh_key" ? "ssh_key" : "token",
    secretValue: typeof body.secretValue === "string" ? body.secretValue : "",
    scopes: Array.isArray(body.scopes) ? body.scopes.map(String) : undefined,
  });

  if (!res.ok) {
    return NextResponse.json({ error: res.error }, { status: res.status });
  }
  return NextResponse.json({ ok: true, credential: res.credential }, { status: 201 });
}
