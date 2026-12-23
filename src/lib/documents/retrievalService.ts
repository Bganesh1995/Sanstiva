import { recordAuditEvent } from "@/lib/auth/audit";
import { authorizeResourceAccess } from "@/lib/auth/policy";
import type {
  AuthenticatedEmployee,
  ResourceGrantRecord,
  ResourceVisibility,
} from "@/lib/auth/types";
import { dbQuery } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { listResourceGrants } from "@/lib/persistence/grantsRepo";
import { getAuthorizedProject } from "@/lib/persistence/projectsRepo";
import { generateLocalEmbeddings } from "./embeddings";
import { searchQdrantAuthorizedPoints } from "./qdrantClient";
import type {
  DocumentCitation,
  DocumentFileType,
  RetrievedDocumentPassage,
} from "./types";

interface DbIndexedDocAuthRow {
  id: string;
  owner_id: string;
  title: string;
  filename: string;
  file_type: DocumentFileType;
  version: number;
  visibility: ResourceVisibility;
  department: string | null;
}

interface DbRetrievedChunkRow {
  chunk_id: string | number;
  point_id: string;
  document_id: string;
  version: number;
  chunk_index: number;
  page_number: number | null;
  section_title: string | null;
  content: string;
  title: string;
  filename: string;
  file_type: DocumentFileType;
  owner_id: string;
  visibility: ResourceVisibility;
  department: string | null;
}

export interface RetrievalResult {
  passages: RetrievedDocumentPassage[];
  citations: DocumentCitation[];
  authorizedDocumentCount: number;
  searchedDocumentIds: string[];
}

