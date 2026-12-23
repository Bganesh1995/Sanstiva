import { NextRequest, NextResponse } from "next/server";
import { requireAuthenticatedSession } from "@/lib/auth";
import { ConfigValidationError } from "@/lib/config";
import { getKnowledgeConfig } from "@/lib/documents/config";
import {
  createDocumentAndEnqueueJob,
  getKnowledgeClusterHealth,
  listAccessibleDocuments,
} from "@/lib/documents/documentsRepo";
import {
  DocumentValidationError,
  validateUploadedFile,
} from "@/lib/documents/storage";
import { parseVisibility } from "@/lib/persistence/validation";

export async function GET(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req);
  if (!auth.ok) return auth.response;

  try {
    const projectIdParam = req.nextUrl.searchParams.get("projectId")?.trim() || null;
    const config = getKnowledgeConfig();
    const [documents, health] = await Promise.all([
      listAccessibleDocuments(auth.session.employee, projectIdParam),
      getKnowledgeClusterHealth(req.signal),
    ]);

    return NextResponse.json(
      {
        documents,
        health,
        policy: {
          maxFileBytes: config.maxFileBytes,
          allowedExtensions: [".pdf", ".docx", ".txt"],
          workerMaxChunksPerDoc: config.workerMaxChunksPerDoc,
          embeddingModel: {
            id: config.embeddingModelMeta.id,
            name: config.embeddingModelMeta.name,
            dimensions: config.embeddingModelMeta.dimensions,
            license: config.embeddingModelMeta.license,
            hardwarePlacement: config.embeddingModelMeta.hardwarePlacement,
          },
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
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
            : "Failed to load accessible knowledge documents.",
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest): Promise<Response> {
  const auth = await requireAuthenticatedSession(req, { requireCsrf: true });
  if (!auth.ok) return auth.response;

  try {
    const config = getKnowledgeConfig();
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch {
      return NextResponse.json(
        { error: "Expected multipart/form-data upload body." },
        { status: 400 }
      );
    }

    const fileEntry = formData.get("file");
    if (!(fileEntry instanceof File)) {
      return NextResponse.json(
        { error: 'Missing "file" field in multipart upload.' },
        { status: 400 }
      );
    }

    if (fileEntry.size <= 0) {
      return NextResponse.json(
        { error: "Uploaded file is empty (0 bytes)." },
        { status: 400 }
      );
    }

    if (fileEntry.size > config.maxFileBytes) {
      const maxMb = (config.maxFileBytes / (1024 * 1024)).toFixed(1);
      return NextResponse.json(
        {
          error: `File size (${fileEntry.size} bytes) exceeds limit of ${maxMb} MiB.`,
        },
        { status: 413 }
      );
    }

    const rawVisibility = formData.get("visibility");
    const visibility =
      rawVisibility === null || rawVisibility === ""
        ? "private"
        : parseVisibility(rawVisibility);

    if (!visibility) {
      return NextResponse.json(
        { error: "visibility must be private, department, or shared." },
        { status: 400 }
      );
    }

    const rawTitle = formData.get("title");
    const rawDepartment = formData.get("department");
    const rawProjectId = formData.get("projectId");

    const buffer = Buffer.from(await fileEntry.arrayBuffer());
    const validatedFile = validateUploadedFile({
      filename: fileEntry.name || "document.txt",
      buffer,
      maxBytes: config.maxFileBytes,
    });

    const created = await createDocumentAndEnqueueJob({
      actor: auth.session.employee,
      title: typeof rawTitle === "string" ? rawTitle : undefined,
      file: validatedFile,
      visibility,
      department: typeof rawDepartment === "string" ? rawDepartment : undefined,
      projectId: typeof rawProjectId === "string" ? rawProjectId : undefined,
    });

    return NextResponse.json(
      {
        document: created.document,
        jobId: created.jobId,
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof DocumentValidationError) {
      return NextResponse.json(
        { error: err.message, code: "DOCUMENT_VALIDATION_ERROR" },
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
            : "Failed to upload and queue document.",
      },
      { status: 500 }
    );
  }
}
