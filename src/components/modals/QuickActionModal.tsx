"use client";

import React, { useState } from "react";
import { X, Send, Sparkles } from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";

export const QuickActionModal: React.FC = () => {
  const {
    activeQuickAction,
    setActiveQuickAction,
    sendChatMessage,
    setActiveTab,
  } = useDashboard();

  const [promptText, setPromptText] = useState(
    activeQuickAction?.defaultPrompt || ""
  );

  // Keep state updated when modal opens
  React.useEffect(() => {
    if (activeQuickAction) {
      setPromptText(activeQuickAction.defaultPrompt);
    }
  }, [activeQuickAction]);

  if (!activeQuickAction) return null;

  const handleExecute = (e: React.FormEvent) => {
    e.preventDefault();
    if (!promptText.trim()) return;

    sendChatMessage(promptText);
    setActiveQuickAction(null);
    setActiveTab("chat");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150">
      <div
        className="fixed inset-0"
        onClick={() => setActiveQuickAction(null)}
      />

      <div className="relative w-full max-w-lg rounded-3xl bg-[#0B101D] border border-cyan-500/40 shadow-[0_20px_50px_rgba(0,0,0,0.8),0_0_30px_rgba(0,229,255,0.2)] overflow-hidden z-10 flex flex-col">
        {/* Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-gradient-to-r from-[#111A30] to-[#0A0F1D]">
          <div className="flex items-center gap-3">
            <div className="w-8 h-8 rounded-lg bg-cyan-500/20 border border-cyan-400/40 flex items-center justify-center text-cyan-400">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-base font-bold text-white">
                {activeQuickAction.title}
              </h3>
              <p className="text-xs text-slate-400">
                {activeQuickAction.subtitle}
              </p>
            </div>
          </div>

          <button
            onClick={() => setActiveQuickAction(null)}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleExecute} className="p-5 flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-semibold text-slate-300">
              Prompt Instructions
            </label>
            <textarea
              rows={4}
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
              placeholder="Enter details for this action..."
              className="w-full p-3 rounded-xl bg-[#080C14] border border-slate-700/80 focus:border-cyan-400 text-sm text-white placeholder-slate-500 focus:outline-none resize-none"
            />
          </div>

          <div className="flex items-center justify-between pt-2">
            <button
              type="button"
              onClick={() => setActiveQuickAction(null)}
              className="px-4 py-2 rounded-xl text-xs text-slate-400 hover:text-white hover:bg-slate-800"
            >
              Cancel
            </button>

            <button
              type="submit"
              disabled={!promptText.trim()}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs shadow-[0_0_15px_rgba(0,229,255,0.4)] disabled:opacity-50 transition-all"
            >
              <Send className="w-3.5 h-3.5 fill-current" />
              <span>Launch Action</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
