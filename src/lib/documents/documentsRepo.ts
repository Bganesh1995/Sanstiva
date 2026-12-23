import crypto from "crypto";
import { recordAuditEvent } from "@/lib/auth/audit";
import { authorizeResourceAccess } from "@/lib/auth/policy";
import type {
  AuthenticatedEmployee,
  GrantPermission,
  ResourceVisibility,
} from "@/lib/auth/types";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { listResourceGrants } from "@/lib/persistence/grantsRepo";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import type { RepoAccessResult } from "@/lib/persistence/types";
import { getKnowledgeConfig } from "./config";
import { checkEmbeddingServiceHealth } from "./embeddings";
import {
  checkQdrantHealth,
  deleteQdrantDocumentPoints,
  updateQdrantDocumentAccessPayload,
} from "./qdrantClient";
import {
  deleteDocumentStorageDirectory,
  DocumentValidationError,
  writeDocumentOriginal,
  type ValidatedUploadFile,
} from "./storage";
import type {
  DocumentChunkRecord,
  DocumentFileType,
  DocumentRecord,
  DocumentStatus,
  ExtractionStatus,
  KnowledgeClusterHealth,
  WorkerHeartbeatStatus,
} from "./types";

interface DbDocumentRow {
  id: string;
  owner_id: string;
  owner_name?: string | null;
  title: string;
  filename: string;
  file_type: DocumentFileType;
  mime_type: string;
  size_bytes: string | number;
  sha256: string;
  storage_rel_path: string;
  version: number;
  visibility: ResourceVisibility;
  department: string | null;
  project_id?: string | null;
  client_org_id?: string | null;
  status: DocumentStatus;
  extraction_status: ExtractionStatus;
  error_message: string | null;
  page_count: number | null;
  section_count: number | null;
  chunk_count: number;
  embedding_model_id: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  indexed_at: Date | string | null;
}

interface DbDocumentChunkRow {
  id: string | number;
  point_id: string;
  document_id: string;
  version: number;
  chunk_index: number;
  page_number: number | null;
  section_title: string | null;
  content: string;
  char_count: number;
  token_estimate: number;
  embedding_model_id: string;
  created_at: Date | string;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

export function mapDocumentRow(row: DbDocumentRow): DocumentRecord {
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name ?? undefined,
    title: row.title,
    filename: row.filename,
    fileType: row.file_type,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    sha256: row.sha256,
    storageRelPath: row.storage_rel_path,
    version: row.version,
    visibility: row.visibility,
    department: row.department,
    projectId: row.project_id ?? null,
    clientOrgId: row.client_org_id ?? null,
    status: row.status,
    extractionStatus: row.extraction_status,
    errorMessage: row.error_message,
    pageCount: row.page_count,
    sectionCount: row.section_count,
    chunkCount: row.chunk_count,
    embeddingModelId: row.embedding_model_id,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
    indexedAt: row.indexed_at ? toIso(row.indexed_at) : null,
  };
}

function mapChunkRow(row: DbDocumentChunkRow): DocumentChunkRecord {
  return {
    id: Number(row.id),
    pointId: row.point_id,
    documentId: row.document_id,
    version: row.version,
    chunkIndex: row.chunk_index,
    pageNumber: row.page_number,
    sectionTitle: row.section_title,
    content: row.content,
    charCount: row.char_count,
    tokenEstimate: row.token_estimate,
    embeddingModelId: row.embedding_model_id,
    createdAt: toIso(row.created_at),
  };
}

