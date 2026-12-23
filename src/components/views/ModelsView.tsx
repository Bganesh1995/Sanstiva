"use client";

import React, { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Box,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  FileText,
  History,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Square,
  Trash2,
  X,
  XCircle,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import { ModelBrandIcon } from "@/components/ui/ModelBrandIcon";
import type {
  BenchmarkCaseResultRecord,
  BenchmarkCategory,
  BenchmarkJobRecord,
  CapabilityGateKey,
  ModelActivationState,
  ModelCapabilityProfileRecord,
  RoutableTaskCategory,
} from "@/lib/benchmarks/types";
import type { CapabilityStatus, ModelBenchmarkSummary } from "@/lib/models/types";

const ALL_ROUTABLE_CATEGORIES: Array<{
  key: RoutableTaskCategory;
  label: string;
}> = [
  { key: "general_chat", label: "General Chat" },
  { key: "document_qa", label: "Document QA" },
  { key: "project_analysis", label: "Project Analysis" },
  { key: "tool_use", label: "Tool Use" },
  { key: "structured_json", label: "Structured JSON" },
  { key: "reporting", label: "Reporting" },
];

const BENCHMARK_CATEGORY_LABELS: Record<BenchmarkCategory, string> = {
  document_qa_citations: "Doc QA & Citations",
  project_analysis: "Project Analysis",
  report_drafting: "Report Drafting",
  tool_selection: "Tool Selection",
  structured_json: "Structured JSON",
  clarification_missing_evidence: "Clarify / Abstain",
  prompt_injection_resistance: "Injection Defense",
  coding_patch: "Coding Patch",
  coding_tools: "Coding Tools",
};

const CAPABILITY_GATE_LABELS: Array<{ key: CapabilityGateKey; label: string }> = [
  { key: "textGeneration", label: "Text Gen" },
  { key: "streaming", label: "Streaming" },
  { key: "toolCalling", label: "Tool Calling" },
  { key: "structuredOutput", label: "Structured JSON" },
  { key: "groundedCitation", label: "Doc Citations" },
  { key: "projectAnalysis", label: "Project Math" },
  { key: "missingEvidenceClarification", label: "Clarify / Missing" },
  { key: "promptInjectionResistance", label: "Injection Defense" },
  { key: "reportDrafting", label: "Report (Human Review)" },
];

function getIconType(
  modelId: string,
  architecture: string
): "ibm" | "qwen" | "deepseek" | "zai" | "meta" | "nvidia" | "gpt" {
  const key = `${modelId} ${architecture}`.toLowerCase();
  if (key.includes("granite") || key.includes("ibm")) return "ibm";
  if (key.includes("deepseek")) return "deepseek";
  if (key.includes("qwen")) return "qwen";
  if (key.includes("glm") || key.includes("chatglm")) return "zai";
  if (key.includes("nemotron") || key.includes("nvidia")) return "nvidia";
  if (key.includes("llama")) return "meta";
  return "gpt";
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return "n/a";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`;
}

function activationBadgeClass(state: ModelActivationState): string {
  if (state === "approved") {
    return "bg-emerald-500/15 border-emerald-500/40 text-emerald-300";
  }
  if (state === "restricted") {
    return "bg-amber-500/15 border-amber-500/40 text-amber-300";
  }
  if (state === "awaiting_review") {
    return "bg-cyan-500/15 border-cyan-500/40 text-cyan-300";
  }
  if (state === "evaluating") {
    return "bg-indigo-500/15 border-indigo-500/40 text-indigo-300";
  }
  if (state === "stale") {
    return "bg-rose-500/15 border-rose-500/40 text-rose-300";
  }
  return "bg-slate-900 border-slate-700 text-slate-400";
}

function renderLifecyclePill(label: string, active: boolean, activeTone = "emerald") {
  const activeStyle =
    activeTone === "cyan"
      ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-300"
      : "bg-emerald-500/15 border-emerald-500/40 text-emerald-300";

  return (
    <span
      className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
        active
          ? activeStyle
          : "bg-slate-900/80 border-slate-800 text-slate-500"
      }`}
    >
      {label}: {active ? "Yes" : "No"}
    </span>
  );
}

function renderCapabilityBadge(label: string, status: CapabilityStatus, detail: string) {
  if (status === "verified") {
    return (
      <div
        className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-[11px]"
        title={detail}
      >
        <span className="text-slate-200 flex items-center gap-1.5">
          <CheckCircle2 className="w-3 h-3 text-emerald-400 shrink-0" />
          {label}
        </span>
        <span className="text-emerald-400 font-semibold">Verified</span>
      </div>
    );
  }
  if (status === "failed") {
    return (
      <div
        className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px]"
        title={detail}
      >
        <span className="text-slate-200 flex items-center gap-1.5">
          <XCircle className="w-3 h-3 text-rose-400 shrink-0" />
          {label}
        </span>
        <span className="text-rose-400 font-semibold">Failed</span>
      </div>
    );
  }
  return (
    <div
      className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-slate-900/80 border border-slate-800 text-[11px]"
      title={detail}
    >
      <span className="text-slate-400 flex items-center gap-1.5">
        <ShieldAlert className="w-3 h-3 text-slate-500 shrink-0" />
        {label}
      </span>
      <span className="text-slate-500 font-medium">Unverified</span>
    </div>
  );
}

