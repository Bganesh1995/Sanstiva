"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertOctagon,
  CheckCircle2,
  Clock,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
  Play,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import type {
  ActionApprovalRecord,
  ActionApprovalStatus,
  ControlledActionType,
} from "@/lib/approvals/types";

const APPROVAL_BADGES: Record<ActionApprovalStatus, string> = {
  pending_approval: "bg-amber-500/15 border-amber-500/40 text-amber-300",
  approved: "bg-cyan-500/15 border-cyan-500/40 text-cyan-300",
  executing: "bg-indigo-500/15 border-indigo-500/40 text-indigo-300",
  executed: "bg-emerald-500/10 border-emerald-500/35 text-emerald-300",
  rejected: "bg-slate-800 border-slate-700 text-slate-400",
  expired: "bg-amber-950/40 border-amber-500/40 text-amber-400",
  failed: "bg-rose-500/15 border-rose-500/40 text-rose-300",
};

export const ControlledActionsPanel: React.FC = () => {
  const {
    currentUser,
    authorizedFetch,
    projects,
    documents,
    privateReportDrafts,
    refreshProjects,
    refreshTasks,
    refreshDocuments,
  } = useDashboard();

  const [approvals, setApprovals] = useState<ActionApprovalRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const [actionType, setActionType] =
    useState<ControlledActionType>("archive_completed_tasks");
  const [resourceId, setResourceId] = useState("");
  const [webhookUrl, setWebhookUrl] = useState("");
  const [reason, setReason] = useState("");

  const loadApprovals = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    try {
      const res = await authorizedFetch("/api/approvals");
      const data = (await res.json()) as { approvals?: ActionApprovalRecord[] };
      if (res.ok && Array.isArray(data.approvals)) {
        setApprovals(data.approvals);
      }
    } finally {
      setLoading(false);
    }
  }, [authorizedFetch, currentUser]);

  useEffect(() => {
    void loadApprovals();
  }, [loadApprovals]);

  const handlePropose = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resourceId || busy) return;
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);

    const res = await authorizedFetch("/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType,
        resourceId,
        reason: reason.trim() || undefined,
        webhookUrl:
          actionType === "dispatch_internal_webhook" ? webhookUrl.trim() : undefined,
      }),
    });
    const data = (await res.json()) as {
      approval?: ActionApprovalRecord;
      error?: string;
    };
    setBusy(false);

    if (!res.ok || !data.approval) {
      setErrorMsg(data.error ?? `Failed creating approval (${res.status})`);
      return;
    }

    setReason("");
    setWebhookUrl("");
    setInfoMsg(
      `Approval request ${data.approval.id} created (digest ${data.approval.payloadSha256.slice(0, 12)}...). Inspect payload carefully before approving.`
    );
    await loadApprovals();
  };

  const handleApprove = async (appr: ActionApprovalRecord) => {
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    const res = await authorizedFetch(`/api/approvals/${appr.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ expectedPayloadSha256: appr.payloadSha256 }),
    });
    const data = (await res.json()) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(data.error ?? `Failed approving (${res.status})`);
      await loadApprovals();
      return;
    }
    setInfoMsg(`Approved ${appr.id}. Bound to employee, exact payload digest, and expiry.`);
    await loadApprovals();
  };

  const handleReject = async (appr: ActionApprovalRecord) => {
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    const res = await authorizedFetch(`/api/approvals/${appr.id}/reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Employee cancelled before execution." }),
    });
    const data = (await res.json()) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(data.error ?? `Failed rejecting (${res.status})`);
      return;
    }
    await loadApprovals();
  };

  const handleExecute = async (appr: ActionApprovalRecord) => {
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(null);
    const res = await authorizedFetch(`/api/approvals/${appr.id}/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        actionType: appr.actionType,
        resourceId: appr.resourceId,
        payload: appr.payloadJson,
      }),
    });
    const data = (await res.json()) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(data.error ?? `Execution blocked (${res.status})`);
      await loadApprovals();
      return;
    }
    setInfoMsg(`Executed ${appr.actionType} (${appr.id}) with live authorization recheck.`);
    await Promise.all([
      loadApprovals(),
      refreshProjects(),
      refreshTasks(),
      refreshDocuments(),
    ]);
  };

  return (
    <div className="p-6 rounded-2xl bg-[#090E1A] border border-amber-500/30 flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-amber-400" />
            <h3 className="text-lg font-bold text-white">
              Controlled Actions &amp; Bound Approvals (Phase 8)
            </h3>
          </div>
          <p className="text-xs text-slate-400 mt-0.5">
            Destructive operations and allowlisted internal webhooks display exact payloads and bind a SHA-256 confirmation digest to your identity and expiry before live re-authorization.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadApprovals()}
          className="px-3 py-1.5 rounded-lg bg-[#080C14] border border-slate-700 hover:border-cyan-500/40 text-xs text-slate-300 flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          <span>Sync</span>
        </button>
      </div>

      {/* Proposal Form */}
      <form
        onSubmit={(e) => void handlePropose(e)}
        className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 grid grid-cols-1 md:grid-cols-12 gap-2.5"
      >
        <select
          value={actionType}
          onChange={(e) => {
            setActionType(e.target.value as ControlledActionType);
            setResourceId("");
          }}
          className="md:col-span-3 px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-amber-300 font-semibold"
        >
          <option value="archive_completed_tasks">Archive Completed Project Tasks</option>
          <option value="delete_project">Delete Project (Destructive)</option>
          <option value="delete_document">Delete Document &amp; Vectors</option>
          <option value="dispatch_internal_webhook">Send Draft to Internal Webhook</option>
        </select>

        <select
          value={resourceId}
          onChange={(e) => setResourceId(e.target.value)}
          className="md:col-span-3 px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white"
        >
          <option value="">Select authorized target...</option>
          {(actionType === "delete_project" ||
            actionType === "archive_completed_tasks") &&
            projects.map((p) => (
              <option key={p.id} value={p.id}>
                Project: {p.name} ({p.id})
              </option>
            ))}
          {actionType === "delete_document" &&
            documents.map((d) => (
              <option key={d.id} value={d.id}>
                Doc: {d.title} ({d.id})
              </option>
            ))}
          {actionType === "dispatch_internal_webhook" &&
            privateReportDrafts.map((dr) => (
              <option key={dr.id} value={dr.id}>
                Draft: {dr.title} ({dr.id})
              </option>
            ))}
        </select>

        {actionType === "dispatch_internal_webhook" ? (
          <input
            type="url"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder="https://hooks.company.internal/..."
            className="md:col-span-4 px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-amber-400"
          />
        ) : (
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Approval justification / change note..."
            className="md:col-span-4 px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-amber-400"
          />
        )}

        <button
          type="submit"
          disabled={!resourceId || busy}
          className="md:col-span-2 px-3 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-40 text-slate-950 font-bold text-xs"
        >
          Propose Action
        </button>
      </form>

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
          <AlertOctagon className="w-4 h-4 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}
      {infoMsg && (
        <div className="p-3 rounded-xl bg-emerald-950/30 border border-emerald-500/35 text-xs text-emerald-200">
          {infoMsg}
        </div>
      )}

      {/* Bound Approvals List */}
      <div className="flex flex-col gap-2.5">
        {approvals.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 text-xs text-slate-500 text-center">
            No controlled action requests recorded for your account yet.
          </div>
        ) : (
          approvals.map((appr) => (
            <div
              key={appr.id}
              className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 flex flex-col gap-2"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold uppercase ${APPROVAL_BADGES[appr.status]}`}
                  >
                    {appr.status}
                  </span>
                  <span className="text-xs font-bold text-white font-mono">
                    {appr.actionType}
                  </span>
                  <span className="text-[11px] font-mono text-slate-400">
                    {appr.resourceType}:{appr.resourceId}
                  </span>
                </div>

                <span className="text-[10px] font-mono text-slate-500 flex items-center gap-1">
                  <Clock className="w-3 h-3" />
                  expires {new Date(appr.expiresAt).toLocaleString()}
                </span>
              </div>

              <div className="p-2.5 rounded-lg bg-[#080C14] border border-slate-800/80 text-[11px] font-mono text-slate-300 overflow-x-auto">
                <div className="text-[10px] text-slate-500 mb-1">
                  Exact Bound Payload (SHA-256: {appr.payloadSha256})
                </div>
                <pre className="whitespace-pre-wrap">
                  {JSON.stringify(appr.payloadJson, null, 2)}
                </pre>
              </div>

              {appr.errorMessage && (
                <div className="text-xs text-rose-300">
                  {appr.errorMessage}
                </div>
              )}

              {appr.executionResultJson && (
                <div className="text-[11px] font-mono text-emerald-300">
                  Result: {JSON.stringify(appr.executionResultJson)}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 pt-1">
                {appr.status === "pending_approval" && (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApprove(appr)}
                      className="px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Confirm Exact Payload</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReject(appr)}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs flex items-center gap-1"
                    >
                      <XCircle className="w-3.5 h-3.5" />
                      <span>Reject</span>
                    </button>
                  </>
                )}

                {appr.status === "approved" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleExecute(appr)}
                    className="px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs flex items-center gap-1"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    <span>Execute Approved Action</span>
                  </button>
                )}

                {appr.status === "executed" && (
                  <span className="text-[11px] text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Single-use approval consumed at{" "}
                    {appr.executedAt ? new Date(appr.executedAt).toLocaleTimeString() : "completed"}
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