function makeExcerpt(text: string, maxLen = 220): string {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3).trimEnd()}...`;
}

export async function retrieveAuthorizedDocumentPassages(input: {
  actor: AuthenticatedEmployee;
  query: string;
  documentIds?: string[];
  projectId?: string;
  topK?: number;
  minScore?: number;
  signal?: AbortSignal;
}): Promise<RetrievalResult> {
  await ensureDatabaseSchema();
  const trimmedQuery = input.query.trim();
  if (!trimmedQuery) {
    return {
      passages: [],
      citations: [],
      authorizedDocumentCount: 0,
      searchedDocumentIds: [],
    };
  }

  let scopedClientOrgId: string | null = null;
  if (input.projectId) {
    const projAuth = await getAuthorizedProject(input.actor, input.projectId, "read");
    if (!projAuth.ok) {
      await recordAuditEvent({
        actorId: input.actor.id,
        actorRole: input.actor.role,
        action: "document.project_retrieve_denied",
        resourceType: "project",
        resourceId: input.projectId,
        decision: "deny",
        reason: projAuth.error,
      });
      return {
        passages: [],
        citations: [],
        authorizedDocumentCount: 0,
        searchedDocumentIds: [],
      };
    }
    scopedClientOrgId = projAuth.data.project.clientOrgId;
  }

  const topK = Math.min(12, Math.max(1, input.topK ?? 5));
  const minScore = input.minScore ?? 0.22;

  // Step 1: Resolve candidate indexed documents strictly within project/client boundary.
  const hasFilterIds = Array.isArray(input.documentIds) && input.documentIds.length > 0;
  const candidateRes = await dbQuery<DbIndexedDocAuthRow>(
    input.projectId
      ? hasFilterIds
        ? `SELECT id, owner_id, title, filename, file_type, version, visibility, department
           FROM documents
           WHERE status = 'indexed'
             AND project_id = $2
             AND (client_org_id = $3 OR client_org_id IS NULL)
             AND id = ANY($1::text[])`
        : `SELECT id, owner_id, title, filename, file_type, version, visibility, department
           FROM documents
           WHERE status = 'indexed'
             AND project_id = $1
             AND (client_org_id = $2 OR client_org_id IS NULL)`
      : hasFilterIds
      ? `SELECT id, owner_id, title, filename, file_type, version, visibility, department
         FROM documents
         WHERE status = 'indexed'
           AND (project_id IS NULL OR project_id IN (SELECT id FROM projects WHERE organization_type = 'internal'))
           AND id = ANY($1::text[])`
      : `SELECT id, owner_id, title, filename, file_type, version, visibility, department
         FROM documents
         WHERE status = 'indexed'
           AND (project_id IS NULL OR project_id IN (SELECT id FROM projects WHERE organization_type = 'internal'))`,
    input.projectId
      ? hasFilterIds
        ? [input.documentIds, input.projectId, scopedClientOrgId]
        : [input.projectId, scopedClientOrgId]
      : hasFilterIds
      ? [input.documentIds]
      : []
  );

  const authorizedDocs: DbIndexedDocAuthRow[] = [];
  const grantsByDocId = new Map<string, ResourceGrantRecord[]>();

  for (const row of candidateRes.rows) {
    const grants = await listResourceGrants("document", row.id);
    const decision = authorizeResourceAccess(
      input.actor,
      {
        ownerId: row.owner_id,
        visibility: row.visibility,
        department: row.department,
      },
      "read",
      grants
    );

    if (decision.allowed) {
      authorizedDocs.push(row);
      grantsByDocId.set(row.id, grants);
    } else if (hasFilterIds) {
      await recordAuditEvent({
        actorId: input.actor.id,
        actorRole: input.actor.role,
        action: "document.retrieve_denied",
        resourceType: "document",
        resourceId: row.id,
        decision: "deny",
        reason: decision.reason,
        metadata: { rule: decision.rule },
      });
    }
  }

  if (authorizedDocs.length === 0) {
    return {
      passages: [],
      citations: [],
      authorizedDocumentCount: 0,
      searchedDocumentIds: [],
    };
  }

  // Step 2: Generate query vector locally and pre-filter Qdrant search by authorized (document_id, version) pairs.
  const [queryVector] = await generateLocalEmbeddings({
    texts: [trimmedQuery],
    kind: "query",
    signal: input.signal,
  });

  const qdrantHits = await searchQdrantAuthorizedPoints({
    vector: queryVector,
    authorizedDocs: authorizedDocs.map((d) => ({
      documentId: d.id,
      version: d.version,
    })),
    limit: Math.min(24, topK * 3),
    signal: input.signal,
  });

  const filteredHits = qdrantHits.filter((hit) => hit.score >= minScore);
  if (filteredHits.length === 0) {
    await recordAuditEvent({
      actorId: input.actor.id,
      actorRole: input.actor.role,
      action: "document.retrieve",
      resourceType: "document",
      decision: "allow",
      reason: "Vector search returned no passages above similarity threshold.",
      metadata: {
        authorizedDocCount: authorizedDocs.length,
        rawHitCount: qdrantHits.length,
      },
    });

    return {
      passages: [],
      citations: [],
      authorizedDocumentCount: authorizedDocs.length,
      searchedDocumentIds: authorizedDocs.map((d) => d.id),
    };
  }

  // Step 3: Load canonical chunk text from PostgreSQL by point_id and RECHECK authorization live before returning text.
  const pointIds = filteredHits.map((h) => h.pointId);
  const chunkRowsRes = await dbQuery<DbRetrievedChunkRow>(
    `SELECT
       c.id AS chunk_id,
       c.point_id,
       c.document_id,
       c.version,
       c.chunk_index,
       c.page_number,
       c.section_title,
       c.content,
       d.title,
       d.filename,
       d.file_type,
       d.owner_id,
       d.visibility,
       d.department
     FROM document_chunks c
     JOIN documents d ON d.id = c.document_id
     WHERE c.point_id = ANY($1::text[])
       AND d.status = 'indexed'
       AND d.version = c.version`,
    [pointIds]
  );

  const chunkByPoint = new Map<string, DbRetrievedChunkRow>(
    chunkRowsRes.rows.map((r) => [r.point_id, r])
  );

  const passages: RetrievedDocumentPassage[] = [];
  for (const hit of filteredHits) {
    const row = chunkByPoint.get(hit.pointId);
    if (!row) continue;

    // Live PostgreSQL authorization recheck against fresh grants (instant revocation without re-embedding)
    const freshGrants = await listResourceGrants("document", row.document_id);
    const recheck = authorizeResourceAccess(
      input.actor,
      {
        ownerId: row.owner_id,
        visibility: row.visibility,
        department: row.department,
      },
      "read",
      freshGrants
    );

    if (!recheck.allowed) {
      await recordAuditEvent({
        actorId: input.actor.id,
        actorRole: input.actor.role,
        action: "document.retrieve_recheck_denied",
        resourceType: "document",
        resourceId: row.document_id,
        decision: "deny",
        reason: recheck.reason,
      });
      continue;
    }

    passages.push({
      chunkId: Number(row.chunk_id),
      pointId: row.point_id,
      documentId: row.document_id,
      documentTitle: row.title,
      filename: row.filename,
      fileType: row.file_type,
      version: row.version,
      chunkIndex: row.chunk_index,
      pageNumber: row.page_number,
      sectionTitle: row.section_title,
      content: row.content,
      score: Number(hit.score.toFixed(4)),
      excerpt: makeExcerpt(row.content),
      visibility: row.visibility,
      ownerId: row.owner_id,
    });

    if (passages.length >= topK) {
      break;
    }
  }

  const citations: DocumentCitation[] = passages.map((p) => ({
    documentId: p.documentId,
    documentTitle: p.documentTitle,
    filename: p.filename,
    version: p.version,
    chunkIndex: p.chunkIndex,
    pageNumber: p.pageNumber,
    sectionTitle: p.sectionTitle,
    score: p.score,
    excerpt: p.excerpt,
  }));

  await recordAuditEvent({
    actorId: input.actor.id,
    actorRole: input.actor.role,
    action: "document.retrieve",
    resourceType: "document",
    decision: "allow",
    reason: `Retrieved ${passages.length} authorized chunk(s) across ${authorizedDocs.length} authorized document(s).`,
    metadata: {
      returnedDocIds: Array.from(new Set(passages.map((p) => p.documentId))),
      passageCount: passages.length,
    },
  });

  return {
    passages,
    citations,
    authorizedDocumentCount: authorizedDocs.length,
    searchedDocumentIds: authorizedDocs.map((d) => d.id),
  };
}
