"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  FileText,
  Folder,
  HelpCircle,
  Loader2,
  Play,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import type { ReportDraftRecord } from "@/lib/agents/types";
import type {
  CoordinationEventRecord,
  CoordinationRunRecord,
  CoordinationRunStatus,
  CoordinationSubtaskRecord,
  EvidenceVerificationReport,
  PlanValidationReport,
} from "@/lib/coordination/types";

const RUN_STATUS_STYLES: Record<CoordinationRunStatus, string> = {
  planning: "bg-indigo-500/15 border-indigo-500/35 text-indigo-300",
  awaiting_clarification: "bg-amber-500/15 border-amber-500/40 text-amber-300",
  queued: "bg-amber-500/10 border-amber-500/30 text-amber-300",
  running: "bg-cyan-500/15 border-cyan-500/40 text-cyan-300",
  completed: "bg-emerald-500/10 border-emerald-500/35 text-emerald-300",
  failed: "bg-rose-500/10 border-rose-500/35 text-rose-300",
  cancelled: "bg-slate-800 border-slate-700 text-slate-400",
};

const MANAGER_UPDATE_PRESET =
  "Check my project status, identify overdue tasks, and prepare an update for my manager.";

export const CoordinatorWorkspace: React.FC = () => {
  const {
    currentUser,
    agentWorkerStatus,
    coordinationRuns,
    coordinationLoading,
    refreshCoordinationRuns,
    refreshAgentsAndDrafts,
    submitCoordinationRun,
    fetchCoordinationRunDetail,
    respondCoordinationClarification,
    cancelCoordinationRunItem,
  } = useDashboard();

  const [prompt, setPrompt] = useState("");
  const [clarifyAnswer, setClarifyAnswer] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [selectedRunDetail, setSelectedRunDetail] = useState<{
    run: CoordinationRunRecord;
    subtasks: CoordinationSubtaskRecord[];
    events: CoordinationEventRecord[];
    drafts: ReportDraftRecord[];
  } | null>(null);

  const openRunDetail = useCallback(
    async (runId: string) => {
      setErrorMsg(null);
      const res = await fetchCoordinationRunDetail(runId);
      if (!res.ok || !res.run) {
        setErrorMsg(res.error ?? "Failed to load coordination details.");
        return;
      }
      setSelectedRunDetail({
        run: res.run,
        subtasks: res.subtasks ?? [],
        events: res.events ?? [],
        drafts: res.drafts ?? [],
      });
    },
    [fetchCoordinationRunDetail]
  );

  // Auto-select latest coordination run cleanly when list refreshes
  useEffect(() => {
    if (!selectedRunDetail && coordinationRuns.length > 0) {
      void openRunDetail(coordinationRuns[0].id);
    }
  }, [coordinationRuns, openRunDetail, selectedRunDetail]);

  // Live SSE reconnection for active runs
  const selectedRunId = selectedRunDetail?.run.id ?? null;
  const selectedRunStatus = selectedRunDetail?.run.status ?? null;

  useEffect(() => {
    if (
      !currentUser ||
      !selectedRunId ||
      selectedRunStatus === "completed" ||
      selectedRunStatus === "failed" ||
      selectedRunStatus === "cancelled" ||
      selectedRunStatus === "awaiting_clarification"
    ) {
      return;
    }

    const es = new EventSource(`/api/coordination/${selectedRunId}/stream`);
    es.addEventListener("snapshot", (ev: MessageEvent) => {
      try {
        const data = JSON.parse(ev.data) as {
          run: CoordinationRunRecord;
          subtasks: CoordinationSubtaskRecord[];
          drafts: ReportDraftRecord[];
        };
        setSelectedRunDetail((prev) =>
          prev && prev.run.id === data.run.id
            ? {
                ...prev,
                run: data.run,
                subtasks: data.subtasks ?? prev.subtasks,
                drafts: data.drafts ?? prev.drafts,
              }
            : prev
        );
        if (
          data.run.status === "completed" ||
          data.run.status === "failed" ||
          data.run.status === "cancelled"
        ) {
          void refreshCoordinationRuns();
          void refreshAgentsAndDrafts();
        }
      } catch {
        // Ignore malformed SSE snapshot
      }
    });

    es.addEventListener("coordination_event", (ev: MessageEvent) => {
      try {
        const coordEvent = JSON.parse(ev.data) as CoordinationEventRecord;
        setSelectedRunDetail((prev) => {
          if (!prev || prev.run.id !== coordEvent.runId) return prev;
          if (prev.events.some((e) => e.id === coordEvent.id)) return prev;
          return { ...prev, events: [...prev.events, coordEvent] };
        });
      } catch {
        // Ignore malformed SSE event
      }
    });

    return () => {
      es.close();
    };
  }, [
    currentUser,
    refreshAgentsAndDrafts,
    refreshCoordinationRuns,
    selectedRunId,
    selectedRunStatus,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    const res = await submitCoordinationRun({ prompt: prompt.trim() });
    setSubmitting(false);

    if (!res.ok) {
      setErrorMsg(res.error ?? "Plan rejected by pre-execution validator.");
      if (res.run) {
        await openRunDetail(res.run.id);
      }
      return;
    }

    setPrompt("");
    if (res.run) {
      await openRunDetail(res.run.id);
    }
  };

  const handleRespondClarification = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedRunDetail || !clarifyAnswer.trim() || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    const res = await respondCoordinationClarification(
      selectedRunDetail.run.id,
      clarifyAnswer.trim()
    );
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error ?? "Failed submitting clarification answer.");
      return;
    }
    setClarifyAnswer("");
    await openRunDetail(selectedRunDetail.run.id);
  };

  const handleCancel = async (runId: string) => {
    setSubmitting(true);
    const res = await cancelCoordinationRunItem(runId);
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.error ?? "Failed cancelling coordination run.");
      return;
    }
    await openRunDetail(runId);
  };

  const activeRun = selectedRunDetail?.run ?? null;
  const validation = (activeRun?.validationReport ??
    {}) as Partial<PlanValidationReport>;
  const evidence = (activeRun?.evidenceReport ??
    {}) as Partial<EvidenceVerificationReport>;

  return (
    <div className="p-5 rounded-2xl bg-[#090E1A] border border-cyan-500/30 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-cyan-400" />
            <h3 className="text-base font-bold text-white">
              Multi-Agent Request Coordinator (Phase 7)
            </h3>
            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-cyan-500/10 border border-cyan-500/30 text-cyan-300">
              Specialists: project • knowledge • reporting
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-1">
            Routes straightforward asks directly or decomposes complex requests into pre-validated,
            isolated DAG waves backed by authorized local projects and private draft outputs only (never sends externally).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`px-2.5 py-1 rounded-full border text-[11px] font-semibold ${
              agentWorkerStatus && !agentWorkerStatus.stale
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                : "bg-amber-500/10 border-amber-500/30 text-amber-300"
            }`}
          >
            Worker:{" "}
            {agentWorkerStatus && !agentWorkerStatus.stale
              ? agentWorkerStatus.status
              : "offline"}
          </span>
          <button
            type="button"
            onClick={() => void refreshCoordinationRuns()}
            className="px-2.5 py-1 rounded-lg bg-[#080C14] border border-slate-700 hover:border-cyan-500/40 text-xs text-slate-300 flex items-center gap-1"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${coordinationLoading ? "animate-spin" : ""}`}
            />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Request Submission Form */}
      <form
        onSubmit={handleSubmit}
        className="p-3.5 rounded-xl bg-[#0B101D] border border-slate-800 flex flex-col gap-2.5"
      >
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setPrompt(MANAGER_UPDATE_PRESET)}
            className="px-2.5 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30 hover:border-cyan-400 text-[11px] text-cyan-300"
          >
            Use Verify Preset: Project Status + Overdue Tasks + Manager Draft
          </button>
        </div>

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe a multi-step request or straightforward question..."
            className="flex-1 px-3 py-2 rounded-xl bg-[#080C14] border border-slate-700 text-xs text-white focus:outline-none focus:border-cyan-400"
          />
          <button
            type="submit"
            disabled={!prompt.trim() || submitting || !currentUser}
            className="px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-50 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 shrink-0"
          >
            {submitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Play className="w-3.5 h-3.5 fill-current" />
            )}
            <span>Coordinate Request</span>
          </button>
        </div>

        {errorMsg && (
          <div className="p-2.5 rounded-lg bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200">
            {errorMsg}
          </div>
        )}
      </form>

      {/* Runs List + Live Coordination Inspector */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div className="lg:col-span-4 flex flex-col gap-2 max-h-[34rem] overflow-y-auto pr-1">
          {coordinationRuns.length === 0 ? (
            <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 text-xs text-slate-500 text-center">
              No coordinated requests yet. Submit a request above to inspect the live task plan, validation, and evidence synthesis.
            </div>
          ) : (
            coordinationRuns.map((run) => {
              const isSelected = activeRun?.id === run.id;
              return (
                <button
                  key={run.id}
                  type="button"
                  onClick={() => void openRunDetail(run.id)}
                  className={`text-left p-3 rounded-xl border transition-all flex flex-col gap-1.5 ${
                    isSelected
                      ? "bg-[#11192E] border-cyan-500/50"
                      : "bg-[#0B101D] border-slate-800 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold uppercase ${RUN_STATUS_STYLES[run.status]}`}
                    >
                      {run.status}
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">
                      {run.complexityMode ?? "planning"}
                    </span>
                  </div>
                  <p className="text-xs font-medium text-white line-clamp-2">
                    {run.prompt}
                  </p>
                  <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
                    <span>
                      tokens: {run.usedTokens}/{run.maxTotalTokens}
                    </span>
                    <span>steps: {run.usedSteps}/{run.maxSteps}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="lg:col-span-8 p-4 rounded-xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
          {selectedRunDetail && activeRun ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold uppercase ${RUN_STATUS_STYLES[activeRun.status]}`}
                    >
                      {activeRun.status}
                    </span>
                    <span className="text-[11px] font-mono text-cyan-300">
                      mode: {activeRun.complexityMode ?? "pending"}
                    </span>
                    <span className="text-[10px] font-mono text-slate-500">
                      id: {activeRun.id}
                    </span>
                  </div>
                  <h4 className="text-sm font-semibold text-white mt-1">
                    {activeRun.prompt}
                  </h4>
                </div>

                {(activeRun.status === "planning" ||
                  activeRun.status === "awaiting_clarification" ||
                  activeRun.status === "queued" ||
                  activeRun.status === "running") && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleCancel(activeRun.id)}
                    className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 text-xs font-semibold flex items-center gap-1"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Cancel Run</span>
                  </button>
                )}
              </div>

              {/* Clarification Prompt Box */}
              {activeRun.status === "awaiting_clarification" &&
                activeRun.clarificationQuestion && (
                  <form
                    onSubmit={handleRespondClarification}
                    className="p-3.5 rounded-xl bg-amber-950/25 border border-amber-500/40 flex flex-col gap-2"
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-amber-300">
                      <HelpCircle className="w-4 h-4" />
                      <span>Clarification Needed</span>
                    </div>
                    <p className="text-xs text-slate-200">
                      {activeRun.clarificationQuestion}
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={clarifyAnswer}
                        onChange={(e) => setClarifyAnswer(e.target.value)}
                        placeholder="Provide concise clarification..."
                        className="flex-1 px-3 py-1.5 rounded-lg bg-[#080C14] border border-slate-700 text-xs text-white focus:outline-none focus:border-amber-400"
                      />
                      <button
                        type="submit"
                        disabled={!clarifyAnswer.trim() || submitting}
                        className="px-3 py-1.5 rounded-lg bg-amber-400 text-slate-950 font-bold text-xs flex items-center gap-1"
                      >
                        <Send className="w-3 h-3" />
                        <span>Reply</span>
                      </button>
                    </div>
                  </form>
                )}

              {activeRun.errorMessage && (
                <div className="p-2.5 rounded-lg bg-rose-950/35 border border-rose-500/35 text-xs text-rose-200">
                  {activeRun.errorMessage}
                </div>
              )}

              {/* Pre-Execution Validation Summary */}
              {validation.checksRun && validation.checksRun.length > 0 && (
                <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <div className="flex items-center gap-2 text-slate-300">
                    <ShieldCheck
                      className={`w-4 h-4 ${
                        validation.valid ? "text-emerald-400" : "text-rose-400"
                      }`}
                    />
                    <span>
                      Plan Validation:{" "}
                      <strong className="text-white">
                        {validation.valid ? "PASSED" : "REJECTED"}
                      </strong>{" "}
                      ({validation.checksRun.length} checks • max concurrency:{" "}
                      {validation.maxConcurrentSubtasks ?? 2} • model:{" "}
                      {validation.verifiedModelId ?? "none"})
                    </span>
                  </div>
                  <span className="font-mono text-slate-400">
                    est: {validation.estimatedTotalTokens ?? 0} tok
                  </span>
                </div>
              )}

              {/* Structured Subtask DAG Execution */}
              {selectedRunDetail.subtasks.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Specialist Subtasks ({selectedRunDetail.subtasks.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {selectedRunDetail.subtasks.map((st) => (
                      <div
                        key={st.id}
                        className="p-2.5 rounded-lg bg-[#080C14] border border-slate-800 flex flex-col gap-1"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-white flex items-center gap-1.5">
                            <Bot className="w-3.5 h-3.5 text-cyan-400" />
                            <span>{st.agentId}</span>
                            <span className="text-slate-500 font-mono text-[10px]">
                              ({st.stepKey})
                            </span>
                          </span>
                          <span
                            className={`text-[10px] font-mono uppercase px-1.5 py-0.5 rounded ${
                              st.status === "completed"
                                ? "bg-emerald-500/15 text-emerald-300"
                                : st.status === "running"
                                ? "bg-cyan-500/15 text-cyan-300"
                                : st.status === "failed"
                                ? "bg-rose-500/15 text-rose-300"
                                : "bg-slate-800 text-slate-400"
                            }`}
                          >
                            {st.status}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-300">{st.title}</div>
                        {st.dependsOn.length > 0 && (
                          <div className="text-[10px] text-slate-500 font-mono">
                            depends on: {st.dependsOn.join(", ")}
                          </div>
                        )}
                        {st.resultSummary && (
                          <p className="text-[11px] text-slate-400 line-clamp-3 mt-0.5">
                            {st.resultSummary}
                          </p>
                        )}
                        <div className="text-[10px] font-mono text-slate-500 mt-auto pt-1 flex justify-between">
                          <span>{st.usedTokens} tok</span>
                          <span>{st.durationMs}ms</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Final Verified Answer & Evidence Verification Badge */}
              {activeRun.finalAnswer && (
                <div className="p-3.5 rounded-xl bg-emerald-950/20 border border-emerald-500/30 flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Verified Final Response
                    </span>
                    {evidence.sideEffectGuarantee && (
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-300">
                        {evidence.sideEffectGuarantee ===
                        "private_draft_only_nothing_sent"
                          ? "Private Draft Saved • Nothing Sent"
                          : "Read-Only • Nothing Sent"}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-100 whitespace-pre-wrap leading-relaxed">
                    {activeRun.finalAnswer}
                  </div>
                  {evidence.summary && (
                    <div className="text-[10px] text-emerald-300/80 border-t border-emerald-500/20 pt-1.5">
                      Evidence Check: {evidence.summary}
                    </div>
                  )}
                </div>
              )}

              {/* Authorized Sources Referenced */}
              {activeRun.sourcesJson && activeRun.sourcesJson.length > 0 && (
                <div className="flex flex-col gap-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Verified Sources ({activeRun.sourcesJson.length})
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeRun.sourcesJson.map((src, idx) => (
                      <div
                        key={`${src.kind}-${src.id}-${idx}`}
                        className={`px-2.5 py-1.5 rounded-lg border text-[11px] flex items-center gap-1.5 ${
                          src.isOverdue
                            ? "bg-rose-950/30 border-rose-500/40 text-rose-200"
                            : "bg-[#080C14] border-slate-800 text-slate-300"
                        }`}
                      >
                        {src.kind === "project" ? (
                          <Folder className="w-3 h-3 text-cyan-400 shrink-0" />
                        ) : src.kind === "task" && src.isOverdue ? (
                          <AlertTriangle className="w-3 h-3 text-rose-400 shrink-0" />
                        ) : src.kind === "task" ? (
                          <Clock className="w-3 h-3 text-amber-400 shrink-0" />
                        ) : (
                          <FileText className="w-3 h-3 text-emerald-400 shrink-0" />
                        )}
                        <span className="font-semibold text-white">{src.title}</span>
                        <span className="text-slate-400">• {src.detail}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Private Report Draft Created by Reporting Agent */}
              {selectedRunDetail.drafts.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-purple-300">
                    Saved Private Draft (Not Sent)
                  </div>
                  {selectedRunDetail.drafts.map((draft) => (
                    <div
                      key={draft.id}
                      className="p-3 rounded-lg bg-[#080C14] border border-purple-500/35 flex flex-col gap-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-white">
                          {draft.title}
                        </span>
                        <span className="text-[10px] font-mono text-purple-300">
                          {draft.id} • visibility: {draft.visibility}
                        </span>
                      </div>
                      <pre className="text-[11px] text-slate-300 whitespace-pre-wrap font-sans leading-relaxed">
                        {draft.contentMarkdown}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="text-xs text-slate-500 m-auto text-center py-8">
              Select a coordination run or submit a new request above to trace plan validation, subtasks, citations, and saved drafts.
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
