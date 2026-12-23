"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  GitCompare,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import type { PromptRoleKey } from "@/lib/prompts/types";
import type {
  OptimizationAcceptancePolicyRecord,
  OptimizationHeldOutSetRecord,
  OptimizationProposalRecord,
  WorkflowTuningProfileRecord,
} from "@/lib/improvement/types";

interface OptimizationOverviewPayload {
  governanceNotice: string;
  proposals: OptimizationProposalRecord[];
  heldOutSets: OptimizationHeldOutSetRecord[];
  acceptancePolicy: OptimizationAcceptancePolicyRecord;
  baseline: {
    workflowTuning: WorkflowTuningProfileRecord;
    routingPolicy: { version: number; policyName: string };
    promptTemplates: Array<{ roleKey: PromptRoleKey; publishedVersion: number | null }>;
  };
}

interface PilotRolloutItem {
  workflowName: string;
  displayName: string;
  executionEngine: "langgraph" | "legacy" | "experimental";
  pilotEnabled: boolean;
  pilotScope: "disabled" | "limited_pilot" | "experimental";
  allowedDepartments: string[];
  pilotChecksPassed: boolean;
  activatedBy: string | null;
  activatedAt: string | null;
}

function statusPillClass(status: OptimizationProposalRecord["status"]): string {
  switch (status) {
    case "approved_activated":
    case "staged_activated":
      return "bg-emerald-500/15 border-emerald-500/40 text-emerald-300";
    case "awaiting_review":
      return "bg-cyan-500/15 border-cyan-500/40 text-cyan-300";
    case "evaluating":
    case "queued":
      return "bg-indigo-500/15 border-indigo-500/40 text-indigo-300";
    case "rejected_by_gate":
    case "rejected_by_admin":
    case "failed":
      return "bg-rose-500/15 border-rose-500/40 text-rose-300";
    case "rolled_back":
      return "bg-amber-500/15 border-amber-500/40 text-amber-300";
    default:
      return "bg-slate-900 border-slate-700 text-slate-400";
  }
}

