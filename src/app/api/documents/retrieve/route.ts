import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { ConfigValidationError } from "@/lib/config";
import { EmbeddingServiceError } from "@/lib/documents/embeddings";
import { QdrantServiceError } from "@/lib/documents/qdrantClient";
import { retrieveAuthorizedDocumentPassages } from "@/lib/documents/retrievalService";

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  let body: {
    query?: unknown;
    documentIds?: unknown;
    topK?: unknown;
    minScore?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) {
    return NextResponse.json(
      { error: "query must be a non-empty string." },
      { status: 400 }
    );
  }

  const documentIds = Array.isArray(body.documentIds)
    ? body.documentIds.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    : undefined;
  const topK =
    typeof body.topK === "number" && Number.isFinite(body.topK)
      ? Math.round(body.topK)
      : 5;
  const minScore =
    typeof body.minScore === "number" && Number.isFinite(body.minScore)
      ? body.minScore
      : 0.22;

  try {
    const result = await retrieveAuthorizedDocumentPassages({
      actor: auth.session.employee,
      query,
      documentIds,
      topK,
      minScore,
      signal: req.signal,
    });

    return NextResponse.json(result, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof EmbeddingServiceError || err instanceof QdrantServiceError) {
      return NextResponse.json(
        { error: err.message, code: err.name.toUpperCase() },
        { status: err.statusCode }
      );
    }
    if (err instanceof ConfigValidationError) {
      return NextResponse.json(
        { error: err.message, code: "CONFIG_ERROR" },
        { status: 500 }
      );
    }
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Document vector retrieval failed.",
      },
      { status: 500 }
    );
  }
}
