"use client";

import React, { useState } from "react";
import { X, Play, CheckCircle2, Cpu, Sparkles, Layers, Sliders } from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import { AgentAvatar } from "@/components/ui/AgentAvatar";

export const AgentDetailModal: React.FC = () => {
  const { selectedAgent, setSelectedAgent, setActiveTab, sendChatMessage } =
    useDashboard();
  const [taskPrompt, setTaskPrompt] = useState("");
  const [isExecuting, setIsExecuting] = useState(false);
  const [executionLog, setExecutionLog] = useState<string | null>(null);

  if (!selectedAgent) return null;

  const handleRunTask = () => {
    if (!taskPrompt.trim()) return;
    setIsExecuting(true);
    setExecutionLog(`[${selectedAgent.name}] Initializing sandbox environment...\nAllocating model inference: ${selectedAgent.model}\nEvaluating prompt against enterprise constraints...`);

    setTimeout(() => {
      setExecutionLog((prev) => `${prev}\nAgent execution complete with 0 errors. Result streamed to Sanctiva Chat.`);
      setIsExecuting(false);
      sendChatMessage(`[Dispatched to ${selectedAgent.name}]: ${taskPrompt}`);
      setTimeout(() => {
        setSelectedAgent(null);
        setActiveTab("chat");
      }, 900);
    }, 1200);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150">
      <div
        className="fixed inset-0"
        onClick={() => setSelectedAgent(null)}
      />

      <div className="relative w-full max-w-xl rounded-3xl bg-[#0B101D] border border-cyan-500/40 shadow-[0_20px_60px_rgba(0,0,0,0.85),0_0_35px_rgba(0,229,255,0.25)] overflow-hidden z-10 flex flex-col">
        {/* Modal Header with Agent Banner */}
        <div className="relative p-6 bg-gradient-to-r from-[#121A33] via-[#0E1528] to-[#0A0F1D] border-b border-slate-800 flex items-start justify-between">
          <div className="flex items-center gap-4">
            <AgentAvatar color={selectedAgent.color} size="lg" />
            <div className="flex flex-col">
              <div className="flex items-center gap-2">
                <h3 className="text-xl font-bold text-white tracking-tight">
                  {selectedAgent.name}
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-[10px] font-semibold text-cyan-400 uppercase tracking-wider">
                  {selectedAgent.status}
                </span>
              </div>
              <p className="text-xs text-slate-300 mt-1">
                {selectedAgent.role}
              </p>
            </div>
          </div>

          <button
            onClick={() => setSelectedAgent(null)}
            className="p-1.5 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800/80 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="p-6 flex flex-col gap-5 max-h-[75vh] overflow-y-auto">
          {/* Tagline & Description */}
          <div className="p-3.5 rounded-2xl bg-[#080C14] border border-slate-800">
            <span className="text-xs font-semibold text-cyan-400 uppercase tracking-wider block mb-1">
              Mission Directive
            </span>
            <p className="text-sm text-slate-200 leading-relaxed">
              {selectedAgent.description}
            </p>
          </div>

          {/* Telemetry Metrics Grid */}
          <div className="grid grid-cols-3 gap-3">
            <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800/80 text-center">
              <span className="text-[10px] uppercase text-slate-400 font-medium">Model</span>
              <div className="text-xs font-bold text-white mt-0.5 truncate">
                {selectedAgent.model}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800/80 text-center">
              <span className="text-[10px] uppercase text-slate-400 font-medium">Accuracy</span>
              <div className="text-xs font-bold text-emerald-400 mt-0.5">
                {selectedAgent.accuracy}
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[#080C14] border border-slate-800/80 text-center">
              <span className="text-[10px] uppercase text-slate-400 font-medium">Runs Today</span>
              <div className="text-xs font-bold text-cyan-400 mt-0.5">
                {selectedAgent.runsToday.toLocaleString()}
              </div>
            </div>
          </div>

          {/* Capabilities */}
          <div>
            <span className="text-xs font-semibold text-slate-300 block mb-2">
              Autonomous Capabilities
            </span>
            <div className="flex flex-wrap gap-2">
              {selectedAgent.capabilities.map((cap) => (
                <span
                  key={cap}
                  className="px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-800 text-xs text-slate-300 flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-cyan-400" />
                  {cap}
                </span>
              ))}
            </div>
          </div>

          {/* Run Agent Task Box */}
          <div className="flex flex-col gap-2 pt-2">
            <label className="text-xs font-semibold text-slate-300 flex items-center justify-between">
              <span>Execute Task with {selectedAgent.name}</span>
              <span className="text-[10px] text-slate-500">Autonomous execution mode</span>
            </label>
            <textarea
              rows={3}
              value={taskPrompt}
              onChange={(e) => setTaskPrompt(e.target.value)}
              placeholder={`Enter task instructions for ${selectedAgent.name}...`}
              className="w-full p-3 rounded-xl bg-[#080C14] border border-slate-700/80 focus:border-cyan-400 text-sm text-white placeholder-slate-500 focus:outline-none resize-none"
            />
          </div>

          {/* Execution Log stream if running */}
          {executionLog && (
            <div className="p-3 rounded-xl bg-[#05070D] border border-cyan-500/30 text-xs font-mono text-cyan-300 whitespace-pre-wrap">
              {executionLog}
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="p-4 bg-[#080C14] border-t border-slate-800 flex items-center justify-between">
          <button
            onClick={() => setSelectedAgent(null)}
            className="px-4 py-2 rounded-xl text-xs font-medium text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            Cancel
          </button>

          <button
            onClick={handleRunTask}
            disabled={!taskPrompt.trim() || isExecuting}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-slate-950 font-bold text-xs shadow-[0_0_20px_rgba(0,229,255,0.4)] disabled:opacity-50 transition-all"
          >
            <Play className={`w-3.5 h-3.5 fill-current ${isExecuting ? "animate-spin" : ""}`} />
            <span>{isExecuting ? "Executing Agent..." : "Run Agent"}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
