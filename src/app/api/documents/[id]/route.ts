import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { getKnowledgeConfig } from "@/lib/documents/config";
import {
  deleteAuthorizedDocument,
  getAuthorizedDocument,
  listAuthorizedDocumentChunks,
  updateAuthorizedDocument,
} from "@/lib/documents/documentsRepo";
import { readDocumentOriginal } from "@/lib/documents/storage";
import { parseVisibility } from "@/lib/persistence/validation";

export async function GET(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  const isDownload = req.nextUrl.searchParams.get("download") === "1";
  if (isDownload) {
    const access = await getAuthorizedDocument(
      auth.session.employee,
      context.params.id,
      "read"
    );
    if (!access.ok) {
      return NextResponse.json(
        { error: access.error, code: access.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
        { status: access.status }
      );
    }

    try {
      const config = getKnowledgeConfig();
      const bytes = await readDocumentOriginal(
        config.documentsStoragePath,
        access.data.document.storageRelPath
      );
      return new Response(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "Content-Type": access.data.document.mimeType,
          "Content-Disposition": `attachment; filename="${access.data.document.filename}"`,
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
        },
      });
    } catch {
      return NextResponse.json(
        { error: "Original document file is missing from local storage." },
        { status: 404 }
      );
    }
  }

  const result = await listAuthorizedDocumentChunks(
    auth.session.employee,
    context.params.id
  );
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json(
    {
      document: result.data.document,
      chunks: result.data.chunks,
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

  const result = await updateAuthorizedDocument(
    auth.session.employee,
    context.params.id,
    {
      title: typeof body.title === "string" ? body.title : undefined,
      visibility: visibility ?? undefined,
      department: typeof body.department === "string" ? body.department : undefined,
    }
  );

  if (!result.ok) {
    return NextResponse.json(
      { error: result.error, code: result.status === 403 ? "FORBIDDEN" : "NOT_FOUND" },
      { status: result.status }
    );
  }

  return NextResponse.json({
    document: result.data,
    grants: result.grants,
  });
}

export async function DELETE(
  req: NextRequest,
  context: { params: { id: string } }
): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  const result = await deleteAuthorizedDocument(
    auth.session.employee,
    context.params.id
  );
  if (!result.ok) {
    return NextResponse.json(
      {
        error: result.error,
        code:
          result.status === 403
            ? "FORBIDDEN"
            : result.status === 503
            ? "INDEX_CLEANUP_UNAVAILABLE"
            : "NOT_FOUND",
      },
      { status: result.status }
    );
  }

  return NextResponse.json({ deleted: true, id: result.data.deletedId });
}
