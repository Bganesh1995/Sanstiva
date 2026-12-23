"use client";

import React from "react";
import {
  Activity,
  Layers,
  Database,
  Bot,
  ArrowUpRight,
  ChevronRight,
  Folder,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";

export const RightSidebar: React.FC = () => {
  const {
    setActiveTab,
    setIsSystemStatusOpen,
    setSelectedDispatchAgentId,
    clusterHealth,
    totalTokensGenerated,
    recentRuns,
    agentDefinitions,
    agentWorkerStatus,
    coordinationRuns,
    projects,
    tasks,
  } = useDashboard();

  const activeWorkerRuns =
    (agentWorkerStatus?.runningJobs ?? 0) +
    (agentWorkerStatus?.runningCoordinationRuns ?? 0);
  const overdueCount = tasks.filter((t) => t.isOverdue).length;
  const enabledAgents = agentDefinitions.filter((a) => a.isEnabled);

  return (
    <aside className="w-80 shrink-0 border-l border-[#18243E] bg-[#080C14]/95 p-4 flex flex-col gap-5 overflow-y-auto hidden xl:flex">
      {/* 1. System Status */}
      <div
        onClick={() => setIsSystemStatusOpen(true)}
        className={`p-3.5 rounded-2xl bg-[#0B101D] border transition-all cursor-pointer group ${
          clusterHealth.ready
            ? "border-emerald-500/20 hover:border-emerald-500/40"
            : clusterHealth.status === "loading" || clusterHealth.status === "checking"
            ? "border-amber-500/25 hover:border-amber-500/50"
            : "border-rose-500/30 hover:border-rose-500/50"
        }`}
      >
        <div className="flex items-center justify-between mb-1.5">
          <div className="flex items-center gap-2">
            <span className="relative flex h-2.5 w-2.5">
              {clusterHealth.ready && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              )}
              <span
                className={`relative inline-flex rounded-full h-2.5 w-2.5 ${
                  clusterHealth.ready
                    ? "bg-emerald-500"
                    : clusterHealth.status === "loading" || clusterHealth.status === "checking"
                    ? "bg-amber-400"
                    : "bg-rose-500"
                }`}
              />
            </span>
            <span className="text-xs font-semibold text-slate-200">
              System Status
            </span>
          </div>
          <ChevronRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-cyan-400 transition-colors" />
        </div>
        <div
          className={`flex items-center gap-1.5 text-xs font-medium ${
            clusterHealth.ready
              ? "text-emerald-400 text-glow-emerald"
              : clusterHealth.status === "loading" || clusterHealth.status === "checking"
              ? "text-amber-300"
              : "text-rose-300"
          }`}
        >
          <span>•</span>
          <span className="truncate">
            {clusterHealth.ready
              ? `llama.cpp Operational (${clusterHealth.latencyMs}ms)`
              : clusterHealth.status === "loading"
              ? "Model Loading into VRAM..."
              : clusterHealth.status === "checking"
              ? "Checking Local Inference..."
              : "Inference Server Offline"}
          </span>
        </div>
      </div>

      {/* 2. Live Workspace Telemetry */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-semibold text-slate-300">
            Workspace Telemetry <span className="text-slate-500 font-normal">(Live)</span>
          </span>
          <button
            onClick={() => setActiveTab("models")}
            className="text-[11px] text-cyan-400 hover:text-cyan-300 flex items-center gap-0.5"
          >
            Runtime <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex items-center justify-between p-3 rounded-xl bg-[#0B101D] border border-slate-800/80">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-400">
                <Layers className="w-4 h-4" />
              </div>
              <div className="flex flex-col">
                <span className="text-[11px] text-slate-400">Inference Calls</span>
                <span className="text-sm font-bold text-white tracking-wide">
                  {recentRuns.length}
                </span>
              </div>
            </div>
            <span className="text-[10px] font-mono text-slate-400">recorded</span>
          </div>

          <div className="flex items-center justify-between p-3 rounded-xl bg-[#0B101D] border border-slate-800/80">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400">
                <Database className="w-4 h-4" />
              </div>
              <div className="flex flex-col">
                <span className="text-[11px] text-slate-400">Tokens Processed</span>
                <span className="text-sm font-bold text-white tracking-wide">
                  {totalTokensGenerated.toLocaleString()}
                </span>
              </div>
            </div>
            <span className="text-[10px] font-mono text-slate-400">actual</span>
          </div>

          <div className="flex items-center justify-between p-3 rounded-xl bg-[#0B101D] border border-slate-800/80">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-teal-500/15 border border-teal-500/30 flex items-center justify-center text-teal-400">
                <Folder className="w-4 h-4" />
              </div>
              <div className="flex flex-col">
                <span className="text-[11px] text-slate-400">Authorized Projects</span>
                <span className="text-sm font-bold text-white tracking-wide">
                  {projects.length}
                </span>
              </div>
            </div>
            <span
              className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                overdueCount > 0
                  ? "bg-rose-500/10 border-rose-500/30 text-rose-300"
                  : "bg-emerald-500/10 border-emerald-500/20 text-emerald-400"
              }`}
            >
              {overdueCount} overdue
            </span>
          </div>
        </div>
      </div>

      {/* 3. Worker & Specialist Registry */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-1.5">
            <span
              className={`w-2 h-2 rounded-full ${
                agentWorkerStatus && !agentWorkerStatus.stale
                  ? "bg-cyan-400 animate-pulse"
                  : "bg-slate-500"
              }`}
            />
            <span className="text-xs font-semibold text-slate-300">
              Agent Worker{" "}
              <span className="text-cyan-400 font-normal">
                ({agentWorkerStatus && !agentWorkerStatus.stale ? agentWorkerStatus.status : "offline"})
              </span>
            </span>
          </div>
          <button
            onClick={() => setActiveTab("agents")}
            className="text-[11px] text-slate-400 hover:text-cyan-400"
          >
            Manage
          </button>
        </div>

        <div className="flex flex-col gap-2">
          {enabledAgents.slice(0, 4).map((ag) => (
            <div
              key={ag.id}
              onClick={() => {
                setSelectedDispatchAgentId(ag.id);
                setActiveTab("projects");
              }}
              className="flex items-center justify-between p-2.5 rounded-xl bg-[#0B101D] border border-slate-800/80 hover:border-cyan-500/30 transition-all cursor-pointer group"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 bg-cyan-500/10 text-cyan-400">
                  <Bot className="w-3.5 h-3.5" />
                </div>
                <div className="flex flex-col min-w-0">
                  <span className="text-xs font-semibold text-slate-200 group-hover:text-cyan-300 transition-colors truncate">
                    {ag.name}
                  </span>
                  <span className="text-[10px] font-mono text-slate-400 truncate">
                    {ag.id} • {ag.permittedTools.length} tools
                  </span>
                </div>
              </div>
              <span className="text-[10px] text-slate-500 shrink-0">
                {activeWorkerRuns > 0 ? "busy" : "ready"}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* 4. Recent Coordination Runs */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between px-1">
          <span className="text-xs font-semibold text-slate-300">
            Recent Coordination
          </span>
          <button
            onClick={() => setActiveTab("projects")}
            className="text-[11px] text-cyan-400 hover:text-cyan-300 flex items-center gap-0.5"
          >
            Open <ArrowUpRight className="w-3 h-3" />
          </button>
        </div>

        <div className="flex flex-col gap-2">
          {coordinationRuns.length === 0 ? (
            <div className="text-[11px] text-slate-500 px-1">
              No coordinated requests recorded for your account yet.
            </div>
          ) : (
            coordinationRuns.slice(0, 4).map((run) => (
              <div
                key={run.id}
                onClick={() => setActiveTab("projects")}
                className="flex items-start gap-2.5 p-2 rounded-xl bg-[#0B101D] border border-slate-800/70 hover:border-cyan-500/30 cursor-pointer"
              >
                <div className="w-6 h-6 rounded-lg bg-slate-800 text-cyan-300 flex items-center justify-center shrink-0 mt-0.5">
                  <Activity className="w-3 h-3" />
                </div>
                <div className="flex flex-col text-xs leading-tight min-w-0">
                  <span className="text-slate-200 font-medium truncate">
                    {run.prompt}
                  </span>
                  <span className="text-[10px] font-mono text-slate-500 mt-1">
                    {run.status} • {run.complexityMode ?? "planning"}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </aside>
  );
};
