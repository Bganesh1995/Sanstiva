"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Database,
  Lock,
  RefreshCw,
  Server,
  Settings,
  Shield,
  Trash2,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";

interface AdminTelemetryPayload {
  window: "1h" | "24h" | "7d" | "30d";
  generatedAt: string;
  queues: {
    inferenceScheduler: {
      activeCount: number;
      maxConcurrent: number;
      queuedCount: number;
      maxQueueSize: number;
      activeModelId: string | null;
    };
    agentWorker: {
      workerId: string | null;
      status: string;
      stale: boolean;
      queuedJobs: number;
      runningJobs: number;
      awaitingApprovalJobs: number;
      queuedCoordinationRuns?: number;
      runningCoordinationRuns?: number;
    };
    documentWorker: {
      workerId: string | null;
      status: string;
      stale: boolean;
      pendingJobs: number;
      processingJobs: number;
    };
    tasks: {
      queued: number;
      running: number;
      awaitingApproval: number;
      overdueActive: number;
    };
    coordination: {
      planning: number;
      awaitingClarification: number;
      queued: number;
      running: number;
    };
    documents: {
      pending: number;
      processing: number;
      indexed: number;
      failed: number;
    };
    controlledApprovals: {
      pendingApproval: number;
      approved: number;
      executed: number;
      rejected: number;
      expired: number;
      failed: number;
    };
  };
  modelHealth: {
    readiness: {
      ready: boolean;
      status: string;
      activeModel: string | null;
      message: string;
    };
    models: Array<{
      id: string;
      loaded: boolean;
      healthy: boolean;
      benchmarked: boolean;
      configuredContextLimit: number;
      toolCalling: string;
      structuredOutput: string;
    }>;
  };
  latency: {
    totalCalls: number;
    completedCalls: number;
    failedCalls: number;
    overloadedCalls: number;
    timedOutCalls: number;
    avgQueueTimeMs: number | null;
    p50DurationMs: number | null;
    p95DurationMs: number | null;
    p99DurationMs: number | null;
    p50TtftMs: number | null;
  };
  taskSuccess: {
    tasksTotal: number;
    tasksCompleted: number;
    tasksFailed: number;
    tasksCancelled: number;
    taskSuccessRatePct: number | null;
    coordinationTotal: number;
    coordinationCompleted: number;
    coordinationFailed: number;
    coordinationCancelled: number;
    coordinationSuccessRatePct: number | null;
  };
  tokenUsage: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    byCallKind: Array<{ callKind: string; calls: number; totalTokens: number }>;
  };
  recentFailures: Array<{
    source: string;
    id: string;
    status: string;
    message: string;
    createdAt: string;
  }>;
  logRetention: {
    policy: {
      auditRecordsDays: number;
      inferenceRunsDays: number;
      expiredSessionsDays: number;
      completedApprovalsDays: number;
      coordinationEventsDays: number;
    };
    recentRuns: Array<{
      id: number;
      actorId: string | null;
      deletedCounts: Record<string, number>;
      createdAt: string;
    }>;
  };
}

