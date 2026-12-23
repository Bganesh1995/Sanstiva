"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Bot,
  Building2,
  CheckCircle2,
  CheckSquare,
  Clock,
  Cpu,
  FileText,
  Folder,
  Globe,
  History,
  Lock,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Square,
  Trash2,
  UserPlus,
  Wrench,
  X,
} from "lucide-react";
import { CoordinatorWorkspace } from "@/components/coordination/CoordinatorWorkspace";
import { ProjectCodingStudio } from "@/components/coding/ProjectCodingStudio";
import { ControlledActionsPanel } from "@/components/approvals/ControlledActionsPanel";
import { useDashboard } from "@/context/DashboardContext";
import type {
  GrantPermission,
  ResourceGrantRecord,
  ResourceVisibility,
} from "@/lib/auth/types";
import type {
  AgentTaskJobRecord,
  AgentTaskStepRecord,
  AgentToolCallRecord,
  ReportDraftRecord,
} from "@/lib/agents/types";
import type {
  ProjectRecord,
  ProjectStatus,
  TaskEventRecord,
  TaskRecord,
  TaskStatus,
} from "@/lib/persistence/types";
import type { TokenReservationRecord } from "@/lib/tokens/budgetManager";

const STATUS_BADGE_STYLES: Record<TaskStatus, string> = {
  queued: "bg-amber-500/10 border-amber-500/30 text-amber-300",
  running: "bg-cyan-500/15 border-cyan-500/40 text-cyan-300",
  awaiting_approval: "bg-purple-500/15 border-purple-500/40 text-purple-300",
  completed: "bg-emerald-500/10 border-emerald-500/30 text-emerald-300",
  failed: "bg-rose-500/10 border-rose-500/30 text-rose-300",
  cancelled: "bg-slate-800 border-slate-700 text-slate-400",
};

