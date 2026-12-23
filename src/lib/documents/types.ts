import type { ResourceVisibility } from "@/lib/auth/types";

export type DocumentFileType = "pdf" | "docx" | "txt";

export type DocumentStatus = "pending" | "processing" | "indexed" | "failed";

export type ExtractionStatus =
  | "pending"
  | "extracted"
  | "ocr_unavailable"
  | "failed";

export interface EmbeddingModelConfig {
  id: string;
  name: string;
  filename: string;
  relativePath: string;
  source: string;
  license: string;
  architecture: string;
  quantization: string;
  dimensions: number;
  contextLength: number;
  pooling: string;
  documentPrefix: string;
  queryPrefix: string;
  hardwarePlacement: string;
}

export interface DocumentRecord {
  id: string;
  ownerId: string;
  ownerName?: string;
  title: string;
  filename: string;
  fileType: DocumentFileType;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  storageRelPath: string;
  version: number;
  visibility: ResourceVisibility;
  department: string | null;
  projectId: string | null;
  clientOrgId: string | null;
  status: DocumentStatus;
  extractionStatus: ExtractionStatus;
  errorMessage: string | null;
  pageCount: number | null;
  sectionCount: number | null;
  chunkCount: number;
  embeddingModelId: string | null;
  createdAt: string;
  updatedAt: string;
  indexedAt: string | null;
}

export interface DocumentChunkRecord {
  id: number;
  pointId: string;
  documentId: string;
  version: number;
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  content: string;
  charCount: number;
  tokenEstimate: number;
  embeddingModelId: string;
  createdAt: string;
}

export interface DocumentCitation {
  documentId: string;
  documentTitle: string;
  filename: string;
  version: number;
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  score: number;
  excerpt: string;
}

export interface RetrievedDocumentPassage {
  chunkId: number;
  pointId: string;
  documentId: string;
  documentTitle: string;
  filename: string;
  fileType: DocumentFileType;
  version: number;
  chunkIndex: number;
  pageNumber: number | null;
  sectionTitle: string | null;
  content: string;
  score: number;
  excerpt: string;
  visibility: ResourceVisibility;
  ownerId: string;
}

export interface WorkerHeartbeatStatus {
  workerId: string | null;
  status: "idle" | "processing" | "stopped" | "offline";
  currentJobId: number | null;
  lastHeartbeatAt: string | null;
  stale: boolean;
  queuedJobs: number;
  processingJobs: number;
}

export interface KnowledgeClusterHealth {
  qdrant: {
    ready: boolean;
    latencyMs: number;
    endpoint: string;
    collectionName: string;
    collectionExists: boolean;
    pointsCount: number | null;
    message: string;
  };
  embeddings: {
    ready: boolean;
    latencyMs: number;
    endpoint: string;
    modelId: string;
    modelName: string;
    configuredDimensions: number;
    filePresent: boolean;
    modelPath: string;
    message: string;
  };
  worker: WorkerHeartbeatStatus;
  storagePath: string;
  checkedAt: string;
}