export async function listAccessibleDocuments(
  actor: AuthenticatedEmployee,
  projectId?: string | null
): Promise<DocumentRecord[]> {
  await ensureDatabaseSchema();

  let scopedClientOrgId: string | null = null;
  if (projectId) {
    const projAuth = await getAuthorizedProject(actor, projectId, "read");
    if (!projAuth.ok) {
      throw new DocumentValidationError(projAuth.error, projAuth.status);
    }
    scopedClientOrgId =
      projAuth.data.project.organizationType === "client"
        ? projAuth.data.project.clientOrgId
        : null;
  }

  const res = await dbQuery<DbDocumentRow>(
    `SELECT DISTINCT d.*, e.display_name AS owner_name
     FROM documents d
     LEFT JOIN employees e ON e.id = d.owner_id
     LEFT JOIN resource_grants rg
       ON rg.resource_type = 'document' AND rg.resource_id = d.id
     WHERE (
       d.owner_id = $1
        OR (
          d.visibility = 'shared'
          AND d.client_org_id IS NULL
        )
        OR (
          d.visibility = 'department'
          AND (
            LOWER(d.department) = LOWER($2)
            OR LOWER(d.department) = ANY($3::text[])
          )
        )
        OR (rg.grantee_type = 'employee' AND rg.grantee_id = $1)
        OR (rg.grantee_type = 'department' AND LOWER(rg.grantee_id) = LOWER($2))
        OR (rg.grantee_type = 'group' AND LOWER(rg.grantee_id) = ANY($3::text[]))
     )
     AND ($4::text IS NULL OR d.project_id = $4)
     AND ($5::text IS NULL OR d.client_org_id = $5)
     ORDER BY d.updated_at DESC`,
    [
      actor.id,
      actor.department,
      actor.groups.map((g) => g.toLowerCase()),
      projectId ?? null,
      scopedClientOrgId,
    ]
  );

  return res.rows.map(mapDocumentRow);
}

export async function createDocumentAndEnqueueJob(input: {
  actor: AuthenticatedEmployee;
  title?: string;
  file: ValidatedUploadFile;
  visibility?: ResourceVisibility;
  department?: string | null;
  projectId?: string | null;
}): Promise<{ document: DocumentRecord; jobId: number }> {
  await ensureDatabaseSchema();
  const config = getKnowledgeConfig();
  const docId = `doc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const visibility: ResourceVisibility = input.visibility ?? "private";
  let projectId: string | null = input.projectId?.trim() || null;
  let clientOrgId: string | null = null;
  if (projectId) {
    const projAuth = await getAuthorizedProject(input.actor, projectId, "write");
    if (!projAuth.ok) {
      throw new DocumentValidationError(projAuth.error, projAuth.status);
    }
    projectId = projAuth.data.project.id;
    clientOrgId =
      projAuth.data.project.organizationType === "client"
        ? projAuth.data.project.clientOrgId
        : null;
    if (projAuth.data.project.organizationType === "client" && visibility === "shared") {
      throw new DocumentValidationError(
        "Client project documents cannot use workspace-wide shared visibility.",
        400
      );
    }
  }
  const department =
    visibility === "department"
      ? input.department?.trim() || input.actor.department
      : null;
  const title =
    input.title?.trim() ||
    input.file.safeFilename.replace(/\.[^.]+$/, "") ||
    "Untitled Document";

  const stored = await writeDocumentOriginal({
    storageRoot: config.documentsStoragePath,
    documentId: docId,
    version: 1,
    safeFilename: input.file.safeFilename,
    buffer: input.file.buffer,
  });

  const pool = getPgPool();
  const client = await pool.connect();

  try {
    await client.query("BEGIN");
    const docRes = await client.query<DbDocumentRow>(
      `INSERT INTO documents (
        id, owner_id, title, filename, file_type, mime_type, size_bytes,
        sha256, storage_rel_path, version, visibility, department,
        project_id, client_org_id,
        status, extraction_status, embedding_model_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12,$13,'pending','pending',$14)
      RETURNING *`,
      [
        docId,
        input.actor.id,
        title.slice(0, 200),
        input.file.safeFilename,
        input.file.fileType,
        input.file.mimeType,
        input.file.sizeBytes,
        input.file.sha256,
        stored.storageRelPath,
        visibility,
        department,
        projectId,
        clientOrgId,
        config.embeddingModelId,
      ]
    );

    const jobRes = await client.query<{ id: string | number }>(
      `INSERT INTO document_ingestion_jobs (document_id, version, status)
       VALUES ($1, 1, 'queued')
       RETURNING id`,
      [docId]
    );

    await client.query("COMMIT");

    const document = {
      ...mapDocumentRow(docRes.rows[0]),
      ownerName: input.actor.displayName,
    };
    const jobId = Number(jobRes.rows[0].id);

    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "document.upload",
      resourceType: "document",
      resourceId: document.id,
      decision: "allow",
      reason: `Uploaded ${document.fileType.toUpperCase()} document and queued ingestion job #${jobId}`,
      metadata: {
        filename: document.filename,
        sizeBytes: document.sizeBytes,
        visibility,
        jobId,
      },
    });

    return { document, jobId };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    await deleteDocumentStorageDirectory(config.documentsStoragePath, docId).catch(
      () => undefined
    );
    throw err;
  } finally {
    client.release();
  }
}

