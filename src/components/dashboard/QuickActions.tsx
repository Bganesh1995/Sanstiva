"use client";

import React from "react";
import {
  Sparkles,
  MessageSquare,
  Code2,
  FileSpreadsheet,
  BarChart3,
  Zap,
} from "lucide-react";
import { QUICK_ACTIONS } from "@/data/sampleData";
import { QuickActionItem } from "@/types/dashboard";
import { useDashboard } from "@/context/DashboardContext";

const getQuickActionIcon = (icon: string, className: string) => {
  switch (icon) {
    case "MessageSquare":
      return <MessageSquare className={className} />;
    case "Code2":
      return <Code2 className={className} />;
    case "FileSpreadsheet":
      return <FileSpreadsheet className={className} />;
    case "BarChart3":
      return <BarChart3 className={className} />;
    case "Zap":
      return <Zap className={className} />;
    case "Sparkles":
      return <Sparkles className={className} />;
    default:
      return <Sparkles className={className} />;
  }
};

export const QuickActions: React.FC = () => {
  const { setActiveQuickAction } = useDashboard();

  return (
    <div className="flex flex-col gap-3">
      {/* Section Header */}
      <div className="flex items-center gap-2 px-1">
        <Sparkles className="w-4 h-4 text-cyan-400" />
        <h3 className="text-sm md:text-base font-bold text-white tracking-tight">
          Quick Actions
        </h3>
      </div>

      {/* 6 Quick Action Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
        {QUICK_ACTIONS.map((action: QuickActionItem) => {
          return (
            <button
              key={action.id}
              onClick={() => setActiveQuickAction(action)}
              className="group flex flex-col p-3 rounded-2xl bg-[#0B101D] border border-slate-800/80 hover:border-cyan-500/40 hover:bg-[#0E1528] hover:shadow-[0_0_20px_-4px_rgba(0,229,255,0.2)] transition-all text-left"
            >
              <div className="flex items-center gap-2 mb-1.5">
                <div className="p-1.5 rounded-lg bg-slate-900 border border-slate-800 text-cyan-400 group-hover:text-cyan-300 group-hover:border-cyan-500/30 transition-colors">
                  {getQuickActionIcon(action.icon, "w-4 h-4")}
                </div>
                <h4 className="text-xs font-semibold text-slate-100 group-hover:text-cyan-300 transition-colors truncate">
                  {action.title}
                </h4>
              </div>

              <p className="text-[11px] text-slate-400 line-clamp-1 leading-snug">
                {action.subtitle}
              </p>
            </button>
          );
        })}
      </div>
    </div>
  );
};
