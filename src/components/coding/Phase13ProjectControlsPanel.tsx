"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Database,
  KeyRound,
  PackageSearch,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type {
  ProjectDevDatabaseMetadata,
  ProjectDevMigrationRecord,
} from "@/lib/coding/devDatabase";
import type {
  DependencyAuditRecord,
  ProjectSecretMetadata,
  ProjectSecretScope,
} from "@/lib/coding/secretsAndDeps";
import type { ProjectRecord } from "@/lib/persistence/types";

function getCsrfTokenFromCookie(): string {
  if (typeof document === "undefined") return "";
  const parts = document.cookie.split(";").map((c) => c.trim());
  const match = parts.find((p) => p.startsWith("sanctiva_csrf="));
  return match ? decodeURIComponent(match.slice("sanctiva_csrf=".length).trim()) : "";
}

export const Phase13ProjectControlsPanel: React.FC<{
  project: ProjectRecord | null;
  activeJobId: string | null;
}> = ({ project, activeJobId }) => {
  const [devDb, setDevDb] = useState<ProjectDevDatabaseMetadata | null>(null);
  const [migrations, setMigrations] = useState<ProjectDevMigrationRecord[]>([]);
  const [secrets, setSecrets] = useState<ProjectSecretMetadata[]>([]);
  const [audits, setAudits] = useState<DependencyAuditRecord[]>([]);
  const [migTitle, setMigTitle] = useState("");
  const [migSqlUp, setMigSqlUp] = useState("");
  const [migSqlDown, setMigSqlDown] = useState("");
  const [envKey, setEnvKey] = useState("");
  const [secretValue, setSecretValue] = useState("");
  const [secretScope, setSecretScope] = useState<ProjectSecretScope>("dev_runtime");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [destructiveConfirmId, setDestructiveConfirmId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    if (!project) return;
    try {
      const [dbRes, secRes] = await Promise.all([
        fetch(`/api/projects/${encodeURIComponent(project.id)}/dev-db`, {
          cache: "no-store",
        }),
        fetch(`/api/projects/${encodeURIComponent(project.id)}/secrets`, {
          cache: "no-store",
        }),
      ]);
      if (dbRes.ok) {
        const j = (await dbRes.json()) as {
          devDb?: ProjectDevDatabaseMetadata | null;
          migrations?: ProjectDevMigrationRecord[];
        };
        setDevDb(j.devDb ?? null);
        setMigrations(j.migrations ?? []);
      }
      if (secRes.ok) {
        const j = (await secRes.json()) as { secrets?: ProjectSecretMetadata[] };
        setSecrets(j.secrets ?? []);
      }
      if (activeJobId) {
        const depRes = await fetch(
          `/api/coding/jobs/${encodeURIComponent(activeJobId)}/dependency-audit`,
          { cache: "no-store" }
        );
        if (depRes.ok) {
          const j = (await depRes.json()) as { audits?: DependencyAuditRecord[] };
          setAudits(j.audits ?? []);
        }
      } else {
        setAudits([]);
      }
    } catch {
      // ignore transient network errors
    }
  }, [project, activeJobId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!project) return null;

  const postDevDb = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(project.id)}/dev-db`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
          },
          body: JSON.stringify(payload),
        }
      );
      const data = (await res.json()) as {
        error?: string;
        requiresDestructiveConfirmation?: boolean;
      };
      if (!res.ok) {
        if (
          res.status === 409 &&
          data.requiresDestructiveConfirmation &&
          typeof payload.migrationId === "string"
        ) {
          setDestructiveConfirmId(payload.migrationId);
        }
        setErrorMsg(data.error || `HTTP ${res.status}`);
        return;
      }
      setDestructiveConfirmId(null);
      setNotice(`Dev DB action "${String(payload.action)}" succeeded.`);
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const handleAddSecret = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!envKey.trim() || !secretValue.trim()) return;
    setBusy(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(project.id)}/secrets`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
          },
          body: JSON.stringify({
            envKey: envKey.trim(),
            secretValue: secretValue.trim(),
            scope: secretScope,
          }),
        }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setErrorMsg(data.error || `HTTP ${res.status}`);
        return;
      }
      setEnvKey("");
      setSecretValue("");
      setNotice("Project secret reference encrypted and saved (runtime-only injection).");
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  const handleRevokeSecret = async (secretId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(
        `/api/projects/${encodeURIComponent(project.id)}/secrets?secretId=${encodeURIComponent(secretId)}`,
        {
          method: "DELETE",
          headers: { "X-Sanctiva-CSRF": getCsrfTokenFromCookie() },
        }
      );
      if (res.ok) {
        setNotice("Secret reference revoked.");
        await loadAll();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRunDepAudit = async () => {
    if (!activeJobId) return;
    setBusy(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/coding/jobs/${encodeURIComponent(activeJobId)}/dependency-audit`,
        {
          method: "POST",
          headers: { "X-Sanctiva-CSRF": getCsrfTokenFromCookie() },
        }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setErrorMsg(data.error || `HTTP ${res.status}`);
        return;
      }
      setNotice("Dependency & SPDX license scan recorded (advisory evidence only).");
      await loadAll();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-[#0C1220] border border-slate-800 rounded-xl p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4 text-cyan-400" />
          <h4 className="text-xs font-semibold uppercase tracking-wider text-white">
            Isolated Backend, Dev DB &amp; Scoped Secrets
          </h4>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
              project.organizationType === "client"
                ? "bg-amber-500/15 border-amber-500/40 text-amber-200"
                : "bg-sky-500/15 border-sky-500/40 text-sky-200"
            }`}
          >
            {project.organizationType === "client"
              ? `CLIENT: ${project.clientOrgName} (${project.clientOrgId})`
              : "INTERNAL SANCTIVA"}
          </span>
          <button
            type="button"
            onClick={() => void loadAll()}
            className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300"
            title="Refresh Phase 13 controls"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {notice && (
        <div className="px-3 py-2 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-200 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* 1. Isolated PostgreSQL Dev DB + Snapshots */}
      <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] font-semibold text-slate-200">
            Isolated PostgreSQL Development Database (Non-Superuser Role)
          </span>
          <div className="flex flex-wrap gap-1.5">
            {!devDb && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void postDevDb({ action: "provision" })}
                className="px-2.5 py-1 rounded bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 text-[11px] font-semibold"
              >
                Provision Dev DB
              </button>
            )}
            {devDb && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void postDevDb({ action: "snapshot_create" })}
                  className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 text-[11px]"
                >
                  Capture Snapshot
                </button>
                {devDb.lastSnapshotPath && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void postDevDb({ action: "snapshot_restore" })}
                    className="px-2.5 py-1 rounded bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-200 text-[11px]"
                  >
                    Restore Last Snapshot
                  </button>
                )}
              </>
            )}
          </div>
        </div>

        {devDb ? (
          <div className="text-[11px] font-mono text-slate-300 space-y-1">
            <div>
              DB: <span className="text-cyan-300">{devDb.dbName}</span> • Role:{" "}
              <span className="text-emerald-300">{devDb.dbRole}</span> • Status:{" "}
              <span className="uppercase">{devDb.status}</span> (v{devDb.lastMigratedVersion})
            </div>
            <div className="text-[10px] text-slate-500">
              Secret Fingerprint: {devDb.secretFingerprint} (credentials remain encrypted in control plane)
              {devDb.lastSnapshotPath ? ` • Snapshot: ${devDb.lastSnapshotPath}` : ""}
            </div>
          </div>
        ) : (
          <div className="text-[11px] text-slate-500">
            No isolated dev database provisioned yet. Generated apps are blocked from targeting Sanctiva&apos;s production database.
          </div>
        )}

        {/* Versioned Migrations */}
        {devDb && (
          <div className="pt-2 border-t border-slate-800/80 space-y-2">
            <div className="text-[10px] uppercase tracking-wider text-slate-400">
              Versioned Migrations ({migrations.length})
            </div>
            {migrations.map((m) => (
              <div
                key={m.id}
                className="p-2 rounded bg-[#05080F] border border-slate-800 text-[11px] space-y-1"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-slate-200">
                    v{m.version}: {m.title}
                  </span>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                        m.reversibilityAssessment === "safely_reversible"
                          ? "bg-emerald-500/15 text-emerald-300"
                          : m.reversibilityAssessment === "reversible_with_data_loss_risk"
                          ? "bg-amber-500/15 text-amber-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
                    >
                      {m.reversibilityAssessment}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px] uppercase">
                      {m.status}
                    </span>
                  </div>
                </div>
                {m.destructiveOps.length > 0 && (
                  <div className="text-[10px] text-amber-300 flex items-center gap-1">
                    <ShieldAlert className="w-3 h-3 shrink-0" />
                    Destructive ops: {m.destructiveOps.map((o) => o.kind).join(", ")}
                  </div>
                )}
                {m.dryRunSummary && (
                  <div className="text-[10px] text-slate-400">{m.dryRunSummary}</div>
                )}
                <div className="flex flex-wrap gap-1.5 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void postDevDb({ action: "dry_run_migration", migrationId: m.id })
                    }
                    className="px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 text-sky-200 text-[10px]"
                  >
                    Dry-Run (Disposable DB)
                  </button>
                  {m.status !== "applied" && (
                    <button
                      type="button"
                      disabled={busy || !m.dryRunPassed}
                      onClick={() =>
                        void postDevDb({
                          action: "apply_migration",
                          migrationId: m.id,
                          allowDestructiveOverride: destructiveConfirmId === m.id,
                        })
                      }
                      className="px-2 py-0.5 rounded bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-200 text-[10px] disabled:opacity-40"
                    >
                      {destructiveConfirmId === m.id
                        ? "Confirm Destructive Apply"
                        : "Apply Migration"}
                    </button>
                  )}
                  {m.status === "applied" && m.sqlDown && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void postDevDb({ action: "rollback_migration", migrationId: m.id })
                      }
                      className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-rose-200 text-[10px] flex items-center gap-1"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      Rollback
                    </button>
                  )}
                </div>
              </div>
            ))}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-1">
              <input
                type="text"
                value={migTitle}
                onChange={(e) => setMigTitle(e.target.value)}
                placeholder="New migration title..."
                className="px-2.5 py-1.5 rounded bg-[#05080F] border border-slate-800 text-[11px] text-white"
              />
              <input
                type="text"
                value={migSqlUp}
                onChange={(e) => setMigSqlUp(e.target.value)}
                placeholder="SQL UP (e.g. CREATE TABLE ...)"
                className="px-2.5 py-1.5 rounded bg-[#05080F] border border-slate-800 text-[11px] font-mono text-white"
              />
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={migSqlDown}
                  onChange={(e) => setMigSqlDown(e.target.value)}
                  placeholder="SQL DOWN (optional)"
                  className="flex-1 px-2.5 py-1.5 rounded bg-[#05080F] border border-slate-800 text-[11px] font-mono text-white"
                />
                <button
                  type="button"
                  disabled={busy || !migSqlUp.trim()}
                  onClick={() => {
                    void postDevDb({
                      action: "draft_migration",
                      title: migTitle || "Schema change",
                      sqlUp: migSqlUp,
                      sqlDown: migSqlDown || null,
                    });
                    setMigTitle("");
                    setMigSqlUp("");
                    setMigSqlDown("");
                  }}
                  className="px-2.5 py-1.5 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 text-[11px]"
                >
                  Draft
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 2. Scoped Secret References */}
      <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 space-y-2">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
          <KeyRound className="w-3.5 h-3.5 text-amber-300" />
          Scoped Runtime Secret References (Injected into Sandbox Runtime Only)
        </div>
        <form onSubmit={(e) => void handleAddSecret(e)} className="grid grid-cols-1 md:grid-cols-4 gap-2">
          <input
            type="text"
            value={envKey}
            onChange={(e) => setEnvKey(e.target.value)}
            placeholder="ENV_KEY (no NEXT_PUBLIC_)"
            className="px-2.5 py-1.5 rounded bg-[#05080F] border border-slate-800 text-[11px] font-mono text-white"
          />
          <select
            value={secretScope}
            onChange={(e) => setSecretScope(e.target.value as ProjectSecretScope)}
            className="px-2.5 py-1.5 rounded bg-[#05080F] border border-slate-800 text-[11px] text-white"
          >
            <option value="dev_runtime">dev_runtime</option>
            <option value="dev_db">dev_db</option>
            <option value="integration_tool">integration_tool</option>
          </select>
          <input
            type="password"
            value={secretValue}
            onChange={(e) => setSecretValue(e.target.value)}
            placeholder="Secret value (encrypted AES-256-GCM)"
            className="px-2.5 py-1.5 rounded bg-[#05080F] border border-slate-800 text-[11px] text-white"
          />
          <button
            type="submit"
            disabled={busy || !envKey.trim() || secretValue.trim().length < 4}
            className="px-3 py-1.5 rounded bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 text-[11px] font-semibold"
          >
            Save Secret Ref
          </button>
        </form>
        {secrets.length > 0 && (
          <div className="space-y-1 pt-1">
            {secrets.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between px-2.5 py-1 rounded bg-[#05080F] border border-slate-800 text-[10px] font-mono"
              >
                <span className="text-slate-200">
                  {s.envKey} ({s.scope}) • fp:{s.secretFingerprint}
                  {s.revokedAt ? " • REVOKED" : ""}
                </span>
                {!s.revokedAt && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleRevokeSecret(s.id)}
                    className="text-rose-300 hover:text-rose-200 flex items-center gap-1"
                  >
                    <Trash2 className="w-3 h-3" />
                    Revoke
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Dependency & License Audit Evidence */}
      {activeJobId && (
        <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
              <PackageSearch className="w-3.5 h-3.5 text-cyan-300" />
              Dependency &amp; SPDX License Scan (Advisory Evidence Only)
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRunDepAudit()}
              className="px-2.5 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/40 text-cyan-200 text-[11px]"
            >
              Run Dep &amp; License Audit
            </button>
          </div>
          {audits.length === 0 ? (
            <div className="text-[11px] text-slate-500">
              No dependency audit recorded for this job yet.
            </div>
          ) : (
            <div className="space-y-2">
              {audits.slice(0, 2).map((a) => (
                <div
                  key={a.id}
                  className="p-2 rounded bg-[#05080F] border border-slate-800 text-[10px] space-y-1"
                >
                  <div className="flex justify-between font-mono">
                    <span className="text-slate-200">
                      Status: <span className="uppercase text-cyan-300">{a.status}</span> •{" "}
                      {a.licenses.length} pkg(s) • {a.findings.length} finding(s)
                    </span>
                    <span className="text-slate-500">{new Date(a.createdAt).toLocaleTimeString()}</span>
                  </div>
                  <div className="text-amber-300/90 italic">{a.disclaimer}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
