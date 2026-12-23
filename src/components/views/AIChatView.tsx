"use client";

import React, { useState, useRef, useEffect } from "react";
import {
  Send,
  Bot,
  Paperclip,
  Copy,
  Check,
  Loader2,
  AlertTriangle,
  Square,
  RefreshCw,
  Plus,
  MessageSquare,
  Trash2,
  Lock,
  Building2,
  Globe,
  Share2,
  UserPlus,
  X,
  BookOpen,
  FileText,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import { ModelSelector } from "@/components/dashboard/ModelSelector";
import { MarkdownRenderer } from "@/components/ui/MarkdownRenderer";
import { AutoResizeTextarea } from "@/components/ui/AutoResizeTextarea";
import type { GrantPermission, ResourceVisibility } from "@/lib/auth/types";
import type { PromptRoleKey } from "@/lib/prompts/types";

function VisibilityBadge({ visibility }: { visibility: ResourceVisibility }) {
  if (visibility === "shared") {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/30 text-[9px] text-emerald-300 font-semibold uppercase">
        <Globe className="w-2.5 h-2.5" />
        Shared
      </span>
    );
  }
  if (visibility === "department") {
    return (
      <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/30 text-[9px] text-amber-300 font-semibold uppercase">
        <Building2 className="w-2.5 h-2.5" />
        Dept
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[9px] text-slate-300 font-semibold uppercase">
      <Lock className="w-2.5 h-2.5" />
      Private
    </span>
  );
}

export const AIChatView: React.FC = () => {
  const {
    currentUser,
    chatMessages,
    conversations,
    activeConversationId,
    activeConversation,
    activeConversationGrants,
    conversationsLoading,
    selectConversation,
    startDraftConversation,
    updateConversationMeta,
    deleteConversationById,
    addResourceGrant,
    removeResourceGrantItem,
    employeeDirectory,
    sendChatMessage,
    cancelGeneration,
    selectedModel,
    isStreaming,
    clusterHealth,
    refreshClusterHealth,
    promptTemplates,
    selectedPromptRole,
    setSelectedPromptRole,
    tasks,
    linkedTaskId,
    setLinkedTaskId,
    lastContextMeta,
    documents,
    useKnowledgeGrounding,
    setUseKnowledgeGrounding,
    selectedKnowledgeDocIds,
    setSelectedKnowledgeDocIds,
    setActiveTab,
  } = useDashboard();

  const [inputVal, setInputVal] = useState("");
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showSharePanel, setShowSharePanel] = useState(false);
  const [shareGranteeType, setShareGranteeType] = useState<
    "employee" | "group" | "department"
  >("employee");
  const [shareGranteeId, setShareGranteeId] = useState("");
  const [sharePermission, setSharePermission] = useState<GrantPermission>("read");
  const [shareNotice, setShareNotice] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [chatMessages]);

  useEffect(() => {
    setShareNotice(null);
    if (!activeConversation) {
      setShowSharePanel(false);
    }
  }, [activeConversation]);

  const submitMessage = () => {
    if (!inputVal.trim() || isStreaming) return;
    setPasteNotice(null);
    void sendChatMessage(inputVal);
    setInputVal("");
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    submitMessage();
  };

  const copyText = (text: string, id: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const canManageConversation = Boolean(
    activeConversation &&
      currentUser &&
      (activeConversation.ownerId === currentUser.id ||
        activeConversationGrants.some(
          (g) => g.granteeId === currentUser.id && g.permission === "admin"
        ))
  );

  const handleVisibilityChange = async (nextVis: ResourceVisibility) => {
    if (!activeConversation) return;
    setShareNotice(null);
    const res = await updateConversationMeta(activeConversation.id, {
      visibility: nextVis,
    });
    if (!res.ok) {
      setShareNotice(res.error || "Unable to update visibility.");
    } else {
      setShareNotice(`Visibility updated to ${nextVis}.`);
    }
  };

  const handleGrantSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeConversation || !shareGranteeId.trim()) return;
    setShareNotice(null);
    const res = await addResourceGrant("conversation", activeConversation.id, {
      granteeType: shareGranteeType,
      granteeId: shareGranteeId.trim(),
      permission: sharePermission,
    });
    if (!res.ok) {
      setShareNotice(res.error || "Failed to grant access.");
    } else {
      setShareGranteeId("");
      setShareNotice("Resource grant added.");
    }
  };

  const statusBadge = (() => {
    if (clusterHealth.ready) {
      return {
        label: "llama.cpp Online",
        pillClass: "bg-emerald-500/10 border-emerald-500/20 text-emerald-400",
        dotClass: "bg-emerald-400 animate-pulse",
      };
    }
    if (clusterHealth.status === "loading" || clusterHealth.status === "checking") {
      return {
        label: clusterHealth.status === "loading" ? "Loading Model" : "Checking Engine",
        pillClass: "bg-amber-500/10 border-amber-500/20 text-amber-300",
        dotClass: "bg-amber-400 animate-pulse",
      };
    }
    return {
      label: "Inference Offline",
      pillClass: "bg-rose-500/15 border-rose-500/30 text-rose-300",
      dotClass: "bg-rose-400",
    };
  })();

  const displayedActiveModel =
    clusterHealth.activeModel || selectedModel?.displayName || "Configured Model";
  const userInitial = (currentUser?.displayName || "E").charAt(0).toUpperCase();

  return (
    <div className="flex h-[calc(100vh-100px)] max-w-7xl mx-auto w-full rounded-2xl bg-[#090E1A] border border-[#18243E] overflow-hidden shadow-2xl">
      {/* Persisted Conversations Rail */}
      <aside className="hidden md:flex flex-col w-64 shrink-0 border-r border-[#18243E] bg-[#070B16]">
        <div className="p-3.5 border-b border-[#18243E] flex items-center justify-between gap-2">
          <span className="text-xs font-bold text-slate-200 tracking-wide uppercase">
            Conversations
          </span>
          <button
            type="button"
            onClick={startDraftConversation}
            disabled={isStreaming}
            className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-[11px] transition-colors disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 flex flex-col gap-1.5">
          {conversationsLoading && conversations.length === 0 ? (
            <div className="p-3 text-[11px] text-slate-500 flex items-center gap-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Loading history...
            </div>
          ) : conversations.length === 0 ? (
            <div className="p-3 text-[11px] text-slate-500 leading-relaxed">
              No persisted conversations yet. Send a message to create a private
              PostgreSQL conversation.
            </div>
          ) : (
            conversations.map((conv) => {
              const isSelected = conv.id === activeConversationId;
              const isOwner = currentUser?.id === conv.ownerId;
              return (
                <div
                  key={conv.id}
                  onClick={() => {
                    if (!isStreaming) void selectConversation(conv.id);
                  }}
                  className={`group flex flex-col gap-1.5 p-2.5 rounded-xl border text-left cursor-pointer transition-all ${
                    isSelected
                      ? "bg-[#101A30] border-cyan-500/40 text-white"
                      : "bg-[#090F1E]/70 border-slate-800/80 text-slate-300 hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <MessageSquare className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                      <span className="text-xs font-semibold truncate">
                        {conv.title}
                      </span>
                    </div>
                    {isOwner && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void deleteConversationById(conv.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 rounded text-slate-500 hover:text-rose-400 transition-opacity"
                        title="Delete conversation"
                        aria-label="Delete conversation"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-1 text-[10px] text-slate-500">
                    <VisibilityBadge visibility={conv.visibility} />
                    <span className="truncate">
                      {isOwner ? "You" : conv.ownerName || conv.ownerId}
                    </span>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Main Chat Pane */}
      <div className="flex flex-col flex-1 min-w-0">
        {/* Top Chat Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-[#18243E] bg-[#080C14]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-cyan-500/20 border border-cyan-400/30 flex items-center justify-center text-cyan-400 shrink-0">
              <Bot className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-white flex flex-wrap items-center gap-2">
                <span className="truncate max-w-[220px]">
                  {activeConversation
                    ? activeConversation.title
                    : "Sanctiva Enterprise AI Chat"}
                </span>
                {activeConversation && (
                  <VisibilityBadge visibility={activeConversation.visibility} />
                )}
                <span
                  className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold flex items-center gap-1 ${statusBadge.pillClass}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${statusBadge.dotClass}`} />
                  {statusBadge.label}
                </span>
                <button
                  type="button"
                  onClick={() => void refreshClusterHealth()}
                  className="p-1 rounded-md text-slate-400 hover:text-cyan-400 hover:bg-slate-800/60 transition-colors"
                  title="Refresh inference readiness"
                  aria-label="Refresh inference readiness"
                >
                  <RefreshCw className="w-3 h-3" />
                </button>
              </h3>
              <p className="text-[11px] text-slate-400">
                {clusterHealth.ready ? (
                  <>
                    Loaded Model:{" "}
                    <strong className="text-cyan-400">{displayedActiveModel}</strong> • Local
                    llama.cpp ({clusterHealth.latencyMs}ms)
                  </>
                ) : (
                  <span className="text-rose-300/90">
                    {clusterHealth.message ||
                      "Local llama.cpp inference server is unavailable."}
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedPromptRole}
              onChange={(e) => setSelectedPromptRole(e.target.value as PromptRoleKey)}
              className="px-2.5 py-1.5 rounded-xl bg-[#0B101D] border border-slate-800 text-[11px] font-semibold text-cyan-300"
              title="Published role prompt template"
            >
              {(["coordinator", "knowledge", "project", "reporting"] as PromptRoleKey[]).map(
                (rk) => {
                  const tmpl = promptTemplates.find((t) => t.roleKey === rk);
                  return (
                    <option key={rk} value={rk}>
                      {rk} v{tmpl?.publishedVersion ?? 1}
                    </option>
                  );
                }
              )}
            </select>

            <select
              value={linkedTaskId ?? ""}
              onChange={(e) => setLinkedTaskId(e.target.value || null)}
              className="px-2.5 py-1.5 rounded-xl bg-[#0B101D] border border-slate-800 text-[11px] text-slate-200 max-w-[170px]"
              title="Bind chat turn to a task token budget"
            >
              <option value="">Standalone Chat</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  Task: {t.title.slice(0, 20)} ({t.usedTokens}/{t.maxTotalTokens})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => {
                const next = !useKnowledgeGrounding;
                setUseKnowledgeGrounding(next);
                if (next) {
                  setSelectedPromptRole("knowledge");
                }
              }}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold transition-colors ${
                useKnowledgeGrounding
                  ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300"
                  : "bg-[#0B101D] border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
              title="Retrieve authorized passages from local Qdrant knowledge base with citations"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>
                Knowledge RAG:{" "}
                {useKnowledgeGrounding
                  ? selectedKnowledgeDocIds.length > 0
                    ? `${selectedKnowledgeDocIds.length} doc`
                    : `ON (${documents.filter((d) => d.status === "indexed").length})`
                  : "OFF"}
              </span>
            </button>

            {useKnowledgeGrounding && selectedKnowledgeDocIds.length > 0 && (
              <button
                type="button"
                onClick={() => setSelectedKnowledgeDocIds([])}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-[10px] text-slate-300 hover:text-white"
                title="Clear document scope filter (search all accessible documents)"
              >
                <span>Clear Doc Scope</span>
                <X className="w-3 h-3" />
              </button>
            )}

            <button
              type="button"
              onClick={startDraftConversation}
              disabled={isStreaming}
              className="md:hidden px-2.5 py-1.5 rounded-xl bg-slate-900 border border-slate-800 text-xs text-cyan-300 flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New</span>
            </button>

            {activeConversation && canManageConversation && (
              <button
                type="button"
                onClick={() => setShowSharePanel((v) => !v)}
                className={`px-3 py-1.5 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                  showSharePanel
                    ? "bg-cyan-500/20 border-cyan-500/40 text-cyan-300"
                    : "bg-slate-900 hover:bg-slate-800 border-slate-800 text-slate-200"
                }`}
              >
                <Share2 className="w-3.5 h-3.5" />
                <span>Access &amp; Grants</span>
              </button>
            )}

            <ModelSelector />
          </div>
        </div>

        {/* Access & Sharing Drawer */}
        {showSharePanel && activeConversation && canManageConversation && (
          <div className="p-4 bg-[#0B1222] border-b border-[#18243E] flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-white">
                Conversation Authorization &amp; Sharing ({activeConversation.id.slice(0, 8)}…)
              </span>
              <button
                type="button"
                onClick={() => setShowSharePanel(false)}
                className="p-1 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-400">Visibility:</span>
              {(["private", "department", "shared"] as ResourceVisibility[]).map(
                (vis) => (
                  <button
                    key={vis}
                    type="button"
                    onClick={() => void handleVisibilityChange(vis)}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold capitalize ${
                      activeConversation.visibility === vis
                        ? "bg-cyan-400 text-slate-950 border-cyan-300"
                        : "bg-slate-900 text-slate-300 border-slate-800 hover:border-slate-700"
                    }`}
                  >
                    {vis}
                  </button>
                )
              )}
            </div>

            <form
              onSubmit={(e) => void handleGrantSubmit(e)}
              className="flex flex-wrap items-center gap-2"
            >
              <select
                value={shareGranteeType}
                onChange={(e) => {
                  setShareGranteeType(
                    e.target.value as "employee" | "group" | "department"
                  );
                  setShareGranteeId("");
                }}
                className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
              >
                <option value="employee">Employee</option>
                <option value="department">Department</option>
                <option value="group">Group</option>
              </select>

              {shareGranteeType === "employee" ? (
                <select
                  value={shareGranteeId}
                  onChange={(e) => setShareGranteeId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white min-w-[200px]"
                >
                  <option value="">Select employee…</option>
                  {employeeDirectory
                    .filter((e) => e.id !== currentUser?.id)
                    .map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.displayName} ({emp.department})
                      </option>
                    ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={shareGranteeId}
                  onChange={(e) => setShareGranteeId(e.target.value)}
                  placeholder={
                    shareGranteeType === "department"
                      ? "e.g. engineering"
                      : "e.g. platform-engineering"
                  }
                  className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
                />
              )}

              <select
                value={sharePermission}
                onChange={(e) =>
                  setSharePermission(e.target.value as GrantPermission)
                }
                className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
              >
                <option value="read">read</option>
                <option value="write">write</option>
                <option value="admin">admin</option>
              </select>

              <button
                type="submit"
                disabled={!shareGranteeId.trim()}
                className="px-3 py-1.5 rounded-lg bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-bold text-xs flex items-center gap-1"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Grant</span>
              </button>
            </form>

            {activeConversationGrants.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {activeConversationGrants.map((grant) => (
                  <div
                    key={grant.id}
                    className="flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#080C14] border border-slate-800 text-[11px] text-slate-200"
                  >
                    <span>
                      {grant.granteeType}: <strong>{grant.granteeId}</strong> (
                      {grant.permission})
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        void removeResourceGrantItem(
                          "conversation",
                          activeConversation.id,
                          grant.id
                        )
                      }
                      className="text-slate-500 hover:text-rose-400"
                      title="Revoke grant"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {shareNotice && (
              <div className="text-[11px] text-cyan-300">{shareNotice}</div>
            )}
          </div>
        )}

        {/* Compact Context & Task Budget Indicator */}
        {(lastContextMeta || linkedTaskId || (activeConversation?.summarizedMessageCount ?? 0) > 0) && (() => {
          const linkedTask = tasks.find((t) => t.id === linkedTaskId) ?? null;
          const usedPct = linkedTask
            ? Math.min(
                100,
                Math.round(
                  ((linkedTask.usedTokens + linkedTask.reservedTokens) /
                    Math.max(1, linkedTask.maxTotalTokens)) *
                    100
                )
              )
            : 0;
          return (
            <div className="px-5 py-2 bg-[#070B16] border-b border-[#18243E] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
              <div className="flex flex-wrap items-center gap-3">
                {lastContextMeta && (
                  <span>
                    Prompt:{" "}
                    <strong className="text-cyan-300">
                      {lastContextMeta.promptRole} v{lastContextMeta.promptVersion}
                    </strong>{" "}
                    • Context:{" "}
                    <strong className="text-slate-200">
                      {lastContextMeta.inputTokens}/{lastContextMeta.inputBudget}
                    </strong>{" "}
                    tokens (
                    {lastContextMeta.tokenizerExact
                      ? "model tokenizer"
                      : "heuristic estimate"}
                    ) • Out limit:{" "}
                    <strong className="text-slate-200">
                      {lastContextMeta.outputLimit}
                    </strong>
                  </span>
                )}
                {(activeConversation?.summarizedMessageCount ?? 0) > 0 && (
                  <span className="px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/30 text-indigo-300">
                    Summarized {activeConversation?.summarizedMessageCount} older turns (originals retained)
                  </span>
                )}
              </div>

              {linkedTask && (
                <div className="flex items-center gap-2">
                  <span>
                    Task Budget:{" "}
                    <strong
                      className={
                        usedPct >= 95
                          ? "text-rose-400"
                          : usedPct >= 75
                          ? "text-amber-300"
                          : "text-emerald-300"
                      }
                    >
                      {linkedTask.usedTokens + linkedTask.reservedTokens}/
                      {linkedTask.maxTotalTokens}
                    </strong>{" "}
                    tok • {linkedTask.stepCount}/{linkedTask.maxSteps} steps
                  </span>
                  <div className="w-20 h-1.5 rounded-full bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full ${
                        usedPct >= 95
                          ? "bg-rose-400"
                          : usedPct >= 75
                          ? "bg-amber-400"
                          : "bg-cyan-400"
                      }`}
                      style={{ width: `${usedPct}%` }}
                    />
                  </div>
                </div>
              )}
            </div>
          );
        })()}

        {/* Offline Banner when readiness failed */}
        {!clusterHealth.ready && clusterHealth.status !== "checking" && (
          <div className="px-5 py-2.5 bg-rose-950/30 border-b border-rose-500/30 flex items-center gap-2 text-xs text-rose-200">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span className="truncate">
              <strong>Inference Server Unavailable:</strong>{" "}
              {clusterHealth.message || "Start local llama.cpp server to run prompts."}
            </span>
          </div>
        )}

        {/* Messages Scroll Area */}
        <div className="flex-1 overflow-y-auto p-4 md:p-6 flex flex-col gap-4">
          {chatMessages.map((msg, idx) => {
            const isLatestAssistant =
              msg.role === "assistant" && idx === chatMessages.length - 1;

            return (
              <div
                key={msg.id}
                className={`flex items-start gap-3 max-w-3xl ${
                  msg.role === "user" ? "ml-auto flex-row-reverse" : "mr-auto"
                }`}
              >
                {/* Avatar */}
                <div
                  className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 text-xs font-bold ${
                    msg.role === "user"
                      ? "bg-gradient-to-tr from-cyan-600 to-blue-500 text-white"
                      : msg.isError
                      ? "bg-rose-950/70 border border-rose-500/50 text-rose-400"
                      : "bg-[#0F172A] border border-cyan-500/40 text-cyan-400 shadow-[0_0_10px_rgba(0,229,255,0.3)]"
                  }`}
                >
                  {msg.role === "user" ? (
                    userInitial
                  ) : msg.isError ? (
                    <AlertTriangle className="w-4 h-4" />
                  ) : (
                    <Bot className="w-4 h-4" />
                  )}
                </div>

                {/* Bubble */}
                <div
                  className={`flex flex-col gap-1.5 p-4 rounded-2xl text-sm leading-relaxed ${
                    msg.role === "user"
                      ? "bg-gradient-to-r from-blue-600 to-cyan-600 text-white rounded-tr-none shadow-[0_4px_16px_rgba(6,182,212,0.25)]"
                      : msg.isError
                      ? "bg-rose-950/30 border border-rose-500/40 text-rose-200 rounded-tl-none shadow-[0_4px_20px_rgba(0,0,0,0.3)] w-full"
                      : "bg-[#0D1527] border border-slate-800 text-slate-200 rounded-tl-none shadow-[0_4px_20px_rgba(0,0,0,0.3)] w-full"
                  }`}
                >
                  {msg.role === "assistant" && (
                    <div
                      className={`flex items-center justify-between gap-4 pb-2 mb-2 border-b text-[11px] font-semibold ${
                        msg.isError
                          ? "border-rose-500/30 text-rose-300"
                          : "border-slate-800 text-cyan-400"
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span>
                          {msg.isError
                            ? "Inference Error"
                            : `${msg.agentName ? `${msg.agentName} • ` : ""}${
                                msg.model || displayedActiveModel
                              }`}
                        </span>
                        {isLatestAssistant && isStreaming && (
                          <span className="flex items-center gap-1 text-[10px] text-cyan-300 font-mono">
                            <Loader2 className="w-3 h-3 animate-spin" /> streaming tokens
                          </span>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => copyText(msg.content, msg.id)}
                        className="p-1 rounded text-slate-400 hover:text-white"
                        title="Copy full message"
                      >
                        {copiedId === msg.id ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </div>
                  )}

                  <div>
                    {msg.content ? (
                      msg.isError ? (
                        <p className="text-sm text-rose-200 whitespace-pre-wrap break-words">
                          {msg.content}
                        </p>
                      ) : msg.role === "user" ? (
                        <div className="text-sm text-white whitespace-pre-wrap break-words leading-relaxed">
                          {msg.content}
                        </div>
                      ) : (
                        <MarkdownRenderer
                          content={msg.content}
                          isStreaming={isLatestAssistant && isStreaming}
                        />
                      )
                    ) : (
                      <span className="inline-flex items-center gap-1 text-slate-400 italic">
                        <span className="w-2 h-2 rounded-full bg-cyan-400 animate-ping" />
                        Generating with {displayedActiveModel}...
                      </span>
                    )}
                  </div>

                  {msg.role === "assistant" &&
                    msg.citations &&
                    msg.citations.length > 0 && (
                      <div className="mt-2 pt-2 border-t border-slate-800/80 space-y-1.5">
                        <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1">
                          <FileText className="w-3 h-3" />
                          Cited Internal Passages ({msg.citations.length})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {msg.citations.map((cit, citIdx) => (
                            <div
                              key={`${cit.documentId}-${cit.version}-${cit.chunkIndex}-${citIdx}`}
                              className="px-2 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[10px] text-emerald-200"
                              title={cit.excerpt}
                            >
                              <span className="font-semibold">
                                {cit.documentTitle}
                              </span>{" "}
                              <span className="text-emerald-300/80">
                                ({cit.documentId} • v{cit.version} •{" "}
                                {cit.pageNumber !== null
                                  ? `p.${cit.pageNumber}`
                                  : cit.sectionTitle || `chunk ${cit.chunkIndex + 1}`}
                                )
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                  <span className="text-[10px] text-slate-400 self-end mt-1">
                    {msg.timestamp}
                  </span>
                </div>
              </div>
            );
          })}
          <div ref={messagesEndRef} />
        </div>

        {/* Bottom Chat Input Form */}
        <div className="p-4 bg-[#080C14] border-t border-[#18243E]">
          {pasteNotice && (
            <div className="mb-2 px-3 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-200 flex items-center justify-between gap-2">
              <span>{pasteNotice}</span>
              <button
                type="button"
                onClick={() => setPasteNotice(null)}
                className="text-amber-300 hover:text-white"
                aria-label="Dismiss paste notice"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          <form
            onSubmit={handleSend}
            className="flex items-end gap-2 px-2.5 py-2 rounded-2xl bg-[#0B101D] border border-slate-800 focus-within:border-cyan-400 focus-within:shadow-[0_0_20px_-4px_rgba(0,229,255,0.28)] transition-all"
          >
            <button
              type="button"
              onClick={() => setActiveTab("knowledge")}
              className="p-2 rounded-xl bg-slate-900 border border-slate-800 text-slate-400 hover:text-cyan-400 hover:border-cyan-500/30 transition-colors shrink-0"
              title="Open Knowledge Base to upload or inspect internal documents"
            >
              <Paperclip className="w-4 h-4" />
            </button>

            <AutoResizeTextarea
              value={inputVal}
              onChangeValue={(next) => {
                setPasteNotice(null);
                setInputVal(next);
              }}
              onSubmitPrompt={submitMessage}
              onUnsupportedPaste={(msg) => setPasteNotice(msg)}
              maxHeightPx={220}
              disabled={isStreaming}
              placeholder={
                isStreaming
                  ? `Generating tokens from ${displayedActiveModel}...`
                  : `Message Sanctiva using ${displayedActiveModel}...`
              }
              className="flex-1 bg-transparent py-1.5 px-2 text-sm text-white placeholder-slate-500 focus:outline-none disabled:opacity-60"
            />

            {isStreaming ? (
              <button
                type="button"
                onClick={cancelGeneration}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 font-semibold text-xs transition-all shrink-0"
                title="Stop active generation"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span>Stop</span>
              </button>
            ) : (
              <button
                type="submit"
                disabled={!inputVal.trim()}
                className="flex items-center justify-center p-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-semibold transition-all shadow-[0_0_12px_rgba(0,229,255,0.3)] shrink-0"
                title="Send prompt (Enter)"
              >
                <Send className="w-4 h-4" />
              </button>
            )}
          </form>

          <div className="mt-1.5 px-1 flex items-center justify-between text-[10px] text-slate-500">
            <span>Enter to send · Shift+Enter for new line · Multi-line paste preserved</span>
          </div>
        </div>
      </div>
    </div>
  );
};
