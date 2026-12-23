"use client";

import React from "react";
import { SUGGESTED_PROMPTS } from "@/data/sampleData";
import { useDashboard } from "@/context/DashboardContext";

export const SuggestedPrompts: React.FC = () => {
  const { executePromptFromDashboard } = useDashboard();

  return (
    <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
      <span className="text-slate-400 font-medium select-none">
        Suggestions:
      </span>

      <div className="flex flex-wrap items-center gap-2">
        {SUGGESTED_PROMPTS.map((prompt) => (
          <button
            key={prompt}
            onClick={() => executePromptFromDashboard(prompt)}
            className="px-3 py-1 rounded-full bg-[#0D1424] border border-slate-700/60 hover:border-cyan-400/50 hover:bg-[#121B30] text-slate-300 hover:text-white transition-all text-xs"
          >
            {prompt}
          </button>
        ))}
      </div>
    </div>
  );
};
