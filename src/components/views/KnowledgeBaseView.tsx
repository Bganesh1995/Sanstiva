"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Building2,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  Download,
  Eye,
  FileText,
  Globe,
  HardDrive,
  Lock,
  RefreshCw,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Trash2,
  UploadCloud,
  UserPlus,
  X,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import type {
  GrantPermission,
  ResourceGrantRecord,
  ResourceVisibility,
} from "@/lib/auth/types";
import type {
  DocumentChunkRecord,
  DocumentRecord,
  RetrievedDocumentPassage,
} from "@/lib/documents/types";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function VisibilityChip({ visibility }: { visibility: ResourceVisibility }) {
  if (visibility === "shared") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-[10px] text-emerald-300 font-semibold uppercase">
        <Globe className="w-3 h-3" />
        Shared
      </span>
    );
  }
  if (visibility === "department") {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-[10px] text-amber-300 font-semibold uppercase">
        <Building2 className="w-3 h-3" />
        Dept
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] text-slate-300 font-semibold uppercase">
      <Lock className="w-3 h-3" />
      Private
    </span>
  );
}

function DocumentStatusBadge({ doc }: { doc: DocumentRecord }) {
  if (doc.status === "indexed") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[11px] font-semibold text-emerald-300">
        <CheckCircle2 className="w-3 h-3" />
        Indexed ({doc.chunkCount} chunks)
      </span>
    );
  }
  if (doc.status === "processing") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-[11px] font-semibold text-cyan-300">
        <RefreshCw className="w-3 h-3 animate-spin" />
        Processing
      </span>
    );
  }
  if (doc.status === "pending") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-[11px] font-semibold text-amber-300">
        <Clock className="w-3 h-3" />
        Pending Worker
      </span>
    );
  }
  if (doc.extractionStatus === "ocr_unavailable") {
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/10 border border-rose-500/30 text-[11px] font-semibold text-rose-300">
        <AlertTriangle className="w-3 h-3" />
        OCR Unavailable (Scanned PDF)
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/10 border border-rose-500/30 text-[11px] font-semibold text-rose-300">
      <AlertTriangle className="w-3 h-3" />
      Failed
    </span>
  );
}

