import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import {
  listProjectSecretReferences,
  ProjectSecretError,
  type ProjectSecretScope,
  revokeProjectSecretReference,
  storeProjectSecretReference,
} from "@/lib/coding/secretsAndDeps";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const secrets = await listProjectSecretReferences({
      actor: auth.session.employee,
      projectId: context.params.id,
    });
    return NextResponse.json(
      { secrets },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof ProjectSecretError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to list project secrets." },
      { status: 500 }
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: { envKey?: unknown; secretValue?: unknown; scope?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const scopeRaw = typeof body.scope === "string" ? body.scope : "dev_runtime";
  const scope: ProjectSecretScope =
    scopeRaw === "dev_db" || scopeRaw === "integration_tool"
      ? scopeRaw
      : "dev_runtime";

  try {
    const secret = await storeProjectSecretReference({
      actor: auth.session.employee,
      projectId: context.params.id,
      envKey: typeof body.envKey === "string" ? body.envKey : "",
      secretValue: typeof body.secretValue === "string" ? body.secretValue : "",
      scope,
    });
    return NextResponse.json({ secret }, { status: 201 });
  } catch (err) {
    if (err instanceof ProjectSecretError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to store secret reference." },
      { status: 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let secretId = req.nextUrl.searchParams.get("secretId")?.trim() || "";
  if (!secretId) {
    try {
      const body = (await req.json()) as { secretId?: unknown };
      if (typeof body.secretId === "string") secretId = body.secretId.trim();
    } catch {
      // ignore empty JSON body
    }
  }
  if (!secretId) {
    return NextResponse.json({ error: "secretId is required." }, { status: 400 });
  }

  try {
    const revoked = await revokeProjectSecretReference({
      actor: auth.session.employee,
      projectId: context.params.id,
      secretId,
    });
    if (!revoked) {
      return NextResponse.json(
        { error: "Secret reference not found or already revoked." },
        { status: 404 }
      );
    }
    return NextResponse.json({ revoked: true, secretId }, { status: 200 });
  } catch (err) {
    if (err instanceof ProjectSecretError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to revoke secret reference." },
      { status: 500 }
    );
  }
}
