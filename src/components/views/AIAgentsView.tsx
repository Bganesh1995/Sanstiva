"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Bot,
  CheckCircle2,
  Cpu,
  FileCode2,
  FileText,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  Wrench,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import type { PromptRoleKey, PromptTemplateVersionRecord } from "@/lib/prompts/types";

export const AIAgentsView: React.FC = () => {
  const {
    currentUser,
    selectedModel,
    models,
    promptTemplates,
    fetchPromptVersions,
    createNewPromptVersion,
    publishExistingPromptVersion,
    agentDefinitions,
    agentWorkerStatus,
    privateReportDrafts,
    refreshAgentsAndDrafts,
    setSelectedDispatchAgentId,
    setActiveTab,
  } = useDashboard();

  const [selectedRoleKey, setSelectedRoleKey] = useState<PromptRoleKey>("coordinator");
  const [versions, setVersions] = useState<PromptTemplateVersionRecord[]>([]);
  const [draftInstructions, setDraftInstructions] = useState("");
  const [draftNotes, setDraftNotes] = useState("");
  const [promptFeedback, setPromptFeedback] = useState<string | null>(null);
  const [promptBusy, setPromptBusy] = useState(false);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null);

  const activeLoadedModel =
    models.find((m) => m.loaded && m.healthy) ?? selectedModel ?? null;

  const loadRoleVersions = useCallback(
    async (roleKey: PromptRoleKey) => {
      const res = await fetchPromptVersions(roleKey);
      if (res.ok && res.versions) {
        setVersions(res.versions);
        const active =
          res.versions.find((v) => v.status === "published") ?? res.versions[0];
        if (active) {
          setDraftInstructions(active.systemInstructions);
        }
      }
    },
    [fetchPromptVersions]
  );

  useEffect(() => {
    void refreshAgentsAndDrafts();
  }, [refreshAgentsAndDrafts]);

  useEffect(() => {
    void loadRoleVersions(selectedRoleKey);
  }, [loadRoleVersions, selectedRoleKey]);

  const handleSavePromptVersion = async (publishImmediately: boolean) => {
    if (!draftInstructions.trim()) return;
    setPromptBusy(true);
    setPromptFeedback(null);
    const res = await createNewPromptVersion({
      roleKey: selectedRoleKey,
      systemInstructions: draftInstructions,
      changeNotes: draftNotes,
      publishImmediately,
    });
    setPromptBusy(false);
    if (!res.ok) {
      setPromptFeedback(res.error || "Prompt update denied.");
      return;
    }
    setDraftNotes("");
    setPromptFeedback(
      publishImmediately
        ? `Saved and published new ${selectedRoleKey} prompt version.`
        : `Saved new ${selectedRoleKey} prompt draft.`
    );
    await Promise.all([loadRoleVersions(selectedRoleKey), refreshAgentsAndDrafts()]);
  };

  const handlePublishOrRevertVersion = async (version: number) => {
    setPromptBusy(true);
    setPromptFeedback(null);
    const res = await publishExistingPromptVersion(selectedRoleKey, version);
    setPromptBusy(false);
    if (!res.ok) {
      setPromptFeedback(res.error || "Failed to activate prompt version.");
      return;
    }
    setPromptFeedback(`Activated ${selectedRoleKey} prompt v${version}.`);
    await Promise.all([loadRoleVersions(selectedRoleKey), refreshAgentsAndDrafts()]);
  };

  const selectedDraft =
    privateReportDrafts.find((d) => d.id === selectedDraftId) ??
    privateReportDrafts[0] ??
    null;

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full pb-8">
      {/* Header & Worker Readiness */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 p-6 rounded-2xl bg-[#090E1A] border border-[#18243E]">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Bot className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">
              Persisted Agent Registry &amp; Durable Runtime
            </h2>
          </div>
          <p className="text-xs text-slate-400">
            PostgreSQL agent definitions binding published prompt versions, strict tool schemas, capability-gated models, and task budgets.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold ${
              agentWorkerStatus?.status === "running" ||
              agentWorkerStatus?.status === "idle"
                ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                : "bg-amber-500/10 border-amber-500/30 text-amber-300"
            }`}
          >
            <Cpu className="w-3.5 h-3.5" />
            Worker: {agentWorkerStatus?.status ?? "offline"} (q=
            {agentWorkerStatus?.queuedJobs ?? 0}, r=
            {agentWorkerStatus?.runningJobs ?? 0})
          </span>

          <button
            type="button"
            onClick={() => void refreshAgentsAndDrafts()}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-xs font-semibold text-slate-200"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh Registry</span>
          </button>
        </div>
      </div>

      {/* Persisted Agent Registry Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {agentDefinitions.map((agent) => {
          const toolCallingVerified =
            activeLoadedModel?.capabilities.toolCalling.status === "verified";
          const meetsCapability =
            !agent.modelRequirements.requiresVerifiedToolCalling ||
            toolCallingVerified;
          const isExpanded = expandedAgentId === agent.id;

          return (
            <div
              key={agent.id}
              className="flex flex-col justify-between p-5 rounded-2xl bg-[#0B101D] border border-slate-800 hover:border-cyan-500/40 transition-all gap-4"
            >
              <div className="space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold text-white">{agent.name}</h3>
                      <span className="px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-[10px] font-mono text-cyan-300">
                        {agent.promptRole} v{agent.promptVersion}
                      </span>
                    </div>
                    <span className="text-[11px] font-mono text-slate-500">
                      {agent.id}
                    </span>
                  </div>

                  {meetsCapability ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[10px] font-semibold text-emerald-300">
                      <CheckCircle2 className="w-3 h-3" />
                      Model Ready
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/10 border border-rose-500/30 text-[10px] font-semibold text-rose-300"
                      title="Active model has not passed tool-calling capability verification in Models tab."
                    >
                      <ShieldAlert className="w-3 h-3" />
                      Tool Check Needed
                    </span>
                  )}
                </div>

                <p className="text-xs text-slate-300 leading-relaxed">
                  {agent.purpose}
                </p>

                {/* Budgets & Model Requirements */}
                <div className="grid grid-cols-3 gap-2 p-2.5 rounded-xl bg-[#080C14] border border-slate-800 text-center text-[11px]">
                  <div>
                    <span className="text-[10px] text-slate-500 block">Token Budget</span>
                    <strong className="text-cyan-300 font-mono">
                      {agent.defaultBudgets.maxTotalTokens.toLocaleString()}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Max Steps</span>
                    <strong className="text-white font-mono">
                      {agent.defaultBudgets.maxSteps}
                    </strong>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 block">Min Context</span>
                    <strong className="text-slate-200 font-mono">
                      {agent.modelRequirements.minContextLimit}
                    </strong>
                  </div>
                </div>

                {/* Permitted Tools */}
                <div className="space-y-1.5">
                  <div className="text-[10px] uppercase tracking-wider text-slate-500 font-bold flex items-center gap-1">
                    <Wrench className="w-3 h-3" />
                    Permitted Tools ({agent.permittedTools.length})
                  </div>
                  {agent.permittedTools.length === 0 ? (
                    <span className="text-[11px] text-slate-500">
                      Reasoning only (no tools invoked)
                    </span>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {agent.permittedTools.map((toolName) => {
                        const needsApproval =
                          agent.requiresApprovalForTools.includes(toolName);
                        return (
                          <span
                            key={toolName}
                            className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 text-[11px] font-mono text-emerald-300"
                          >
                            {toolName}
                            {needsApproval ? " (approval gate opt)" : ""}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>

                {isExpanded && (
                  <pre className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800 text-[10px] text-slate-300 font-mono overflow-x-auto max-h-44">
                    {JSON.stringify(agent.toolSchemas, null, 2)}
                  </pre>
                )}
              </div>

              <div className="flex items-center gap-2 pt-2 border-t border-slate-800">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedAgentId(isExpanded ? null : agent.id)
                  }
                  className="px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs text-slate-300"
                >
                  {isExpanded ? "Hide Schemas" : "View Schemas"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSelectedDispatchAgentId(agent.id);
                    setActiveTab("projects");
                  }}
                  className="flex-1 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Queue Task With Agent</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Private Report Drafts Created by Agents */}
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <FileText className="w-4 h-4 text-emerald-400" />
              Private Report Drafts ({privateReportDrafts.length})
            </h3>
            <p className="text-xs text-slate-400">
              Persistent private Markdown drafts created idempotently by the Reporting agent (`create_report_draft`). Visible strictly to their owner.
            </p>
          </div>
        </div>

        {privateReportDrafts.length === 0 ? (
          <div className="p-4 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-slate-500">
            No private report drafts created yet. Queue a durable task with{" "}
            <code className="text-slate-300">report-drafter</code> in Projects &amp; Tasks.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-5 space-y-2 max-h-64 overflow-y-auto">
              {privateReportDrafts.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => setSelectedDraftId(d.id)}
                  className={`w-full text-left p-3 rounded-xl border transition-colors ${
                    selectedDraft?.id === d.id
                      ? "bg-[#11192E] border-emerald-500/40"
                      : "bg-[#080C14] border-slate-800 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-white truncate">
                      {d.title}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-800 text-[9px] font-semibold uppercase text-slate-300">
                      Private
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500 mt-1">
                    {d.id} • {new Date(d.createdAt).toLocaleString()}
                  </div>
                </button>
              ))}
            </div>

            {selectedDraft && (
              <div className="lg:col-span-7 p-4 rounded-xl bg-[#080C14] border border-slate-800 space-y-2 max-h-64 overflow-y-auto">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold text-emerald-300">
                    {selectedDraft.title}
                  </h4>
                  <span className="text-[10px] font-mono text-slate-500">
                    task={selectedDraft.taskId ?? "none"}
                  </span>
                </div>
                <pre className="text-xs text-slate-200 whitespace-pre-wrap font-sans leading-relaxed">
                  {selectedDraft.contentMarkdown}
                </pre>
                {selectedDraft.citations.length > 0 && (
                  <div className="pt-2 border-t border-slate-800 text-[10px] text-cyan-300 font-mono">
                    Citations: {selectedDraft.citations.join(", ")}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Versioned Role Prompt Templates (Preserved from Phase 4) */}
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col gap-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <FileCode2 className="w-5 h-5 text-cyan-400" />
              <h3 className="text-lg font-bold text-white tracking-tight">
                Versioned Prompt Templates (Coordinator, Knowledge, Project, Reporting, Developer)
              </h3>
            </div>
            <p className="text-xs text-slate-400">
              Every model call and durable agent step records the exact published role prompt version.
              Only authorized administrators can publish or revert template versions.
            </p>
          </div>
          {currentUser?.role !== "admin" && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300 w-fit">
              <Lock className="w-3.5 h-3.5" />
              Read-only (Admin required to publish)
            </span>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {(["coordinator", "knowledge", "project", "reporting", "developer"] as PromptRoleKey[]).map(
            (rk) => {
              const tmpl = promptTemplates.find((t) => t.roleKey === rk);
              const isActive = selectedRoleKey === rk;
              return (
                <button
                  key={rk}
                  type="button"
                  onClick={() => {
                    setPromptFeedback(null);
                    setSelectedRoleKey(rk);
                  }}
                  className={`px-3.5 py-2 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-all ${
                    isActive
                      ? "bg-cyan-500/20 border-cyan-400 text-cyan-200"
                      : "bg-[#0B101D] border-slate-800 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <span className="capitalize">{rk}</span>
                  <span className="px-1.5 py-0.5 rounded bg-slate-900 text-[10px] font-mono text-cyan-300">
                    v{tmpl?.publishedVersion ?? 1}
                  </span>
                </button>
              );
            }
          )}
        </div>

        {promptFeedback && (
          <div className="p-3 rounded-xl bg-cyan-950/35 border border-cyan-500/35 text-xs text-cyan-200">
            {promptFeedback}
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 flex flex-col gap-2.5 p-4 rounded-xl bg-[#0B101D] border border-slate-800">
            <label className="text-xs font-bold text-slate-200">
              System Instructions ({selectedRoleKey})
            </label>
            <textarea
              rows={6}
              value={draftInstructions}
              onChange={(e) => setDraftInstructions(e.target.value)}
              disabled={currentUser?.role !== "admin" || promptBusy}
              className="w-full p-3 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-slate-100 font-mono focus:outline-none focus:border-cyan-400 disabled:opacity-70"
            />
            {currentUser?.role === "admin" && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  type="text"
                  value={draftNotes}
                  onChange={(e) => setDraftNotes(e.target.value)}
                  placeholder="Change notes (required for audit history)..."
                  className="flex-1 min-w-[200px] px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white"
                />
                <button
                  type="button"
                  disabled={promptBusy}
                  onClick={() => void handleSavePromptVersion(false)}
                  className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200"
                >
                  Save Draft
                </button>
                <button
                  type="button"
                  disabled={promptBusy}
                  onClick={() => void handleSavePromptVersion(true)}
                  className="px-3.5 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs"
                >
                  Save &amp; Publish
                </button>
              </div>
            )}
          </div>

          <div className="lg:col-span-5 flex flex-col gap-2 p-4 rounded-xl bg-[#0B101D] border border-slate-800 max-h-64 overflow-y-auto">
            <span className="text-xs font-bold text-slate-200">
              Revision History ({versions.length})
            </span>
            <div className="flex flex-col gap-1.5">
              {versions.map((ver) => (
                <div
                  key={ver.id}
                  className="p-2.5 rounded-lg bg-[#080C14] border border-slate-800/80 text-[11px] flex flex-col gap-1"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-white">
                      v{ver.version}{" "}
                      <span
                        className={
                          ver.status === "published"
                            ? "text-emerald-400"
                            : "text-slate-500"
                        }
                      >
                        ({ver.status})
                      </span>
                    </span>
                    {currentUser?.role === "admin" && ver.status !== "published" && (
                      <button
                        type="button"
                        disabled={promptBusy}
                        onClick={() => void handlePublishOrRevertVersion(ver.version)}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-cyan-500/20 border border-cyan-500/30 text-[10px] font-semibold text-cyan-300"
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                        <span>Activate</span>
                      </button>
                    )}
                  </div>
                  <p className="text-slate-400 truncate">{ver.changeNotes}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