export async function getAuthorizedDocument(
  actor: AuthenticatedEmployee,
  documentId: string,
  requiredPermission: GrantPermission = "read"
): Promise<RepoAccessResult<{ document: DocumentRecord; chunks?: DocumentChunkRecord[] }>> {
  await ensureDatabaseSchema();

  const res = await dbQuery<DbDocumentRow>(
    `SELECT d.*, e.display_name AS owner_name
     FROM documents d
     LEFT JOIN employees e ON e.id = d.owner_id
     WHERE d.id = $1
     LIMIT 1`,
    [documentId]
  );

  const row = res.rows[0];
  if (!row) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "document.lookup_missing",
      resourceType: "document",
      resourceId: documentId,
      decision: "deny",
      reason: "Document ID does not exist.",
    });
    return { ok: false, status: 404, error: "Document not found." };
  }

  const grants = await listResourceGrants("document", documentId);
  const decision = authorizeResourceAccess(
    actor,
    {
      ownerId: row.owner_id,
      visibility: row.visibility,
      department: row.department,
    },
    requiredPermission,
    grants
  );

  if (!decision.allowed) {
    await recordAuditEvent({
      actorId: actor.id,
      actorRole: actor.role,
      action: "document.access_denied",
      resourceType: "document",
      resourceId: documentId,
      decision: "deny",
      reason: decision.reason,
      metadata: { requiredPermission, rule: decision.rule },
    });
    return { ok: false, status: 403, error: decision.reason };
  }

  return {
    ok: true,
    data: {
      document: mapDocumentRow(row),
    },
    grants,
  };
}

export async function listAuthorizedDocumentChunks(
  actor: AuthenticatedEmployee,
  documentId: string
): Promise<RepoAccessResult<{ document: DocumentRecord; chunks: DocumentChunkRecord[] }>> {
  const access = await getAuthorizedDocument(actor, documentId, "read");
  if (!access.ok) return access;

  const chunkRes = await dbQuery<DbDocumentChunkRow>(
    `SELECT * FROM document_chunks
     WHERE document_id = $1 AND version = $2
     ORDER BY chunk_index ASC`,
    [documentId, access.data.document.version]
  );

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "document.read",
    resourceType: "document",
    resourceId: documentId,
    decision: "allow",
    reason: "Read document metadata and indexed chunks.",
  });

  return {
    ok: true,
    data: {
      document: access.data.document,
      chunks: chunkRes.rows.map(mapChunkRow),
    },
    grants: access.grants,
  };
}

export async function updateAuthorizedDocument(
  actor: AuthenticatedEmployee,
  documentId: string,
  updates: {
    title?: string;
    visibility?: ResourceVisibility;
    department?: string | null;
  }
): Promise<RepoAccessResult<DocumentRecord>> {
  const requiredPerm: GrantPermission =
    updates.visibility !== undefined ? "admin" : "write";
  const access = await getAuthorizedDocument(actor, documentId, requiredPerm);
  if (!access.ok) return access;

  const existing = access.data.document;
  const nextTitle = updates.title?.trim() || existing.title;
  const nextVisibility = updates.visibility ?? existing.visibility;
  const nextDepartment =
    nextVisibility === "department"
      ? updates.department?.trim() || existing.department || actor.department
      : null;

  const res = await dbQuery<DbDocumentRow>(
    `UPDATE documents
     SET title = $2, visibility = $3, department = $4, updated_at = NOW()
     WHERE id = $1
     RETURNING *`,
    [documentId, nextTitle.slice(0, 200), nextVisibility, nextDepartment]
  );

  // Sync Qdrant payload asynchronously without re-embedding; authorization is still strictly checked in PostgreSQL.
  const qdrantSynced = await updateQdrantDocumentAccessPayload({
    documentId,
    visibility: nextVisibility,
    department: nextDepartment,
  });

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "document.updated",
    resourceType: "document",
    resourceId: documentId,
    decision: "allow",
    reason: `Updated document metadata (visibility=${nextVisibility}).`,
    metadata: { visibility: nextVisibility, department: nextDepartment, qdrantSynced },
  });

  return {
    ok: true,
    data: { ...mapDocumentRow(res.rows[0]), ownerName: existing.ownerName },
    grants: access.grants,
  };
}

