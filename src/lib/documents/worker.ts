import crypto from "crypto";
import os from "os";
import { recordAuditEvent } from "@/lib/auth/audit";
import type { ResourceVisibility } from "@/lib/auth/types";
import { validateServerConfig } from "@/lib/config";
import { dbQuery, getPgPool } from "@/lib/db/pool";
import { ensureDatabaseSchema } from "@/lib/db/schema";
import { DocumentChunkLimitError, chunkExtractedSections } from "./chunker";
import { getKnowledgeConfig, validateKnowledgeConfig } from "./config";
import { EmbeddingServiceError, generateLocalEmbeddings } from "./embeddings";
import { extractDocumentContent } from "./extractor";
import {
  QdrantServiceError,
  deleteQdrantDocumentPoints,
  upsertQdrantDocumentPoints,
  type QdrantPointInput,
} from "./qdrantClient";
import { readDocumentOriginal } from "./storage";
import type { DocumentFileType } from "./types";

interface ClaimedJobRow {
  id: string | number;
  document_id: string;
  version: number;
  attempt_count: number;
  max_attempts: number;
}

interface JobDocumentRow {
  id: string;
  owner_id: string;
  title: string;
  filename: string;
  file_type: DocumentFileType;
  storage_rel_path: string;
  version: number;
  visibility: ResourceVisibility;
  department: string | null;
}

const EMBEDDING_BATCH_SIZE = 8;
const STALE_LOCK_SECONDS = 120;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function upsertHeartbeat(input: {
  workerId: string;
  status: "idle" | "processing" | "stopped";
  currentJobId: number | null;
}): Promise<void> {
  await dbQuery(
    `INSERT INTO worker_heartbeats (worker_id, worker_kind, status, current_job_id, last_heartbeat_at, metadata)
     VALUES ($1, 'documents', $2, $3, NOW(), $4::jsonb)
     ON CONFLICT (worker_id) DO UPDATE
       SET status = EXCLUDED.status,
           current_job_id = EXCLUDED.current_job_id,
           last_heartbeat_at = NOW(),
           metadata = EXCLUDED.metadata`,
    [
      input.workerId,
      input.status,
      input.currentJobId,
      JSON.stringify({
        hostname: os.hostname(),
        pid: process.pid,
      }),
    ]
  );
}

async function recoverStaleLocks(): Promise<number> {
  const res = await dbQuery<{ id: string | number }>(
    `UPDATE document_ingestion_jobs
     SET status = CASE WHEN attempt_count < max_attempts THEN 'queued' ELSE 'failed' END,
         locked_by = NULL,
         locked_at = NULL,
         error_message = COALESCE(error_message, 'Recovered stale worker lock after unexpected restart.'),
         updated_at = NOW()
     WHERE status = 'processing'
       AND locked_at < NOW() - ($1::int * INTERVAL '1 second')
     RETURNING id`,
    [STALE_LOCK_SECONDS]
  );
  return res.rows.length;
}

async function claimNextJob(workerId: string): Promise<ClaimedJobRow | null> {
  const res = await dbQuery<ClaimedJobRow>(
    `WITH next_job AS (
       SELECT id
       FROM document_ingestion_jobs
       WHERE status = 'queued'
         AND available_at <= NOW()
       ORDER BY available_at ASC, id ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE document_ingestion_jobs j
     SET status = 'processing',
         attempt_count = attempt_count + 1,
         locked_by = $1,
         locked_at = NOW(),
         started_at = COALESCE(started_at, NOW()),
         updated_at = NOW()
     FROM next_job
     WHERE j.id = next_job.id
     RETURNING j.id, j.document_id, j.version, j.attempt_count, j.max_attempts`,
    [workerId]
  );

  return res.rows[0] ?? null;
}

