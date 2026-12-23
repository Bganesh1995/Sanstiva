"use client";

import React, { useState } from "react";
import {
  Zap,
  Plus,
  Play,
  CheckCircle2,
  Clock,
  ArrowRight,
  GitBranch,
  RefreshCw,
  Power,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";

const AUTOMATION_WORKFLOWS = [
  {
    id: "auto-1",
    name: "Enterprise CRM Lead Routing & Enrichment",
    trigger: "Webhook /api/leads/v1",
    agent: "Automation Agent + Research Agent",
    status: "active",
    lastRun: "2 minutes ago",
    runsCount: 4290,
    successRate: "99.9%",
  },
  {
    id: "auto-2",
    name: "Automated Codebase Security & Dependency Scan",
    trigger: "Cron: Daily 02:00 UTC",
    agent: "Coding Agent",
    status: "active",
    lastRun: "10 hours ago",
    runsCount: 184,
    successRate: "100%",
  },
  {
    id: "auto-3",
    name: "Customer Support Escalation & Ticket Drafting",
    trigger: "Zendesk API Event",
    agent: "Document Agent + Coding Agent",
    status: "active",
    lastRun: "45 minutes ago",
    runsCount: 1209,
    successRate: "99.4%",
  },
  {
    id: "auto-4",
    name: "Marketing Content Calendar Multi-Agent Flow",
    trigger: "Cron: Mon & Thu 09:00 UTC",
    agent: "Creative Agent",
    status: "paused",
    lastRun: "3 days ago",
    runsCount: 64,
    successRate: "98.2%",
  },
];

export const AutomationView: React.FC = () => {
  const { sendChatMessage, setActiveTab } = useDashboard();
  const [workflows, setWorkflows] = useState(AUTOMATION_WORKFLOWS);
  const [triggerFeedback, setTriggerFeedback] = useState<string | null>(null);

  const toggleStatus = (id: string) => {
    setWorkflows(
      workflows.map((w) =>
        w.id === id ? { ...w, status: w.status === "active" ? "paused" : "active" } : w
      )
    );
  };

  const handleManualRun = (name: string) => {
    setTriggerFeedback(`Dispatched immediate trigger for "${name}". Running agent orchestration...`);
    setTimeout(() => {
      setTriggerFeedback(null);
      sendChatMessage(`Automation workflow triggered: "${name}". All sub-agents acknowledged.`);
      setActiveTab("chat");
    }, 1200);
  };

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full pb-8">
      {/* Header */}
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Zap className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">
              Automation & Workflow Engine
            </h2>
          </div>
          <p className="text-xs text-slate-400 max-w-2xl">
            Event-driven agentic pipelines with enterprise webhook triggers, cron orchestrators, and automated error recovery.
          </p>
        </div>

        <button
          onClick={() => {
            sendChatMessage("Create a new enterprise automation pipeline for automated invoice reconciliation.");
            setActiveTab("chat");
          }}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs shadow-[0_0_15px_rgba(0,229,255,0.3)] transition-all shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>New Workflow</span>
        </button>
      </div>

      {triggerFeedback && (
        <div className="p-3.5 rounded-xl bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 text-xs flex items-center gap-2 animate-in fade-in">
          <RefreshCw className="w-4 h-4 text-cyan-400 animate-spin" />
          <span>{triggerFeedback}</span>
        </div>
      )}

      {/* Workflow Cards */}
      <div className="flex flex-col gap-3">
        {workflows.map((w) => (
          <div
            key={w.id}
            className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 hover:border-cyan-500/30 transition-all flex flex-col md:flex-row md:items-center justify-between gap-4"
          >
            <div className="flex flex-col gap-1.5 min-w-0">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-pink-500/15 border border-pink-500/30 flex items-center justify-center text-pink-400 shrink-0">
                  <Zap className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-white truncate">
                  {w.name}
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider ${
                    w.status === "active"
                      ? "bg-emerald-500/10 border border-emerald-500/20 text-emerald-400"
                      : "bg-slate-800 text-slate-400"
                  }`}
                >
                  {w.status}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400 mt-1">
                <span>Trigger: <strong className="text-slate-200">{w.trigger}</strong></span>
                <span>•</span>
                <span>Agents: <strong className="text-cyan-400">{w.agent}</strong></span>
                <span>•</span>
                <span>Last run: <strong className="text-slate-300">{w.lastRun}</strong></span>
                <span>•</span>
                <span>Success: <strong className="text-emerald-400">{w.successRate}</strong></span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                onClick={() => toggleStatus(w.id)}
                className={`p-2 rounded-xl border text-xs font-semibold transition-colors ${
                  w.status === "active"
                    ? "border-slate-800 text-slate-400 hover:text-white hover:bg-slate-800"
                    : "border-emerald-500/30 text-emerald-400 bg-emerald-500/10"
                }`}
                title="Toggle workflow state"
              >
                <Power className="w-4 h-4" />
              </button>

              <button
                onClick={() => handleManualRun(w.name)}
                className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-cyan-400 border border-slate-800 text-xs font-semibold transition-colors"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Run Now</span>
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
