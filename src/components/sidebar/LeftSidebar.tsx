"use client";

import React from "react";
import {
  Home,
  MessageSquare,
  Layers,
  Box,
  BookOpen,
  Zap,
  Folder,
  Users,
  BarChart2,
  Settings,
  Building2,
  X,
} from "lucide-react";
import { SanctivaLogo } from "@/components/ui/SanctivaLogo";
import { useDashboard } from "@/context/DashboardContext";
import { NavigationTab } from "@/types/dashboard";

interface NavItem {
  id: NavigationTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  { id: "home", label: "Home", icon: Home },
  { id: "chat", label: "AI Chat", icon: MessageSquare },
  { id: "agents", label: "AI Agents", icon: Layers },
  { id: "models", label: "Models", icon: Box },
  { id: "knowledge", label: "Knowledge Base", icon: BookOpen },
  { id: "automation", label: "Automation", icon: Zap },
  { id: "projects", label: "Projects", icon: Folder },
  { id: "team", label: "Team & Access", icon: Users },
  { id: "analytics", label: "Analytics", icon: BarChart2 },
  { id: "settings", label: "Settings", icon: Settings },
];

export const LeftSidebar: React.FC = () => {
  const { activeTab, setActiveTab, isMobileSidebarOpen, setIsMobileSidebarOpen } =
    useDashboard();

  return (
    <>
      {/* Mobile Backdrop */}
      {isMobileSidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/70 backdrop-blur-sm lg:hidden"
          onClick={() => setIsMobileSidebarOpen(false)}
        />
      )}

      {/* Main Sidebar Container */}
      <aside
        className={`fixed top-0 bottom-0 left-0 z-50 w-64 bg-[#080C14] border-r border-[#18243E] flex flex-col justify-between p-4 transition-transform duration-300 ease-in-out lg:static lg:translate-x-0 ${
          isMobileSidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex flex-col gap-6">
          {/* Logo & Close Button for mobile */}
          <div className="flex items-center justify-between px-2 pt-1">
            <button
              onClick={() => {
                setActiveTab("home");
                setIsMobileSidebarOpen(false);
              }}
              className="group text-left"
            >
              <SanctivaLogo size="md" showText={true} />
            </button>
            <button
              onClick={() => setIsMobileSidebarOpen(false)}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800/60 lg:hidden"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Navigation Items */}
          <nav className="flex flex-col gap-1.5 mt-2">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const isActive = activeTab === item.id;

              return (
                <button
                  key={item.id}
                  onClick={() => {
                    setActiveTab(item.id);
                    setIsMobileSidebarOpen(false);
                  }}
                  className={`group relative flex items-center gap-3.5 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-all duration-200 ${
                    isActive
                      ? "nav-pill-active text-white font-semibold"
                      : "text-slate-400 hover:text-slate-100 hover:bg-[#111A2D]"
                  }`}
                >
                  {/* Subtle left glow indicator for active state */}
                  {isActive && (
                    <span className="absolute left-1.5 w-1.5 h-4 bg-cyan-400 rounded-full shadow-[0_0_8px_#00E5FF]" />
                  )}

                  <Icon
                    className={`w-4 h-4 transition-transform duration-200 group-hover:scale-110 ${
                      isActive
                        ? "text-cyan-400 drop-shadow-[0_0_8px_rgba(0,229,255,0.7)]"
                        : "text-slate-400 group-hover:text-slate-200"
                    }`}
                  />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Bottom Platform Tier Badge */}
        <div className="pt-4 border-t border-[#131C31]">
          <div className="flex items-center gap-3 p-2.5 rounded-xl bg-[#0D1424] border border-cyan-500/20 hover:border-cyan-500/40 transition-colors cursor-pointer">
            <div className="w-8 h-8 rounded-lg bg-blue-500/10 border border-blue-400/30 flex items-center justify-center shrink-0">
              <Building2 className="w-4 h-4 text-cyan-400" />
            </div>
            <div className="flex flex-col min-w-0">
              <span className="text-xs font-semibold text-slate-100 truncate">
                Enterprise (Internal)
              </span>
              <span className="text-[11px] text-slate-400 truncate">
                Sanctiva AI Platform
              </span>
            </div>
          </div>
        </div>
      </aside>
    </>
  );
};
