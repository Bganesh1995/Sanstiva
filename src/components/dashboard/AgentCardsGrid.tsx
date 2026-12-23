"use client";

import React from "react";
import {
  Bot,
  Search,
  FileText,
  FolderKanban,
  ShieldCheck,
} from "lucide-react";
import { AgentAvatar } from "@/components/ui/AgentAvatar";
import { useDashboard } from "@/context/DashboardContext";
import type { AgentColor } from "@/types/dashboard";

const ROLE_STYLES: Record<
  string,
  {
    color: AgentColor;
    border: string;
    hoverBorder: string;
    glow: string;
    bgGrad: string;
    iconBg: string;
  }
> = {
  knowledge: {
    color: "purple",
    border: "border-purple-500/30",
    hoverBorder: "hover:border-purple-400",
    glow: "hover:shadow-[0_0_25px_-5px_rgba(168,85,247,0.4)]",
    bgGrad: "from-[#170E2B] via-[#0E0B1A] to-[#0A0713]",
    iconBg: "text-purple-400",
  },
  project: {
    color: "blue",
    border: "border-blue-500/30",
    hoverBorder: "hover:border-blue-400",
    glow: "hover:shadow-[0_0_25px_-5px_rgba(59,130,246,0.4)]",
    bgGrad: "from-[#0E1B38] via-[#091226] to-[#070D1B]",
    iconBg: "text-blue-400",
  },
  reporting: {
    color: "green",
    border: "border-emerald-500/30",
    hoverBorder: "hover:border-emerald-400",
    glow: "hover:shadow-[0_0_25px_-5px_rgba(16,185,129,0.4)]",
    bgGrad: "from-[#0A261A] via-[#081812] to-[#05100B]",
    iconBg: "text-emerald-400",
  },
  coordinator: {
    color: "teal",
    border: "border-cyan-500/30",
    hoverBorder: "hover:border-cyan-400",
    glow: "hover:shadow-[0_0_25px_-5px_rgba(6,182,212,0.4)]",
    bgGrad: "from-[#0B2529] via-[#08181C] to-[#051114]",
    iconBg: "text-cyan-400",
  },
};

function renderRoleIcon(role: string, className: string) {
  switch (role) {
    case "knowledge":
      return <Search className={className} />;
    case "project":
      return <FolderKanban className={className} />;
    case "reporting":
      return <FileText className={className} />;
    default:
      return <Bot className={className} />;
  }
}

export const AgentCardsGrid: React.FC = () => {
  const { agentDefinitions, setSelectedDispatchAgentId, setActiveTab } =
    useDashboard();

  // Prioritize canonical Phase 7 specialists ('knowledge', 'project', 'reporting') + registry entries
  const prioritized = [...agentDefinitions]
    .filter((a) => a.isEnabled)
    .sort((a, b) => {
      const order = ["knowledge", "project", "reporting", "general-coordinator"];
      const ia = order.indexOf(a.id);
      const ib = order.indexOf(b.id);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.name.localeCompare(b.name);
    });

  return (
    <div className="flex flex-col gap-3">
      {/* Section Header */}
      <div className="flex items-center justify-between px-1">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-blue-500/20 border border-blue-400/40 flex items-center justify-center">
            <Bot className="w-3.5 h-3.5 text-cyan-400" />
          </div>
          <h3 className="text-sm md:text-base font-bold text-white tracking-tight">
            Registered Specialist Agents
          </h3>
        </div>
        <button
          onClick={() => setActiveTab("agents")}
          className="text-xs text-cyan-400 hover:text-cyan-300 font-medium"
        >
          Inspect Registry →
        </button>
      </div>

      {prioritized.length === 0 ? (
        <div className="p-4 rounded-2xl bg-[#0B101D] border border-slate-800/80 text-xs text-slate-400">
          Loading persisted agent registry from PostgreSQL...
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {prioritized.slice(0, 4).map((agent) => {
            const style = ROLE_STYLES[agent.promptRole] || ROLE_STYLES.coordinator;

            return (
              <div
                key={agent.id}
                onClick={() => {
                  setSelectedDispatchAgentId(agent.id);
                  setActiveTab("projects");
                }}
                className={`group relative flex flex-col items-center justify-between p-4 rounded-2xl bg-gradient-to-b ${style.bgGrad} border ${style.border} ${style.hoverBorder} ${style.glow} transition-all duration-300 cursor-pointer text-center backdrop-blur-md`}
              >
                <div className="my-1.5">
                  <AgentAvatar color={style.color} size="md" />
                </div>

                <div className="flex flex-col items-center gap-1.5 w-full mt-2">
                  <div className="flex items-center justify-center gap-1.5">
                    {renderRoleIcon(agent.promptRole, `w-3.5 h-3.5 ${style.iconBg}`)}
                    <h4 className="text-xs font-bold text-white group-hover:text-cyan-300 transition-colors">
                      {agent.name}
                    </h4>
                  </div>

                  <p className="text-[11px] text-slate-400 line-clamp-2 leading-relaxed font-normal">
                    {agent.purpose}
                  </p>
                </div>

                <div className="w-full mt-3 pt-2 border-t border-white/5 flex items-center justify-between text-[10px] font-mono text-slate-400">
                  <span className="flex items-center gap-1 text-cyan-400">
                    <ShieldCheck className="w-3 h-3" />
                    {agent.id}
                  </span>
                  <span>
                    {agent.permittedTools.length} tool(s) • v{agent.promptVersion}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