export const KnowledgeBaseView: React.FC = () => {
  const {
    currentUser,
    authorizedFetch,
    documents,
    documentsLoading,
    knowledgeHealth,
    refreshDocuments,
    employeeDirectory,
    addResourceGrant,
    removeResourceGrantItem,
    setUseKnowledgeGrounding,
    setSelectedKnowledgeDocIds,
    setSelectedPromptRole,
    sendChatMessage,
    setActiveTab,
    isStreaming,
  } = useDashboard();

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [uploadVisibility, setUploadVisibility] =
    useState<ResourceVisibility>("private");
  const [uploading, setUploading] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<{
    type: "ok" | "err";
    text: string;
  } | null>(null);

  const [retrievalQuery, setRetrievalQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchStats, setSearchStats] = useState<{
    authorizedDocumentCount: number;
    executed: boolean;
  }>({ authorizedDocumentCount: 0, executed: false });
  const [searchPassages, setSearchPassages] = useState<RetrievedDocumentPassage[]>([]);

  const [inspectedDoc, setInspectedDoc] = useState<DocumentRecord | null>(null);
  const [inspectedChunks, setInspectedChunks] = useState<DocumentChunkRecord[]>([]);
  const [inspectedGrants, setInspectedGrants] = useState<ResourceGrantRecord[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [granteeType, setGranteeType] = useState<
    "employee" | "group" | "department"
  >("employee");
  const [granteeId, setGranteeId] = useState("");
  const [grantPermission, setGrantPermission] =
    useState<GrantPermission>("read");
  const [grantNotice, setGrantNotice] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [filterText, setFilterText] = useState("");

  // Poll automatically while any document job is pending/processing
  useEffect(() => {
    const hasInFlight =
      documents.some((d) => d.status === "pending" || d.status === "processing") ||
      (knowledgeHealth?.worker.queuedJobs ?? 0) > 0 ||
      (knowledgeHealth?.worker.processingJobs ?? 0) > 0;
    if (!hasInFlight) return;

    const timer = setInterval(() => {
      void refreshDocuments();
    }, 2000);
    return () => clearInterval(timer);
  }, [documents, knowledgeHealth, refreshDocuments]);

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setUploadNotice({
        type: "err",
        text: "Select a .pdf, .docx, or .txt file first.",
      });
      return;
    }

    setUploading(true);
    setUploadNotice(null);

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      if (uploadTitle.trim()) {
        formData.append("title", uploadTitle.trim());
      }
      formData.append("visibility", uploadVisibility);

      const res = await authorizedFetch("/api/documents", {
        method: "POST",
        body: formData,
      });

      const payload = (await res.json()) as {
        document?: DocumentRecord;
        jobId?: number;
        error?: string;
      };

      if (!res.ok || !payload.document) {
        setUploadNotice({
          type: "err",
          text: payload.error || `Upload failed (HTTP ${res.status}).`,
        });
        return;
      }

      setUploadNotice({
        type: "ok",
        text: `Queued "${payload.document.title}" (job #${payload.jobId ?? "?"}). Worker will extract and index local embeddings into Qdrant.`,
      });
      setSelectedFile(null);
      setUploadTitle("");
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
      await refreshDocuments();
    } catch (err) {
      setUploadNotice({
        type: "err",
        text: err instanceof Error ? err.message : "Upload failed.",
      });
    } finally {
      setUploading(false);
    }
  };

  const handleVectorSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const q = retrievalQuery.trim();
    if (!q) return;

    setSearching(true);
    setSearchError(null);
    try {
      const res = await authorizedFetch("/api/documents/retrieve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q, topK: 5, minScore: 0.2 }),
      });
      const payload = (await res.json()) as {
        passages?: RetrievedDocumentPassage[];
        authorizedDocumentCount?: number;
        error?: string;
      };
      if (!res.ok) {
        setSearchError(payload.error || `Retrieval failed (HTTP ${res.status}).`);
        setSearchPassages([]);
        return;
      }
      setSearchPassages(Array.isArray(payload.passages) ? payload.passages : []);
      setSearchStats({
        authorizedDocumentCount: payload.authorizedDocumentCount ?? 0,
        executed: true,
      });
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "Vector retrieval error.");
    } finally {
      setSearching(false);
    }
  };

  const handleAskGroundedAI = (docIds?: string[]) => {
    const q = retrievalQuery.trim();
    if (!q && (!docIds || docIds.length === 0)) return;
    setUseKnowledgeGrounding(true);
    setSelectedPromptRole("knowledge");
    setSelectedKnowledgeDocIds(docIds ?? []);
    setActiveTab("chat");

    if (q && !isStreaming) {
      void sendChatMessage(q, undefined, "Knowledge Agent", {
        forceNewConversation: true,
        promptRole: "knowledge",
        useKnowledgeBase: true,
        documentIds: docIds,
      });
    }
  };

  const openDocumentInspect = async (docId: string) => {
    setDetailLoading(true);
    setDetailError(null);
    setGrantNotice(null);
    try {
      const res = await authorizedFetch(`/api/documents/${docId}`);
      const payload = (await res.json()) as {
        document?: DocumentRecord;
        chunks?: DocumentChunkRecord[];
        grants?: ResourceGrantRecord[];
        error?: string;
      };
      if (!res.ok || !payload.document) {
        setDetailError(payload.error || `Failed to inspect document (HTTP ${res.status}).`);
        return;
      }
      setInspectedDoc(payload.document);
      setInspectedChunks(payload.chunks ?? []);
      setInspectedGrants(payload.grants ?? []);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Inspect failed.");
    } finally {
      setDetailLoading(false);
    }
  };

  const handleVisibilityChange = async (
    docId: string,
    nextVisibility: ResourceVisibility
  ) => {
    setGrantNotice(null);
    const res = await authorizedFetch(`/api/documents/${docId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ visibility: nextVisibility }),
    });
    const payload = (await res.json()) as {
      document?: DocumentRecord;
      error?: string;
    };
    if (!res.ok || !payload.document) {
      setGrantNotice(payload.error || `Update failed (HTTP ${res.status}).`);
      return;
    }
    setInspectedDoc(payload.document);
    setGrantNotice(
      `Visibility updated to "${nextVisibility}". Takes effect immediately without re-embedding.`
    );
    await refreshDocuments();
  };

  const handleGrantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inspectedDoc || !granteeId.trim()) return;
    setGrantNotice(null);
    const res = await addResourceGrant("document", inspectedDoc.id, {
      granteeType,
      granteeId: granteeId.trim(),
      permission: grantPermission,
    });
    if (!res.ok) {
      setGrantNotice(res.error || "Failed to add grant.");
      return;
    }
    setGranteeId("");
    setGrantNotice(
      "Access grant added. Takes effect immediately on next retrieval."
    );
    await openDocumentInspect(inspectedDoc.id);
    await refreshDocuments();
  };

  const handleRevokeGrant = async (grantId: number) => {
    if (!inspectedDoc) return;
    setGrantNotice(null);
    const res = await removeResourceGrantItem(
      "document",
      inspectedDoc.id,
      grantId
    );
    if (!res.ok) {
      setGrantNotice(res.error || "Failed to revoke grant.");
      return;
    }
    setGrantNotice(
      "Grant revoked cleanly in PostgreSQL without re-embedding Qdrant vectors."
    );
    await openDocumentInspect(inspectedDoc.id);
    await refreshDocuments();
  };

  const handleDeleteDocument = async (docId: string) => {
    setDeletingId(docId);
    setDetailError(null);
    try {
      const res = await authorizedFetch(`/api/documents/${docId}`, {
        method: "DELETE",
      });
      const payload = (await res.json()) as { error?: string };
      if (!res.ok) {
        setDetailError(payload.error || `Delete failed (HTTP ${res.status}).`);
        return;
      }
      if (inspectedDoc?.id === docId) {
        setInspectedDoc(null);
        setInspectedChunks([]);
        setInspectedGrants([]);
      }
      setConfirmDeleteId(null);
      await refreshDocuments();
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Delete failed.");
    } finally {
      setDeletingId(null);
    }
  };

  const filteredDocuments = documents.filter((d) => {
    const needle = filterText.trim().toLowerCase();
    if (!needle) return true;
    return (
      d.title.toLowerCase().includes(needle) ||
      d.filename.toLowerCase().includes(needle) ||
      d.status.toLowerCase().includes(needle) ||
      (d.ownerName ?? "").toLowerCase().includes(needle)
    );
  });

  const indexedCount = documents.filter((d) => d.status === "indexed").length;

  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6 animate-fade-in">
      {/* Header & Live Infrastructure Strip */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <Database className="w-6 h-6 text-emerald-400" />
            Internal Knowledge Base &amp; Qdrant RAG
          </h2>
          <p className="text-xs text-slate-400 mt-1">
            Permission-checked local ingestion for PDF, DOCX, and TXT using CPU-only{" "}
            <span className="text-cyan-300 font-semibold">
              {knowledgeHealth?.embeddings.modelId || "nomic-embed-text-v1.5"}
            </span>{" "}
            ({knowledgeHealth?.embeddings.configuredDimensions ?? 768}d) &amp; Qdrant on{" "}
            <span className="text-slate-300">127.0.0.1</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium ${
              knowledgeHealth?.qdrant.ready
                ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300"
                : "bg-rose-500/10 border-rose-500/25 text-rose-300"
            }`}
            title={knowledgeHealth?.qdrant.message}
          >
            <HardDrive className="w-3.5 h-3.5" />
            <span>
              Qdrant:{" "}
              {knowledgeHealth?.qdrant.ready
                ? `Online (${knowledgeHealth.qdrant.pointsCount ?? 0} pts)`
                : "Offline"}
            </span>
          </div>

          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium ${
              knowledgeHealth?.embeddings.ready
                ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-300"
                : "bg-rose-500/10 border-rose-500/25 text-rose-300"
            }`}
            title={knowledgeHealth?.embeddings.message}
          >
            <Cpu className="w-3.5 h-3.5" />
            <span>
              Embeddings: {knowledgeHealth?.embeddings.ready ? "Online" : "Offline"}
            </span>
          </div>

          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-medium ${
              knowledgeHealth?.worker.status !== "offline"
                ? "bg-cyan-500/10 border-cyan-500/25 text-cyan-300"
                : "bg-amber-500/10 border-amber-500/25 text-amber-300"
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            <span>
              Worker: {knowledgeHealth?.worker.status ?? "checking"}
              {(knowledgeHealth?.worker.queuedJobs ?? 0) > 0
                ? ` (${knowledgeHealth?.worker.queuedJobs} queued)`
                : ""}
            </span>
          </div>

          <button
            type="button"
            onClick={() => void refreshDocuments()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 transition-colors"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${documentsLoading ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Top Row: Real Upload + Authorized Vector Search */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Real Upload Form */}
        <form
          onSubmit={handleUploadSubmit}
          className="rounded-2xl bg-[#0D1322] border border-[#18243E] p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <UploadCloud className="w-4 h-4 text-cyan-400" />
              Upload &amp; Index Internal Document
            </h3>
            <span className="text-[11px] text-slate-400">
              .pdf, .docx, .txt • max 15 MiB
            </span>
          </div>

          <div className="space-y-3">
            <input
              ref={fileInputRef}
              type="file"
              accept=".pdf,.docx,.txt"
              onChange={(e) => {
                const file = e.target.files?.[0] ?? null;
                setSelectedFile(file);
                if (file && !uploadTitle.trim()) {
                  setUploadTitle(file.name.replace(/\.[^.]+$/, ""));
                }
              }}
              className="block w-full text-xs text-slate-300 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-cyan-500/15 file:text-cyan-300 hover:file:bg-cyan-500/25 bg-[#080C14] border border-slate-800 rounded-xl p-2"
            />

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                type="text"
                value={uploadTitle}
                onChange={(e) => setUploadTitle(e.target.value)}
                placeholder="Document title (optional)"
                className="px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none"
              />

              <select
                value={uploadVisibility}
                onChange={(e) =>
                  setUploadVisibility(e.target.value as ResourceVisibility)
                }
                className="px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-slate-200 focus:border-cyan-500 focus:outline-none"
              >
                <option value="private">Private (Owner + Explicit Grants)</option>
                <option value="department">
                  Department ({currentUser?.department || "My Department"})
                </option>
                <option value="shared">Shared (All Authenticated Employees)</option>
              </select>
            </div>
          </div>

          {uploadNotice && (
            <div
              className={`px-3 py-2 rounded-xl border text-xs ${
                uploadNotice.type === "ok"
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                  : "bg-rose-500/10 border-rose-500/30 text-rose-300"
              }`}
            >
              {uploadNotice.text}
            </div>
          )}

          <div className="flex items-center justify-between pt-1">
            <span className="text-[11px] text-slate-400">
              Scanned image-only PDFs are detected honestly as{" "}
              <code className="text-slate-300">ocr_unavailable</code>.
            </span>
            <button
              type="submit"
              disabled={uploading || !selectedFile}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-slate-950 font-bold text-xs transition-colors"
            >
              <UploadCloud className="w-3.5 h-3.5" />
              <span>{uploading ? "Uploading..." : "Upload & Queue"}</span>
            </button>
          </div>
        </form>

        {/* Live Semantic Search + Grounded AI Q&A */}
        <div className="rounded-2xl bg-[#0D1322] border border-[#18243E] p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Search className="w-4 h-4 text-emerald-400" />
              Permission-Filtered Retrieval &amp; Grounded AI
            </h3>
            <span className="text-[11px] text-slate-400">
              {indexedCount} indexed doc(s) accessible
            </span>
          </div>

          <form onSubmit={handleVectorSearch} className="space-y-3">
            <input
              type="text"
              value={retrievalQuery}
              onChange={(e) => setRetrievalQuery(e.target.value)}
              placeholder="Ask a company policy or engineering question..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white placeholder-slate-500 focus:border-emerald-500 focus:outline-none"
            />

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={searching || !retrievalQuery.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 disabled:opacity-40 border border-emerald-500/35 text-xs font-semibold text-emerald-200 transition-colors"
              >
                <Search className="w-3.5 h-3.5" />
                <span>{searching ? "Searching..." : "Search Qdrant Passages"}</span>
              </button>

              <button
                type="button"
                disabled={!retrievalQuery.trim() || isStreaming}
                onClick={() => handleAskGroundedAI()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 disabled:opacity-40 text-xs font-bold text-slate-950 transition-colors"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Ask Knowledge AI (With Citations)</span>
              </button>
            </div>
          </form>

          {searchError && (
            <div className="px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {searchError}
            </div>
          )}

          {searchStats.executed && !searchError && (
            <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
              <div className="text-[11px] text-slate-400">
                Searched {searchStats.authorizedDocumentCount} authorized indexed
                document(s) • Found{" "}
                <strong className="text-slate-200">{searchPassages.length}</strong>{" "}
                supporting passage(s)
              </div>

              {searchPassages.length === 0 ? (
                <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-amber-300">
                  No authorized passages matched this query cleanly. Grounded Knowledge
                  AI will answer with insufficient evidence instead of guessing.
                </div>
              ) : (
                searchPassages.map((p) => (
                  <div
                    key={p.pointId}
                    className="p-3 rounded-xl bg-[#080C14] border border-slate-800 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="font-semibold text-emerald-300 truncate">
                        {p.documentTitle} (v{p.version} •{" "}
                        {p.pageNumber !== null
                          ? `Page ${p.pageNumber}`
                          : p.sectionTitle || `Chunk ${p.chunkIndex + 1}`}
                        )
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-mono text-[10px]">
                        score {p.score.toFixed(3)}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-300 leading-relaxed line-clamp-3">
                      {p.excerpt}
                    </p>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>

      {/* Document Inventory & Inspector Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Document List */}
        <div className="lg:col-span-2 rounded-2xl bg-[#0D1322] border border-[#18243E] p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <BookOpen className="w-4 h-4 text-cyan-400" />
              Accessible Documents ({filteredDocuments.length})
            </h3>
            <input
              type="text"
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="Filter by title, filename, status..."
              className="px-3 py-1.5 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white placeholder-slate-500 focus:border-cyan-500 focus:outline-none sm:w-64"
            />
          </div>

          {filteredDocuments.length === 0 ? (
            <div className="py-12 text-center border border-dashed border-slate-800 rounded-xl space-y-2">
              <FileText className="w-8 h-8 text-slate-600 mx-auto" />
              <p className="text-xs text-slate-400">
                No accessible documents yet. Upload a PDF, DOCX, or TXT above to start
                indexing.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {filteredDocuments.map((doc) => {
                const isSelected = inspectedDoc?.id === doc.id;
                const isConfirming = confirmDeleteId === doc.id;
                return (
                  <div
                    key={doc.id}
                    className={`p-4 rounded-xl border transition-colors ${
                      isSelected
                        ? "bg-[#11192E] border-cyan-500/40"
                        : "bg-[#080C14] border-slate-800/80 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[10px] font-bold uppercase text-cyan-300">
                            {doc.fileType}
                          </span>
                          <h4 className="text-sm font-bold text-white truncate">
                            {doc.title}
                          </h4>
                          <VisibilityChip visibility={doc.visibility} />
                          <DocumentStatusBadge doc={doc} />
                        </div>

                        <p className="text-[11px] text-slate-400">
                          File: <span className="text-slate-300">{doc.filename}</span>{" "}
                          ({formatBytes(doc.sizeBytes)}) • Version{" "}
                          <span className="text-slate-200">v{doc.version}</span> • Owner:{" "}
                          <span className="text-slate-300">
                            {doc.ownerName || doc.ownerId}
                          </span>
                          {doc.pageCount !== null ? ` • ${doc.pageCount} page(s)` : ""}
                        </p>

                        {doc.errorMessage && (
                          <p className="text-[11px] text-rose-300 mt-1">
                            {doc.errorMessage}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => void openDocumentInspect(doc.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] font-medium text-slate-200"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Inspect / Access</span>
                        </button>

                        {doc.status === "indexed" && (
                          <button
                            type="button"
                            onClick={() => {
                              setUseKnowledgeGrounding(true);
                              setSelectedPromptRole("knowledge");
                              setSelectedKnowledgeDocIds([doc.id]);
                              setActiveTab("chat");
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-[11px] font-semibold text-emerald-300"
                          >
                            <Send className="w-3 h-3" />
                            <span>Chat With Doc</span>
                          </button>
                        )}

                        {doc.ownerId === currentUser?.id &&
                          (isConfirming ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={deletingId === doc.id}
                                onClick={() => void handleDeleteDocument(doc.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 text-[11px] font-bold text-white"
                              >
                                {deletingId === doc.id ? "Deleting..." : "Confirm Delete"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="p-1.5 rounded-lg bg-slate-800 text-slate-300 hover:text-white"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(doc.id)}
                              className="p-1.5 rounded-lg bg-slate-900 hover:bg-rose-950/60 border border-slate-800 hover:border-rose-500/40 text-slate-400 hover:text-rose-300"
                              title="Delete document and Qdrant index"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          ))}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Panel: Selected Document Inspector & Instant ACL Management */}
        <div className="rounded-2xl bg-[#0D1322] border border-[#18243E] p-5 space-y-4">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Share2 className="w-4 h-4 text-purple-400" />
            Document Inspector &amp; ACL
          </h3>

          {detailError && (
            <div className="px-3 py-2 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {detailError}
            </div>
          )}

          {detailLoading ? (
            <p className="text-xs text-slate-400">Loading document details...</p>
          ) : !inspectedDoc ? (
            <div className="py-10 text-center border border-dashed border-slate-800 rounded-xl text-xs text-slate-500 px-4">
              Select <strong>Inspect / Access</strong> on any document to view indexed
              chunks, download the original, or manage access grants.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold text-white">
                      {inspectedDoc.title}
                    </div>
                    <div className="text-[10px] text-slate-400 font-mono">
                      {inspectedDoc.id} • v{inspectedDoc.version}
                    </div>
                  </div>
                  <a
                    href={`/api/documents/${inspectedDoc.id}?download=1`}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 text-[10px] font-semibold text-cyan-300"
                  >
                    <Download className="w-3 h-3" />
                    <span>Original</span>
                  </a>
                </div>

                {/* Visibility Toggle (instant zero-reembedding effect) */}
                {(currentUser?.id === inspectedDoc.ownerId ||
                  inspectedGrants.some(
                    (g) => g.granteeId === currentUser?.id && g.permission === "admin"
                  )) && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-2">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-slate-400">Visibility</span>
                      <select
                        value={inspectedDoc.visibility}
                        onChange={(e) =>
                          void handleVisibilityChange(
                            inspectedDoc.id,
                            e.target.value as ResourceVisibility
                          )
                        }
                        className="px-2 py-1 rounded bg-[#0D1322] border border-slate-700 text-[11px] text-white"
                      >
                        <option value="private">Private</option>
                        <option value="department">Department</option>
                        <option value="shared">Shared</option>
                      </select>
                    </div>

                    <form onSubmit={handleGrantSubmit} className="space-y-2">
                      <div className="flex gap-1.5">
                        <select
                          value={granteeType}
                          onChange={(e) =>
                            setGranteeType(
                              e.target.value as "employee" | "group" | "department"
                            )
                          }
                          className="px-2 py-1 rounded bg-[#0D1322] border border-slate-700 text-[11px] text-slate-200"
                        >
                          <option value="employee">Employee</option>
                          <option value="department">Department</option>
                          <option value="group">Group</option>
                        </select>

                        {granteeType === "employee" &&
                        employeeDirectory.length > 0 ? (
                          <select
                            value={granteeId}
                            onChange={(e) => setGranteeId(e.target.value)}
                            className="flex-1 px-2 py-1 rounded bg-[#0D1322] border border-slate-700 text-[11px] text-white min-w-0"
                          >
                            <option value="">Select employee...</option>
                            {employeeDirectory
                              .filter((emp) => emp.id !== currentUser?.id)
                              .map((emp) => (
                                <option key={emp.id} value={emp.id}>
                                  {emp.displayName} ({emp.department})
                                </option>
                              ))}
                          </select>
                        ) : (
                          <input
                            type="text"
                            value={granteeId}
                            onChange={(e) => setGranteeId(e.target.value)}
                            placeholder="Grantee ID / dept / group"
                            className="flex-1 px-2 py-1 rounded bg-[#0D1322] border border-slate-700 text-[11px] text-white min-w-0"
                          />
                        )}
                      </div>

                      <div className="flex gap-1.5">
                        <select
                          value={grantPermission}
                          onChange={(e) =>
                            setGrantPermission(e.target.value as GrantPermission)
                          }
                          className="px-2 py-1 rounded bg-[#0D1322] border border-slate-700 text-[11px] text-slate-200"
                        >
                          <option value="read">read</option>
                          <option value="write">write</option>
                          <option value="admin">admin</option>
                        </select>

                        <button
                          type="submit"
                          disabled={!granteeId.trim()}
                          className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1 rounded bg-purple-500/20 hover:bg-purple-500/30 disabled:opacity-40 border border-purple-500/35 text-[11px] font-semibold text-purple-200"
                        >
                          <UserPlus className="w-3 h-3" />
                          <span>Grant Access</span>
                        </button>
                      </div>
                    </form>
                  </div>
                )}

                {inspectedGrants.length > 0 && (
                  <div className="pt-2 border-t border-slate-800/80 space-y-1.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                      Active Explicit Grants
                    </div>
                    {inspectedGrants.map((g) => (
                      <div
                        key={g.id}
                        className="flex items-center justify-between px-2 py-1 rounded bg-[#0D1322] border border-slate-800 text-[11px]"
                      >
                        <span className="text-slate-200 truncate">
                          {g.granteeType}:{g.granteeId} ({g.permission})
                        </span>
                        <button
                          type="button"
                          onClick={() => void handleRevokeGrant(g.id)}
                          className="text-rose-400 hover:text-rose-300 text-[10px] font-semibold ml-2"
                        >
                          Revoke
                        </button>
                      </div>
                    ))}
                  </div>
                )}

                {grantNotice && (
                  <div className="text-[11px] text-cyan-300 pt-1">
                    {grantNotice}
                  </div>
                )}
              </div>

              {/* Indexed Chunks Preview */}
              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                  Indexed Chunks ({inspectedChunks.length})
                </div>
                {inspectedChunks.length === 0 ? (
                  <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800 text-[11px] text-slate-500">
                    No indexed chunks available for this document yet.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-72 overflow-y-auto pr-1">
                    {inspectedChunks.map((chunk) => (
                      <div
                        key={chunk.id}
                        className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800 space-y-1"
                      >
                        <div className="flex items-center justify-between text-[10px] text-cyan-300 font-semibold">
                          <span>
                            Chunk #{chunk.chunkIndex + 1} •{" "}
                            {chunk.pageNumber !== null
                              ? `Page ${chunk.pageNumber}`
                              : chunk.sectionTitle || "Section"}
                          </span>
                          <span className="text-slate-500">
                            ~{chunk.tokenEstimate} tok
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-300 line-clamp-4 whitespace-pre-wrap">
                          {chunk.content}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
