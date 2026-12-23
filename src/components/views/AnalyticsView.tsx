"use client";

import React, { useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BarChart2,
  Bot,
  Folder,
  GitBranch,
  RotateCcw,
  Save,
  ShieldAlert,
  ShieldCheck,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import { OptimizationReviewPanel } from "@/components/improvement/OptimizationReviewPanel";
import type { RoutableTaskCategory } from "@/lib/benchmarks/types";
import type { CategoryThresholdRule, RoutingRankingWeights } from "@/lib/routing/types";

export const AnalyticsView: React.FC = () => {
  const {
    currentUser,
    recentRuns,
    totalTokensGenerated,
    agentDefinitions,
    projects,
    tasks,
    coordinationRuns,
    clusterHealth,
    activeRoutingPolicy,
    routingPolicies,
    routingDecisions,
    benchmarkJobs,
    modelApprovalHistory,
    saveRoutingPolicy,
    rollbackRoutingPolicyVersion,
    refreshBenchmarksAndRouting,
  } = useDashboard();

  const isAdmin = currentUser?.role === "admin";
  const [policyName, setPolicyName] = useState("");
  const [weights, setWeights] = useState<RoutingRankingWeights>({
    qualityWeight: 0.45,
    latencyWeight: 0.25,
    queueLoadWeight: 0.2,
    resourceFitWeight: 0.1,
  });
  const [fallbackEnabled, setFallbackEnabled] = useState(true);
  const [thresholds, setThresholds] = useState<
    Record<RoutableTaskCategory, CategoryThresholdRule> | null
  >(null);
  const [policyNotice, setPolicyNotice] = useState<{
    kind: "ok" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!activeRoutingPolicy) return;
    setPolicyName(activeRoutingPolicy.policyName);
    setWeights(activeRoutingPolicy.rankingWeights);
    setFallbackEnabled(activeRoutingPolicy.fallbackEnabled);
    setThresholds(activeRoutingPolicy.categoryThresholds);
  }, [activeRoutingPolicy]);

  const completedRuns = recentRuns.filter((r) => r.status === "completed");
  const avgDurationMs =
    completedRuns.length > 0
      ? Math.round(
          completedRuns.reduce((s, r) => s + (r.generationDurationMs ?? 0), 0) /
            completedRuns.length
        )
      : null;
  const overdueTasksCount = tasks.filter((t) => t.isOverdue).length;

  const failureEvents = [
    ...routingDecisions
      .filter(
        (d) =>
          d.outcomeStatus === "no_eligible_model" ||
          d.outcomeStatus === "fallback_failed" ||
          d.fallbackUsed
      )
      .map((d) => ({
        id: `rd-${d.id}`,
        kind: d.fallbackUsed ? "routing_fallback" : "routing_blocked",
        label: `${d.taskCategory} (${d.outcomeStatus})`,
        detail: d.selectionReason,
        createdAt: d.createdAt,
      })),
    ...benchmarkJobs
      .filter((j) => j.status === "failed" || j.failedRuns > 0 || j.status === "cancelled")
      .map((j) => ({
        id: `bj-${j.id}`,
        kind: "benchmark_failure",
        label: `${j.modelId} (Job #${j.id} • ${j.status})`,
        detail: `${j.failedRuns}/${j.totalRuns} failed run(s): ${j.errorMessage || j.progressMessage || "inspect profile"}`,
        createdAt: j.createdAt,
      })),
    ...modelApprovalHistory
      .filter((h) => h.nextState === "stale" || h.nextState === "disabled")
      .map((h) => ({
        id: `mh-${h.id}`,
        kind: `model_${h.nextState}`,
        label: `${h.modelId} (${h.previousState} -> ${h.nextState})`,
        detail: h.reason,
        createdAt: h.createdAt,
      })),
  ].sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));

  const handleSavePolicy = async () => {
    if (!thresholds) return;
    setPolicyNotice(null);
    const res = await saveRoutingPolicy({
      policyName: policyName.trim() || "Updated Routing Policy",
      description:
        activeRoutingPolicy?.description ||
        "Local capability & ranked preference policy",
      categoryThresholds: thresholds,
      rankingWeights: weights,
      fallbackEnabled,
    });
    if (!res.ok) {
      setPolicyNotice({ kind: "error", text: res.error || "Failed saving policy." });
      return;
    }
    setPolicyNotice({
      kind: "ok",
      text: `Activated routing policy v${res.policy?.version} (external providers locked disabled).`,
    });
  };

  const handleRollbackPolicy = async () => {
    setPolicyNotice(null);
    const res = await rollbackRoutingPolicyVersion();
    if (!res.ok) {
      setPolicyNotice({ kind: "error", text: res.error || "Rollback failed." });
      return;
    }
    setPolicyNotice({
      kind: "ok",
      text: `Rolled back active routing policy to v${res.policy?.version}.`,
    });
  };

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full pb-8">
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <BarChart2 className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">
              Routing Policy, Selection Audit &amp; Workspace Telemetry
            </h2>
          </div>
          <p className="text-xs text-slate-400 max-w-2xl">
            Live PostgreSQL telemetry, local routing policy thresholds, model selection reasons,
            and failure/revalidation history.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold ${
              clusterHealth.ready
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                : "bg-amber-500/10 border-amber-500/30 text-amber-300"
            }`}
          >
            Runtime: {clusterHealth.ready ? "Operational" : clusterHealth.status}
          </span>
          <button
            type="button"
            onClick={() => void refreshBenchmarksAndRouting()}
            className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200"
          >
            Refresh
          </button>
        </div>
      </div>

      {/* Live Persisted Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-[#0B101D] border border-slate-800">
          <span className="text-xs text-slate-400 font-medium">
            Recorded Inference Runs
          </span>
          <div className="text-2xl font-extrabold text-white mt-1">
            {recentRuns.length}
          </div>
          <div className="text-xs text-slate-400 mt-2">
            {completedRuns.length} completed
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#0B101D] border border-slate-800">
          <span className="text-xs text-slate-400 font-medium">
            Actual Tokens Processed
          </span>
          <div className="text-2xl font-extrabold text-white mt-1">
            {totalTokensGenerated.toLocaleString()}
          </div>
          <div className="text-xs text-cyan-400 mt-2">
            Avg latency: {avgDurationMs !== null ? `${avgDurationMs}ms` : "unmeasured"}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#0B101D] border border-slate-800">
          <span className="text-xs text-slate-400 font-medium">
            Authorized Projects &amp; Tasks
          </span>
          <div className="text-2xl font-extrabold text-white mt-1 flex items-center gap-2">
            <Folder className="w-5 h-5 text-cyan-400" />
            <span>{projects.length}</span>
          </div>
          <div
            className={`flex items-center gap-1 text-xs font-medium mt-2 ${
              overdueTasksCount > 0 ? "text-rose-400" : "text-emerald-400"
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>
              {tasks.length} tasks ({overdueTasksCount} overdue)
            </span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#0B101D] border border-slate-800">
          <span className="text-xs text-slate-400 font-medium">
            Routing Decisions Recorded
          </span>
          <div className="text-2xl font-extrabold text-white mt-1 flex items-center gap-2">
            <GitBranch className="w-5 h-5 text-emerald-400" />
            <span>{routingDecisions.length}</span>
          </div>
          <div className="flex items-center gap-1 text-slate-400 text-xs font-medium mt-2">
            <Bot className="w-3.5 h-3.5" />
            <span>
              {agentDefinitions.filter((a) => a.isEnabled).length} agents •{" "}
              {coordinationRuns.length} coord runs
            </span>
          </div>
        </div>
      </div>

      {/* Phase 10E: Administrator-Reviewed Improvement Loop */}
      <OptimizationReviewPanel />

      {/* Routing Policy Settings */}
      {activeRoutingPolicy && thresholds && (
        <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-cyan-400" />
                Routing Policy Settings (Active v{activeRoutingPolicy.version})
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Controls automatic model filtering thresholds and weighted ranking.
                External providers permanently{" "}
                <strong className="text-emerald-400">BLOCKED</strong>.
              </p>
            </div>

            {isAdmin && (
              <div className="flex items-center gap-2">
                {activeRoutingPolicy.previousActiveVersion && (
                  <button
                    type="button"
                    onClick={() => void handleRollbackPolicy()}
                    className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs text-slate-200 flex items-center gap-1.5"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Rollback to v{activeRoutingPolicy.previousActiveVersion}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleSavePolicy()}
                  className="px-3.5 py-1.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>Activate New Version</span>
                </button>
              </div>
            )}
          </div>

          {policyNotice && (
            <div
              className={`px-3 py-2 rounded-xl border text-xs ${
                policyNotice.kind === "error"
                  ? "bg-rose-950/30 border-rose-500/40 text-rose-200"
                  : "bg-emerald-950/30 border-emerald-500/40 text-emerald-200"
              }`}
            >
              {policyNotice.text}
            </div>
          )}

          {/* Weights & Fallback Controls */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
            <div>
              <span className="text-[10px] text-slate-400 block mb-1">
                Quality Weight
              </span>
              <input
                type="number"
                step="0.05"
                disabled={!isAdmin}
                value={weights.qualityWeight}
                onChange={(e) =>
                  setWeights({ ...weights, qualityWeight: Number(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-700 text-white font-mono disabled:opacity-60"
              />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block mb-1">
                Latency Weight
              </span>
              <input
                type="number"
                step="0.05"
                disabled={!isAdmin}
                value={weights.latencyWeight}
                onChange={(e) =>
                  setWeights({ ...weights, latencyWeight: Number(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-700 text-white font-mono disabled:opacity-60"
              />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block mb-1">
                Queue Load Weight
              </span>
              <input
                type="number"
                step="0.05"
                disabled={!isAdmin}
                value={weights.queueLoadWeight}
                onChange={(e) =>
                  setWeights({ ...weights, queueLoadWeight: Number(e.target.value) })
                }
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-700 text-white font-mono disabled:opacity-60"
              />
            </div>
            <div>
              <span className="text-[10px] text-slate-400 block mb-1">
                Resource Fit Weight
              </span>
              <input
                type="number"
                step="0.05"
                disabled={!isAdmin}
                value={weights.resourceFitWeight}
                onChange={(e) =>
                  setWeights({
                    ...weights,
                    resourceFitWeight: Number(e.target.value),
                  })
                }
                className="w-full px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-700 text-white font-mono disabled:opacity-60"
              />
            </div>
            <label className="flex items-center gap-2 pt-4 text-slate-200">
              <input
                type="checkbox"
                disabled={!isAdmin}
                checked={fallbackEnabled}
                onChange={(e) => setFallbackEnabled(e.target.checked)}
              />
              <span>Fallback Enabled</span>
            </label>
          </div>

          {/* Per-Category Thresholds */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2 text-[11px]">
            {(Object.keys(thresholds) as RoutableTaskCategory[]).map((cat) => {
              const rule = thresholds[cat];
              return (
                <div
                  key={cat}
                  className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-mono text-white font-semibold">{cat}</div>
                    <div className="text-[10px] text-slate-500">
                      minCtx {rule.minContextLimit} •{" "}
                      {rule.requireHumanReview ? "human-review" : "auto-gate"}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 font-mono">
                    <span className="text-slate-400">pass&ge;</span>
                    <input
                      type="number"
                      step="0.05"
                      min="0"
                      max="1"
                      disabled={!isAdmin}
                      value={rule.minPassRate}
                      onChange={(e) =>
                        setThresholds({
                          ...thresholds,
                          [cat]: { ...rule, minPassRate: Number(e.target.value) },
                        })
                      }
                      className="w-14 px-1.5 py-0.5 rounded bg-[#0B101D] border border-slate-700 text-cyan-300"
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {routingPolicies.length > 1 && (
            <div className="text-[11px] text-slate-500 font-mono">
              Policy history:{" "}
              {routingPolicies
                .slice(0, 6)
                .map((p) => `v${p.version}(${p.status})`)
                .join(" • ")}
            </div>
          )}
        </div>
      )}

      {/* Request Routing Decisions & Selection Reasons */}
      <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <GitBranch className="w-4 h-4 text-cyan-400" />
          Request Routing Decisions &amp; Selection Reasons
        </h3>
        {routingDecisions.length === 0 ? (
          <div className="text-xs text-slate-500 py-3">
            No routed requests logged yet.
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {routingDecisions.slice(0, 15).map((d) => (
              <details
                key={d.id}
                className={`p-3 rounded-xl border text-xs ${
                  d.outcomeStatus === "no_eligible_model" ||
                  d.outcomeStatus === "fallback_failed"
                    ? "bg-rose-950/20 border-rose-500/40"
                    : d.fallbackUsed
                    ? "bg-amber-950/20 border-amber-500/40"
                    : "bg-[#080C14] border-slate-800"
                }`}
              >
                <summary className="flex flex-wrap items-center justify-between gap-2 cursor-pointer">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-cyan-300 font-semibold">
                      {d.taskCategory}
                    </span>
                    <span className="text-slate-400">
                      ({d.requestKind}
                      {d.agentId ? ` • agent=${d.agentId}` : ""})
                    </span>
                    <span className="text-white font-mono">
                      &rarr; {d.selectedModelId || "NONE"}
                      {d.fallbackUsed && d.fallbackModelId
                        ? ` (fallback: ${d.fallbackModelId})`
                        : ""}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-700 text-[10px] font-mono">
                      policy v{d.routingPolicyVersion}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-slate-400">
                    {d.outcomeStatus} • {new Date(d.createdAt).toLocaleTimeString()}
                  </span>
                </summary>
                <div className="mt-2 pt-2 border-t border-slate-800/80 text-[11px] text-slate-300 flex flex-col gap-1.5">
                  <div>
                    <strong className="text-slate-400">Selection Reason:</strong>{" "}
                    {d.selectionReason}
                  </div>
                  {d.candidates.length > 0 && (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 font-mono text-[10px]">
                      {d.candidates.map((c) => (
                        <div
                          key={c.modelId}
                          className={`p-2 rounded border ${
                            c.eligible
                              ? "bg-emerald-950/15 border-emerald-500/30 text-emerald-200"
                              : "bg-slate-900/70 border-slate-800 text-slate-400"
                          }`}
                        >
                          <div>
                            {c.modelId} [{c.activationState}] •{" "}
                            {c.eligible ? `ELIGIBLE score=${c.rankScore}` : "FILTERED"}
                          </div>
                          {!c.eligible && c.filterReasons.length > 0 && (
                            <div className="text-rose-300 mt-0.5">
                              {c.filterReasons[0]}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </details>
            ))}
          </div>
        )}
      </div>

      {/* Benchmark, Staleness & Outage Failure History */}
      <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-rose-400" />
          Failure, Fallback &amp; Revalidation History
        </h3>
        {failureEvents.length === 0 ? (
          <div className="text-xs text-slate-500 py-2">
            No benchmark failures, model fallbacks, or stale invalidation events recorded.
          </div>
        ) : (
          <div className="flex flex-col gap-1.5 text-xs">
            {failureEvents.slice(0, 12).map((ev) => (
              <div
                key={ev.id}
                className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800 flex flex-wrap items-center justify-between gap-2"
              >
                <div>
                  <span className="font-mono text-rose-300 font-semibold">
                    [{ev.kind}] {ev.label}
                  </span>
                  <div className="text-[11px] text-slate-400 mt-0.5">{ev.detail}</div>
                </div>
                <span className="font-mono text-[10px] text-slate-500">
                  {new Date(ev.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent Runs Breakdown (Preserved) */}
      <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
        <h3 className="text-sm font-bold text-white flex items-center gap-2">
          <Activity className="w-4 h-4 text-cyan-400" />
          Latest Persisted Inference Calls
        </h3>
        {recentRuns.length === 0 ? (
          <div className="text-xs text-slate-500 py-4">
            No inference telemetry recorded yet in PostgreSQL.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 text-slate-400">
                  <th className="py-2 pr-3">Model</th>
                  <th className="py-2 pr-3">Kind</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Queue</th>
                  <th className="py-2 pr-3">Duration</th>
                  <th className="py-2">Total Tokens</th>
                </tr>
              </thead>
              <tbody>
                {recentRuns.slice(0, 12).map((run) => (
                  <tr
                    key={run.id}
                    className="border-b border-slate-800/60 text-slate-300"
                  >
                    <td className="py-2 pr-3 font-mono">{run.modelId}</td>
                    <td className="py-2 pr-3 font-mono text-cyan-300">
                      {run.callKind ?? run.requestType}
                    </td>
                    <td className="py-2 pr-3">{run.status}</td>
                    <td className="py-2 pr-3 font-mono">{run.queueTimeMs}ms</td>
                    <td className="py-2 pr-3 font-mono">
                      {run.generationDurationMs ?? 0}ms
                    </td>
                    <td className="py-2 font-mono">
                      {run.totalTokens ?? "unreported"}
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
