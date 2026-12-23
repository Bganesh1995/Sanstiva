import { NextRequest } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { proxyAuthenticatedPreviewRequest } from "@/lib/coding/previewGateway";

export const dynamic = "force-dynamic";

async function handlePreview(
  req: NextRequest,
  context: { params: { id: string; slug?: string[] } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const subPath = (context.params.slug ?? []).join("/");
  const body =
    req.method !== "GET" && req.method !== "HEAD"
      ? await req.arrayBuffer().catch(() => null)
      : null;

  return proxyAuthenticatedPreviewRequest({
    actor: auth.session.employee,
    previewId: context.params.id,
    subPath,
    method: req.method,
    headers: req.headers,
    body,
  });
}

export async function GET(
  req: NextRequest,
  context: { params: { id: string; slug?: string[] } }
): Promise<Response> {
  return handlePreview(req, context);
}

export async function POST(
  req: NextRequest,
  context: { params: { id: string; slug?: string[] } }
): Promise<Response> {
  return handlePreview(req, context);
}