async function failDocumentPermanently(input: {
  jobId: number;
  documentId: string;
  actorId: string | null;
  extractionStatus: "ocr_unavailable" | "failed";
  reason: string;
  pageCount?: number | null;
}): Promise<void> {
  const pool = getPgPool();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `UPDATE documents
       SET status = 'failed',
           extraction_status = $2,
           error_message = $3,
           page_count = COALESCE($4, page_count),
           chunk_count = 0,
           updated_at = NOW()
       WHERE id = $1`,
      [
        input.documentId,
        input.extractionStatus,
        input.reason.slice(0, 1000),
        input.pageCount ?? null,
      ]
    );
    await client.query(
      `UPDATE document_ingestion_jobs
       SET status = 'failed',
           locked_by = NULL,
           locked_at = NULL,
           completed_at = NOW(),
           error_message = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [input.jobId, input.reason.slice(0, 1000)]
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }

  await recordAuditEvent({
    actorId: input.actorId,
    action:
      input.extractionStatus === "ocr_unavailable"
        ? "document.ingest_ocr_unavailable"
        : "document.ingest_failed",
    resourceType: "document",
    resourceId: input.documentId,
    decision: "error",
    reason: input.reason,
    metadata: { jobId: input.jobId, extractionStatus: input.extractionStatus },
  });
}

async function processClaimedJob(job: ClaimedJobRow): Promise<void> {
  const config = getKnowledgeConfig();
  const jobId = Number(job.id);

  const docRes = await dbQuery<JobDocumentRow>(
    `SELECT id, owner_id, title, filename, file_type, storage_rel_path, version, visibility, department
     FROM documents
     WHERE id = $1
     LIMIT 1`,
    [job.document_id]
  );

  const doc = docRes.rows[0];
  if (!doc) {
    await dbQuery(
      `UPDATE document_ingestion_jobs
       SET status = 'failed', locked_by = NULL, locked_at = NULL, completed_at = NOW(),
           error_message = 'Target document row no longer exists.', updated_at = NOW()
       WHERE id = $1`,
      [jobId]
    );
    return;
  }

  await dbQuery(
    `UPDATE documents
     SET status = 'processing', error_message = NULL, updated_at = NOW()
     WHERE id = $1`,
    [doc.id]
  );

  try {
    const fileBuffer = await readDocumentOriginal(
      config.documentsStoragePath,
      doc.storage_rel_path
    );

    const outcome = await extractDocumentContent({
      buffer: fileBuffer,
      fileType: doc.file_type,
    });

    if (outcome.status === "ocr_unavailable") {
      await failDocumentPermanently({
        jobId,
        documentId: doc.id,
        actorId: doc.owner_id,
        extractionStatus: "ocr_unavailable",
        reason: outcome.reason,
        pageCount: outcome.pageCount,
      });
      return;
    }

    if (outcome.status === "failed") {
      await failDocumentPermanently({
        jobId,
        documentId: doc.id,
        actorId: doc.owner_id,
        extractionStatus: "failed",
        reason: outcome.reason,
      });
      return;
    }

    const drafts = chunkExtractedSections(
      outcome.sections,
      config.workerMaxChunksPerDoc
    );
    if (drafts.length === 0) {
      await failDocumentPermanently({
        jobId,
        documentId: doc.id,
        actorId: doc.owner_id,
        extractionStatus: "failed",
        reason: "Document produced 0 searchable text chunks.",
        pageCount: outcome.pageCount,
      });
      return;
    }

    const embeddings: number[][] = [];
    for (let i = 0; i < drafts.length; i += EMBEDDING_BATCH_SIZE) {
      const batch = drafts.slice(i, i + EMBEDDING_BATCH_SIZE);
      const batchVectors = await generateLocalEmbeddings({
        texts: batch.map((c) => c.content),
        kind: "document",
      });
      embeddings.push(...batchVectors);
    }

    const points: QdrantPointInput[] = drafts.map((draft, idx) => ({
      id: crypto.randomUUID(),
      vector: embeddings[idx],
      payload: {
        document_id: doc.id,
        version: job.version,
        chunk_index: draft.chunkIndex,
        page_number: draft.pageNumber,
        section_title: draft.sectionTitle,
        owner_id: doc.owner_id,
        visibility: doc.visibility,
        department: doc.department,
      },
    }));

    // Ensure idempotent replacement of any prior points for this document ID
    await deleteQdrantDocumentPoints(doc.id).catch(() => undefined);
    await upsertQdrantDocumentPoints(points);

    const pool = getPgPool();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `DELETE FROM document_chunks WHERE document_id = $1 AND version = $2`,
        [doc.id, job.version]
      );

      for (let i = 0; i < drafts.length; i += 1) {
        const draft = drafts[i];
        await client.query(
          `INSERT INTO document_chunks (
            point_id, document_id, version, chunk_index, page_number, section_title,
            content, char_count, token_estimate, embedding_model_id
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [
            points[i].id,
            doc.id,
            job.version,
            draft.chunkIndex,
            draft.pageNumber,
            draft.sectionTitle,
            draft.content,
            draft.charCount,
            draft.tokenEstimate,
            config.embeddingModelId,
          ]
        );
      }

      await client.query(
        `UPDATE documents
         SET status = 'indexed',
             extraction_status = 'extracted',
             error_message = NULL,
             page_count = $2,
             section_count = $3,
             chunk_count = $4,
             embedding_model_id = $5,
             indexed_at = NOW(),
             updated_at = NOW()
         WHERE id = $1`,
        [
          doc.id,
          outcome.pageCount,
          outcome.sectionCount,
          drafts.length,
          config.embeddingModelId,
        ]
      );

      await client.query(
        `UPDATE document_ingestion_jobs
         SET status = 'completed',
             locked_by = NULL,
             locked_at = NULL,
             completed_at = NOW(),
             error_message = NULL,
             updated_at = NOW()
         WHERE id = $1`,
        [jobId]
      );

      await client.query("COMMIT");
    } catch (dbErr) {
      await client.query("ROLLBACK").catch(() => undefined);
      await deleteQdrantDocumentPoints(doc.id).catch(() => undefined);
      throw dbErr;
    } finally {
      client.release();
    }

    await recordAuditEvent({
      actorId: doc.owner_id,
      action: "document.indexed",
      resourceType: "document",
      resourceId: doc.id,
      decision: "allow",
      reason: `Indexed ${drafts.length} chunk(s) into Qdrant using ${config.embeddingModelId}.`,
      metadata: {
        jobId,
        version: job.version,
        chunkCount: drafts.length,
        pageCount: outcome.pageCount,
        sectionCount: outcome.sectionCount,
      },
    });

    console.info(
      `[Sanctiva Worker] Indexed document ${doc.id} (${doc.filename}) -> ${drafts.length} chunks`
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isPermanent = err instanceof DocumentChunkLimitError;
    const shouldRetry =
      !isPermanent &&
      job.attempt_count < job.max_attempts &&
      (err instanceof EmbeddingServiceError ||
        err instanceof QdrantServiceError ||
        err instanceof Error);

    if (shouldRetry && job.attempt_count < job.max_attempts) {
      await dbQuery(
        `UPDATE document_ingestion_jobs
         SET status = 'queued',
             locked_by = NULL,
             locked_at = NULL,
             available_at = NOW() + INTERVAL '5 seconds',
             error_message = $2,
             updated_at = NOW()
         WHERE id = $1`,
        [jobId, message.slice(0, 1000)]
      );
      await dbQuery(
        `UPDATE documents
         SET status = 'pending',
             error_message = $2,
             updated_at = NOW()
         WHERE id = $1`,
        [
          doc.id,
          `Retry scheduled (${job.attempt_count}/${job.max_attempts}): ${message.slice(0, 800)}`,
        ]
      );
      console.warn(
        `[Sanctiva Worker] Transient failure on job #${jobId} (attempt ${job.attempt_count}/${job.max_attempts}): ${message}`
      );
    } else {
      await failDocumentPermanently({
        jobId,
        documentId: doc.id,
        actorId: doc.owner_id,
        extractionStatus: "failed",
        reason: message,
      });
      console.error(
        `[Sanctiva Worker] Permanently failed job #${jobId} for ${doc.id}: ${message}`
      );
    }
  }
}

