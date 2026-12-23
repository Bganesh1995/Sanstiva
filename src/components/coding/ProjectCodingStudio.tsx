"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Code2,
  ExternalLink,
  FileCode,
  GitBranch,
  KeyRound,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Square,
  Terminal,
  Upload,
} from "lucide-react";
import type { BrowserVerificationRecord } from "@/lib/coding/browserVerifier";
import type { WorkspaceRevisionRecord } from "@/lib/coding/codingRepo";
import type { ScopedGitActionRecord } from "@/lib/coding/gitDelivery";
import type { SandboxIsolationCapabilities } from "@/lib/coding/sandbox/provider";
import type {
  CodingJobEventRecord,
  CodingJobRecord,
  CodingPreviewRecord,
  CodingWorkspaceRecord,
} from "@/lib/coding/types";
import type { ProjectRecord } from "@/lib/persistence/types";
import { Phase13ProjectControlsPanel } from "./Phase13ProjectControlsPanel";
import { Phase14ReleaseOpsPanel } from "./Phase14ReleaseOpsPanel";

function getCsrfTokenFromCookie(): string {
  if (typeof document === "undefined") return "";
  const parts = document.cookie.split(";").map((c) => c.trim());
  const match = parts.find((p) => p.startsWith("sanctiva_csrf="));
  return match ? decodeURIComponent(match.slice("sanctiva_csrf=".length).trim()) : "";
}

const JOB_STATE_STYLES: Record<string, string> = {
  clarifying: "bg-purple-500/15 border-purple-500/40 text-purple-300",
  planned: "bg-sky-500/15 border-sky-500/40 text-sky-300",
  queued: "bg-amber-500/15 border-amber-500/40 text-amber-300",
  building: "bg-cyan-500/15 border-cyan-500/40 text-cyan-300",
  testing: "bg-indigo-500/15 border-indigo-500/40 text-indigo-300",
  preview_ready: "bg-emerald-500/15 border-emerald-500/40 text-emerald-300",
  awaiting_review: "bg-teal-500/15 border-teal-500/40 text-teal-300",
  completed: "bg-emerald-500/15 border-emerald-500/40 text-emerald-300",
  failed: "bg-rose-500/15 border-rose-500/40 text-rose-300",
  cancelled: "bg-slate-800 border-slate-700 text-slate-400",
};