export const SettingsView: React.FC = () => {
  const { currentUser, authMode, authPolicySummary, authorizedFetch, clusterHealth } =
    useDashboard();

  const isAdmin = currentUser?.role === "admin";
  const [windowKey, setWindowKey] = useState<"1h" | "24h" | "7d" | "30d">("24h");
  const [telemetry, setTelemetry] = useState<AdminTelemetryPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [pruneBusy, setPruneBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadAdminTelemetry = useCallback(async () => {
    if (!currentUser || !isAdmin) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await authorizedFetch(`/api/admin/telemetry?window=${windowKey}`);
      const data = (await res.json()) as AdminTelemetryPayload & { error?: string };
      if (!res.ok) {
        setErrorMsg(data.error ?? `HTTP ${res.status}`);
        return;
      }
      setTelemetry(data);
    } finally {
      setLoading(false);
    }
  }, [authorizedFetch, currentUser, isAdmin, windowKey]);

  useEffect(() => {
    void loadAdminTelemetry();
  }, [loadAdminTelemetry]);

  const handlePruneRetention = async () => {
    setPruneBusy(true);
    setStatusMsg(null);
    setErrorMsg(null);
    try {
      const res = await authorizedFetch("/api/admin/logs", { method: "POST" });
      const data = (await res.json()) as {
        deleted?: Record<string, number>;
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error ?? `Retention prune failed (${res.status})`);
        return;
      }
      setStatusMsg(
        `Retention policy applied cleanly: ${JSON.stringify(data.deleted ?? {})}`
      );
      await loadAdminTelemetry();
    } finally {
      setPruneBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full pb-8">
      {/* Header */}
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Settings className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">
              Security, Governance &amp; Admin Operations
            </h2>
          </div>
          <p className="text-xs text-slate-400 max-w-2xl">
            Authenticated internal deployment posture, log redaction &amp; retention rules, and administrator operational telemetry.
          </p>
        </div>

        <span
          className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 ${
            clusterHealth.ready
              ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
              : "bg-amber-500/10 border-amber-500/30 text-amber-300"
          }`}
        >
          <Server className="w-3.5 h-3.5" />
          <span>Inference: {clusterHealth.ready ? "Healthy" : clusterHealth.status}</span>
        </span>
      </div>

      {/* Deployment & Auth Security Posture (Read-only verified runtime policy) */}
      <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Lock className="w-4 h-4 text-cyan-400" />
          <h3 className="text-sm font-bold text-white">
            Internal Deployment &amp; Authorization Policy
          </h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800">
            <span className="text-slate-400 block text-[11px]">Active Session Mode</span>
            <span className="text-white font-mono font-bold mt-0.5 block">
              {(authMode ?? "oidc").toUpperCase()} ({currentUser?.role ?? "guest"})
            </span>
          </div>
          <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800">
            <span className="text-slate-400 block text-[11px]">Private Resource Isolation</span>
            <span className="text-emerald-300 font-semibold mt-0.5 block">
              Enforced (No Admin Private Bypass)
            </span>
          </div>
          <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800">
            <span className="text-slate-400 block text-[11px]">Log &amp; Audit Redaction</span>
            <span className="text-cyan-300 font-semibold mt-0.5 block">
              Tokens, Secrets &amp; Raw Chunks Scrubbed
            </span>
          </div>
        </div>
        <p className="text-xs text-slate-400">{authPolicySummary}</p>
      </div>

      {/* Administrator Visibility Section */}
      {!isAdmin ? (
        <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex items-center gap-3 text-xs text-slate-400">
          <Shield className="w-5 h-5 text-amber-400 shrink-0" />
          <span>
            Administrator operations telemetry (system queues, failure ledger, model health, latency percentiles, token spend, and log retention pruning) requires <strong className="text-white">role=&quot;admin&quot;</strong> authorization.
          </span>
        </div>
      ) : (
        <div className="p-6 rounded-2xl bg-[#090E1A] border border-cyan-500/35 flex flex-col gap-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-base font-bold text-white flex items-center gap-2">
                <Activity className="w-4 h-4 text-cyan-400" />
                <span>Administrator Operations Dashboard</span>
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Live visibility into queues, failures, model health, latency percentiles, task completion rate, and token consumption.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <select
                value={windowKey}
                onChange={(e) =>
                  setWindowKey(e.target.value as "1h" | "24h" | "7d" | "30d")
                }
                className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-700 text-xs text-cyan-300 font-semibold"
              >
                <option value="1h">Last 1h</option>
                <option value="24h">Last 24h</option>
                <option value="7d">Last 7d</option>
                <option value="30d">Last 30d</option>
              </select>
              <button
                type="button"
                onClick={() => void loadAdminTelemetry()}
                className="px-3 py-1.5 rounded-lg bg-[#080C14] border border-slate-700 hover:border-cyan-500/40 text-xs text-slate-200 flex items-center gap-1"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
                <span>Refresh</span>
              </button>
              <button
                type="button"
                disabled={pruneBusy}
                onClick={() => void handlePruneRetention()}
                className="px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-xs text-amber-200 font-semibold flex items-center gap-1"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Prune Retention</span>
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="p-3 rounded-xl bg-emerald-950/30 border border-emerald-500/35 text-xs text-emerald-200 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{statusMsg}</span>
            </div>
          )}

          {telemetry && (
            <>
              {/* Queue & Worker Status */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800">
                  <span className="text-[11px] text-slate-400">Inference Scheduler</span>
                  <div className="text-lg font-bold text-white mt-1 font-mono">
                    {telemetry.queues.inferenceScheduler.activeCount}/
                    {telemetry.queues.inferenceScheduler.maxConcurrent} active
                  </div>
                  <span className="text-[11px] text-cyan-300 font-mono">
                    queued: {telemetry.queues.inferenceScheduler.queuedCount}/
                    {telemetry.queues.inferenceScheduler.maxQueueSize}
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800">
                  <span className="text-[11px] text-slate-400 flex items-center gap-1">
                    <Cpu className="w-3.5 h-3.5 text-cyan-400" />
                    Workers &amp; Coordination Queue
                  </span>
                  <div className="text-lg font-bold text-white mt-1 font-mono">
                    Agent: {telemetry.queues.agentWorker.stale ? "offline" : telemetry.queues.agentWorker.status}
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono">
                    Doc: {telemetry.queues.documentWorker.stale ? "offline" : telemetry.queues.documentWorker.status} • pending docs: {telemetry.queues.documents.pending}
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800">
                  <span className="text-[11px] text-slate-400">Task &amp; Coordination Success</span>
                  <div className="text-lg font-bold text-emerald-400 mt-1 font-mono">
                    {telemetry.taskSuccess.taskSuccessRatePct !== null
                      ? `${telemetry.taskSuccess.taskSuccessRatePct}%`
                      : "n/a"}{" "}
                    tasks
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono">
                    Coord:{" "}
                    {telemetry.taskSuccess.coordinationSuccessRatePct !== null
                      ? `${telemetry.taskSuccess.coordinationSuccessRatePct}%`
                      : "n/a"}{" "}
                    ({telemetry.taskSuccess.coordinationCompleted} ok / {telemetry.taskSuccess.coordinationFailed} fail)
                  </span>
                </div>

                <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800">
                  <span className="text-[11px] text-slate-400 flex items-center gap-1">
                    <Database className="w-3.5 h-3.5 text-cyan-400" />
                    Latency &amp; Tokens ({telemetry.window})
                  </span>
                  <div className="text-lg font-bold text-white mt-1 font-mono">
                    {telemetry.tokenUsage.totalTokens.toLocaleString()} tok
                  </div>
                  <span className="text-[11px] text-slate-400 font-mono">
                    p50: {telemetry.latency.p50DurationMs ?? "-"}ms • p95: {telemetry.latency.p95DurationMs ?? "-"}ms
                  </span>
                </div>
              </div>

              {/* Model Health + Token Breakdown */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    Model Health &amp; Verified Capabilities
                  </h4>
                  <div className="space-y-1.5 text-xs">
                    {telemetry.modelHealth.models.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-center justify-between p-2 rounded-lg bg-[#080C14] border border-slate-800/80"
                      >
                        <span className="font-mono text-white">{m.id}</span>
                        <span className="text-[11px] font-mono text-slate-400">
                          {m.loaded ? "loaded" : "unloaded"} •{" "}
                          {m.healthy ? "healthy" : "down"} • tools:{m.toolCalling}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 space-y-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    Token Usage &amp; Failures ({telemetry.window})
                  </h4>
                  <div className="flex flex-wrap gap-2 text-[11px] font-mono text-slate-300">
                    {telemetry.tokenUsage.byCallKind.map((k) => (
                      <span
                        key={k.callKind}
                        className="px-2 py-1 rounded bg-[#080C14] border border-slate-800"
                      >
                        {k.callKind}: {k.totalTokens.toLocaleString()} ({k.calls}x)
                      </span>
                    ))}
                  </div>
                  <div className="text-[11px] text-slate-400 pt-1">
                    Retention policy: audit {telemetry.logRetention.policy.auditRecordsDays}d • telemetry {telemetry.logRetention.policy.inferenceRunsDays}d • sessions {telemetry.logRetention.policy.expiredSessionsDays}d
                  </div>
                </div>
              </div>

              {/* Recent Redacted Failures */}
              <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 space-y-2">
                <h4 className="text-xs font-bold uppercase tracking-wider text-rose-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Recent Failures &amp; Denials (Secrets Redacted)</span>
                </h4>
                {telemetry.recentFailures.length === 0 ? (
                  <div className="text-xs text-slate-500">
                    No recent inference, task, coordination, or authorization failures recorded.
                  </div>
                ) : (
                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {telemetry.recentFailures.map((f, i) => (
                      <div
                        key={`${f.source}-${f.id}-${i}`}
                        className="p-2 rounded-lg bg-[#080C14] border border-slate-800 text-[11px] flex flex-wrap justify-between gap-2"
                      >
                        <span className="font-mono text-rose-300">
                          [{f.source}] {f.status} ({f.id})
                        </span>
                        <span className="text-slate-300 flex-1 min-w-[200px] truncate">
                          {f.message || "-"}
                        </span>
                        <span className="text-slate-500 font-mono">
                          {new Date(f.createdAt).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};