export async function runDocumentWorkerLoop(): Promise<void> {
  validateServerConfig();
  const config = validateKnowledgeConfig();
  await ensureDatabaseSchema();

  const workerId = `doc-worker-${os.hostname()}-${process.pid}`;
  let stopping = false;

  const requestStop = (signalName: string) => {
    if (!stopping) {
      console.info(
        `[Sanctiva Worker] Received ${signalName}; shutting down gracefully...`
      );
      stopping = true;
    }
  };

  process.on("SIGINT", () => requestStop("SIGINT"));
  process.on("SIGTERM", () => requestStop("SIGTERM"));

  const recovered = await recoverStaleLocks();
  if (recovered > 0) {
    console.info(
      `[Sanctiva Worker] Recovered ${recovered} stale ingestion job lock(s).`
    );
  }

  console.info(
    `[Sanctiva Worker] Started (${workerId}). Poll=${config.workerPollIntervalMs}ms, MaxChunks=${config.workerMaxChunksPerDoc}, Qdrant=${config.qdrantBaseUrl}, Embeddings=${config.embeddingBaseUrl}`
  );

  let lastHeartbeatMs = 0;

  while (!stopping) {
    try {
      const now = Date.now();
      if (now - lastHeartbeatMs >= 4000) {
        await upsertHeartbeat({ workerId, status: "idle", currentJobId: null });
        lastHeartbeatMs = now;
      }

      const job = await claimNextJob(workerId);
      if (!job) {
        await sleep(config.workerPollIntervalMs);
        continue;
      }

      const jobId = Number(job.id);
      await upsertHeartbeat({
        workerId,
        status: "processing",
        currentJobId: jobId,
      });
      lastHeartbeatMs = Date.now();

      await processClaimedJob(job);

      await upsertHeartbeat({
        workerId,
        status: "idle",
        currentJobId: null,
      });
      lastHeartbeatMs = Date.now();
    } catch (loopErr) {
      console.error("[Sanctiva Worker] Loop error:", loopErr);
      await sleep(Math.min(5000, config.workerPollIntervalMs * 2));
    }
  }

  await upsertHeartbeat({
    workerId,
    status: "stopped",
    currentJobId: null,
  }).catch(() => undefined);
  await getPgPool()
    .end()
    .catch(() => undefined);
  console.info(`[Sanctiva Worker] Exited cleanly (${workerId}).`);
}