export const ProjectCodingStudio: React.FC<{ projects: ProjectRecord[] }> = ({
  projects,
}) => {
  const [selectedProjectId, setSelectedProjectId] = useState<string>("");
  const [prompt, setPrompt] = useState("");
  const [clientOrg, setClientOrg] = useState("internal");
  const [sourceMode, setSourceMode] = useState<
    "scaffold" | "git_import" | "archive_upload"
  >("scaffold");
  const [repoUrl, setRepoUrl] = useState("");
  const [sourceRef, setSourceRef] = useState("");
  const [archiveFile, setArchiveFile] = useState<File | null>(null);
  const [showCredModal, setShowCredModal] = useState(false);
  const [credRepoUrl, setCredRepoUrl] = useState("");
  const [credSecret, setCredSecret] = useState("");
  const [jobs, setJobs] = useState<CodingJobRecord[]>([]);
  const [sandbox, setSandbox] = useState<SandboxIsolationCapabilities | null>(null);
  const [selectedJobDetail, setSelectedJobDetail] = useState<{
    job: CodingJobRecord;
    workspace: CodingWorkspaceRecord | null;
    preview: CodingPreviewRecord | null;
    events: CodingJobEventRecord[];
    revisions?: WorkspaceRevisionRecord[];
    browserVerifications?: BrowserVerificationRecord[];
    gitActions?: ScopedGitActionRecord[];
  } | null>(null);
  const [deliveryInfo, setDeliveryInfo] = useState<{
    diff?: { diffStat: string; diffPreview: string; changedFiles: string[] } | null;
    scan?: {
      status: string;
      secretFindings: Array<{ file: string; rule: string; line: number }>;
      prohibitedArtifactsTracked: string[];
    } | null;
  } | null>(null);
  const [workspaceFiles, setWorkspaceFiles] = useState<string[]>([]);
  const [selectedFilePath, setSelectedFilePath] = useState<string>("");
  const [selectedFileContent, setSelectedFileContent] = useState<string>("");
  const [clarificationInput, setClarificationInput] = useState("");
  const [followupInput, setFollowupInput] = useState("");
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedProjectId && projects.length > 0) {
      setSelectedProjectId(projects[0].id);
    }
  }, [projects, selectedProjectId]);

  const loadJobs = useCallback(async () => {
    try {
      const qs = selectedProjectId
        ? `?projectId=${encodeURIComponent(selectedProjectId)}`
        : "";
      const res = await fetch(`/api/coding/jobs${qs}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        jobs?: CodingJobRecord[];
        sandbox?: SandboxIsolationCapabilities;
      };
      setJobs(json.jobs ?? []);
      if (json.sandbox) setSandbox(json.sandbox);
    } catch {
      // ignore transient poll error
    }
  }, [selectedProjectId]);

  const loadJobDetail = useCallback(async (jobId: string, filePath?: string) => {
    try {
      const res = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const detail = (await res.json()) as {
        job: CodingJobRecord;
        workspace: CodingWorkspaceRecord | null;
        preview: CodingPreviewRecord | null;
        events: CodingJobEventRecord[];
        revisions?: WorkspaceRevisionRecord[];
        browserVerifications?: BrowserVerificationRecord[];
        gitActions?: ScopedGitActionRecord[];
      };
      setSelectedJobDetail(detail);

      const delivRes = await fetch(
        `/api/coding/jobs/${encodeURIComponent(jobId)}/delivery`,
        { cache: "no-store" }
      );
      if (delivRes.ok) {
        const dj = (await delivRes.json()) as typeof deliveryInfo;
        setDeliveryInfo(dj);
      }

      const fileQs = filePath ? `?path=${encodeURIComponent(filePath)}` : "";
      const filesRes = await fetch(
        `/api/coding/jobs/${encodeURIComponent(jobId)}/files${fileQs}`,
        { cache: "no-store" }
      );
      if (filesRes.ok) {
        const fj = (await filesRes.json()) as {
          files?: string[];
          selectedPath?: string | null;
          content?: string | null;
        };
        setWorkspaceFiles(fj.files ?? []);
        if (fj.selectedPath && typeof fj.content === "string") {
          setSelectedFilePath(fj.selectedPath);
          setSelectedFileContent(fj.content);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadJobs();
    const t = setInterval(() => {
      void loadJobs();
      if (selectedJobDetail?.job.id) {
        const s = selectedJobDetail.job.state;
        if (
          s === "queued" ||
          s === "planned" ||
          s === "building" ||
          s === "testing" ||
          s === "clarifying"
        ) {
          void loadJobDetail(selectedJobDetail.job.id, selectedFilePath || undefined);
        }
      }
    }, 3000);
    return () => clearInterval(t);
  }, [loadJobs, loadJobDetail, selectedJobDetail?.job.id, selectedJobDetail?.job.state, selectedFilePath]);

  const handleStartJob = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId || prompt.trim().length < 4) return;
    setBusy(true);
    setErrorMsg(null);
    setActionNotice(null);
    try {
      let res: Response;
      if (sourceMode === "archive_upload" && archiveFile) {
        const form = new FormData();
        form.set("projectId", selectedProjectId);
        form.set("prompt", prompt.trim());
        form.set("clientOrg", clientOrg.trim() || "internal");
        form.set("archive", archiveFile);
        res = await fetch("/api/coding/jobs", {
          method: "POST",
          headers: { "X-Sanctiva-CSRF": getCsrfTokenFromCookie() },
          body: form,
        });
      } else {
        res = await fetch("/api/coding/jobs", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
          },
          body: JSON.stringify({
            projectId: selectedProjectId,
            prompt: prompt.trim(),
            clientOrg: clientOrg.trim() || "internal",
            sourceType: sourceMode,
            repoUrl: sourceMode === "git_import" ? repoUrl.trim() : undefined,
            sourceRef: sourceMode === "git_import" && sourceRef.trim() ? sourceRef.trim() : undefined,
          }),
        });
      }
      const json = (await res.json()) as {
        error?: string;
        job?: CodingJobRecord;
        sandbox?: SandboxIsolationCapabilities;
      };
      if (!res.ok) {
        setErrorMsg(json.error || "Failed to queue coding job.");
      } else {
        setPrompt("");
        setArchiveFile(null);
        if (json.sandbox) setSandbox(json.sandbox);
        await loadJobs();
        if (json.job) await loadJobDetail(json.job.id);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStoreRepoCredential = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId || !credRepoUrl.trim() || credSecret.trim().length < 4) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch("/api/coding/repositories/credentials", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify({
          projectId: selectedProjectId,
          repoUrl: credRepoUrl.trim(),
          secretValue: credSecret.trim(),
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        credential?: { repoIdentifier: string; secretFingerprint: string };
      };
      if (!res.ok) setErrorMsg(json.error || "Failed storing repository credential.");
      else {
        setCredSecret("");
        setShowCredModal(false);
        setActionNotice(
          `Stored scoped control-plane credential (${json.credential?.secretFingerprint}) for ${json.credential?.repoIdentifier}.`
        );
      }
    } finally {
      setBusy(false);
    }
  };

  const handleProtectedReview = async (
    jobId: string,
    decision: "approved" | "rejected"
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/review`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify({ decision }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) setErrorMsg(json.error || "Review action denied.");
      else {
        setActionNotice(`Protected changes ${decision}.`);
        await Promise.all([loadJobs(), loadJobDetail(jobId)]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreRevision = async (jobId: string, revisionId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/restore`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify({ revisionId }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) setErrorMsg(json.error || "Failed restoring revision.");
      else {
        setActionNotice("Restored earlier revision and invalidated outdated test evidence.");
        await Promise.all([loadJobs(), loadJobDetail(jobId)]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleScopedGitAction = async (
    jobId: string,
    actionType: "local_commit" | "push" | "pull_request" | "merge" | "publish",
    targetBranch?: string
  ) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/delivery`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify({ actionType, targetBranch }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) setErrorMsg(json.error || "Scoped Git action blocked.");
      else {
        setActionNotice(`Recorded scoped Git action "${actionType}".`);
        await loadJobDetail(jobId);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRunBrowserVerification = async (jobId: string) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/browser-verify`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify({
          journeyName: "Preview UI Journey & Isolation Check",
          forwardAuthCookies: true,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) setErrorMsg(json.error || "Browser verification could not run.");
      else {
        setActionNotice("Isolated browser verification completed.");
        await loadJobDetail(jobId);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleAnswerClarification = async (jobId: string) => {
    if (clarificationInput.trim().length < 2) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/resume`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify({ answer: clarificationInput.trim() }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) setErrorMsg(json.error || "Failed to resume job.");
      else {
        setClarificationInput("");
        await Promise.all([loadJobs(), loadJobDetail(jobId)]);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setBusy(true);
    try {
      await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/cancel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify({}),
      });
      await Promise.all([loadJobs(), loadJobDetail(jobId)]);
    } finally {
      setBusy(false);
    }
  };

  const handleFollowup = async (jobId: string) => {
    if (followupInput.trim().length < 4) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await fetch(`/api/coding/jobs/${encodeURIComponent(jobId)}/followup`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Sanctiva-CSRF": getCsrfTokenFromCookie(),
        },
        body: JSON.stringify({
          prompt: followupInput.trim(),
          previewId: selectedJobDetail?.preview?.id,
        }),
      });
      const json = (await res.json()) as { error?: string };
      if (!res.ok) setErrorMsg(json.error || "Failed to queue follow-up.");
      else {
        setFollowupInput("");
        await Promise.all([loadJobs(), loadJobDetail(jobId)]);
      }
    } finally {
      setBusy(false);
    }
  };

  const job = selectedJobDetail?.job ?? null;

  return (
    <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col gap-5">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Code2 className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">
              Isolated Software Development Studio
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            Prompt -&gt; clarify -&gt; plan -&gt; Git workspace edit -&gt; sandboxed build/test -&gt; origin-isolated private preview (Next.js 15 + React 19 + TypeScript).
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadJobs()}
          className="px-3 py-1.5 rounded-xl bg-[#080C14] border border-slate-700 hover:border-cyan-500/40 text-xs text-slate-300 flex items-center gap-1.5 w-fit"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh Jobs</span>
        </button>
      </div>

      {sandbox && !sandbox.executionEnabled && (
        <div className="p-3.5 rounded-xl bg-amber-950/35 border border-amber-500/40 flex items-start gap-2.5 text-xs text-amber-200">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          <div>
            <div className="font-bold text-amber-100">
              Sandbox Execution Disabled Fail-Closed ({sandbox.isolationMechanism})
            </div>
            <p className="text-[11px] text-amber-200/90 mt-0.5">{sandbox.blockerReason}</p>
          </div>
        </div>
      )}

      {actionNotice && (
        <div className="p-3 rounded-xl bg-cyan-950/35 border border-cyan-500/40 text-xs text-cyan-200 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-cyan-400 shrink-0" />
          <span>{actionNotice}</span>
        </div>
      )}

      {errorMsg && (
        <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      <form
        onSubmit={(e) => void handleStartJob(e)}
        className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: "scaffold", label: "New Next.js App" },
                { id: "git_import", label: "Import Existing Git Repo" },
                { id: "archive_upload", label: "Upload Archive (.zip / .tar.gz)" },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setSourceMode(m.id)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${
                  sourceMode === m.id
                    ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                    : "bg-[#080C14] border-slate-800 text-slate-400 hover:border-slate-700"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowCredModal((v) => !v)}
            className="px-2.5 py-1 rounded-lg bg-[#080C14] border border-slate-700 hover:border-cyan-500/40 text-[11px] text-slate-300 flex items-center gap-1"
          >
            <KeyRound className="w-3 h-3 text-cyan-400" />
            <span>Scoped Repo Credentials</span>
          </button>
        </div>

        {showCredModal && (
          <div className="p-3 rounded-lg bg-[#080C14] border border-slate-700 grid grid-cols-1 md:grid-cols-12 gap-2 items-end">
            <div className="md:col-span-5">
              <label className="text-[10px] font-semibold text-slate-400 block mb-1">
                Scoped Repository URL / Identifier
              </label>
              <input
                type="text"
                value={credRepoUrl}
                onChange={(e) => setCredRepoUrl(e.target.value)}
                placeholder="https://git.company.internal/org/repo.git"
                className="w-full px-2.5 py-1.5 rounded bg-[#0B101D] border border-slate-800 text-xs text-white"
              />
            </div>
            <div className="md:col-span-5">
              <label className="text-[10px] font-semibold text-slate-400 block mb-1">
                Token (stored encrypted in control plane only)
              </label>
              <input
                type="password"
                value={credSecret}
                onChange={(e) => setCredSecret(e.target.value)}
                placeholder="glpat-..."
                className="w-full px-2.5 py-1.5 rounded bg-[#0B101D] border border-slate-800 text-xs text-white"
              />
            </div>
            <div className="md:col-span-2">
              <button
                type="button"
                disabled={busy}
                onClick={(e) => void handleStoreRepoCredential(e)}
                className="w-full px-3 py-1.5 rounded bg-cyan-500/20 border border-cyan-400 text-cyan-200 font-semibold text-xs"
              >
                Save Scoped
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-3">
            <label className="text-[11px] font-semibold text-slate-300 block mb-1">
              Project Scope
            </label>
            <select
              value={selectedProjectId}
              onChange={(e) => setSelectedProjectId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
            >
              {projects.length === 0 && <option value="">No authorized projects</option>}
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.visibility})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <label className="text-[11px] font-semibold text-slate-300 block mb-1">
              Client / Org
            </label>
            <input
              type="text"
              value={clientOrg}
              onChange={(e) => setClientOrg(e.target.value)}
              placeholder="internal"
              className="w-full px-3 py-2 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
            />
          </div>

          {sourceMode === "git_import" && (
            <>
              <div className="md:col-span-5">
                <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                  Repository URL / Approved Local Path
                </label>
                <input
                  type="text"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://git.company.internal/team/app.git"
                  className="w-full px-3 py-2 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
                />
              </div>
              <div className="md:col-span-2">
                <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                  Branch / Ref
                </label>
                <input
                  type="text"
                  value={sourceRef}
                  onChange={(e) => setSourceRef(e.target.value)}
                  placeholder="main"
                  className="w-full px-3 py-2 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
                />
              </div>
            </>
          )}

          {sourceMode === "archive_upload" && (
            <div className="md:col-span-7">
              <label className="text-[11px] font-semibold text-slate-300 block mb-1">
                Project Archive (.zip, .tar.gz, .tgz)
              </label>
              <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#080C14] border border-dashed border-slate-700 text-xs text-slate-300 cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-cyan-400" />
                <span>{archiveFile ? archiveFile.name : "Choose validated project archive..."}</span>
                <input
                  type="file"
                  accept=".zip,.tar,.tar.gz,.tgz"
                  className="hidden"
                  onChange={(e) => setArchiveFile(e.target.files?.[0] ?? null)}
                />
              </label>
            </div>
          )}

          <div className={sourceMode === "scaffold" ? "md:col-span-7" : "md:col-span-12"}>
            <label className="text-[11px] font-semibold text-slate-300 block mb-1">
              Development Request
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe feature changes or app to implement inside isolated workspace..."
                className="flex-1 px-3 py-2 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-400"
              />
              <button
                type="submit"
                disabled={busy || !selectedProjectId || prompt.trim().length < 4}
                className="px-4 py-2 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-bold text-xs flex items-center gap-1.5 shrink-0"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>Start Job</span>
              </button>
            </div>
          </div>
        </div>
      </form>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Coding Jobs List */}
        <div className="lg:col-span-4 flex flex-col gap-2 max-h-[540px] overflow-y-auto">
          {jobs.length === 0 ? (
            <div className="p-6 rounded-xl bg-[#0B101D] border border-slate-800 text-xs text-slate-500 text-center">
              No coding jobs queued yet for this project.
            </div>
          ) : (
            jobs.map((j) => (
              <button
                key={j.id}
                type="button"
                onClick={() => void loadJobDetail(j.id)}
                className={`text-left p-3.5 rounded-xl border transition-all ${
                  job?.id === j.id
                    ? "bg-cyan-950/25 border-cyan-500/50"
                    : "bg-[#0B101D] border-slate-800 hover:border-slate-700"
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="text-[10px] font-mono text-slate-500">{j.id}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold uppercase ${
                      JOB_STATE_STYLES[j.state] ?? JOB_STATE_STYLES.queued
                    }`}
                  >
                    {j.state}
                  </span>
                </div>
                <div className="text-xs font-semibold text-white line-clamp-2">
                  {j.userPrompt}
                </div>
                <div className="mt-1.5 text-[10px] text-slate-400 font-mono flex items-center justify-between">
                  <span>{j.clientOrg}</span>
                  <span>{j.executionEvidence.changedFiles.length} file(s)</span>
                </div>
              </button>
            ))
          )}
        </div>

        {/* Selected Coding Job Inspector */}
        <div className="lg:col-span-8 p-4 rounded-xl bg-[#0B101D] border border-slate-800 flex flex-col gap-4">
          {!job ? (
            <div className="text-xs text-slate-500 m-auto py-12 text-center">
              Select a coding job to inspect separated requirements, proposed plan, acceptance criteria, Git diffs, sandbox logs, and preview controls.
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-white">{job.id}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold uppercase ${
                        JOB_STATE_STYLES[job.state] ?? JOB_STATE_STYLES.queued
                      }`}
                    >
                      {job.state}
                    </span>
                  </div>
                  <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                    thread={job.threadId} • model={job.modelId ?? "routing"} • prompt v{job.promptVersion}
                  </div>
                </div>

                {(job.state === "queued" ||
                  job.state === "planned" ||
                  job.state === "building" ||
                  job.state === "testing" ||
                  job.state === "clarifying") && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleCancelJob(job.id)}
                    className="px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 text-xs font-semibold flex items-center gap-1"
                  >
                    <Square className="w-3 h-3 fill-current" />
                    <span>Cancel Job</span>
                  </button>
                )}
              </div>

              {job.state === "clarifying" && job.clarificationQuestion && (
                <div className="p-3.5 rounded-xl bg-purple-950/35 border border-purple-500/40 flex flex-col gap-2">
                  <div className="text-xs font-bold text-purple-200">
                    Clarification Required: {job.clarificationQuestion}
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={clarificationInput}
                      onChange={(e) => setClarificationInput(e.target.value)}
                      placeholder="Specify features, entities, and filters..."
                      className="flex-1 px-3 py-1.5 rounded-lg bg-[#080C14] border border-purple-500/40 text-xs text-white"
                    />
                    <button
                      type="button"
                      disabled={busy || clarificationInput.trim().length < 2}
                      onClick={() => void handleAnswerClarification(job.id)}
                      className="px-3 py-1.5 rounded-lg bg-purple-400 text-slate-950 font-bold text-xs flex items-center gap-1"
                    >
                      <Send className="w-3 h-3" />
                      <span>Resume</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800">
                  <div className="font-bold text-cyan-300 mb-1.5">Requirements</div>
                  <ul className="space-y-1 text-[11px] text-slate-300 list-disc pl-4">
                    {job.requirements.map((r) => (
                      <li key={r.id}>{r.description}</li>
                    ))}
                  </ul>
                </div>

                <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800">
                  <div className="font-bold text-cyan-300 mb-1.5">
                    Acceptance Criteria
                  </div>
                  {job.acceptanceCriteria.length === 0 ? (
                    <span className="text-[11px] text-slate-500">Pending planner...</span>
                  ) : (
                    <ul className="space-y-1 text-[11px]">
                      {job.acceptanceCriteria.map((ac) => (
                        <li key={ac.id} className="flex items-start justify-between gap-2">
                          <span className="text-slate-300">{ac.criterion}</span>
                          <span className="font-mono text-[10px] uppercase text-cyan-300 shrink-0">
                            {ac.status}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              {job.proposedPlan && (
                <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 text-[11px] text-slate-300">
                  <div className="font-bold text-white mb-1">Proposed Implementation Plan</div>
                  <p className="text-slate-400 mb-1.5">{job.proposedPlan.summary}</p>
                  <div className="flex flex-wrap gap-1.5">
                    {job.proposedPlan.filesToCreateOrUpdate.map((f) => (
                      <span
                        key={f.path}
                        className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 font-mono text-[10px] text-cyan-200"
                      >
                        {f.path}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Execution Evidence & Sandbox Logs */}
              <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 flex flex-col gap-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-bold text-white flex items-center gap-1.5">
                    <GitBranch className="w-3.5 h-3.5 text-cyan-400" />
                    Git &amp; Sandbox Evidence
                  </span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {job.gitRevisionStart?.slice(0, 8) ?? "base"} -&gt;{" "}
                    {job.gitRevisionEnd?.slice(0, 8) ?? "head"}
                  </span>
                </div>

                {job.executionEvidence.sandboxBlockerReason && (
                  <div className="p-2 rounded bg-amber-950/35 border border-amber-500/30 text-[11px] text-amber-200">
                    Sandbox blocker: {job.executionEvidence.sandboxBlockerReason}
                  </div>
                )}

                {job.executionEvidence.commands.length > 0 && (
                  <div className="space-y-1.5">
                    {job.executionEvidence.commands.map((c) => (
                      <div
                        key={c.id}
                        className="p-2 rounded bg-[#05080F] border border-slate-800 font-mono text-[10px]"
                      >
                        <div className="flex items-center justify-between text-slate-300">
                          <span className="flex items-center gap-1">
                            <Terminal className="w-3 h-3 text-cyan-400" />
                            {c.command}
                          </span>
                          <span className="uppercase">{c.status}</span>
                        </div>
                        {(c.blockerReason || c.stderrExcerpt) && (
                          <div className="mt-1 text-amber-300 truncate">
                            {c.blockerReason || c.stderrExcerpt}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {workspaceFiles.length > 0 && (
                  <div className="mt-1">
                    <div className="text-[11px] font-semibold text-slate-400 mb-1 flex items-center gap-1">
                      <FileCode className="w-3.5 h-3.5 text-cyan-400" />
                      Workspace Files ({workspaceFiles.length})
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {workspaceFiles.slice(0, 14).map((fp) => (
                        <button
                          key={fp}
                          type="button"
                          onClick={() => void loadJobDetail(job.id, fp)}
                          className={`px-2 py-0.5 rounded border text-[10px] font-mono ${
                            selectedFilePath === fp
                              ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                              : "bg-slate-900 border-slate-800 text-slate-300 hover:border-slate-700"
                          }`}
                        >
                          {fp}
                        </button>
                      ))}
                    </div>
                    {selectedFileContent && (
                      <pre className="mt-2 p-2.5 rounded bg-[#05080F] border border-slate-800 text-[10px] font-mono text-slate-200 max-h-44 overflow-auto">
                        {selectedFileContent}
                      </pre>
                    )}
                  </div>
                )}
              </div>

              {/* Preview Status & Follow-up */}
              {selectedJobDetail?.preview && (
                <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-bold text-white">
                      Private Preview ({selectedJobDetail.preview.status})
                    </div>
                    <div className="text-[10px] font-mono text-slate-400">
                      Expires: {new Date(selectedJobDetail.preview.expiresAt).toLocaleString()}
                    </div>
                  </div>
                  {selectedJobDetail.preview.status === "running" ? (
                    <a
                      href={selectedJobDetail.preview.previewUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="px-3 py-1.5 rounded-lg bg-emerald-400 text-slate-950 font-bold text-xs flex items-center gap-1"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open Isolated Preview</span>
                    </a>
                  ) : (
                    <span className="text-[11px] text-amber-300 font-mono">
                      {selectedJobDetail.preview.blockerReason ?? "Preview inactive"}
                    </span>
                  )}
                </div>
              )}

              {/* Phase 12: Protected Paths Review & Test-Tamper Alert */}
              {(job.protectedReviewRequired || job.testTamperDetected) && (
                <div className="p-3 rounded-lg bg-amber-950/35 border border-amber-500/40 flex flex-col gap-2 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-amber-200 flex items-center gap-1.5">
                      <ShieldCheck className="w-4 h-4 text-amber-400" />
                      Protected Review ({job.protectedReviewStatus}) • Test Tamper:{" "}
                      {job.testTamperDetected ? "FLAGGED" : "clean"}
                    </span>
                    {job.protectedReviewStatus === "pending" && (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleProtectedReview(job.id, "approved")}
                          className="px-2.5 py-1 rounded bg-emerald-500 text-slate-950 font-bold text-[11px]"
                        >
                          Approve Changes
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleProtectedReview(job.id, "rejected")}
                          className="px-2.5 py-1 rounded bg-rose-500/25 border border-rose-400 text-rose-200 font-semibold text-[11px]"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                  {job.protectedPathsTouched.length > 0 && (
                    <div className="text-[10px] font-mono text-amber-200/80">
                      Touched:{" "}
                      {job.protectedPathsTouched
                        .map((p) => `${p.relPath} (${p.category})`)
                        .join(", ")}
                    </div>
                  )}
                </div>
              )}

              {/* Phase 12: Diff, Secret Scan & Scoped Git Delivery */}
              <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 flex flex-col gap-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-white">
                    Delivery Diff, Secret Scan ({deliveryInfo?.scan?.status ?? job.secretScanStatus}) &amp; Scoped Git Actions
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleScopedGitAction(job.id, "local_commit")}
                      className="px-2.5 py-1 rounded bg-slate-800 border border-slate-700 text-[11px] text-slate-200"
                    >
                      Local Commit
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void handleScopedGitAction(job.id, "pull_request", "main")
                      }
                      className="px-2.5 py-1 rounded bg-cyan-500/20 border border-cyan-500/40 text-[11px] text-cyan-200"
                    >
                      Create PR
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void handleScopedGitAction(job.id, "push", job.workingBranch)
                      }
                      className="px-2.5 py-1 rounded bg-sky-500/20 border border-sky-500/40 text-[11px] text-sky-200"
                    >
                      Push Branch
                    </button>
                  </div>
                </div>
                <div className="text-[10px] font-mono text-slate-400">
                  Branch: {job.workingBranch} • Evidence valid:{" "}
                  {job.evidenceValid ? "YES" : "NO (stale/pending)"}
                </div>
                {deliveryInfo?.diff?.diffStat && (
                  <pre className="p-2 rounded bg-[#05080F] border border-slate-800 text-[10px] font-mono text-slate-300 overflow-x-auto">
                    {deliveryInfo.diff.diffStat}
                  </pre>
                )}
                {(selectedJobDetail?.gitActions?.length ?? 0) > 0 && (
                  <div className="space-y-1">
                    {selectedJobDetail!.gitActions!.slice(0, 4).map((ga) => (
                      <div
                        key={ga.id}
                        className="text-[10px] font-mono text-slate-300 flex justify-between"
                      >
                        <span>
                          {ga.actionType} ({ga.sourceBranch} -&gt; {ga.targetBranch})
                        </span>
                        <span className="uppercase">{ga.status}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Phase 12: Iteration History & Version Restore */}
              {(selectedJobDetail?.revisions?.length ?? 0) > 0 && (
                <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 flex flex-col gap-2 text-xs">
                  <div className="font-bold text-white">Iteration History &amp; Restore</div>
                  <div className="space-y-1.5">
                    {selectedJobDetail!.revisions!.slice(0, 5).map((rev) => (
                      <div
                        key={rev.id}
                        className="p-2 rounded bg-[#05080F] border border-slate-800 flex items-center justify-between gap-2 text-[10px] font-mono"
                      >
                        <div className="min-w-0">
                          <span className="text-cyan-300 font-bold">
                            #{rev.iterationNumber}
                          </span>{" "}
                          <span className="text-slate-300">{rev.commitSha.slice(0, 8)}</span>{" "}
                          <span className="text-slate-500 truncate">
                            ({rev.evidenceValid ? "verified" : "invalidated"})
                          </span>
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleRestoreRevision(job.id, rev.id)}
                          className="px-2 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-200 flex items-center gap-1 shrink-0"
                        >
                          <RotateCcw className="w-2.5 h-2.5" />
                          <span>Restore</span>
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Phase 12: Isolated Browser Verification & Labeled Screenshots */}
              <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800 flex flex-col gap-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-white flex items-center gap-1.5">
                    <Camera className="w-3.5 h-3.5 text-cyan-400" />
                    Isolated Browser Verification
                  </span>
                  {selectedJobDetail?.preview?.status === "running" && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRunBrowserVerification(job.id)}
                      className="px-2.5 py-1 rounded bg-cyan-500/20 border border-cyan-500/40 text-cyan-200 text-[11px] font-semibold"
                    >
                      Verify User Journey
                    </button>
                  )}
                </div>
                {(selectedJobDetail?.browserVerifications?.length ?? 0) === 0 ? (
                  <span className="text-[11px] text-slate-500">
                    No browser journey executed yet (requires live preview URL).
                  </span>
                ) : (
                  <div className="space-y-2">
                    {selectedJobDetail!.browserVerifications!.slice(0, 3).map((bv) => (
                      <div
                        key={bv.id}
                        className="p-2 rounded bg-[#05080F] border border-slate-800 text-[10px] font-mono space-y-1"
                      >
                        <div className="flex justify-between text-slate-300">
                          <span>
                            {bv.journeyName} • commit {bv.testedCommit.slice(0, 8)}
                          </span>
                          <span className="uppercase text-cyan-300">{bv.status}</span>
                        </div>
                        <div className="text-slate-400">
                          Steps: {bv.steps.length} • Blocked disallowed requests:{" "}
                          {bv.blockedRequests.length} • Valid:{" "}
                          {bv.evidenceValid ? "YES" : "INVALIDATED"}
                        </div>
                        {bv.screenshots.length > 0 && (
                          <div className="flex flex-wrap gap-2 pt-1">
                            {bv.screenshots.map((sh) => (
                              <a
                                key={sh.id}
                                href={`/api/coding/jobs/${encodeURIComponent(job.id)}/artifacts/${encodeURIComponent(sh.filename)}`}
                                target="_blank"
                                rel="noreferrer"
                                className="px-2 py-0.5 rounded bg-cyan-950/50 border border-cyan-500/30 text-cyan-200"
                              >
                                Screenshot ({sh.testedCommit.slice(0, 8)}): {sh.label}
                              </a>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {(job.state === "preview_ready" ||
                job.state === "awaiting_review" ||
                job.state === "completed" ||
                job.state === "failed") && (
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={followupInput}
                    onChange={(e) => setFollowupInput(e.target.value)}
                    placeholder="Request a follow-up code change (e.g. add priority badge colors)..."
                    className="flex-1 px-3 py-2 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-400"
                  />
                  <button
                    type="button"
                    disabled={busy || followupInput.trim().length < 4}
                    onClick={() => void handleFollowup(job.id)}
                    className="px-4 py-2 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 font-semibold text-xs"
                  >
                    Iterate
                  </button>
                </div>
              )}
              <Phase13ProjectControlsPanel
                project={projects.find((p) => p.id === selectedProjectId) ?? null}
                activeJobId={selectedJobDetail?.job.id ?? null}
              />
              <Phase14ReleaseOpsPanel
                project={projects.find((p) => p.id === selectedProjectId) ?? null}
                activeJobId={selectedJobDetail?.job.id ?? null}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
};