export async function deleteAuthorizedDocument(
  actor: AuthenticatedEmployee,
  documentId: string
): Promise<RepoAccessResult<{ deletedId: string }> | { ok: false; status: 503; error: string }> {
  const access = await getAuthorizedDocument(actor, documentId, "admin");
  if (!access.ok) return access;

  const doc = access.data.document;
  const config = getKnowledgeConfig();

  try {
    await deleteQdrantDocumentPoints(documentId);
  } catch (err) {
    if (doc.status === "indexed" || doc.chunkCount > 0) {
      return {
        ok: false,
        status: 503,
        error: `Could not remove Qdrant vectors before deleting document: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `DELETE FROM resource_grants WHERE resource_type = 'document' AND resource_id = $1`,
      [documentId]
    );
    await client.query(`DELETE FROM documents WHERE id = $1`, [documentId]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  await deleteDocumentStorageDirectory(config.documentsStoragePath, documentId);

  await recordAuditEvent({
    actorId: actor.id,
    actorRole: actor.role,
    action: "document.deleted",
    resourceType: "document",
    resourceId: documentId,
    decision: "allow",
    reason: "Deleted document, Qdrant vectors, DB chunks, and stored original.",
    metadata: { filename: doc.filename },
  });

  return {
    ok: true,
    data: { deletedId: documentId },
    grants: [],
  };
}

export async function getWorkerHeartbeatStatus(): Promise<WorkerHeartbeatStatus> {
  await ensureDatabaseSchema();

  const [hbRes, queueRes] = await Promise.all([
    dbQuery<{
      worker_id: string;
      status: "idle" | "processing" | "stopped";
      current_job_id: string | number | null;
      last_heartbeat_at: Date | string;
    }>(
      `SELECT worker_id, status, current_job_id, last_heartbeat_at
       FROM worker_heartbeats
       WHERE worker_kind = 'documents'
       ORDER BY last_heartbeat_at DESC
       LIMIT 1`
    ),
    dbQuery<{ queued_count: string | number; processing_count: string | number }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'queued') AS queued_count,
         COUNT(*) FILTER (WHERE status = 'processing') AS processing_count
       FROM document_ingestion_jobs`
    ),
  ]);

  const counts = queueRes.rows[0] ?? { queued_count: 0, processing_count: 0 };
  const hb = hbRes.rows[0];
  if (!hb) {
    return {
      workerId: null,
      status: "offline",
      currentJobId: null,
      lastHeartbeatAt: null,
      stale: true,
      queuedJobs: Number(counts.queued_count ?? 0),
      processingJobs: Number(counts.processing_count ?? 0),
    };
  }

  const lastAt =
    hb.last_heartbeat_at instanceof Date
      ? hb.last_heartbeat_at
      : new Date(String(hb.last_heartbeat_at));
  const ageMs = Date.now() - lastAt.getTime();
  const stale = hb.status === "stopped" || ageMs > 15_000;

  return {
    workerId: hb.worker_id,
    status: stale ? "offline" : hb.status,
    currentJobId:
      hb.current_job_id !== null ? Number(hb.current_job_id) : null,
    lastHeartbeatAt: lastAt.toISOString(),
    stale,
    queuedJobs: Number(counts.queued_count ?? 0),
    processingJobs: Number(counts.processing_count ?? 0),
  };
}

export async function getKnowledgeClusterHealth(
  signal?: AbortSignal
): Promise<KnowledgeClusterHealth> {
  const config = getKnowledgeConfig();
  const [qdrant, embeddings, worker] = await Promise.all([
    checkQdrantHealth(signal),
    checkEmbeddingServiceHealth(signal),
    getWorkerHeartbeatStatus(),
  ]);

  return {
    qdrant,
    embeddings,
    worker,
    storagePath: config.documentsStoragePath,
    checkedAt: new Date().toISOString(),
  };
}