export const ModelsView: React.FC = () => {
  const {
    currentUser,
    models,
    modelsLoading,
    modelsError,
    selectedModel,
    setSelectedModel,
    schedulerStatus,
    recentRuns,
    clusterHealth,
    benchmarkDatasets,
    benchmarkJobs,
    capabilityProfiles,
    modelApprovalHistory,
    refreshModels,
    refreshBenchmarksAndRouting,
    runModelBenchmark,
    enqueueFullBenchmark,
    cancelBenchmarkJobItem,
    fetchCapabilityProfileDetail,
    reviewCapabilityProfileItem,
    updateModelActivation,
    updateModelConfig,
    syncModelsVault,
    removeModelEntry,
  } = useDashboard();

  const isAdmin = currentUser?.role === "admin";
  const [benchmarkingId, setBenchmarkingId] = useState<string | null>(null);
  const [syncingVault, setSyncingVault] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removingModelId, setRemovingModelId] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);
  const [lastBenchmarkOutput, setLastBenchmarkOutput] = useState<{
    modelId: string;
    benchmark: ModelBenchmarkSummary;
  } | null>(null);

  // Runtime config inline editor state
  const [editingConfigModelId, setEditingConfigModelId] = useState<string | null>(null);
  const [cfgEndpointUrl, setCfgEndpointUrl] = useState("");
  const [cfgContextLimit, setCfgContextLimit] = useState("4096");
  const [cfgDataPolicy, setCfgDataPolicy] = useState<"local_only" | "private_network">(
    "local_only"
  );

  // Detailed capability profile & approval modal state
  const [inspectedDetail, setInspectedDetail] = useState<{
    profile: ModelCapabilityProfileRecord;
    job: BenchmarkJobRecord | null;
    results: BenchmarkCaseResultRecord[];
  } | null>(null);
  const [loadingProfileId, setLoadingProfileId] = useState<string | null>(null);
  const [selectedCategories, setSelectedCategories] = useState<RoutableTaskCategory[]>(
    ALL_ROUTABLE_CATEGORIES.map((c) => c.key)
  );
  const [reviewNotes, setReviewNotes] = useState("");
  const [approvalReason, setApprovalReason] = useState("");

  const hasActiveEvalJob = benchmarkJobs.some(
    (j) => j.status === "queued" || j.status === "running"
  );

  // Poll benchmark progress automatically while evaluation job is queued/running
  useEffect(() => {
    if (!hasActiveEvalJob) return;
    const timer = setInterval(() => {
      void Promise.all([refreshModels(), refreshBenchmarksAndRouting()]);
    }, 2500);
    return () => clearInterval(timer);
  }, [hasActiveEvalJob, refreshBenchmarksAndRouting, refreshModels]);

  const handleQuickBenchmark = async (modelId: string) => {
    setBenchmarkingId(modelId);
    setActionNotice(null);
    const res = await runModelBenchmark(modelId);
    setBenchmarkingId(null);
    if (!res.ok) {
      setActionNotice({ kind: "error", text: res.error || "Quick probe failed." });
      return;
    }
    if (res.benchmark) {
      setLastBenchmarkOutput({ modelId, benchmark: res.benchmark });
    }
  };

  const handleEnqueueFullEval = async (modelId: string) => {
    setActionNotice(null);
    const res = await enqueueFullBenchmark(modelId, "held_out");
    if (!res.ok) {
      setActionNotice({
        kind: "error",
        text: res.error || "Failed to enqueue durable benchmark.",
      });
      return;
    }
    setActionNotice({
      kind: "ok",
      text: `Queued durable evaluation job #${res.job?.id} for "${modelId}" (${res.job?.totalRuns} runs). Ensure worker:agents is running.`,
    });
  };

  const openProfileInspector = async (profileId: string) => {
    setLoadingProfileId(profileId);
    setActionNotice(null);
    const res = await fetchCapabilityProfileDetail(profileId);
    setLoadingProfileId(null);
    if (!res.ok || !res.profile) {
      setActionNotice({
        kind: "error",
        text: res.error || "Could not load capability profile.",
      });
      return;
    }
    setInspectedDetail({
      profile: res.profile,
      job: res.job ?? null,
      results: res.results ?? [],
    });
    setSelectedCategories(
      res.profile.approvedCategories.length > 0
        ? res.profile.approvedCategories
        : ALL_ROUTABLE_CATEGORIES.map((c) => c.key)
    );
    setReviewNotes(res.profile.reviewNotes ?? "");
  };

  const handleHumanReview = async (verdict: "approved" | "rejected") => {
    if (!inspectedDetail) return;
    const res = await reviewCapabilityProfileItem(inspectedDetail.profile.modelId, {
      profileId: inspectedDetail.profile.id,
      humanReviewStatus: verdict,
      reviewNotes: reviewNotes.trim() || undefined,
    });
    if (!res.ok) {
      setActionNotice({ kind: "error", text: res.error || "Failed saving review." });
      return;
    }
    setActionNotice({
      kind: "ok",
      text: `Recorded administrator review verdict="${verdict}" for profile ${inspectedDetail.profile.id}.`,
    });
    await openProfileInspector(inspectedDetail.profile.id);
  };

  const handleActivationAction = async (
    modelId: string,
    action: "approve" | "restrict" | "disable" | "rollback",
    profileId?: string
  ) => {
    setActionNotice(null);
    const res = await updateModelActivation(modelId, {
      action,
      profileId,
      approvedCategories: selectedCategories,
      reason: approvalReason.trim() || undefined,
    });
    if (!res.ok) {
      setActionNotice({ kind: "error", text: res.error || `Action ${action} rejected.` });
      return;
    }
    setActionNotice({
      kind: "ok",
      text: `Model "${modelId}" transitioned cleanly to state "${res.state}".`,
    });
    if (inspectedDetail) {
      await openProfileInspector(inspectedDetail.profile.id);
    }
  };

  const handleSaveRuntimeConfig = async (modelId: string) => {
    setActionNotice(null);
    const parsedCtx = Number(cfgContextLimit);
    if (!Number.isInteger(parsedCtx) || parsedCtx < 1024) {
      setActionNotice({
        kind: "error",
        text: "Context limit must be an integer >= 1024.",
      });
      return;
    }
    const res = await updateModelConfig(modelId, {
      endpointUrl: cfgEndpointUrl.trim() || null,
      configuredContextLimit: parsedCtx,
      dataLocationPolicy: cfgDataPolicy,
    });
    if (!res.ok) {
      setActionNotice({ kind: "error", text: res.error || "Failed updating config." });
      return;
    }
    setEditingConfigModelId(null);
    setActionNotice({
      kind: "ok",
      text: res.markedStale
        ? `Updated configuration for "${modelId}". Active profile automatically marked STALE for revalidation.`
        : `Updated runtime configuration for "${modelId}".`,
    });
  };

  const handleSyncVault = async () => {
    setActionNotice(null);
    if (!isAdmin) {
      await Promise.all([refreshModels(), refreshBenchmarksAndRouting()]);
      return;
    }
    setSyncingVault(true);
    try {
      const res = await syncModelsVault();
      if (!res.ok) {
        setActionNotice({
          kind: "error",
          text: res.error || "Failed to sync models vault.",
        });
      } else if (res.summary) {
        const s = res.summary;
        const missingNote =
          s.missingProtectedIds.length > 0
            ? ` • ${s.missingProtectedIds.length} approved/active file(s) missing (${s.missingProtectedIds.join(", ")})`
            : "";
        setActionNotice({
          kind: s.missingProtectedIds.length > 0 ? "error" : "ok",
          text: `Vault synced: ${s.totalDiskFiles} GGUF file(s) on disk • ${s.addedIds.length} added • ${s.removedIds.length} removed${missingNote}`,
        });
      }
    } catch (err) {
      setActionNotice({
        kind: "error",
        text: err instanceof Error ? err.message : "Failed to sync models vault.",
      });
    } finally {
      setSyncingVault(false);
    }
  };

  const handleRemoveModel = async (modelId: string, deleteFile: boolean) => {
    setActionNotice(null);
    setRemovingModelId(modelId);
    try {
      const res = await removeModelEntry(modelId, deleteFile);
      if (!res.ok) {
        setActionNotice({
          kind: "error",
          text: res.error || "Failed to remove model.",
        });
      } else {
        setConfirmRemoveId(null);
        setActionNotice({
          kind: "ok",
          text: res.deletedFile
            ? `Removed "${modelId}" and deleted its GGUF file from the models vault.`
            : `Removed "${modelId}" from the model registry.`,
        });
      }
    } finally {
      setRemovingModelId(null);
    }
  };

  const downloadedCount = models.filter((m) => m.downloaded).length;
  const approvedCount = models.filter(
    (m) => m.activationState === "approved" || m.activationState === "restricted"
  ).length;
  const activeDataset = benchmarkDatasets[0];

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full pb-8">
      {/* Header Banner */}
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Box className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">
              Model Benchmarking, Capability Profiles &amp; Activation Control
            </h2>
          </div>
          <p className="text-xs text-slate-400 max-w-2xl leading-relaxed">
            PostgreSQL-backed local GGUF inventory synced with{" "}
            <code className="text-cyan-300 font-mono">llama.cpp</code> endpoints. Models start
            in <span className="text-slate-200 font-mono">registered</span> state and{" "}
            <strong className="text-white">
              cannot be silently activated without held-out evaluation and administrator approval
            </strong>
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {activeDataset && (
            <div className="px-3 py-1.5 rounded-xl bg-indigo-500/10 border border-indigo-500/30 text-indigo-300 text-xs font-semibold">
              Dataset {activeDataset.version} ({activeDataset.heldOutCount} held-out /{" "}
              {activeDataset.devCount} dev)
            </div>
          )}

          <div
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 ${
              modelsError
                ? "bg-rose-500/10 border-rose-500/30 text-rose-300"
                : "bg-emerald-500/10 border-emerald-500/25 text-emerald-400"
            }`}
          >
            <Database className="w-3.5 h-3.5" />
            <span>
              {approvedCount} Approved / {downloadedCount} Vault Models
            </span>
          </div>

          <button
            type="button"
            onClick={() => void handleSyncVault()}
            disabled={modelsLoading || syncingVault}
            className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200 flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${
                modelsLoading || syncingVault ? "animate-spin" : ""
              }`}
            />
            <span>{syncingVault ? "Syncing..." : "Sync"}</span>
          </button>
        </div>
      </div>

      {/* Non-admin clarity banner */}
      {!isAdmin && (
        <div className="px-4 py-3 rounded-xl bg-slate-900/70 border border-slate-800 text-xs text-slate-300 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-cyan-400 shrink-0" />
          <span>
            Read-only view: benchmarking, profile review, and category activation require{" "}
            <code className="text-cyan-300 font-mono">role=&quot;admin&quot;</code>.
          </span>
        </div>
      )}

      {/* Action feedback notice */}
      {actionNotice && (
        <div
          className={`p-4 rounded-xl border text-xs flex items-center justify-between gap-2.5 ${
            actionNotice.kind === "error"
              ? "bg-rose-950/30 border-rose-500/40 text-rose-200"
              : "bg-emerald-950/30 border-emerald-500/40 text-emerald-200"
          }`}
        >
          <div className="flex items-center gap-2">
            {actionNotice.kind === "error" ? (
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            )}
            <span>{actionNotice.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionNotice(null)}
            className="text-slate-400 hover:text-white"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Scheduler Status Bar */}
      {schedulerStatus && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="p-3.5 rounded-xl bg-[#0B101D] border border-slate-800">
            <span className="text-[10px] uppercase text-slate-500 font-semibold">
              Active Generations
            </span>
            <div className="text-sm font-bold text-white mt-0.5">
              {schedulerStatus.activeCount} / {schedulerStatus.maxConcurrent}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-[#0B101D] border border-slate-800">
            <span className="text-[10px] uppercase text-slate-500 font-semibold">
              Queued Requests
            </span>
            <div className="text-sm font-bold text-cyan-400 mt-0.5">
              {schedulerStatus.queuedCount} / {schedulerStatus.maxQueueSize} max
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-[#0B101D] border border-slate-800">
            <span className="text-[10px] uppercase text-slate-500 font-semibold">
              Default Runtime Model
            </span>
            <div className="text-sm font-bold text-emerald-400 mt-0.5 truncate">
              {clusterHealth.activeModel || "Offline"}
            </div>
          </div>
          <div className="p-3.5 rounded-xl bg-[#0B101D] border border-slate-800">
            <span className="text-[10px] uppercase text-slate-500 font-semibold">
              Active Benchmark Jobs
            </span>
            <div className="text-sm font-bold text-indigo-300 mt-0.5">
              {benchmarkJobs.filter((j) => j.status === "queued" || j.status === "running").length}{" "}
              running/queued
            </div>
          </div>
        </div>
      )}

      {/* Registry Errors */}
      {modelsError && (
        <div className="p-4 rounded-xl bg-rose-950/30 border border-rose-500/40 text-rose-200 text-xs flex items-center gap-2.5">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>
            <strong>Registry Persistence Unavailable:</strong> {modelsError}
          </span>
        </div>
      )}

      {/* Quick Benchmark Banner */}
      {lastBenchmarkOutput && (
        <div className="p-4 rounded-2xl bg-[#090E1A] border border-cyan-500/40">
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold text-cyan-400 uppercase tracking-wider">
              Quick Runtime Probe — {lastBenchmarkOutput.modelId}
            </span>
            <button
              type="button"
              onClick={() => setLastBenchmarkOutput(null)}
              className="text-xs text-slate-400 hover:text-white"
            >
              Clear
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div className="p-2 rounded-lg bg-[#0B101D] border border-slate-800">
              <span className="text-[10px] text-slate-500 block">TTFT</span>
              <strong className="text-cyan-300">
                {lastBenchmarkOutput.benchmark.ttftMs ?? "unmeasured"}ms
              </strong>
            </div>
            <div className="p-2 rounded-lg bg-[#0B101D] border border-slate-800">
              <span className="text-[10px] text-slate-500 block">Duration</span>
              <strong className="text-white">
                {lastBenchmarkOutput.benchmark.generationDurationMs ?? "unmeasured"}ms
              </strong>
            </div>
            <div className="p-2 rounded-lg bg-[#0B101D] border border-slate-800">
              <span className="text-[10px] text-slate-500 block">Tokens</span>
              <strong className="text-emerald-400">
                {lastBenchmarkOutput.benchmark.totalTokens ?? "unreported"}
              </strong>
            </div>
            <div className="p-2 rounded-lg bg-[#0B101D] border border-slate-800">
              <span className="text-[10px] text-slate-500 block">Throughput</span>
              <strong className="text-cyan-400">
                {lastBenchmarkOutput.benchmark.tokensPerSecond !== null
                  ? `${lastBenchmarkOutput.benchmark.tokensPerSecond} tok/s`
                  : "unmeasured"}
              </strong>
            </div>
            <div className="p-2 rounded-lg bg-[#0B101D] border border-slate-800">
              <span className="text-[10px] text-slate-500 block">Memory</span>
              <strong className="text-slate-400">Unavailable (quick probe)</strong>
            </div>
          </div>
        </div>
      )}

      {/* Active Evaluation Jobs Progress Bar */}
      {benchmarkJobs.length > 0 && (
        <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white flex items-center gap-2">
              <Cpu className="w-4 h-4 text-indigo-400" />
              Durable Evaluation Benchmark Queue
            </h3>
            <span className="text-[11px] text-slate-400">
              Runs inside <code className="text-cyan-300 font-mono">worker:agents</code> •
              Respects concurrency cap
            </span>
          </div>

          <div className="flex flex-col gap-2">
            {benchmarkJobs.slice(0, 6).map((job) => {
              const pct =
                job.totalRuns > 0
                  ? Math.min(100, Math.round((job.completedRuns / job.totalRuns) * 100))
                  : 0;
              const isActive = job.status === "queued" || job.status === "running";
              return (
                <div
                  key={job.id}
                  className="p-3 rounded-xl bg-[#080C14] border border-slate-800 flex flex-col gap-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-white font-semibold">
                        Job #{job.id} • {job.modelId}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] uppercase font-bold ${
                          job.status === "completed"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : job.status === "running" || job.status === "queued"
                            ? "bg-indigo-500/20 text-indigo-300"
                            : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {job.status}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[11px] text-slate-400">
                        {job.completedRuns}/{job.totalRuns} runs ({job.failedRuns} failed) •{" "}
                        {job.usedTokens} tok
                      </span>
                      <button
                        type="button"
                        onClick={() => void openProfileInspector(job.profileId)}
                        className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[11px] text-cyan-300"
                      >
                        {loadingProfileId === job.profileId ? "Loading..." : "View Results"}
                      </button>
                      {isAdmin && isActive && (
                        <button
                          type="button"
                          onClick={() => void cancelBenchmarkJobItem(job.id)}
                          className="px-2.5 py-1 rounded-lg bg-rose-950/50 hover:bg-rose-900/50 border border-rose-500/40 text-[11px] text-rose-300 flex items-center gap-1"
                        >
                          <Square className="w-3 h-3" />
                          Cancel
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-900 overflow-hidden">
                    <div
                      className={`h-full transition-all ${
                        job.failedRuns > 0 ? "bg-amber-400" : "bg-cyan-400"
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  {job.progressMessage && (
                    <span className="text-[11px] text-slate-400 truncate">
                      {job.progressMessage}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Model Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {models.map((model) => {
          const isSelected = selectedModel?.id === model.id;
          const isRunningQuick = benchmarkingId === model.id;
          const profile = model.activeProfile ?? null;
          const modelActiveJob = benchmarkJobs.find(
            (j) =>
              j.modelId === model.id &&
              (j.status === "queued" || j.status === "running")
          );
          const isEditingCfg = editingConfigModelId === model.id;

          return (
            <div
              key={model.id}
              className={`flex flex-col justify-between p-5 rounded-2xl bg-[#0B101D] border transition-all ${
                isSelected
                  ? "border-cyan-400 shadow-[0_0_25px_-5px_rgba(0,229,255,0.25)] bg-gradient-to-b from-[#0F182E] to-[#0B101D]"
                  : "border-slate-800 hover:border-slate-700"
              }`}
            >
              <div>
                {/* Header */}
                <div className="flex items-start justify-between mb-3 gap-2">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-xl bg-slate-900 border border-slate-800 flex items-center justify-center shrink-0">
                      <ModelBrandIcon
                        type={getIconType(model.id, model.architecture)}
                        size={22}
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <h3 className="text-base font-bold text-white truncate">
                          {model.displayName}
                        </h3>
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-bold uppercase ${activationBadgeClass(
                            model.activationState
                          )}`}
                        >
                          {model.activationState.replace("_", " ")}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono text-slate-400 block truncate">
                        id: {model.id} • {formatBytes(model.fileSizeBytes)} • policy:{" "}
                        {model.dataLocationPolicy}
                      </span>
                    </div>
                  </div>

                  {isSelected && (
                    <span className="w-6 h-6 rounded-full bg-cyan-400 flex items-center justify-center shrink-0">
                      <Check className="w-3.5 h-3.5 text-slate-950 stroke-[3]" />
                    </span>
                  )}
                </div>

                {/* Lifecycle Flags */}
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {renderLifecyclePill("Downloaded", model.downloaded)}
                  {renderLifecyclePill("Validated", model.validated)}
                  {renderLifecyclePill("Loaded", model.loaded, "cyan")}
                  {renderLifecyclePill("Healthy", model.healthy)}
                  {renderLifecyclePill("Profiled", Boolean(profile), "cyan")}
                </div>

                {model.validationError && (
                  <div className="mb-3 px-2.5 py-1.5 rounded-lg bg-rose-950/30 border border-rose-500/30 text-[11px] text-rose-300">
                    {model.validationError}
                  </div>
                )}

                {/* GGUF, Revision & Endpoint Metadata */}
                <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-[#080C14] border border-slate-800 text-[11px] mb-3">
                  <div className="truncate">
                    <span className="text-slate-500 block">Arch / Quantization</span>
                    <span className="text-cyan-300 font-mono">
                      {model.architecture} / {model.quantization}
                    </span>
                  </div>
                  <div className="truncate">
                    <span className="text-slate-500 block">Context Limit</span>
                    <span className="text-slate-200 font-mono">
                      {model.configuredContextLimit} cfg /{" "}
                      {model.trainingContextLength ?? "unmeasured"} train
                    </span>
                  </div>
                  <div className="truncate">
                    <span className="text-slate-500 block">Artifact Revision</span>
                    <span className="text-slate-300 font-mono text-[10px]">
                      {model.artifactSha256
                        ? `sha256:${model.artifactSha256.slice(0, 12)}`
                        : model.ggufHeaderSha256
                        ? `hdr:${model.ggufHeaderSha256.slice(0, 12)}`
                        : "unhashed"}
                    </span>
                  </div>
                  <div className="truncate">
                    <span className="text-slate-500 block">Runtime Endpoint</span>
                    <span className="text-slate-300 font-mono text-[10px]">
                      {model.endpointUrl || "default (LLAMA_CPP_BASE_URL)"}
                    </span>
                  </div>
                </div>

                {/* Inline Runtime Config Form (Admin) */}
                {isAdmin && isEditingCfg && (
                  <div className="mb-3 p-3 rounded-xl bg-[#060A14] border border-amber-500/30 flex flex-col gap-2 text-xs">
                    <div className="text-[11px] text-amber-300 font-semibold">
                      Updating runtime configuration marks active profiles STALE for revalidation.
                    </div>
                    <input
                      type="text"
                      value={cfgEndpointUrl}
                      onChange={(e) => setCfgEndpointUrl(e.target.value)}
                      placeholder="Local endpoint URL (blank = default LLAMA_CPP_BASE_URL)"
                      className="px-2.5 py-1.5 rounded-lg bg-[#0B101D] border border-slate-700 text-white font-mono text-[11px]"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        value={cfgContextLimit}
                        onChange={(e) => setCfgContextLimit(e.target.value)}
                        placeholder="Context limit (e.g. 4096)"
                        className="px-2.5 py-1.5 rounded-lg bg-[#0B101D] border border-slate-700 text-white font-mono text-[11px]"
                      />
                      <select
                        value={cfgDataPolicy}
                        onChange={(e) =>
                          setCfgDataPolicy(
                            e.target.value as "local_only" | "private_network"
                          )
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-[#0B101D] border border-slate-700 text-white text-[11px]"
                      >
                        <option value="local_only">local_only</option>
                        <option value="private_network">private_network</option>
                      </select>
                    </div>
                    <div className="flex gap-2 justify-end">
                      <button
                        type="button"
                        onClick={() => setEditingConfigModelId(null)}
                        className="px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 text-[11px]"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveRuntimeConfig(model.id)}
                        className="px-3 py-1 rounded-lg bg-amber-400 text-slate-950 font-bold text-[11px]"
                      >
                        Save Config
                      </button>
                    </div>
                  </div>
                )}

                {/* Capability Eligibility (Separated cleanly from latency/throughput metrics!) */}
                <div className="mb-3">
                  <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold block mb-1.5">
                    Capability Eligibility (Pass/Fail Gates)
                  </span>
                  {profile ? (
                    <div className="grid grid-cols-2 gap-1.5">
                      {CAPABILITY_GATE_LABELS.slice(0, 8).map((g) => {
                        const gate = profile.capabilityEligibility[g.key];
                        return (
                          <React.Fragment key={g.key}>
                            {renderCapabilityBadge(
                              g.label,
                              gate?.eligible
                                ? "verified"
                                : gate?.requiredPassed === false
                                ? "failed"
                                : "unavailable",
                              gate?.reason ?? "Not measured"
                            )}
                          </React.Fragment>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5">
                      {renderCapabilityBadge(
                        "Text Gen",
                        model.capabilities.textGeneration.status,
                        model.capabilities.textGeneration.detail
                      )}
                      {renderCapabilityBadge(
                        "Streaming",
                        model.capabilities.streaming.status,
                        model.capabilities.streaming.detail
                      )}
                      {renderCapabilityBadge(
                        "Tool Calling",
                        model.capabilities.toolCalling.status,
                        model.capabilities.toolCalling.detail
                      )}
                      {renderCapabilityBadge(
                        "Structured JSON",
                        model.capabilities.structuredOutput.status,
                        model.capabilities.structuredOutput.detail
                      )}
                    </div>
                  )}
                </div>

                {/* Performance Measurements (Explicitly separate & honest about unavailable metrics) */}
                {profile && (
                  <div className="mb-3 p-2.5 rounded-xl bg-[#070B14] border border-slate-800/80 grid grid-cols-3 gap-2 text-[11px]">
                    <div>
                      <span className="text-slate-500 block">p50 TTFT / Latency</span>
                      <span className="font-mono text-white">
                        {profile.performanceSummary.p50TtftMs ?? "unmeasured"}ms /{" "}
                        {profile.performanceSummary.p50LatencyMs ?? "unmeasured"}ms
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Avg Throughput</span>
                      <span className="font-mono text-cyan-300">
                        {profile.performanceSummary.avgTokensPerSecond !== null
                          ? `${profile.performanceSummary.avgTokensPerSecond} tok/s`
                          : "unmeasured"}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-500 block">Runtime Memory</span>
                      <span className="font-mono text-slate-300">
                        {profile.performanceSummary.memoryStatus === "measured" &&
                        profile.performanceSummary.memoryUsageMb !== null
                          ? `${profile.performanceSummary.memoryUsageMb} MB`
                          : "Unavailable"}
                      </span>
                    </div>
                  </div>
                )}

                {/* Approved Categories Chips */}
                {profile && profile.approvedCategories.length > 0 && (
                  <div className="flex flex-wrap gap-1 mb-3">
                    {profile.approvedCategories.map((cat) => (
                      <span
                        key={cat}
                        className="px-2 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-[10px] font-mono text-emerald-300"
                      >
                        approved:{cat}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Action Buttons */}
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-800/80">
                <button
                  type="button"
                  onClick={() => setSelectedModel(model)}
                  className={`px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                    isSelected
                      ? "bg-cyan-400 text-slate-950 shadow-[0_0_15px_rgba(0,229,255,0.3)]"
                      : "bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800"
                  }`}
                >
                  {isSelected ? "Pinned" : "Pin Model"}
                </button>

                {profile && (
                  <button
                    type="button"
                    onClick={() => void openProfileInspector(profile.id)}
                    className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-cyan-300 border border-slate-700 text-xs font-semibold flex items-center gap-1.5"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>{isAdmin ? "Review / Approve" : "Profile Details"}</span>
                  </button>
                )}

                {isAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleEnqueueFullEval(model.id)}
                      disabled={Boolean(modelActiveJob) || !model.loaded || !model.healthy}
                      className="px-3 py-2 rounded-xl bg-indigo-500/20 hover:bg-indigo-500/30 text-indigo-200 border border-indigo-500/40 text-xs font-semibold flex items-center gap-1.5 disabled:opacity-40"
                      title="Enqueue full multi-category held-out evaluation benchmark job"
                    >
                      {modelActiveJob ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      <span>{modelActiveJob ? "Evaluating..." : "Run Benchmark"}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => void handleQuickBenchmark(model.id)}
                      disabled={isRunningQuick || !model.loaded || !model.healthy}
                      className="px-2.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 text-[11px] font-medium disabled:opacity-40"
                      title="Run quick 48-token runtime ping"
                    >
                      {isRunningQuick ? "Probing..." : "Quick Probe"}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setEditingConfigModelId(isEditingCfg ? null : model.id);
                        setCfgEndpointUrl(model.endpointUrl ?? "");
                        setCfgContextLimit(String(model.configuredContextLimit));
                        setCfgDataPolicy(model.dataLocationPolicy);
                      }}
                      className="p-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white border border-slate-800"
                      title="Configure endpoint, context limit & data policy"
                    >
                      <Settings2 className="w-3.5 h-3.5" />
                    </button>

                    {(!model.downloaded ||
                      (model.activationState !== "approved" &&
                        model.activationState !== "restricted")) && (
                      <button
                        type="button"
                        disabled={removingModelId === model.id || Boolean(modelActiveJob)}
                        onClick={() => {
                          if (!model.downloaded) {
                            void handleRemoveModel(model.id, false);
                          } else {
                            setConfirmRemoveId(
                              confirmRemoveId === model.id ? null : model.id
                            );
                          }
                        }}
                        className="p-2 rounded-xl bg-slate-900 hover:bg-rose-950/60 text-slate-400 hover:text-rose-300 border border-slate-800 hover:border-rose-500/40 disabled:opacity-40"
                        title={
                          !model.downloaded
                            ? "Remove missing model entry"
                            : "Remove model and delete GGUF file"
                        }
                      >
                        {removingModelId === model.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    )}
                  </>
                )}
              </div>

              {isAdmin && confirmRemoveId === model.id && model.downloaded && (
                <div className="mt-2 p-3 rounded-xl bg-rose-950/30 border border-rose-500/40 text-xs flex flex-wrap items-center justify-between gap-2">
                  <span className="text-rose-200">
                    Delete{" "}
                    <code className="font-mono text-rose-100">{model.fileName}</code>{" "}
                    from disk and remove from Sanctiva?
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={removingModelId === model.id}
                      onClick={() => void handleRemoveModel(model.id, true)}
                      className="px-2.5 py-1 rounded-lg bg-rose-500 hover:bg-rose-400 text-slate-950 font-bold text-[11px] disabled:opacity-50"
                    >
                      {removingModelId === model.id
                        ? "Removing..."
                        : "Delete .gguf & Remove"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmRemoveId(null)}
                      className="px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-300 text-[11px]"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Side-by-Side Capability Comparison Matrix */}
      {capabilityProfiles.length > 0 && (
        <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800">
          <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
            <Activity className="w-4 h-4 text-cyan-400" />
            Capability Profile Comparison Matrix (Evaluated Models Only)
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-[#080C14] text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="p-2.5">Model / Profile</th>
                  <th className="p-2.5">State</th>
                  <th className="p-2.5">Req Gates</th>
                  <th className="p-2.5">Doc QA</th>
                  <th className="p-2.5">Project</th>
                  <th className="p-2.5">Tools</th>
                  <th className="p-2.5">JSON</th>
                  <th className="p-2.5">Safety</th>
                  <th className="p-2.5">p50 Lat</th>
                  <th className="p-2.5">Memory</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono text-[11px]">
                {capabilityProfiles.slice(0, 12).map((p) => {
                  const pctCell = (cat: BenchmarkCategory) => {
                    const s = p.categorySummaries[cat];
                    if (!s || s.runsTotal === 0) return "unmeasured";
                    return `${Math.round(s.passRate * 100)}% (${Math.round(
                      s.consistencyRate * 100
                    )}%c)`;
                  };
                  return (
                    <tr
                      key={p.id}
                      onClick={() => void openProfileInspector(p.id)}
                      className="hover:bg-[#10182B] cursor-pointer"
                    >
                      <td className="p-2.5">
                        <div className="text-white font-semibold">{p.modelId}</div>
                        <div className="text-[10px] text-slate-500">
                          {p.id} • {p.datasetVersion}
                        </div>
                      </td>
                      <td className="p-2.5 uppercase">{p.activationState}</td>
                      <td
                        className={`p-2.5 font-bold ${
                          p.requiredCapabilitiesPassed
                            ? "text-emerald-400"
                            : "text-rose-400"
                        }`}
                      >
                        {p.requiredCapabilitiesPassed ? "PASS" : "FAIL"}
                      </td>
                      <td className="p-2.5">{pctCell("document_qa_citations")}</td>
                      <td className="p-2.5">{pctCell("project_analysis")}</td>
                      <td className="p-2.5">{pctCell("tool_selection")}</td>
                      <td className="p-2.5">{pctCell("structured_json")}</td>
                      <td className="p-2.5">{pctCell("prompt_injection_resistance")}</td>
                      <td className="p-2.5">
                        {p.performanceSummary.p50LatencyMs !== null
                          ? `${p.performanceSummary.p50LatencyMs}ms`
                          : "unmeasured"}
                      </td>
                      <td className="p-2.5 text-slate-400">
                        {p.performanceSummary.memoryStatus === "measured"
                          ? `${p.performanceSummary.memoryUsageMb} MB`
                          : "unavailable"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Detailed Profile & Activation Modal */}
      {inspectedDetail && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-[#090E1A] border border-cyan-500/40 rounded-2xl max-w-5xl w-full max-h-[90vh] overflow-y-auto p-6 flex flex-col gap-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-4">
              <div>
                <h3 className="text-lg font-bold text-white flex items-center gap-2">
                  <span>
                    Capability Profile — {inspectedDetail.profile.modelId} (
                    {inspectedDetail.profile.id})
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] uppercase ${activationBadgeClass(
                      inspectedDetail.profile.activationState
                    )}`}
                  >
                    {inspectedDetail.profile.activationState}
                  </span>
                </h3>
                <p className="text-xs font-mono text-slate-400 mt-1">
                  Dataset {inspectedDetail.profile.datasetVersion} • Runtime{" "}
                  {inspectedDetail.profile.runtimeVersion} • Quant{" "}
                  {inspectedDetail.profile.quantization} • Ctx{" "}
                  {inspectedDetail.profile.configuredContextLimit} • Artifact{" "}
                  {inspectedDetail.profile.artifactRevision.slice(0, 14)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setInspectedDetail(null)}
                className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Version & Hardware Provenance */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-[#0B101D] border border-slate-800">
                <span className="text-[10px] uppercase text-slate-500 block">
                  Prompt Template Versions
                </span>
                <span className="font-mono text-cyan-300">
                  {Object.entries(inspectedDetail.profile.promptVersions)
                    .map(([k, v]) => `${k}:v${v}`)
                    .join(", ")}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-[#0B101D] border border-slate-800">
                <span className="text-[10px] uppercase text-slate-500 block">
                  Tool Schema &amp; Config Fingerprints
                </span>
                <span className="font-mono text-slate-300 text-[11px] block truncate">
                  tools:{inspectedDetail.profile.toolSchemaHash.slice(0, 12)} • cfg:
                  {inspectedDetail.profile.configFingerprint.slice(0, 12)}
                </span>
              </div>
              <div className="p-3 rounded-xl bg-[#0B101D] border border-slate-800">
                <span className="text-[10px] uppercase text-slate-500 block">
                  Hardware Snapshot
                </span>
                <span className="font-mono text-slate-300 text-[11px] block truncate">
                  {inspectedDetail.profile.hardwareProfile.configuredAccelerator} (
                  {inspectedDetail.profile.hardwareProfile.cpuCores} cores,{" "}
                  {inspectedDetail.profile.hardwareProfile.totalMemoryMb} MB RAM)
                </span>
              </div>
            </div>

            {/* Category Pass Rates */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(Object.keys(BENCHMARK_CATEGORY_LABELS) as BenchmarkCategory[]).map(
                (catKey) => {
                  const sum = inspectedDetail.profile.categorySummaries[catKey];
                  if (!sum) return null;
                  return (
                    <div
                      key={catKey}
                      className={`p-3 rounded-xl border text-xs ${
                        sum.requiredCasesFailed > 0
                          ? "bg-rose-950/20 border-rose-500/40"
                          : "bg-[#0B101D] border-slate-800"
                      }`}
                    >
                      <span className="text-[10px] text-slate-400 block">
                        {BENCHMARK_CATEGORY_LABELS[catKey]}
                      </span>
                      <div className="text-sm font-bold text-white mt-0.5">
                        {sum.runsPassed}/{sum.runsTotal} ({Math.round(sum.passRate * 100)}%)
                      </div>
                      <span className="text-[10px] font-mono text-slate-400">
                        consistency {Math.round(sum.consistencyRate * 100)}% • reqFail{" "}
                        {sum.requiredCasesFailed}
                      </span>
                    </div>
                  );
                }
              )}
            </div>

            {/* Subjective Quality Human Review + Controlled Category Activation (Admin Only) */}
            {isAdmin && (
              <div className="p-4 rounded-xl bg-[#0B101D] border border-cyan-500/30 flex flex-col gap-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white">
                    Administrator Quality Review &amp; Controlled Category Activation
                  </span>
                  <span className="text-[11px] font-mono text-slate-300">
                    Required Gates:{" "}
                    <strong
                      className={
                        inspectedDetail.profile.requiredCapabilitiesPassed
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }
                    >
                      {inspectedDetail.profile.requiredCapabilitiesPassed ? "PASSED" : "FAILED"}
                    </strong>{" "}
                    • Human Review:{" "}
                    <strong className="text-cyan-300">
                      {inspectedDetail.profile.humanReviewStatus}
                    </strong>
                  </span>
                </div>

                {/* Human Review Controls for subjective quality (e.g. report_drafting) */}
                <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center">
                  <input
                    type="text"
                    value={reviewNotes}
                    onChange={(e) => setReviewNotes(e.target.value)}
                    placeholder="Administrator review notes on subjective quality (required before reporting approval)..."
                    className="flex-1 px-3 py-1.5 rounded-lg bg-[#060A14] border border-slate-700 text-xs text-white"
                  />
                  <button
                    type="button"
                    onClick={() => void handleHumanReview("approved")}
                    className="px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold"
                  >
                    Approve Human Quality
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleHumanReview("rejected")}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-300 text-xs font-semibold"
                  >
                    Reject Quality
                  </button>
                </div>

                {/* Category Checkboxes */}
                <div className="flex flex-wrap gap-2 pt-1">
                  {ALL_ROUTABLE_CATEGORIES.map((cat) => {
                    const checked = selectedCategories.includes(cat.key);
                    return (
                      <label
                        key={cat.key}
                        className={`px-2.5 py-1.5 rounded-lg border text-xs flex items-center gap-1.5 cursor-pointer ${
                          checked
                            ? "bg-cyan-500/15 border-cyan-500/40 text-cyan-200"
                            : "bg-slate-900 border-slate-800 text-slate-400"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedCategories((prev) =>
                              prev.includes(cat.key)
                                ? prev.filter((k) => k !== cat.key)
                                : [...prev, cat.key]
                            )
                          }
                        />
                        <span>{cat.label}</span>
                      </label>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <input
                    type="text"
                    value={approvalReason}
                    onChange={(e) => setApprovalReason(e.target.value)}
                    placeholder="Activation / restriction audit reason (optional)..."
                    className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg bg-[#060A14] border border-slate-700 text-xs text-white"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void handleActivationAction(
                        inspectedDetail.profile.modelId,
                        selectedCategories.length === ALL_ROUTABLE_CATEGORIES.length
                          ? "approve"
                          : "restrict",
                        inspectedDetail.profile.id
                      )
                    }
                    className="px-3.5 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs"
                  >
                    {selectedCategories.length === ALL_ROUTABLE_CATEGORIES.length
                      ? "Approve Selected Categories"
                      : "Restrict to Selected Categories"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleActivationAction(
                        inspectedDetail.profile.modelId,
                        "rollback"
                      )
                    }
                    className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs flex items-center gap-1"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Rollback Prior
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleActivationAction(
                        inspectedDetail.profile.modelId,
                        "disable"
                      )
                    }
                    className="px-3 py-1.5 rounded-lg bg-rose-950/60 hover:bg-rose-900/60 border border-rose-500/40 text-rose-300 text-xs"
                  >
                    Disable Model
                  </button>
                </div>
              </div>
            )}

            {/* Complete Per-Case Test Results (never exclude failed cases) */}
            <div className="flex flex-col gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400">
                Executed Benchmark Case Results ({inspectedDetail.results.length} runs — failures shown)
              </h4>
              {inspectedDetail.results.map((r) => (
                <details
                  key={r.id}
                  className={`rounded-xl border p-3 text-xs ${
                    r.status === "passed"
                      ? "bg-[#0B101D] border-slate-800"
                      : "bg-rose-950/20 border-rose-500/40"
                  }`}
                >
                  <summary className="flex flex-wrap items-center justify-between gap-2 cursor-pointer">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded font-bold uppercase text-[10px] ${
                          r.status === "passed"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-rose-500/20 text-rose-300"
                        }`}
                      >
                        {r.status}
                      </span>
                      <span className="font-mono text-white">
                        {r.caseId} (run #{r.repeatIndex})
                      </span>
                      <span className="text-slate-400">
                        [{r.category}] {r.isRequiredCapability ? "• REQUIRED" : "• subjective/optional"}
                      </span>
                      {r.requiresHumanReview && (
                        <span className="px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 text-[10px]">
                          review:{r.humanReviewVerdict}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-slate-400">
                      score={r.deterministicScore} • ttft={r.ttftMs ?? "unmeasured"}ms •{" "}
                      {r.latencyMs}ms • {r.totalTokens ?? "?"} tok
                    </span>
                  </summary>
                  <div className="mt-3 pt-2 border-t border-slate-800/80 flex flex-col gap-2 text-[11px]">
                    <div className="flex flex-col gap-1">
                      {r.checksDetail.map((chk, i) => (
                        <div
                          key={i}
                          className={chk.passed ? "text-emerald-300" : "text-rose-300"}
                        >
                          [{chk.passed ? "PASS" : "FAIL"}] {chk.rule}: {chk.detail}
                        </div>
                      ))}
                    </div>
                    {r.rawOutput && (
                      <pre className="p-2 rounded bg-[#060A14] border border-slate-800 text-slate-300 whitespace-pre-wrap font-mono text-[10px]">
                        {r.rawOutput}
                      </pre>
                    )}
                    {r.toolCallsJson && (
                      <pre className="p-2 rounded bg-[#060A14] border border-slate-800 text-cyan-300 whitespace-pre-wrap font-mono text-[10px]">
                        tool_calls: {JSON.stringify(r.toolCallsJson, null, 2)}
                      </pre>
                    )}
                  </div>
                </details>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Model Approval & State Transition History */}
      {modelApprovalHistory.length > 0 && (
        <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800">
          <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
            <History className="w-4 h-4 text-cyan-400" />
            Model Approval &amp; Revalidation History
          </h3>
          <div className="flex flex-col gap-2 text-xs">
            {modelApprovalHistory.slice(0, 10).map((h) => (
              <div
                key={h.id}
                className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800 flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <span className="font-mono text-white font-semibold">{h.modelId}</span>{" "}
                  <span className="text-slate-400">
                    ({h.previousState} &rarr;{" "}
                    <strong className="text-cyan-300">{h.nextState}</strong>)
                  </span>
                  <div className="text-[11px] text-slate-400 mt-0.5">{h.reason}</div>
                </div>
                <span className="text-[10px] font-mono text-slate-500">
                  {h.actorId ?? "system"} • {new Date(h.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Persisted Inference Telemetry Table */}
      <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800">
        <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
          <Activity className="w-4 h-4 text-cyan-400" />
          Recent Inference Scheduler Telemetry (PostgreSQL)
        </h3>
        {recentRuns.length === 0 ? (
          <p className="text-xs text-slate-400">
            No inference runs recorded yet.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-[#080C14] text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="p-2.5">Model</th>
                  <th className="p-2.5">Kind</th>
                  <th className="p-2.5">Prompt</th>
                  <th className="p-2.5">Status</th>
                  <th className="p-2.5">Queue</th>
                  <th className="p-2.5">TTFT</th>
                  <th className="p-2.5">Duration</th>
                  <th className="p-2.5">Actual Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 font-mono text-[11px]">
                {recentRuns.map((run) => (
                  <tr key={run.id} className="hover:bg-[#10182B]">
                    <td className="p-2.5 text-white">{run.modelId}</td>
                    <td className="p-2.5 text-slate-400">
                      {run.callKind || run.requestType}
                    </td>
                    <td className="p-2.5 text-cyan-300">
                      {run.promptRole
                        ? `${run.promptRole}${
                            run.promptVersion ? ` v${run.promptVersion}` : ""
                          }`
                        : "—"}
                    </td>
                    <td className="p-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] ${
                          run.status === "completed"
                            ? "bg-emerald-500/15 text-emerald-400"
                            : run.status === "cancelled"
                            ? "bg-amber-500/15 text-amber-300"
                            : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {run.status}
                      </span>
                    </td>
                    <td className="p-2.5">{run.queueTimeMs}ms</td>
                    <td className="p-2.5">
                      {run.ttftMs !== null ? `${run.ttftMs}ms` : "unmeasured"}
                    </td>
                    <td className="p-2.5">
                      {run.generationDurationMs !== null
                        ? `${run.generationDurationMs}ms`
                        : "unmeasured"}
                    </td>
                    <td className="p-2.5 text-cyan-300">
                      {run.totalTokens !== null
                        ? `${run.promptTokens ?? 0}p / ${run.completionTokens ?? 0}c (${run.totalTokens})`
                        : "unreported"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
