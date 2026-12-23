import type { ResourceVisibility } from "@/lib/auth/types";
import { getKnowledgeConfig } from "./config";

export class QdrantServiceError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = "QdrantServiceError";
    this.statusCode = statusCode;
  }
}

export interface QdrantPointInput {
  id: string;
  vector: number[];
  payload: {
    document_id: string;
    version: number;
    chunk_index: number;
    page_number: number | null;
    section_title: string | null;
    owner_id: string;
    visibility: ResourceVisibility;
    department: string | null;
  };
}

export interface QdrantSearchMatch {
  pointId: string;
  score: number;
  documentId: string;
  version: number;
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
}

async function qdrantFetch(
  pathname: string,
  init: RequestInit,
  timeoutMs = 15_000,
  signal?: AbortSignal
): Promise<Response> {
  const { qdrantBaseUrl } = getKnowledgeConfig();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    return await fetch(`${qdrantBaseUrl}${pathname}`, {
      ...init,
      redirect: "error",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(init.headers ?? {}),
      },
    });
  } catch (err) {
    throw new QdrantServiceError(
      `Qdrant (${qdrantBaseUrl}) is unreachable: ${err instanceof Error ? err.message : String(err)}`,
      503
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function checkQdrantHealth(signal?: AbortSignal): Promise<{
  ready: boolean;
  latencyMs: number;
  endpoint: string;
  collectionName: string;
  collectionExists: boolean;
  pointsCount: number | null;
  message: string;
}> {
  const { qdrantBaseUrl, qdrantCollectionName } = getKnowledgeConfig();
  const start = Date.now();

  try {
    const healthRes = await qdrantFetch("/healthz", { method: "GET" }, 2500, signal);
    const latencyMs = Date.now() - start;

    if (!healthRes.ok) {
      return {
        ready: false,
        latencyMs,
        endpoint: qdrantBaseUrl,
        collectionName: qdrantCollectionName,
        collectionExists: false,
        pointsCount: null,
        message: `Qdrant health probe returned HTTP ${healthRes.status}`,
      };
    }

    const colRes = await qdrantFetch(
      `/collections/${encodeURIComponent(qdrantCollectionName)}`,
      { method: "GET" },
      2500,
      signal
    );

    if (colRes.status === 404) {
      return {
        ready: true,
        latencyMs,
        endpoint: qdrantBaseUrl,
        collectionName: qdrantCollectionName,
        collectionExists: false,
        pointsCount: 0,
        message: "Qdrant online (collection will initialize on first document index)",
      };
    }

    if (!colRes.ok) {
      return {
        ready: true,
        latencyMs,
        endpoint: qdrantBaseUrl,
        collectionName: qdrantCollectionName,
        collectionExists: false,
        pointsCount: null,
        message: `Qdrant online (collection status HTTP ${colRes.status})`,
      };
    }

    const colJson = (await colRes.json().catch(() => null)) as {
      result?: { points_count?: number };
    } | null;

    return {
      ready: true,
      latencyMs,
      endpoint: qdrantBaseUrl,
      collectionName: qdrantCollectionName,
      collectionExists: true,
      pointsCount:
        typeof colJson?.result?.points_count === "number"
          ? colJson.result.points_count
          : null,
      message: "Qdrant local vector index online",
    };
  } catch (err) {
    return {
      ready: false,
      latencyMs: Date.now() - start,
      endpoint: qdrantBaseUrl,
      collectionName: qdrantCollectionName,
      collectionExists: false,
      pointsCount: null,
      message:
        err instanceof Error ? err.message : "Qdrant local vector engine offline",
    };
  }
}

export async function ensureQdrantCollection(signal?: AbortSignal): Promise<void> {
  const { qdrantCollectionName, embeddingDimensions } = getKnowledgeConfig();
  const existing = await qdrantFetch(
    `/collections/${encodeURIComponent(qdrantCollectionName)}`,
    { method: "GET" },
    5000,
    signal
  );

  if (existing.status === 200) {
    const parsed = (await existing.json().catch(() => null)) as {
      result?: { config?: { params?: { vectors?: { size?: number } } } };
    } | null;
    const configuredSize = parsed?.result?.config?.params?.vectors?.size;
    if (typeof configuredSize === "number" && configuredSize !== embeddingDimensions) {
      throw new QdrantServiceError(
        `Qdrant collection "${qdrantCollectionName}" has vector size ${configuredSize}, expected ${embeddingDimensions}.`,
        500
      );
    }
    return;
  }

  if (existing.status !== 404) {
    const txt = await existing.text().catch(() => "");
    throw new QdrantServiceError(
      `Failed to inspect Qdrant collection (${existing.status}): ${txt.slice(0, 200)}`,
      502
    );
  }

  const createRes = await qdrantFetch(
    `/collections/${encodeURIComponent(qdrantCollectionName)}`,
    {
      method: "PUT",
      body: JSON.stringify({
        vectors: {
          size: embeddingDimensions,
          distance: "Cosine",
        },
        on_disk_payload: true,
      }),
    },
    10_000,
    signal
  );

  if (!createRes.ok) {
    const txt = await createRes.text().catch(() => "");
    throw new QdrantServiceError(
      `Failed to create Qdrant collection (${createRes.status}): ${txt.slice(0, 200)}`,
      502
    );
  }

  const payloadFields: Array<{ field_name: string; field_schema: string }> = [
    { field_name: "document_id", field_schema: "keyword" },
    { field_name: "version", field_schema: "integer" },
    { field_name: "owner_id", field_schema: "keyword" },
    { field_name: "visibility", field_schema: "keyword" },
    { field_name: "department", field_schema: "keyword" },
  ];

  for (const idx of payloadFields) {
    await qdrantFetch(
      `/collections/${encodeURIComponent(qdrantCollectionName)}/index`,
      {
        method: "PUT",
        body: JSON.stringify(idx),
      },
      5000,
      signal
    ).catch(() => undefined);
  }
}

export async function upsertQdrantDocumentPoints(
  points: QdrantPointInput[],
  signal?: AbortSignal
): Promise<void> {
  if (points.length === 0) return;
  const { qdrantCollectionName } = getKnowledgeConfig();
  await ensureQdrantCollection(signal);

  const res = await qdrantFetch(
    `/collections/${encodeURIComponent(qdrantCollectionName)}/points?wait=true`,
    {
      method: "PUT",
      body: JSON.stringify({ points }),
    },
    30_000,
    signal
  );

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new QdrantServiceError(
      `Failed to upsert points into Qdrant (${res.status}): ${txt.slice(0, 240)}`,
      502
    );
  }
}

export async function updateQdrantDocumentAccessPayload(input: {
  documentId: string;
  visibility: ResourceVisibility;
  department: string | null;
  signal?: AbortSignal;
}): Promise<boolean> {
  const { qdrantCollectionName } = getKnowledgeConfig();
  try {
    const colRes = await qdrantFetch(
      `/collections/${encodeURIComponent(qdrantCollectionName)}`,
      { method: "GET" },
      3000,
      input.signal
    );
    if (colRes.status === 404) {
      return true;
    }

    const res = await qdrantFetch(
      `/collections/${encodeURIComponent(qdrantCollectionName)}/points/payload?wait=true`,
      {
        method: "POST",
        body: JSON.stringify({
          payload: {
            visibility: input.visibility,
            department: input.department,
          },
          filter: {
            must: [
              {
                key: "document_id",
                match: { value: input.documentId },
              },
            ],
          },
        }),
      },
      5000,
      input.signal
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function deleteQdrantDocumentPoints(
  documentId: string,
  signal?: AbortSignal
): Promise<void> {
  const { qdrantCollectionName } = getKnowledgeConfig();
  const colRes = await qdrantFetch(
    `/collections/${encodeURIComponent(qdrantCollectionName)}`,
    { method: "GET" },
    3000,
    signal
  );

  if (colRes.status === 404) {
    return;
  }

  const res = await qdrantFetch(
    `/collections/${encodeURIComponent(qdrantCollectionName)}/points/delete?wait=true`,
    {
      method: "POST",
      body: JSON.stringify({
        filter: {
          must: [
            {
              key: "document_id",
              match: { value: documentId },
            },
          ],
        },
      }),
    },
    10_000,
    signal
  );

  if (!res.ok) {
    const txt = await res.text().catch(() => "");
    throw new QdrantServiceError(
      `Failed to delete Qdrant vectors for document ${documentId} (${res.status}): ${txt.slice(0, 200)}`,
      502
    );
  }
}

export async function searchQdrantAuthorizedPoints(input: {
  vector: number[];
  authorizedDocs: Array<{ documentId: string; version: number }>;
  limit: number;
  signal?: AbortSignal;
}): Promise<QdrantSearchMatch[]> {
  if (input.authorizedDocs.length === 0) {
    return [];
  }

  const { qdrantCollectionName } = getKnowledgeConfig();
  const colRes = await qdrantFetch(
    `/collections/${encodeURIComponent(qdrantCollectionName)}`,
    { method: "GET" },
    2500,
    input.signal
  );
  if (colRes.status === 404) {
    return [];
  }
  if (!colRes.ok) {
    throw new QdrantServiceError(
      `Qdrant collection lookup failed (${colRes.status}).`,
      502
    );
  }

  const shouldClauses = input.authorizedDocs.map((doc) => ({
    must: [
      { key: "document_id", match: { value: doc.documentId } },
      { key: "version", match: { value: doc.version } },
    ],
  }));

  const searchRes = await qdrantFetch(
    `/collections/${encodeURIComponent(qdrantCollectionName)}/points/search`,
    {
      method: "POST",
      body: JSON.stringify({
        vector: input.vector,
        filter: {
          should: shouldClauses,
        },
        limit: input.limit,
        with_payload: true,
        with_vector: false,
      }),
    },
    10_000,
    input.signal
  );

  if (!searchRes.ok) {
    const txt = await searchRes.text().catch(() => "");
    throw new QdrantServiceError(
      `Qdrant similarity search failed (${searchRes.status}): ${txt.slice(0, 240)}`,
      502
    );
  }

  const parsed = (await searchRes.json()) as {
    result?: Array<{
      id: string | number;
      score: number;
      payload?: {
        document_id?: string;
        version?: number;
        chunk_index?: number;
        page_number?: number | null;
        section_title?: string | null;
      };
    }>;
  };

  const results = Array.isArray(parsed.result) ? parsed.result : [];
  return results
    .filter(
      (item) =>
        item.payload &&
        typeof item.payload.document_id === "string" &&
        typeof item.payload.version === "number"
    )
    .map((item) => ({
      pointId: String(item.id),
      score: typeof item.score === "number" ? item.score : 0,
      documentId: item.payload!.document_id!,
      version: item.payload!.version!,
      chunkIndex:
        typeof item.payload!.chunk_index === "number"
          ? item.payload!.chunk_index
          : 0,
      pageNumber:
        typeof item.payload!.page_number === "number"
          ? item.payload!.page_number
          : null,
      sectionTitle:
        typeof item.payload!.section_title === "string"
          ? item.payload!.section_title
          : null,
    }));
}