export const ProjectsView: React.FC = () => {
  const {
    currentUser,
    setSelectedProject,
    projects,
    projectsLoading,
    refreshProjects,
    createProjectItem,
    updateProjectItem,
    deleteProjectItem,
    fetchProjectDetail,
    tasks,
    tasksLoading,
    conversations,
    employeeDirectory,
    agentDefinitions,
    agentWorkerStatus,
    selectedDispatchAgentId,
    refreshTasks,
    createTaskItem,
    updateTaskItem,
    approveTaskItem,
    cancelTaskItem,
    retryTaskItem,
    fetchTaskDetail,
    appendTaskEventItem,
    deleteTaskItem,
    addResourceGrant,
    removeResourceGrantItem,
  } = useDashboard();

  const [showNewModal, setShowNewModal] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newProjStatus, setNewProjStatus] = useState<ProjectStatus>("active");
  const [newProjVisibility, setNewProjVisibility] =
    useState<ResourceVisibility>("private");
  const [newProjOrgType, setNewProjOrgType] = useState<"internal" | "client">(
    "internal"
  );
  const [newClientOrgName, setNewClientOrgName] = useState("");
  const [newProjTargetDate, setNewProjTargetDate] = useState("");
  const [projectError, setProjectError] = useState<string | null>(null);
  const [selectedProjDetail, setSelectedProjDetail] = useState<{
    project: ProjectRecord;
    tasks: TaskRecord[];
    grants: ResourceGrantRecord[];
  } | null>(null);
  const [projGrantEmpId, setProjGrantEmpId] = useState("");
  const [projGrantPerm, setProjGrantPerm] = useState<GrantPermission>("read");

  // Persisted Durable Task state
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDesc, setTaskDesc] = useState("");
  const [taskVisibility, setTaskVisibility] = useState<ResourceVisibility>("private");
  const [taskConvId, setTaskConvId] = useState<string>("");
  const [taskProjectId, setTaskProjectId] = useState<string>("");
  const [taskDueDate, setTaskDueDate] = useState<string>("");
  const [executionMode, setExecutionMode] = useState<"durable_worker" | "manual">(
    "durable_worker"
  );
  const [agentId, setAgentId] = useState<string>(
    selectedDispatchAgentId || "knowledge"
  );
  const [approvalRequired, setApprovalRequired] = useState(false);
  const [taskMaxTokens, setTaskMaxTokens] = useState("10000");
  const [taskMaxSteps, setTaskMaxSteps] = useState("6");
  const [taskMaxDurationSec, setTaskMaxDurationSec] = useState("150");
  const [taskError, setTaskError] = useState<string | null>(null);
  const [actionBusy, setActionBusy] = useState(false);

  const [selectedTaskDetail, setSelectedTaskDetail] = useState<{
    task: TaskRecord;
    job: AgentTaskJobRecord | null;
    steps: AgentTaskStepRecord[];
    toolCalls: AgentToolCallRecord[];
    drafts: ReportDraftRecord[];
    events: TaskEventRecord[];
    reservations: TokenReservationRecord[];
    grants: ResourceGrantRecord[];
  } | null>(null);

  const [eventTypeInput, setEventTypeInput] = useState("progress_note");
  const [eventNoteInput, setEventNoteInput] = useState("");
  const [grantEmployeeId, setGrantEmployeeId] = useState("");
  const [grantPermission, setGrantPermission] = useState<GrantPermission>("read");

  useEffect(() => {
    if (selectedDispatchAgentId) {
      setAgentId(selectedDispatchAgentId);
      setExecutionMode("durable_worker");
    }
  }, [selectedDispatchAgentId]);

  const openTaskDetail = useCallback(
    async (taskId: string) => {
      setTaskError(null);
      const res = await fetchTaskDetail(taskId);
      if (!res.ok || !res.task) {
        setTaskError(res.error || "Unable to inspect task.");
        return;
      }
      setSelectedTaskDetail({
        task: res.task,
        job: res.job ?? null,
        steps: res.steps ?? [],
        toolCalls: res.toolCalls ?? [],
        drafts: res.drafts ?? [],
        events: res.events ?? [],
        reservations: res.reservations ?? [],
        grants: res.grants ?? [],
      });
    },
    [fetchTaskDetail]
  );

  // Reconnectable SSE stream for live task progress events while queued or running
  const selectedTaskId = selectedTaskDetail?.task.id ?? null;
  const selectedTaskStatus = selectedTaskDetail?.task.status ?? null;
  useEffect(() => {
    if (
      !selectedTaskId ||
      (selectedTaskStatus !== "queued" && selectedTaskStatus !== "running")
    ) {
      return;
    }

    const lastEvId =
      selectedTaskDetail?.events && selectedTaskDetail.events.length > 0
        ? selectedTaskDetail.events[selectedTaskDetail.events.length - 1].id
        : 0;

    const es = new EventSource(
      `/api/tasks/${selectedTaskId}/stream?afterEventId=${lastEvId}`
    );

    es.addEventListener("snapshot", (msg) => {
      try {
        const parsed = JSON.parse((msg as MessageEvent).data) as {
          task: TaskRecord;
          job: AgentTaskJobRecord | null;
          steps: AgentTaskStepRecord[];
          toolCalls: AgentToolCallRecord[];
          drafts: ReportDraftRecord[];
        };
        setSelectedTaskDetail((prev) =>
          prev && prev.task.id === parsed.task.id
            ? {
                ...prev,
                task: parsed.task,
                job: parsed.job ?? prev.job,
                steps: parsed.steps ?? prev.steps,
                toolCalls: parsed.toolCalls ?? prev.toolCalls,
                drafts: parsed.drafts ?? prev.drafts,
              }
            : prev
        );
        if (
          parsed.task.status === "completed" ||
          parsed.task.status === "failed" ||
          parsed.task.status === "cancelled" ||
          parsed.task.status === "awaiting_approval"
        ) {
          void refreshTasks();
        }
      } catch {
        // Ignore parse failures
      }
    });

    es.addEventListener("task_event", (msg) => {
      try {
        const ev = JSON.parse((msg as MessageEvent).data) as TaskEventRecord;
        setSelectedTaskDetail((prev) => {
          if (!prev || prev.task.id !== ev.taskId) return prev;
          if (prev.events.some((e) => e.id === ev.id)) return prev;
          return {
            ...prev,
            events: [...prev.events, ev],
          };
        });
      } catch {
        // Ignore parse failures
      }
    });

    return () => {
      es.close();
    };
  }, [refreshTasks, selectedTaskDetail?.events, selectedTaskId, selectedTaskStatus]);

  const openProjectInspector = useCallback(
    async (projectId: string) => {
      setProjectError(null);
      const res = await fetchProjectDetail(projectId);
      if (!res.ok || !res.project) {
        setProjectError(res.error || "Unable to inspect project.");
        return;
      }
      setSelectedProjDetail({
        project: res.project,
        tasks: res.tasks ?? [],
        grants: res.grants ?? [],
      });
    },
    [fetchProjectDetail]
  );

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setProjectError(null);
    const res = await createProjectItem({
      name: newTitle.trim(),
      description: newDesc.trim(),
      status: newProjStatus,
      visibility:
        newProjOrgType === "client" && newProjVisibility === "shared"
          ? "private"
          : newProjVisibility,
      organizationType: newProjOrgType,
      clientOrgName:
        newProjOrgType === "client" ? newClientOrgName.trim() : null,
      targetDate: newProjTargetDate
        ? new Date(`${newProjTargetDate}T17:00:00Z`).toISOString()
        : null,
    });
    if (!res.ok) {
      setProjectError(res.error || "Failed to create project.");
      return;
    }
    setShowNewModal(false);
    setNewTitle("");
    setNewDesc("");
    setNewProjOrgType("internal");
    setNewClientOrgName("");
    setNewProjTargetDate("");
    if (res.project) {
      await openProjectInspector(res.project.id);
    }
  };

  const handleGrantProjectAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjDetail || !projGrantEmpId) return;
    setProjectError(null);
    const res = await addResourceGrant("project", selectedProjDetail.project.id, {
      granteeType: "employee",
      granteeId: projGrantEmpId,
      permission: projGrantPerm,
    });
    if (!res.ok) {
      setProjectError(res.error || "Failed to add project grant.");
      return;
    }
    setProjGrantEmpId("");
    await openProjectInspector(selectedProjDetail.project.id);
  };

  const handleCreateTask = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    setTaskError(null);
    const parsedTokens = Number(taskMaxTokens);
    const parsedSteps = Number(taskMaxSteps);
    const parsedDurSec = Number(taskMaxDurationSec);

    const res = await createTaskItem({
      title: taskTitle.trim(),
      description: taskDesc.trim(),
      visibility: taskVisibility,
      conversationId: taskConvId || null,
      projectId: taskProjectId || null,
      dueDate: taskDueDate ? new Date(`${taskDueDate}T17:00:00Z`).toISOString() : null,
      executionMode,
      agentId: executionMode === "durable_worker" ? agentId : undefined,
      assignedAgent: agentId,
      approvalRequired: executionMode === "durable_worker" && approvalRequired,
      maxTotalTokens:
        Number.isInteger(parsedTokens) && parsedTokens > 0 ? parsedTokens : 10000,
      maxSteps: Number.isInteger(parsedSteps) && parsedSteps > 0 ? parsedSteps : 6,
      maxDurationMs:
        Number.isInteger(parsedDurSec) && parsedDurSec > 0
          ? parsedDurSec * 1000
          : 150000,
    });
    if (!res.ok) {
      setTaskError(res.error || "Failed to create task.");
      return;
    }
    setTaskTitle("");
    setTaskDesc("");
    setTaskConvId("");
    setTaskDueDate("");
    if (res.task) {
      await openTaskDetail(res.task.id);
    }
  };

  const handleTaskStatusChange = async (taskId: string, status: TaskStatus) => {
    setTaskError(null);
    const res = await updateTaskItem(taskId, { status });
    if (!res.ok) {
      setTaskError(res.error || "Unable to update task status.");
      return;
    }
    await openTaskDetail(taskId);
  };

  const handleApproveAndResume = async (taskId: string) => {
    setActionBusy(true);
    setTaskError(null);
    const res = await approveTaskItem(taskId);
    setActionBusy(false);
    if (!res.ok) {
      setTaskError(res.error || "Failed to approve task.");
      return;
    }
    await openTaskDetail(taskId);
  };

  const handleCancelExecution = async (taskId: string) => {
    setActionBusy(true);
    setTaskError(null);
    const res = await cancelTaskItem(taskId);
    setActionBusy(false);
    if (!res.ok) {
      setTaskError(res.error || "Failed to cancel task.");
      return;
    }
    await openTaskDetail(taskId);
  };

  const handleRetryTask = async (taskId: string) => {
    setActionBusy(true);
    setTaskError(null);
    const res = await retryTaskItem(taskId);
    setActionBusy(false);
    if (!res.ok) {
      setTaskError(res.error || "Failed to re-queue task.");
      return;
    }
    await openTaskDetail(taskId);
  };

  const handleAppendEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTaskDetail || !eventTypeInput.trim()) return;
    setTaskError(null);
    const res = await appendTaskEventItem(
      selectedTaskDetail.task.id,
      eventTypeInput.trim(),
      eventNoteInput.trim() ? { note: eventNoteInput.trim() } : {}
    );
    if (!res.ok) {
      setTaskError(res.error || "Failed to append task event.");
      return;
    }
    setEventNoteInput("");
    await openTaskDetail(selectedTaskDetail.task.id);
  };

  const handleGrantTaskAccess = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTaskDetail || !grantEmployeeId) return;
    setTaskError(null);
    const res = await addResourceGrant("task", selectedTaskDetail.task.id, {
      granteeType: "employee",
      granteeId: grantEmployeeId,
      permission: grantPermission,
    });
    if (!res.ok) {
      setTaskError(res.error || "Failed to add grant.");
      return;
    }
    setGrantEmployeeId("");
    await openTaskDetail(selectedTaskDetail.task.id);
  };

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full pb-8">
      {/* Phase 7 Multi-Agent Request Coordinator */}
      <CoordinatorWorkspace />

      {/* Persisted Employee Tasks & Durable Agent Queue */}
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col gap-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2 mb-1">
              <CheckSquare className="w-5 h-5 text-cyan-400" />
              <h2 className="text-xl font-bold text-white tracking-tight">
                Durable Agent Task Queue &amp; Execution Ledger
              </h2>
            </div>
            <p className="text-xs text-slate-400 max-w-2xl">
              PostgreSQL-backed durable jobs processed by the separate agent worker with leases, bounded tool loops, idempotency keys, and live SSE progress streaming.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs ${
                agentWorkerStatus?.status === "running" ||
                agentWorkerStatus?.status === "idle"
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                  : "bg-amber-500/10 border-amber-500/30 text-amber-300"
              }`}
            >
              <Cpu className="w-3.5 h-3.5" />
              Agent Worker: {agentWorkerStatus?.status ?? "offline"}
            </span>
            <span className="px-3 py-1 rounded-full bg-slate-900 border border-slate-800 text-xs text-slate-300">
              {tasksLoading ? "Syncing..." : `${tasks.length} Tasks`}
            </span>
            <button
              type="button"
              onClick={() => void refreshTasks()}
              className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-slate-400 hover:text-cyan-300"
              title="Refresh task queue"
            >
              <RefreshCw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {taskError && (
          <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200">
            {taskError}
          </div>
        )}

        {/* Create Task / Dispatch Durable Agent Form */}
        <form
          onSubmit={(e) => void handleCreateTask(e)}
          className="grid grid-cols-1 md:grid-cols-12 gap-2.5 p-4 rounded-xl bg-[#0B101D] border border-slate-800"
        >
          <input
            type="text"
            value={taskTitle}
            onChange={(e) => setTaskTitle(e.target.value)}
            placeholder="Task title (e.g. Summarize Travel Policy into private draft)..."
            className="md:col-span-4 px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-400"
          />
          <input
            type="text"
            value={taskDesc}
            onChange={(e) => setTaskDesc(e.target.value)}
            placeholder="Detailed agent instructions & deliverables..."
            className="md:col-span-4 px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-400"
          />
          <select
            value={executionMode}
            onChange={(e) =>
              setExecutionMode(e.target.value as "durable_worker" | "manual")
            }
            className="md:col-span-2 px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-cyan-300 font-semibold"
          >
            <option value="durable_worker">Durable Worker</option>
            <option value="manual">Manual Task</option>
          </select>
          <select
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            className="md:col-span-2 px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white"
          >
            {agentDefinitions.length > 0 ? (
              agentDefinitions.map((ag) => (
                <option key={ag.id} value={ag.id}>
                  {ag.name}
                </option>
              ))
            ) : (
              <>
                <option value="knowledge">Knowledge Specialist Agent</option>
                <option value="project">Project Specialist Agent</option>
                <option value="reporting">Reporting Specialist Agent</option>
              </>
            )}
          </select>

          <div className="md:col-span-12 flex flex-wrap items-center gap-2.5 pt-1 text-[11px] text-slate-400">
            <select
              value={taskProjectId}
              onChange={(e) => setTaskProjectId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white max-w-[200px]"
            >
              <option value="">No linked project</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  Project: {p.name.slice(0, 28)}
                </option>
              ))}
            </select>

            <label className="flex items-center gap-1.5 bg-[#080C14] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <span>Due:</span>
              <input
                type="date"
                value={taskDueDate}
                onChange={(e) => setTaskDueDate(e.target.value)}
                className="bg-transparent text-white text-xs focus:outline-none"
              />
            </label>

            <select
              value={taskVisibility}
              onChange={(e) =>
                setTaskVisibility(e.target.value as ResourceVisibility)
              }
              className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
            >
              <option value="private">Private (Owner Only)</option>
              <option value="department">Department Read</option>
              <option value="shared">Company Shared</option>
            </select>

            <select
              value={taskConvId}
              onChange={(e) => setTaskConvId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white max-w-[180px]"
            >
              <option value="">No linked chat</option>
              {conversations.map((c) => (
                <option key={c.id} value={c.id}>
                  Chat: {c.title.slice(0, 24)}
                </option>
              ))}
            </select>

            <label className="flex items-center gap-1.5 bg-[#080C14] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <span>Tokens:</span>
              <input
                type="number"
                min={200}
                value={taskMaxTokens}
                onChange={(e) => setTaskMaxTokens(e.target.value)}
                className="w-16 bg-transparent text-white font-mono focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-1.5 bg-[#080C14] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <span>Steps:</span>
              <input
                type="number"
                min={1}
                value={taskMaxSteps}
                onChange={(e) => setTaskMaxSteps(e.target.value)}
                className="w-12 bg-transparent text-white font-mono focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-1.5 bg-[#080C14] border border-slate-800 rounded-lg px-2.5 py-1.5">
              <span>Max Sec:</span>
              <input
                type="number"
                min={5}
                value={taskMaxDurationSec}
                onChange={(e) => setTaskMaxDurationSec(e.target.value)}
                className="w-12 bg-transparent text-white font-mono focus:outline-none"
              />
            </label>

            {executionMode === "durable_worker" && (
              <label className="flex items-center gap-1.5 bg-[#080C14] border border-slate-800 rounded-lg px-2.5 py-1.5 cursor-pointer text-slate-200">
                <input
                  type="checkbox"
                  checked={approvalRequired}
                  onChange={(e) => setApprovalRequired(e.target.checked)}
                />
                <span>Require Approval For Drafts</span>
              </label>
            )}

            <button
              type="submit"
              disabled={!taskTitle.trim()}
              className="ml-auto px-4 py-1.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 disabled:opacity-40 text-slate-950 font-bold text-xs flex items-center gap-1.5"
            >
              {executionMode === "durable_worker" ? (
                <>
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Queue Agent Task</span>
                </>
              ) : (
                <>
                  <Plus className="w-3.5 h-3.5" />
                  <span>Create Manual Task</span>
                </>
              )}
            </button>
          </div>
        </form>

        {/* Task Cards + Selected Task Execution Inspector */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <div className="lg:col-span-5 flex flex-col gap-2.5 max-h-[680px] overflow-y-auto pr-1">
            {tasks.length === 0 ? (
              <div className="p-4 rounded-xl bg-[#0B101D] border border-slate-800 text-xs text-slate-500">
                No tasks visible to {currentUser?.displayName || "this employee"}.
              </div>
            ) : (
              tasks.map((task) => {
                const isSelected = selectedTaskDetail?.task.id === task.id;
                const isOwner = currentUser?.id === task.ownerId;
                return (
                  <div
                    key={task.id}
                    onClick={() => void openTaskDetail(task.id)}
                    className={`p-3.5 rounded-xl border cursor-pointer transition-all ${
                      isSelected
                        ? "bg-[#101A30] border-cyan-500/50"
                        : "bg-[#0B101D] border-slate-800 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h4 className="text-sm font-bold text-white">{task.title}</h4>
                        {task.description && (
                          <p className="text-xs text-slate-400 mt-0.5 line-clamp-2">
                            {task.description}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold uppercase ${
                            STATUS_BADGE_STYLES[task.status] ??
                            STATUS_BADGE_STYLES.queued
                          }`}
                        >
                          {task.status}
                        </span>
                        {isOwner && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void deleteTaskItem(task.id).then((res) => {
                                if (!res.ok) setTaskError(res.error || "Delete failed.");
                                else if (selectedTaskDetail?.task.id === task.id) {
                                  setSelectedTaskDetail(null);
                                }
                              });
                            }}
                            className="p-1 text-slate-500 hover:text-rose-400"
                            title="Delete task"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 mt-2 text-[10px] text-slate-500">
                      <span className="inline-flex items-center gap-1 uppercase">
                        {task.visibility === "private" ? (
                          <Lock className="w-3 h-3" />
                        ) : task.visibility === "department" ? (
                          <Building2 className="w-3 h-3" />
                        ) : (
                          <Globe className="w-3 h-3" />
                        )}
                        {task.visibility}
                      </span>
                      {task.assignedAgent && (
                        <span className="text-cyan-300 font-mono">
                          {task.assignedAgent}
                        </span>
                      )}
                      <span className="font-mono text-slate-300">
                        {task.usedTokens}/{task.maxTotalTokens} tok • {task.stepCount}/
                        {task.maxSteps} steps
                      </span>
                      {task.projectName && (
                        <span className="inline-flex items-center gap-1 text-slate-300">
                          <Folder className="w-3 h-3 text-cyan-400" />
                          {task.projectName}
                        </span>
                      )}
                      {task.dueDate && (
                        <span
                          className={`inline-flex items-center gap-1 font-mono ${
                            task.isOverdue ? "text-rose-400 font-bold" : "text-slate-400"
                          }`}
                        >
                          <Clock className="w-3 h-3" />
                          due {new Date(task.dueDate).toLocaleDateString()}
                          {task.isOverdue ? " (OVERDUE)" : ""}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="lg:col-span-7 p-4 rounded-xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
            {selectedTaskDetail ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                  <div>
                    <h4 className="text-sm font-bold text-white">
                      {selectedTaskDetail.task.title}
                    </h4>
                    <span className="text-[10px] font-mono text-slate-500">
                      id: {selectedTaskDetail.task.id} • mode:{" "}
                      {selectedTaskDetail.task.executionMode}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {selectedTaskDetail.task.status === "awaiting_approval" && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() =>
                          void handleApproveAndResume(selectedTaskDetail.task.id)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve &amp; Resume</span>
                      </button>
                    )}

                    {(selectedTaskDetail.task.status === "queued" ||
                      selectedTaskDetail.task.status === "running" ||
                      selectedTaskDetail.task.status === "awaiting_approval") && (
                      <button
                        type="button"
                        disabled={actionBusy}
                        onClick={() =>
                          void handleCancelExecution(selectedTaskDetail.task.id)
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-rose-200 font-semibold text-xs"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        <span>Cancel</span>
                      </button>
                    )}

                    {(selectedTaskDetail.task.status === "failed" ||
                      selectedTaskDetail.task.status === "cancelled") &&
                      selectedTaskDetail.task.executionMode === "durable_worker" && (
                        <button
                          type="button"
                          disabled={actionBusy}
                          onClick={() =>
                            void handleRetryTask(selectedTaskDetail.task.id)
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-500/40 text-cyan-200 font-semibold text-xs"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>Re-queue</span>
                        </button>
                      )}

                    <select
                      value={selectedTaskDetail.task.status}
                      onChange={(e) =>
                        void handleTaskStatusChange(
                          selectedTaskDetail.task.id,
                          e.target.value as TaskStatus
                        )
                      }
                      className="px-2 py-1 rounded-lg bg-[#080C14] border border-slate-700 text-xs text-cyan-300 font-semibold"
                    >
                      <option value="queued">queued</option>
                      <option value="running">running</option>
                      <option value="awaiting_approval">awaiting_approval</option>
                      <option value="completed">completed</option>
                      <option value="cancelled">cancelled</option>
                      <option value="failed">failed</option>
                    </select>
                  </div>
                </div>

                {/* Error / Final Output Box */}
                {selectedTaskDetail.task.lastError && (
                  <div className="p-2.5 rounded-lg bg-rose-950/35 border border-rose-500/35 text-xs text-rose-200">
                    {selectedTaskDetail.task.lastError}
                  </div>
                )}

                {selectedTaskDetail.task.finalOutput && (
                  <div className="p-3 rounded-lg bg-emerald-950/20 border border-emerald-500/30 space-y-1">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-400">
                      Final Agent Output
                    </div>
                    <p className="text-xs text-slate-200 whitespace-pre-wrap leading-relaxed">
                      {selectedTaskDetail.task.finalOutput}
                    </p>
                  </div>
                )}

                {/* Job Lease & Budget Usage */}
                <div className="p-3 rounded-lg bg-[#080C14] border border-slate-800/80 flex flex-col gap-2 text-[11px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-slate-300 font-semibold">
                      Budget: {selectedTaskDetail.task.usedTokens} used (+
                      {selectedTaskDetail.task.reservedTokens} reserved) /{" "}
                      {selectedTaskDetail.task.maxTotalTokens} tok
                    </span>
                    <span className="font-mono text-cyan-300">
                      {selectedTaskDetail.task.stepCount}/
                      {selectedTaskDetail.task.maxSteps} steps •{" "}
                      {Math.round(selectedTaskDetail.task.usedDurationMs / 1000)}s/
                      {Math.round(selectedTaskDetail.task.maxDurationMs / 1000)}s
                    </span>
                  </div>
                  {selectedTaskDetail.job && (
                    <div className="flex flex-wrap items-center justify-between text-[10px] font-mono text-slate-400">
                      <span>
                        Job #{selectedTaskDetail.job.id} • attempts{" "}
                        {selectedTaskDetail.job.attemptCount}/
                        {selectedTaskDetail.job.maxAttempts}
                      </span>
                      <span>
                        lease:{" "}
                        {selectedTaskDetail.job.leaseOwner ?? "unleased"}
                      </span>
                    </div>
                  )}
                </div>

                {/* Execution Steps & Tool Calls */}
                {selectedTaskDetail.steps.length > 0 && (
                  <div className="space-y-1.5">
                    <h5 className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                      <Wrench className="w-3.5 h-3.5 text-purple-400" />
                      Persisted Steps ({selectedTaskDetail.steps.length}) &amp; Tool Calls (
                      {selectedTaskDetail.toolCalls.length})
                    </h5>
                    <div className="max-h-44 overflow-y-auto space-y-1.5">
                      {selectedTaskDetail.steps.map((st) => {
                        const stepTools = selectedTaskDetail.toolCalls.filter(
                          (tc) => tc.stepId === st.id
                        );
                        return (
                          <div
                            key={st.id}
                            className="p-2 rounded-lg bg-[#080C14] border border-slate-800 text-[11px] space-y-1"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-cyan-300">
                                Step #{st.stepNumber} • {st.actionKind} ({st.status})
                              </span>
                              <span className="font-mono text-[10px] text-slate-500">
                                {st.promptRole ? `${st.promptRole} v${st.promptVersion}` : ""} •{" "}
                                {st.totalTokens ?? 0} tok • {st.durationMs}ms
                              </span>
                            </div>
                            {st.decisionSummary && (
                              <div className="text-slate-300">{st.decisionSummary}</div>
                            )}
                            {st.errorMessage && (
                              <div className="text-rose-300">{st.errorMessage}</div>
                            )}
                            {stepTools.map((tc) => (
                              <div
                                key={tc.id}
                                className="mt-1 p-1.5 rounded bg-[#0D1322] border border-slate-800 font-mono text-[10px] text-slate-300"
                              >
                                <div className="flex items-center justify-between text-emerald-300">
                                  <span>
                                    Tool: {tc.toolName} ({tc.status})
                                  </span>
                                  <span>
                                    dedup={tc.deduplicatedHits} • {tc.durationMs}ms
                                  </span>
                                </div>
                                <div className="text-slate-400 truncate">
                                  key={tc.idempotencyKey} args=
                                  {JSON.stringify(tc.argumentsJson)}
                                </div>
                              </div>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Drafts produced by task */}
                {selectedTaskDetail.drafts.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-[#080C14] border border-emerald-500/30 space-y-1">
                    <div className="text-[11px] font-bold text-emerald-300 flex items-center gap-1">
                      <FileText className="w-3.5 h-3.5" />
                      Private Report Drafts ({selectedTaskDetail.drafts.length})
                    </div>
                    {selectedTaskDetail.drafts.map((d) => (
                      <div key={d.id} className="text-xs text-slate-200">
                        <strong>{d.title}</strong>{" "}
                        <span className="font-mono text-[10px] text-slate-400">
                          ({d.id})
                        </span>
                        <p className="text-[11px] text-slate-400 line-clamp-2 mt-0.5">
                          {d.contentMarkdown}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Task Events Stream */}
                <div>
                  <h5 className="text-xs font-bold text-slate-200 flex items-center gap-1.5 mb-2">
                    <History className="w-3.5 h-3.5 text-cyan-400" />
                    Live Progress Events ({selectedTaskDetail.events.length})
                  </h5>
                  <div className="max-h-36 overflow-y-auto flex flex-col gap-1.5 mb-2.5">
                    {selectedTaskDetail.events.map((ev) => (
                      <div
                        key={ev.id}
                        className="p-2 rounded-lg bg-[#080C14] border border-slate-800/80 text-[11px]"
                      >
                        <div className="flex items-center justify-between text-cyan-300 font-semibold">
                          <span>{ev.eventType}</span>
                          <span className="text-[10px] text-slate-500">
                            {new Date(ev.createdAt).toLocaleTimeString()}
                          </span>
                        </div>
                        <div className="text-slate-400 font-mono text-[10px] mt-0.5 truncate">
                          {ev.actorName || ev.actorId}: {JSON.stringify(ev.payload)}
                        </div>
                      </div>
                    ))}
                  </div>
                  <form
                    onSubmit={(e) => void handleAppendEvent(e)}
                    className="flex flex-wrap gap-2"
                  >
                    <input
                      type="text"
                      value={eventTypeInput}
                      onChange={(e) => setEventTypeInput(e.target.value)}
                      placeholder="eventType"
                      className="w-32 px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
                    />
                    <input
                      type="text"
                      value={eventNoteInput}
                      onChange={(e) => setEventNoteInput(e.target.value)}
                      placeholder="Event note..."
                      className="flex-1 min-w-[140px] px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
                    />
                    <button
                      type="submit"
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-300 text-xs font-semibold"
                    >
                      Log Event
                    </button>
                  </form>
                </div>

                {/* Task Grants */}
                {currentUser?.id === selectedTaskDetail.task.ownerId && (
                  <div className="pt-2.5 border-t border-slate-800">
                    <h5 className="text-xs font-bold text-slate-200 mb-2">
                      Explicit Task Grants
                    </h5>
                    <form
                      onSubmit={(e) => void handleGrantTaskAccess(e)}
                      className="flex flex-wrap gap-2 mb-2"
                    >
                      <select
                        value={grantEmployeeId}
                        onChange={(e) => setGrantEmployeeId(e.target.value)}
                        className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
                      >
                        <option value="">Grant access to employee…</option>
                        {employeeDirectory
                          .filter((e) => e.id !== currentUser?.id)
                          .map((emp) => (
                            <option key={emp.id} value={emp.id}>
                              {emp.displayName} ({emp.department})
                            </option>
                          ))}
                      </select>
                      <select
                        value={grantPermission}
                        onChange={(e) =>
                          setGrantPermission(e.target.value as GrantPermission)
                        }
                        className="px-2.5 py-1.5 rounded-lg bg-[#080C14] border border-slate-800 text-xs text-white"
                      >
                        <option value="read">read</option>
                        <option value="write">write</option>
                        <option value="admin">admin</option>
                      </select>
                      <button
                        type="submit"
                        disabled={!grantEmployeeId}
                        className="px-3 py-1.5 rounded-lg bg-cyan-400 disabled:opacity-40 text-slate-950 font-bold text-xs flex items-center gap-1"
                      >
                        <UserPlus className="w-3.5 h-3.5" />
                        <span>Grant</span>
                      </button>
                    </form>
                    <div className="flex flex-wrap gap-1.5">
                      {selectedTaskDetail.grants.map((g) => (
                        <span
                          key={g.id}
                          className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#080C14] border border-slate-800 text-[11px] text-slate-300"
                        >
                          {g.granteeType}:{g.granteeId} ({g.permission})
                          <button
                            type="button"
                            onClick={() =>
                              void removeResourceGrantItem(
                                "task",
                                selectedTaskDetail.task.id,
                                g.id
                              ).then(() => openTaskDetail(selectedTaskDetail.task.id))
                            }
                            className="text-slate-500 hover:text-rose-400"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div className="text-xs text-slate-500 m-auto text-center py-8">
                Select a persisted task to inspect its live SSE stream, steps, tool calls, and explicit grants.
              </div>
            )}
          </div>
        </div>
      </div>

      <ProjectCodingStudio projects={projects} />

      {/* Authorized Local Projects Workspace */}
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Folder className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">
              Authorized Local Projects
            </h2>
          </div>
          <p className="text-xs text-slate-400 max-w-2xl">
            PostgreSQL-backed project records governed by explicit ownership, visibility, and resource grants — queried live by specialist coordination agents.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void refreshProjects()}
            className="px-3 py-2 rounded-xl bg-[#080C14] border border-slate-700 hover:border-cyan-500/40 text-xs text-slate-300 flex items-center gap-1.5"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${projectsLoading ? "animate-spin" : ""}`} />
            <span>Sync</span>
          </button>
          <button
            onClick={() => setShowNewModal(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs shadow-[0_0_15px_rgba(0,229,255,0.3)] transition-all"
          >
            <Plus className="w-4 h-4" />
            <span>New Project</span>
          </button>
        </div>
      </div>

      {projectError && (
        <div className="p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200">
          {projectError}
        </div>
      )}

      {projects.length === 0 ? (
        <div className="p-6 rounded-2xl bg-[#0B101D] border border-slate-800 text-xs text-slate-400 text-center">
          No authorized projects found for {currentUser?.displayName || "this employee"}. Create a project above and link tasks with due dates to track status and overdue work.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {projects.map((proj) => {
            const isProjOwner = currentUser?.id === proj.ownerId;
            return (
              <div
                key={proj.id}
                onClick={() => void openProjectInspector(proj.id)}
                className="group flex flex-col justify-between p-5 rounded-2xl bg-[#0B101D] border border-slate-800 hover:border-cyan-500/40 hover:shadow-[0_0_25px_-5px_rgba(0,229,255,0.15)] transition-all cursor-pointer"
              >
                <div>
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 border ${
                          proj.overdueTaskCount > 0 || proj.status === "blocked" || proj.status === "at_risk"
                            ? "text-amber-300 bg-amber-950/40 border-amber-500/35"
                            : "text-cyan-400 bg-cyan-950/60 border-cyan-500/30"
                        }`}
                      >
                        <Folder className="w-5 h-5" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="text-base font-bold text-white group-hover:text-cyan-300 transition-colors truncate">
                          {proj.name}
                        </h3>
                        <span className="text-[11px] font-mono text-slate-400">
                          {proj.id} • {proj.visibility} •{" "}
                          <span
                            className={
                              proj.organizationType === "client"
                                ? "text-amber-300 font-semibold"
                                : "text-sky-300"
                            }
                          >
                            {proj.organizationType === "client"
                              ? `CLIENT: ${proj.clientOrgName}`
                              : "INTERNAL"}
                          </span>
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider border ${
                          proj.status === "completed"
                            ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
                            : proj.status === "at_risk" || proj.status === "blocked"
                            ? "bg-amber-500/10 border-amber-500/30 text-amber-300"
                            : "bg-cyan-500/10 border-cyan-500/20 text-cyan-400"
                        }`}
                      >
                        {proj.status}
                      </span>
                      {isProjOwner && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void deleteProjectItem(proj.id).then((res) => {
                              if (!res.ok) setProjectError(res.error || "Failed deleting project.");
                              else if (selectedProjDetail?.project.id === proj.id) {
                                setSelectedProjDetail(null);
                              }
                            });
                          }}
                          className="p-1 text-slate-500 hover:text-rose-400"
                          title="Delete project"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="text-xs text-slate-300 leading-relaxed mb-4 line-clamp-2">
                    {proj.description || "No project summary provided."}
                  </p>

                  <div className="flex flex-wrap items-center gap-2 mb-4 text-[11px]">
                    <span className="px-2 py-0.5 rounded-md bg-slate-900 border border-slate-800 text-slate-300">
                      {proj.taskCount} tasks ({proj.activeTaskCount} active)
                    </span>
                    {proj.overdueTaskCount > 0 ? (
                      <span className="px-2 py-0.5 rounded-md bg-rose-950/40 border border-rose-500/40 text-rose-300 font-semibold flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3" />
                        {proj.overdueTaskCount} overdue
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded-md bg-emerald-950/30 border border-emerald-500/30 text-emerald-300">
                        0 overdue
                      </span>
                    )}
                    {proj.targetDate && (
                      <span className="text-slate-400 font-mono">
                        target: {new Date(proj.targetDate).toLocaleDateString()}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between pt-3 border-t border-slate-800 text-xs text-cyan-400 font-semibold">
                  <span>Inspect Tasks &amp; Permissions</span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedProject(proj);
                    }}
                    className="inline-flex items-center gap-1 hover:text-cyan-300"
                  >
                    <span>Quick View</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Selected Project Detail & ACL Grants Panel */}
      {selectedProjDetail && (
        <div className="p-5 rounded-2xl bg-[#0B101D] border border-cyan-500/35 flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
            <div>
              <h3 className="text-sm font-bold text-white">
                {selectedProjDetail.project.name}
              </h3>
              <span className="text-[11px] font-mono text-slate-400">
                id: {selectedProjDetail.project.id} • owner: {selectedProjDetail.project.ownerId}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <select
                value={selectedProjDetail.project.status}
                onChange={(e) =>
                  void updateProjectItem(selectedProjDetail.project.id, {
                    status: e.target.value as ProjectStatus,
                  }).then(() => openProjectInspector(selectedProjDetail.project.id))
                }
                className="px-2 py-1 rounded-lg bg-[#080C14] border border-slate-700 text-xs text-cyan-300 font-semibold"
              >
                <option value="active">active</option>
                <option value="at_risk">at_risk</option>
                <option value="blocked">blocked</option>
                <option value="completed">completed</option>
                <option value="on_hold">on_hold</option>
              </select>
              <button
                type="button"
                onClick={() => setSelectedProjDetail(null)}
                className="p-1 text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="text-xs text-slate-300">
            Linked Tasks ({selectedProjDetail.tasks.length}):{" "}
            {selectedProjDetail.tasks.length === 0
              ? "None yet — link a task using the form above."
              : selectedProjDetail.tasks
                  .map(
                    (t) =>
                      `${t.title} [${t.status}${t.isOverdue ? " • OVERDUE" : ""}]`
                  )
                  .join(" • ")}
          </div>

          {currentUser?.id === selectedProjDetail.project.ownerId && (
            <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800 space-y-2">
              <div className="text-[11px] font-semibold text-slate-300">
                Explicit Project Resource Grants
              </div>
              <form
                onSubmit={(e) => void handleGrantProjectAccess(e)}
                className="flex flex-wrap gap-2"
              >
                <select
                  value={projGrantEmpId}
                  onChange={(e) => setProjGrantEmpId(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0B101D] border border-slate-800 text-xs text-white"
                >
                  <option value="">Select colleague...</option>
                  {employeeDirectory
                    .filter((emp) => emp.id !== currentUser.id)
                    .map((emp) => (
                      <option key={emp.id} value={emp.id}>
                        {emp.displayName} ({emp.department})
                      </option>
                    ))}
                </select>
                <select
                  value={projGrantPerm}
                  onChange={(e) =>
                    setProjGrantPerm(e.target.value as GrantPermission)
                  }
                  className="px-2.5 py-1.5 rounded-lg bg-[#0B101D] border border-slate-800 text-xs text-white"
                >
                  <option value="read">read</option>
                  <option value="write">write</option>
                  <option value="admin">admin</option>
                </select>
                <button
                  type="submit"
                  disabled={!projGrantEmpId}
                  className="px-3 py-1.5 rounded-lg bg-cyan-400 disabled:opacity-40 text-slate-950 font-bold text-xs flex items-center gap-1"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  <span>Grant</span>
                </button>
              </form>
              <div className="flex flex-wrap gap-1.5">
                {selectedProjDetail.grants.map((g) => (
                  <span
                    key={g.id}
                    className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[#0B101D] border border-slate-800 text-[11px] text-slate-300"
                  >
                    {g.granteeType}:{g.granteeId} ({g.permission})
                    <button
                      type="button"
                      onClick={() =>
                        void removeResourceGrantItem(
                          "project",
                          selectedProjDetail.project.id,
                          g.id
                        ).then(() =>
                          openProjectInspector(selectedProjDetail.project.id)
                        )
                      }
                      className="text-slate-500 hover:text-rose-400"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Phase 8 Controlled Action Approvals */}
      <ControlledActionsPanel />

      {/* Modal */}
      {showNewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
          <div
            className="fixed inset-0"
            onClick={() => setShowNewModal(false)}
          />

          <div className="relative w-full max-w-md rounded-2xl bg-[#0B101D] border border-cyan-500/40 p-6 shadow-2xl z-10 flex flex-col gap-4">
            <h3 className="text-base font-bold text-white">Create Authorized Project</h3>
            <form onSubmit={(e) => void handleCreate(e)} className="flex flex-col gap-3">
              <div>
                <label className="text-xs text-slate-300 font-semibold block mb-1">
                  Project Name
                </label>
                <input
                  type="text"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="e.g. Q4 Cloud Identity Migration"
                  className="w-full px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-400"
                />
              </div>

              <div>
                <label className="text-xs text-slate-300 font-semibold block mb-1">
                  Description
                </label>
                <textarea
                  rows={3}
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  placeholder="Objectives, deliverables, and escalation scope..."
                  className="w-full px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-400 resize-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-300 font-semibold block mb-1">
                    Ownership Boundary
                  </label>
                  <select
                    value={newProjOrgType}
                    onChange={(e) => {
                      const next = e.target.value as "internal" | "client";
                      setNewProjOrgType(next);
                      if (next === "client" && newProjVisibility === "shared") {
                        setNewProjVisibility("private");
                      }
                    }}
                    className="w-full px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white"
                  >
                    <option value="internal">Internal (Sanctiva)</option>
                    <option value="client">Client Organization</option>
                  </select>
                </div>

                {newProjOrgType === "client" ? (
                  <div>
                    <label className="text-xs text-slate-300 font-semibold block mb-1">
                      Client Org Name
                    </label>
                    <input
                      type="text"
                      value={newClientOrgName}
                      onChange={(e) => setNewClientOrgName(e.target.value)}
                      placeholder="e.g. Acme Financial"
                      className="w-full px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-400"
                      required
                    />
                  </div>
                ) : (
                  <div>
                    <label className="text-xs text-slate-300 font-semibold block mb-1">
                      Scope Tag
                    </label>
                    <div className="px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-slate-400">
                      sanctiva-internal
                    </div>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs text-slate-300 font-semibold block mb-1">
                    Status
                  </label>
                  <select
                    value={newProjStatus}
                    onChange={(e) => setNewProjStatus(e.target.value as ProjectStatus)}
                    className="w-full px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white"
                  >
                    <option value="active">active</option>
                    <option value="at_risk">at_risk</option>
                    <option value="blocked">blocked</option>
                    <option value="on_hold">on_hold</option>
                    <option value="completed">completed</option>
                  </select>
                </div>

                <div>
                  <label className="text-xs text-slate-300 font-semibold block mb-1">
                    Visibility
                  </label>
                  <select
                    value={newProjVisibility}
                    onChange={(e) =>
                      setNewProjVisibility(e.target.value as ResourceVisibility)
                    }
                    className="w-full px-2.5 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white"
                  >
                    <option value="private">Private</option>
                    <option value="department">Department</option>
                    {newProjOrgType !== "client" && (
                      <option value="shared">Company Shared</option>
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="text-xs text-slate-300 font-semibold block mb-1">
                  Target Date (Optional)
                </label>
                <input
                  type="date"
                  value={newProjTargetDate}
                  onChange={(e) => setNewProjTargetDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#080C14] border border-slate-800 text-xs text-white focus:outline-none focus:border-cyan-400"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowNewModal(false)}
                  className="px-4 py-2 rounded-xl text-xs text-slate-400 hover:text-white"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!newTitle.trim()}
                  className="px-4 py-2 rounded-xl bg-cyan-400 text-slate-950 font-bold text-xs"
                >
                  Create Project
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
