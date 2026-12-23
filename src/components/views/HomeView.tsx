"use client";

import React from "react";
import { Sparkles, ArrowRight } from "lucide-react";
import { HeroSection } from "@/components/dashboard/HeroSection";
import { AgentCardsGrid } from "@/components/dashboard/AgentCardsGrid";
import { QuickActions } from "@/components/dashboard/QuickActions";
import { PromptInputBar } from "@/components/dashboard/PromptInputBar";
import { SuggestedPrompts } from "@/components/dashboard/SuggestedPrompts";
import { RecentProjects } from "@/components/dashboard/RecentProjects";
import { useDashboard } from "@/context/DashboardContext";

export const HomeView: React.FC = () => {
  const { setActiveTab, submitCoordinationRun } = useDashboard();

  const handleQuickCoordinate = async () => {
    setActiveTab("projects");
    await submitCoordinationRun({
      prompt:
        "Check my project status, identify overdue tasks, and prepare an update for my manager.",
    });
  };

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full pb-8">
      {/* 1. Hero Welcome & Model Selector */}
      <HeroSection />

      {/* 2. Your AI Agents Section */}
      <AgentCardsGrid />

      {/* 3. Quick Actions Section */}
      <QuickActions />

      {/* 4. AI Prompt Input & Suggested Prompts Bar */}
      <div className="flex flex-col gap-2">
        <PromptInputBar />
        <SuggestedPrompts />
      </div>

      {/* 4.5. Request Coordinator Shortcut */}
      <div className="p-4 rounded-2xl bg-[#0B101D] border border-cyan-500/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-8 h-8 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-300 shrink-0">
            <Sparkles className="w-4 h-4" />
          </div>
          <div>
            <h4 className="text-xs font-bold text-white">
              Multi-Agent Request Coordinator
            </h4>
            <p className="text-[11px] text-slate-400">
              Coordinate authorized local projects, overdue task checks, knowledge retrieval, and private draft updates safely.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleQuickCoordinate()}
            className="px-3 py-1.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs flex items-center gap-1"
          >
            <span>Run Manager Status Draft</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("projects")}
            className="px-3 py-1.5 rounded-xl bg-[#080C14] border border-slate-700 hover:border-cyan-500/40 text-xs text-slate-200"
          >
            Open Coordinator
          </button>
        </div>
      </div>

      {/* 5. Recent Authorized Projects Section */}
      <RecentProjects />
    </div>
  );
};
