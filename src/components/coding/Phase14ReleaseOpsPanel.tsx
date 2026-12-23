"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Archive,
  CheckCircle2,
  Play,
  RefreshCw,
  Rocket,
  RotateCcw,
  ShieldAlert,
  Square,
  Trash2,
} from "lucide-react";
import type { DeliveryPackageRecord } from "@/lib/coding/deliveryPackage";
import type { CodingOperationsSummary } from "@/lib/coding/operationsManager";
import type {
  CodingReleaseRecord,
  DeploymentTargetRecord,
} from "@/lib/coding/releaseManager";
import type { ProjectRecord } from "@/lib/persistence/types";

function getCsrfTokenFromCookie(): string {
  if (typeof document === "undefined") return "";
  const parts = document.cookie.split(";").map((c) => c.trim());
  const match = parts.find((p) => p.startsWith("sanctiva_csrf="));
  return match ? decodeURIComponent(match.slice("sanctiva_csrf=".length).trim()) : "";
}

export const Phase14ReleaseOpsPanel: React.FC<{
  project: ProjectRecord | null;
  activeJobId: string | null;
}> = ({ project, activeJobId }) => {
  const [packages, setPackages] = useState<DeliveryPackageRecord[]>([]);
  const [targets, setTargets] = useState<DeploymentTargetRecord[]>([]);
  const [releases, setReleases] = useState<CodingReleaseRecord[]>([]);
  const [ops, setOps] = useState<CodingOperationsSummary | null>(null);
  const [selectedTargetId, setSelectedTargetId] = useState<string>("");
  const [confirmDestructiveRelId, setConfirmDestructiveRelId] = useState<string | null>(
    null
  );
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!project) return;
    try {
      const [depRes, opsRes, pkgRes] = await Promise.all([
        fetch(`/api/projects/${encodeURIComponent(project.id)}/deployments`, {
          cache: "no-store",
        }),
        fetch(`/api/coding/operations?projectId=${encodeURIComponent(project.id)}`, {
          cache: "no-store",
        }),
        activeJobId
          ? fetch(`/api/coding/jobs/${encodeURIComponent(activeJobId)}/package`, {
              cache: "no-store",
            })
          : Promise.resolve(null),
      ]);

      if (depRes.ok) {
        const j = (await depRes.json()) as {
          targets?: DeploymentTargetRecord[];
          releases?: CodingReleaseRecord[];
        };
        const tList = j.targets ?? [];
        setTargets(tList);
        setReleases(j.releases ?? []);
        if (!selectedTargetId && tList.length > 0) {
          setSelectedTargetId(tList[0].id);
        }
      }
      if (opsRes.ok) {
        setOps((await opsRes.json()) as CodingOperationsSummary);
      }
      if (pkgRes && pkgRes.ok) {
        const j = (await pkgRes.json()) as { packages?: DeliveryPackageRecord[] };
        setPackages(j.packages ?? []);
      } else if (!activeJobId) {
        setPackages([]);
      }
    } catch {
      // ignore transient network errors
    }
  }, [project, activeJobId, selectedTargetId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!project) return null;

  const postJson = async (url: string, payload: Record<string, unknown>) => {
    setBusy(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        error?: string;
        requiresDestructiveMigrationApproval?: boolean;
      };
      if (!res.ok) {
        if (
          res.status === 409 &&
          data.requiresDestructiveMigrationApproval &&
          url.includes("/api/coding/releases/")
        ) {
          const rId = decodeURIComponent(url.split("/").pop() || "");
          setConfirmDestructiveRelId(rId);
        }
        setErrorMsg(data.error || `HTTP ${res.status}`);
        return null;
      }
      setConfirmDestructiveRelId(null);
      await loadAll();
      return data;
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-[#0C1220] border border-slate-800 rounded-xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Rocket className="w-4 h-4 text-emerald-400" />
          <h4 className="text-xs font-semibold uppercase tracking-wider text-white">
            Reproducible Delivery, Release Pipeline &amp; Operations
          </h4>
        </div>
        <button
          type="button"
          onClick={() => void loadAll()}
          className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
          title="Refresh delivery & release state"
        >
          <RefreshCw className="w-3.5 h-3.5" />
        </button>
      </div>

      {errorMsg && (
        <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {notice && (
        <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* 1. Delivery Packages */}
      {activeJobId && (
        <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
              <Archive className="w-3.5 h-3.5 text-cyan-300" />
              Reproducible Delivery Packages (Exact Commit + Manifest + Verification)
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void postJson(
                  `/api/coding/jobs/${encodeURIComponent(activeJobId)}/package`,
                  { verifyRebuild: true }
                ).then((d) => {
                  if (d) setNotice("Built and verified reproducible delivery package.");
                });
              }}
              className="px-2.5 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-[11px] font-semibold"
            >
              Build &amp; Verify Package
            </button>
          </div>

          {packages.length === 0 ? (
            <div className="text-[11px] text-slate-500">
              No delivery package built for this coding job yet.
            </div>
          ) : (
            <div className="space-y-2">
              {packages.slice(0, 3).map((pkg) => (
                <div
                  key={pkg.id}
                  className="p-2.5 rounded bg-[#05080F] border border-slate-800 text-[10px] font-mono space-y-1"
                >
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="text-slate-200">
                      {pkg.id} • commit {pkg.gitCommitSha.slice(0, 8)} • sha256{" "}
                      {pkg.packageSha256.slice(0, 12)}
                    </span>
                    <span
                      className={`uppercase font-semibold ${
                        pkg.status === "repro_verified"
                          ? "text-emerald-300"
                          : pkg.status === "blocked"
                          ? "text-rose-300"
                          : "text-amber-300"
                      }`}
                    >
                      {pkg.status} ({pkg.packageBytes} B)
                    </span>
                  </div>
                  <div className="text-slate-400">{pkg.reproducibleBuildSummary}</div>
                  <div className="text-slate-500">
                    Env names (no values): {pkg.manifest.envVarNames.join(", ") || "none"} •
                    Migrations: {pkg.manifest.migrations.length} • Limitations:{" "}
                    {pkg.manifest.knownLimitations.length}
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void postJson(
                          `/api/projects/${encodeURIComponent(project.id)}/deployments`,
                          {
                            action: "propose_release",
                            jobId: activeJobId,
                            deliveryPackageId: pkg.id,
                            targetId: selectedTargetId || undefined,
                          }
                        ).then((d) => {
                          if (d)
                            setNotice(
                              "Release proposed and bound to commit/archive digest. Review before approval."
                            );
                        });
                      }}
                      className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200"
                    >
                      Propose Release
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        void postJson(
                          `/api/coding/jobs/${encodeURIComponent(activeJobId)}/package`,
                          { action: "rebuild", packageId: pkg.id }
                        ).then((d) => {
                          if (d) setNotice("Re-verified delivery package archive integrity.");
                        });
                      }}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                    >
                      Verify Rebuild
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 2. Deployment Targets & Release Approvals */}
      <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-200">
            Deployment Targets &amp; Deterministic Releases (Build → Checks → Staging → Smoke → Review → Prod)
          </span>
          <div className="flex items-center gap-2">
            {targets.length > 0 && (
              <select
                value={selectedTargetId}
                onChange={(e) => setSelectedTargetId(e.target.value)}
                className="px-2 py-1 rounded bg-[#05080F] border border-slate-800 text-[11px] text-slate-200"
              >
                {targets.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.environment} • {t.enabled ? "enabled" : "disabled"})
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void postJson(
                  `/api/projects/${encodeURIComponent(project.id)}/deployments`,
                  { action: "ensure_staging" }
                ).then((d) => {
                  if (d) setNotice("Local staging adapter target ensured.");
                });
              }}
              className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px]"
            >
              Ensure Staging Target
            </button>
          </div>
        </div>

        {releases.length === 0 ? (
          <div className="text-[11px] text-slate-500">
            No release proposals yet. Production targets remain disabled until explicitly authorized by an administrator.
          </div>
        ) : (
          <div className="space-y-2">
            {releases.slice(0, 5).map((rel) => (
              <div
                key={rel.id}
                className="p-2.5 rounded bg-[#05080F] border border-slate-800 text-[10px] font-mono space-y-1.5"
              >
                <div className="flex flex-wrap justify-between gap-2">
                  <span className="text-slate-200">
                    {rel.id} • {rel.environment.toUpperCase()} • commit{" "}
                    {rel.gitCommitSha.slice(0, 8)} • digest{" "}
                    {rel.payloadDigestSha256.slice(0, 10)}
                  </span>
                  <span
                    className={`uppercase font-semibold ${
                      rel.pipelineStage === "deployed"
                        ? "text-emerald-300"
                        : rel.pipelineStage === "failed" ||
                          rel.pipelineStage === "blocked" ||
                          rel.pipelineStage === "rejected"
                        ? "text-rose-300"
                        : "text-amber-300"
                    }`}
                  >
                    {rel.pipelineStage}
                    {rel.elapsedMs ? ` (${rel.elapsedMs}ms)` : ""}
                  </span>
                </div>
                <div className="text-slate-400">
                  Requested: {rel.requestedBy}
                  {rel.approvedBy ? ` • Approved/Reviewed: ${rel.approvedBy}` : ""}
                  {rel.executedBy ? ` • Executed: ${rel.executedBy}` : ""}
                  {rel.stoppedBy ? ` • Stopped/RolledBack: ${rel.stoppedBy}` : ""}
                </div>
                {rel.smokeTest.detail && (
                  <div className="text-cyan-300">Smoke Test: {rel.smokeTest.detail}</div>
                )}
                {typeof rel.recoveryEvidence.note === "string" && (
                  <div className="text-amber-300 flex items-center gap-1">
                    <ShieldAlert className="w-3 h-3 shrink-0" />
                    <span>{rel.recoveryEvidence.note}</span>
                  </div>
                )}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {rel.pipelineStage === "awaiting_approval" && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          void postJson(
                            `/api/coding/releases/${encodeURIComponent(rel.id)}`,
                            {
                              action: "approve",
                              approveDestructiveMigrations:
                                confirmDestructiveRelId === rel.id,
                            }
                          ).then((d) => {
                            if (d) setNotice(`Approved and executed release ${rel.id}.`);
                          });
                        }}
                        className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/40 text-emerald-200 flex items-center gap-1"
                      >
                        <Play className="w-2.5 h-2.5" />
                        {confirmDestructiveRelId === rel.id
                          ? "Confirm Destructive Migration & Deploy"
                          : "Approve & Execute"}
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          void postJson(
                            `/api/coding/releases/${encodeURIComponent(rel.id)}`,
                            { action: "reject" }
                          );
                        }}
                        className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/40 text-rose-200"
                      >
                        Reject
                      </button>
                    </>
                  )}
                  {rel.pipelineStage === "deployed" && (
                    <>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          void postJson(
                            `/api/coding/releases/${encodeURIComponent(rel.id)}`,
                            { action: "stop" }
                          );
                        }}
                        className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 flex items-center gap-1"
                      >
                        <Square className="w-2.5 h-2.5" />
                        Stop Release
                      </button>
                      {rel.previousHealthyReleaseId && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            void postJson(
                              `/api/coding/releases/${encodeURIComponent(rel.id)}`,
                              { action: "rollback" }
                            );
                          }}
                          className="px-2 py-0.5 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 flex items-center gap-1"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          Rollback App
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Operations Metrics, Alerts & Retention */}
      {ops && (
        <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 space-y-2 text-[11px]">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-semibold text-slate-200">
              <Activity className="w-3.5 h-3.5 text-cyan-400" />
              Operations, Retention &amp; Measured Telemetry
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                void postJson("/api/coding/operations", { dryRun: false }).then((d) => {
                  if (d) setNotice("Completed retention cleanup & orphan check.");
                });
              }}
              className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[10px] flex items-center gap-1"
            >
              <Trash2 className="w-3 h-3" />
              Run Retention Sweep
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 font-mono text-[10px] text-slate-300">
            <div className="p-2 rounded bg-[#05080F] border border-slate-800">
              Jobs: {ops.metrics.codingJobsSucceeded}/{ops.metrics.codingJobsTotal} ok (
              {ops.metrics.successRatePct ?? "-"}%)
            </div>
            <div className="p-2 rounded bg-[#05080F] border border-slate-800">
              Tokens: {ops.metrics.codingTotalTokens} ({ops.metrics.codingInferenceCalls} calls)
            </div>
            <div className="p-2 rounded bg-[#05080F] border border-slate-800">
              Releases: {ops.metrics.releasesDeployed} live / {ops.metrics.releasesRolledBack}{" "}
              rolled back
            </div>
            <div className="p-2 rounded bg-[#05080F] border border-slate-800">
              RSS: {Math.round(ops.metrics.processRssBytes / (1024 * 1024))} MiB • Pkg Disk:{" "}
              {Math.round(ops.metrics.storageBytesDeliveryPackages / 1024)} KiB
            </div>
          </div>
          {ops.alerts.length > 0 && (
            <div className="space-y-1">
              {ops.alerts.slice(0, 3).map((al, i) => (
                <div
                  key={i}
                  className="px-2 py-1 rounded bg-amber-500/10 border border-amber-500/30 text-[10px] text-amber-200"
                >
                  [{al.level.toUpperCase()}] {al.source}: {al.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
