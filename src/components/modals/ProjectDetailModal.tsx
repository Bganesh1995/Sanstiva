"use client";

import React from "react";
import { X, Folder, AlertTriangle, CheckCircle2, Play, Lock, Globe, Building2 } from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";

export const ProjectDetailModal: React.FC = () => {
  const { selectedProject, setSelectedProject, setActiveTab } = useDashboard();

  if (!selectedProject) return null;

  const handleOpenInProjects = () => {
    setSelectedProject(null);
    setActiveTab("projects");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150">
      <div
        className="fixed inset-0"
        onClick={() => setSelectedProject(null)}
      />

      <div className="relative w-full max-w-md rounded-3xl bg-[#0B101D] border border-cyan-500/40 shadow-[0_20px_50px_rgba(0,0,0,0.85),0_0_30px_rgba(0,229,255,0.2)] overflow-hidden z-10 flex flex-col">
        {/* Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-gradient-to-r from-[#121B30] to-[#0A0F1D]">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-blue-500/20 border border-blue-400/40 flex items-center justify-center text-cyan-400 shrink-0">
              <Folder className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-white truncate">
                {selectedProject.name}
              </h3>
              <div className="flex items-center gap-2 text-[11px] text-slate-400">
                <span className="uppercase font-mono text-cyan-300">
                  {selectedProject.status}
                </span>
                <span>•</span>
                <span className="inline-flex items-center gap-1">
                  {selectedProject.visibility === "private" ? (
                    <Lock className="w-3 h-3" />
                  ) : selectedProject.visibility === "department" ? (
                    <Building2 className="w-3 h-3" />
                  ) : (
                    <Globe className="w-3 h-3" />
                  )}
                  {selectedProject.visibility}
                </span>
              </div>
            </div>
          </div>

          <button
            onClick={() => setSelectedProject(null)}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 flex flex-col gap-4">
          <p className="text-xs text-slate-300 leading-relaxed">
            {selectedProject.description || "Authorized local PostgreSQL project workspace."}
          </p>

          <div className="grid grid-cols-3 gap-2.5 text-center">
            <div className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase block">Tasks</span>
              <span className="text-sm font-bold text-white">{selectedProject.taskCount}</span>
            </div>
            <div className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase block">Overdue</span>
              <span
                className={`text-sm font-bold flex items-center justify-center gap-1 ${
                  selectedProject.overdueTaskCount > 0 ? "text-rose-400" : "text-emerald-400"
                }`}
              >
                {selectedProject.overdueTaskCount > 0 ? (
                  <AlertTriangle className="w-3.5 h-3.5" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                {selectedProject.overdueTaskCount}
              </span>
            </div>
            <div className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800">
              <span className="text-[10px] text-slate-400 uppercase block">Done</span>
              <span className="text-sm font-bold text-cyan-300">
                {selectedProject.completedTaskCount}
              </span>
            </div>
          </div>

          <div className="text-[11px] font-mono text-slate-500">
            id: {selectedProject.id}
            {selectedProject.targetDate
              ? ` • target: ${new Date(selectedProject.targetDate).toLocaleDateString()}`
              : ""}
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 bg-[#080C14] border-t border-slate-800 flex items-center justify-between">
          <button
            onClick={() => setSelectedProject(null)}
            className="px-4 py-2 rounded-xl text-xs text-slate-400 hover:text-white hover:bg-slate-800"
          >
            Close
          </button>

          <button
            onClick={handleOpenInProjects}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-400 to-blue-500 hover:from-cyan-300 hover:to-blue-400 text-slate-950 font-bold text-xs shadow-[0_0_15px_rgba(0,229,255,0.35)] transition-all"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Open in Projects &amp; Coordinator</span>
          </button>
        </div>
      </div>
    </div>
  );
};
