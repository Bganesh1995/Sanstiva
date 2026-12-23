"use client";

import React from "react";
import {
  Folder,
  AlertTriangle,
  MoreVertical,
  ArrowUpRight,
} from "lucide-react";
import type { ProjectRecord } from "@/lib/persistence/types";
import { useDashboard } from "@/context/DashboardContext";

export const RecentProjects: React.FC = () => {
  const { projects, projectsLoading, setActiveTab, setSelectedProject } = useDashboard();
  const topProjects = projects.slice(0, 4);

  return (
    <div className="flex flex-col gap-3">
      {/* Header */}
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <Folder className="w-4 h-4 text-cyan-400" />
          <h3 className="text-sm md:text-base font-bold text-white tracking-tight">
            Authorized Projects
          </h3>
        </div>

        <button
          onClick={() => setActiveTab("projects")}
          className="text-xs text-cyan-400 hover:text-cyan-300 flex items-center gap-1 font-medium group"
        >
          Manage All{" "}
          <ArrowUpRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
        </button>
      </div>

      {/* Real Persisted Projects Grid */}
      {topProjects.length === 0 ? (
        <div
          onClick={() => setActiveTab("projects")}
          className="p-4 rounded-2xl bg-[#0B101D] border border-slate-800/80 hover:border-cyan-500/40 text-xs text-slate-400 cursor-pointer transition-colors"
        >
          {projectsLoading
            ? "Loading authorized projects..."
            : "No authorized local projects found yet. Open Projects & Tasks to create or grant access to real projects."}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {topProjects.map((proj: ProjectRecord) => (
            <div
              key={proj.id}
              onClick={() => setSelectedProject(proj)}
              className="group flex items-center justify-between p-3.5 rounded-2xl bg-[#0B101D] border border-slate-800/80 hover:border-cyan-500/40 hover:bg-[#0E1528] hover:shadow-[0_0_20px_-4px_rgba(0,229,255,0.15)] transition-all cursor-pointer"
            >
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 border ${
                    proj.overdueTaskCount > 0 || proj.status === "blocked" || proj.status === "at_risk"
                      ? "bg-amber-500/10 border-amber-500/35 text-amber-300"
                      : "bg-cyan-500/10 border-cyan-500/30 text-cyan-300"
                  }`}
                >
                  {proj.overdueTaskCount > 0 ? (
                    <AlertTriangle className="w-4 h-4" />
                  ) : (
                    <Folder className="w-4 h-4" />
                  )}
                </div>

                <div className="flex flex-col min-w-0">
                  <h4 className="text-xs font-semibold text-white group-hover:text-cyan-300 transition-colors truncate">
                    {proj.name}
                  </h4>
                  <span className="text-[11px] text-slate-400 truncate mt-0.5">
                    {proj.status} • {proj.taskCount} tasks
                    {proj.overdueTaskCount > 0
                      ? ` • ${proj.overdueTaskCount} overdue`
                      : ""}
                  </span>
                </div>
              </div>

              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedProject(proj);
                }}
                className="p-1 rounded text-slate-500 hover:text-slate-300 shrink-0 ml-2"
                title="Project actions"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