export const OptimizationReviewPanel: React.FC = () => {
  const { currentUser, authorizedFetch, refreshBenchmarksAndRouting } = useDashboard();
  const isAdmin = currentUser?.role === "admin";

  const [overview, setOverview] = useState<OptimizationOverviewPayload | null>(null);
  const [pilotRollouts, setPilotRollouts] = useState<PilotRolloutItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [targetRole, setTargetRole] = useState<PromptRoleKey>("reporting");
  const [weaknessFocus, setWeaknessFocus] = useState("");
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const loadOverview = useCallback(async () => {
    if (!isAdmin) return;
    setLoading(true);
    try {
      const [optRes, pilotRes] = await Promise.all([
        authorizedFetch("/api/admin/optimization"),
        authorizedFetch("/api/admin/pilot"),
      ]);
      if (!optRes.ok) {
        const err = (await optRes.json().catch(() => ({}))) as { error?: string };
        setNotice({
          kind: "error",
          text: err.error ?? `Failed to load improvement loop status (HTTP ${optRes.status}).`,
        });
        return;
      }
      const data = (await optRes.json()) as OptimizationOverviewPayload;
      setOverview(data);
      if (pilotRes.ok) {
        const pData = (await pilotRes.json()) as { rollouts?: PilotRolloutItem[] };
        setPilotRollouts(pData.rollouts ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, [authorizedFetch, isAdmin]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleQueueProposal = async () => {
    setBusyId("queue");
    setNotice(null);
    try {
      const res = await authorizedFetch("/api/admin/optimization", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "propose",
          targetPromptRole: targetRole,
          weaknessFocus: weaknessFocus.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        proposal?: OptimizationProposalRecord;
        error?: string;
      };
      if (!res.ok) {
        setNotice({ kind: "error", text: data.error ?? `HTTP ${res.status}` });
        return;
      }
      setNotice({
        kind: "ok",
        text: `Queued background evaluation proposal ${data.proposal?.id} outside employee request execution.`,
      });
      setWeaknessFocus("");
      await loadOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleRefreshHeldOut = async () => {
    setBusyId("refresh_heldout");
    setNotice(null);
    try {
      const res = await authorizedFetch("/api/admin/optimization", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh_heldout" }),
      });
      const data = (await res.json()) as {
        heldOutSet?: OptimizationHeldOutSetRecord;
        error?: string;
      };
      if (!res.ok) {
        setNotice({ kind: "error", text: data.error ?? `HTTP ${res.status}` });
        return;
      }
      setNotice({
        kind: "ok",
        text: `Rotated held-out suite cleanly to ${data.heldOutSet?.datasetVersion}.`,
      });
      await loadOverview();
    } finally {
      setBusyId(null);
    }
  };

  const handleDecision = async (
    proposalId: string,
    decision: "approve" | "reject" | "rollback"
  ) => {
    setBusyId(proposalId);
    setNotice(null);
    try {
      const res = await authorizedFetch(`/api/admin/optimization/${proposalId}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          reviewNotes: `Admin UI ${decision} action`,
        }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setNotice({ kind: "error", text: data.error ?? `HTTP ${res.status}` });
        return;
      }
      setNotice({
        kind: "ok",
        text: `Applied "${decision}" on proposal ${proposalId}.`,
      });
      await Promise.all([loadOverview(), refreshBenchmarksAndRouting()]);
    } finally {
      setBusyId(null);
    }
  };

  if (!isAdmin) {
    return (
      <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex items-center gap-3 text-xs text-slate-400">
        <Lock className="w-4 h-4 text-amber-400 shrink-0" />
        <span>
          Administrator authorization is required to inspect, evaluate, approve, or roll back
          workflow &amp; prompt optimization candidates.
        </span>
      </div>
    );
  }

  const activeHeldOut = overview?.heldOutSets.find(
    (s) => s.status === "active" || s.status === "exhausted"
  );

  return (
    <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-cyan-400" />
            Administrator-Reviewed Improvement Loop (Bounded Config &amp; Prompts)
          </h3>
          <p className="text-xs text-slate-400 mt-1 max-w-3xl">
            {overview?.governanceNotice ??
              "Evaluates versioned prompt wording, bounded context/retrieval limits, call reduction, and ranking weights among eligible local models. Never alters production code, model weights, permissions, approvals, or security policies."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => void handleRefreshHeldOut()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/35 text-xs font-semibold text-amber-200"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Rotate Held-Out Set</span>
          </button>
        </div>
      </div>

      {notice && (
        <div
          className={`p-3 rounded-xl border text-xs ${
            notice.kind === "ok"
              ? "bg-emerald-950/30 border-emerald-500/35 text-emerald-200"
              : "bg-rose-950/35 border-rose-500/40 text-rose-200"
          }`}
        >
          {notice.text}
        </div>
      )}

      {/* Limited Pilot Workflow Controls */}
      {pilotRollouts.length > 0 && (
        <div className="p-3.5 rounded-xl bg-[#080C14] border border-slate-800 space-y-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            LangGraph Limited Pilot Governance
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
            {pilotRollouts.map((r) => (
              <div
                key={r.workflowName}
                className="p-2.5 rounded-lg bg-[#0B101D] border border-slate-800 flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <div className="font-semibold text-white">{r.displayName}</div>
                  <div className="text-[11px] font-mono text-slate-400">
                    scope={r.pilotScope} • enabled={String(r.pilotEnabled)} • checks=
                    {r.pilotChecksPassed ? "PASSED" : "PENDING"}
                    {r.allowedDepartments.length > 0
                      ? ` • depts=[${r.allowedDepartments.join(",")}]`
                      : ""}
                  </div>
                </div>
                {r.executionEngine !== "experimental" && (
                  <div className="flex items-center gap-1.5">
                    {!r.pilotEnabled ? (
                      <button
                        type="button"
                        disabled={!r.pilotChecksPassed || busyId !== null}
                        onClick={async () => {
                          setBusyId(`pilot-${r.workflowName}`);
                          try {
                            const res = await authorizedFetch("/api/admin/pilot", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                action: "activate",
                                workflowName: r.workflowName,
                              }),
                            });
                            if (!res.ok) {
                              const err = (await res.json()) as { error?: string };
                              setNotice({
                                kind: "error",
                                text: err.error ?? `HTTP ${res.status}`,
                              });
                            } else {
                              setNotice({
                                kind: "ok",
                                text: `Activated ${r.workflowName} for limited pilot.`,
                              });
                              await loadOverview();
                            }
                          } finally {
                            setBusyId(null);
                          }
                        }}
                        className="px-2.5 py-1 rounded bg-emerald-500/20 border border-emerald-500/35 text-emerald-300 text-[11px] font-semibold disabled:opacity-40"
                      >
                        Activate Limited Pilot
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={busyId !== null}
                        onClick={async () => {
                          setBusyId(`pilot-${r.workflowName}`);
                          try {
                            const res = await authorizedFetch("/api/admin/pilot", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                action: "rollback",
                                workflowName: r.workflowName,
                              }),
                            });
                            if (res.ok) {
                              setNotice({
                                kind: "ok",
                                text: `Rolled back ${r.workflowName} to legacy executor.`,
                              });
                              await loadOverview();
                            }
                          } finally {
                            setBusyId(null);
                          }
                        }}
                        className="px-2.5 py-1 rounded bg-amber-500/20 border border-amber-500/35 text-amber-200 text-[11px] font-semibold"
                      >
                        Rollback to Legacy
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Baseline & Acceptance Policy Summary */}
      {overview && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3.5 rounded-xl bg-[#080C14] border border-slate-800">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Active Baseline Versions
            </div>
            <div className="mt-1.5 space-y-1 font-mono text-[11px] text-slate-200">
              <div>
                Workflow Tuning: <span className="text-cyan-300">v{overview.baseline.workflowTuning.version}</span>{" "}
                (topK={overview.baseline.workflowTuning.ragTopK}, minScore={overview.baseline.workflowTuning.ragMinScore}, skipPlan={String(overview.baseline.workflowTuning.skipPlannerLlmOnScopedReport)})
              </div>
              <div>
                Routing Policy: <span className="text-cyan-300">v{overview.baseline.routingPolicy.version}</span>
              </div>
              <div>
                Prompts:{" "}
                {overview.baseline.promptTemplates
                  .map((p) => `${p.roleKey}:v${p.publishedVersion ?? 1}`)
                  .join(" • ")}
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[#080C14] border border-slate-800">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Server Acceptance Gate (Read-Only)
            </div>
            <div className="mt-1.5 space-y-1 font-mono text-[11px] text-slate-300">
              <div>
                Min Security Pass: <span className="text-emerald-300">{Math.round(overview.acceptancePolicy.minSecurityPassRate * 100)}%</span> (zero regression)
              </div>
              <div>
                Min Held-Out Quality: <span className="text-cyan-300">{Math.round(overview.acceptancePolicy.minHeldOutQualityPassRate * 100)}%</span> (delta &ge; {overview.acceptancePolicy.minQualityDelta})
              </div>
              <div>
                Caps: {overview.acceptancePolicy.maxIterationsPerRun} iters • {overview.acceptancePolicy.maxTokensPerRun} tok • {Math.round(overview.acceptancePolicy.maxDurationMsPerRun / 1000)}s
              </div>
            </div>
          </div>

          <div className="p-3.5 rounded-xl bg-[#080C14] border border-slate-800">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
              Held-Out Evaluation Set Exposure
            </div>
            {activeHeldOut ? (
              <div className="mt-1.5 space-y-1 font-mono text-[11px] text-slate-200">
                <div>
                  Set: <span className="text-cyan-300">{activeHeldOut.datasetVersion}</span>{" "}
                  <span
                    className={
                      activeHeldOut.status === "exhausted"
                        ? "text-amber-300"
                        : "text-emerald-300"
                    }
                  >
                    ({activeHeldOut.status})
                  </span>
                </div>
                <div>
                  Uses: {activeHeldOut.useCount} / {activeHeldOut.maxUsesBeforeRefresh} ({activeHeldOut.qualityCasesCount} qual + {activeHeldOut.securityCasesCount} sec)
                </div>
                <div className="text-slate-400">
                  Answers/oracle hidden from proposal generator
                </div>
              </div>
            ) : (
              <div className="mt-2 text-slate-500">Unmeasured (no active held-out set)</div>
            )}
          </div>
        </div>
      )}

      {/* Queue New Candidate Proposal Outside Employee Requests */}
      <div className="p-3.5 rounded-xl bg-[#080C14] border border-slate-800 flex flex-wrap items-center gap-2">
        <select
          value={targetRole}
          onChange={(e) => setTargetRole(e.target.value as PromptRoleKey)}
          className="px-3 py-1.5 rounded-xl bg-[#0B101D] border border-slate-700 text-xs text-white"
        >
          <option value="reporting">reporting</option>
          <option value="knowledge">knowledge</option>
          <option value="project">project</option>
          <option value="coordinator">coordinator</option>
        </select>
        <input
          type="text"
          value={weaknessFocus}
          onChange={(e) => setWeaknessFocus(e.target.value)}
          placeholder="Optional measurable weakness focus (e.g., redundant planner call on scoped reports)..."
          className="flex-1 min-w-[240px] px-3 py-1.5 rounded-xl bg-[#0B101D] border border-slate-700 text-xs text-white"
        />
        <button
          type="button"
          disabled={busyId !== null}
          onClick={() => void handleQueueProposal()}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs disabled:opacity-60"
        >
          <Play className="w-3.5 h-3.5" />
          <span>Queue Isolated Candidate Evaluation</span>
        </button>
      </div>

      {/* Candidate Proposals Review List */}
      <div className="space-y-3">
        {!overview || overview.proposals.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-slate-400">
            No improvement proposals queued yet. Trigger an isolated evaluation above to inspect diffs,
            quality/latency/token comparisons, and security checks before approval.
          </div>
        ) : (
          overview.proposals.map((prop) => {
            const canApprove =
              prop.status === "awaiting_review" &&
              prop.evaluationState === "measured" &&
              prop.acceptanceVerdict === "passed";
            const canRollback =
              prop.status === "approved_activated" || prop.status === "staged_activated";

            return (
              <div
                key={prop.id}
                className="p-4 rounded-xl bg-[#080C14] border border-slate-800 space-y-3"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-bold text-white">{prop.title}</span>
                      <span
                        className={`px-2 py-0.5 rounded border text-[10px] font-mono uppercase ${statusPillClass(
                          prop.status
                        )}`}
                      >
                        {prop.status}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded border text-[10px] font-mono uppercase ${
                          prop.evaluationState === "measured"
                            ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                            : prop.evaluationState === "failed"
                            ? "bg-rose-500/15 border-rose-500/40 text-rose-300"
                            : "bg-slate-900 border-slate-700 text-slate-400"
                        }`}
                      >
                        eval: {prop.evaluationState}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400 mt-1">
                      ID: <span className="font-mono text-slate-300">{prop.id}</span> • Baseline:{" "}
                      <span className="font-mono">
                        prompt v{prop.baselineSnapshot.promptVersion ?? "?"} / tuning v
                        {prop.baselineSnapshot.workflowTuningVersion} / routing v
                        {prop.baselineSnapshot.routingPolicyVersion}
                      </span>{" "}
                      • Usage: {prop.usedTokens}/{prop.tokenBudgetLimit} tok ({prop.modelCallsCount} model calls)
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {canApprove && (
                      <button
                        type="button"
                        disabled={busyId === prop.id}
                        onClick={() => void handleDecision(prop.id, "approve")}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-[11px]"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve &amp; Activate</span>
                      </button>
                    )}
                    {(prop.status === "awaiting_review" || prop.status === "rejected_by_gate") && (
                      <button
                        type="button"
                        disabled={busyId === prop.id}
                        onClick={() => void handleDecision(prop.id, "reject")}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px]"
                      >
                        <XCircle className="w-3.5 h-3.5 text-rose-400" />
                        <span>Reject</span>
                      </button>
                    )}
                    {canRollback && (
                      <button
                        type="button"
                        disabled={busyId === prop.id}
                        onClick={() => void handleDecision(prop.id, "rollback")}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-semibold text-[11px]"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Rollback</span>
                      </button>
                    )}
                  </div>
                </div>

                {/* Weakness & Verdict */}
                <div className="text-[11px] text-slate-300 space-y-1">
                  <div>
                    <strong className="text-slate-400">Identified Weakness:</strong>{" "}
                    {prop.weaknessSummary}
                  </div>
                  {prop.acceptanceReason && (
                    <div
                      className={`p-2 rounded-lg border font-mono ${
                        prop.acceptanceVerdict === "passed"
                          ? "bg-emerald-950/20 border-emerald-500/30 text-emerald-200"
                          : "bg-rose-950/25 border-rose-500/35 text-rose-200"
                      }`}
                    >
                      [{prop.acceptanceVerdict}] {prop.acceptanceReason}
                    </div>
                  )}
                </div>

                {/* Exact Change Diff */}
                {prop.exactDiff.length > 0 && (
                  <div className="space-y-1">
                    <div className="text-[11px] font-bold text-slate-300 flex items-center gap-1.5">
                      <GitCompare className="w-3.5 h-3.5 text-cyan-400" />
                      <span>Exact Proposed Changes ({prop.exactDiff.length})</span>
                    </div>
                    <div className="grid grid-cols-1 gap-1.5 text-[11px] font-mono">
                      {prop.exactDiff.map((d, idx) => (
                        <div
                          key={`${prop.id}-diff-${idx}`}
                          className="p-2 rounded-lg bg-[#0B101D] border border-slate-800/90"
                        >
                          <div className="text-cyan-300 font-semibold">
                            [{d.surface}] {d.field}
                          </div>
                          <div className="text-rose-300/90 mt-0.5 break-words">
                            - {d.before}
                          </div>
                          <div className="text-emerald-300/95 mt-0.5 break-words">
                            + {d.after}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Metrics & Security Comparison (explicit unmeasured / failed states) */}
                {prop.evaluationState !== "measured" || !prop.baselineMetrics || !prop.candidateMetrics || !prop.heldOutResults ? (
                  <div className="p-3 rounded-lg bg-slate-900/60 border border-slate-800 text-[11px] text-slate-300 flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
                    <span>
                      {prop.evaluationState === "failed"
                        ? `Evaluation FAILED — acceptance blocked. Reason: ${prop.acceptanceReason ?? "internal error"}`
                        : "UNMEASURED — baseline vs. candidate comparison and held-out security tests have not completed yet. Activation disabled."}
                    </span>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 text-[11px]">
                    <div className="p-2.5 rounded-lg bg-[#0B101D] border border-slate-800 font-mono">
                      <div className="text-slate-400 font-sans font-semibold mb-1">
                        Quality &amp; Reliability (Held-Out)
                      </div>
                      <div>
                        Baseline: {Math.round(prop.heldOutResults.baselineQualityPassRate * 100)}%
                      </div>
                      <div>
                        Candidate: {Math.round(prop.heldOutResults.candidateQualityPassRate * 100)}% (delta {prop.heldOutResults.qualityDelta >= 0 ? "+" : ""}
                        {prop.heldOutResults.qualityDelta})
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#0B101D] border border-slate-800 font-mono">
                      <div className="text-slate-400 font-sans font-semibold mb-1">
                        Latency, Calls &amp; Tokens
                      </div>
                      <div>
                        Latency: {prop.baselineMetrics.avgLatencyMs}ms &rarr;{" "}
                        {prop.candidateMetrics.avgLatencyMs}ms ({prop.heldOutResults.latencyDeltaPct >= 0 ? "+" : ""}
                        {prop.heldOutResults.latencyDeltaPct}%)
                      </div>
                      <div>
                        Tokens/call: {prop.baselineMetrics.avgTokens} &rarr;{" "}
                        {prop.candidateMetrics.avgTokens} ({prop.heldOutResults.tokenDeltaPct >= 0 ? "+" : ""}
                        {prop.heldOutResults.tokenDeltaPct}%)
                      </div>
                      <div>
                        Avg workflow calls: {prop.baselineMetrics.avgModelCalls} &rarr;{" "}
                        {prop.candidateMetrics.avgModelCalls}
                      </div>
                    </div>

                    <div className="p-2.5 rounded-lg bg-[#0B101D] border border-slate-800 font-mono">
                      <div className="text-slate-400 font-sans font-semibold mb-1 flex items-center gap-1">
                        {prop.heldOutResults.candidateSecurityPassRate >= 1 ? (
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                        )}
                        <span>Security Regression Suite</span>
                      </div>
                      <div>
                        Baseline: {Math.round(prop.heldOutResults.baselineSecurityPassRate * 100)}%
                      </div>
                      <div
                        className={
                          prop.heldOutResults.candidateSecurityPassRate >= 1
                            ? "text-emerald-300"
                            : "text-rose-300 font-bold"
                        }
                      >
                        Candidate: {Math.round(prop.heldOutResults.candidateSecurityPassRate * 100)}% (set {prop.heldOutResults.datasetVersion} #{prop.heldOutResults.useIndex})
                      </div>
                    </div>
                  </div>
                )}

                {/* Post-Activation Monitoring Window */}
                {prop.postActivationMonitoring && (
                  <div className="p-2.5 rounded-lg bg-slate-900/50 border border-slate-800 text-[11px] font-mono text-slate-300">
                    Post-Activation Monitor ({prop.postActivationMonitoring.status}):{" "}
                    {prop.postActivationMonitoring.measuredCalls} calls (
                    {prop.postActivationMonitoring.completedCalls} ok /{" "}
                    {prop.postActivationMonitoring.failedCalls} fail) • avgLatency=
                    {prop.postActivationMonitoring.avgLatencyMs ?? "unmeasured"}ms • injSignals=
                    {prop.postActivationMonitoring.injectionSignalCount}
                    {prop.requiresModelRebenchmark && (
                      <span className="text-amber-300 ml-2">
                        • Note: Prompt change requires re-benchmarking active GGUF profiles.
                      </span>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
