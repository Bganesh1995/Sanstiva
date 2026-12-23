"use client";

import React, { useEffect } from "react";
import {
  Search,
  Bell,
  HelpCircle,
  Menu,
  ChevronDown,
  LogOut,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";

export const TopBar: React.FC = () => {
  const {
    currentUser,
    logout,
    setIsSearchOpen,
    setIsNotificationsOpen,
    setIsHelpOpen,
    setIsMobileSidebarOpen,
    setActiveTab,
  } = useDashboard();

  // Listen for keyboard shortcut (⌘K or Ctrl+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setIsSearchOpen(true);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [setIsSearchOpen]);

  return (
    <header className="sticky top-0 z-30 flex items-center justify-between h-16 px-4 md:px-6 bg-[#080C14]/90 backdrop-blur-md border-b border-[#18243E]">
      {/* Left: Mobile Menu & Search Input */}
      <div className="flex items-center gap-3 flex-1 max-w-2xl">
        <button
          onClick={() => setIsMobileSidebarOpen(true)}
          className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800/60 lg:hidden"
          aria-label="Toggle navigation menu"
        >
          <Menu className="w-5 h-5" />
        </button>

        {/* Global Search Capsule */}
        <div
          onClick={() => setIsSearchOpen(true)}
          className="group flex items-center gap-3 w-full max-w-xl px-3.5 py-2 rounded-full bg-[#0D1424]/90 border border-slate-800/80 hover:border-cyan-500/40 hover:shadow-[0_0_15px_-3px_rgba(0,229,255,0.15)] transition-all cursor-pointer"
        >
          <Search className="w-4 h-4 text-slate-400 group-hover:text-cyan-400 transition-colors shrink-0" />
          <span className="text-xs md:text-sm text-slate-400 group-hover:text-slate-300 truncate select-none">
            Search chats, agents, projects, or company knowledge...
          </span>
          <div className="ml-auto hidden sm:flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-slate-800/80 border border-slate-700/60 text-[10px] font-mono text-slate-300">
            <span>⌘</span>
            <span>K</span>
          </div>
        </div>
      </div>

      {/* Right: Actions, Notifications, Help & User Profile */}
      <div className="flex items-center gap-2 md:gap-3 ml-4 shrink-0">
        {/* Notifications Bell */}
        <button
          onClick={() => setIsNotificationsOpen(true)}
          className="relative p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800/60 transition-colors"
          aria-label="View notifications"
        >
          <Bell className="w-4 h-4 md:w-5 md:h-5" />
          <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-rose-500 ring-2 ring-[#080C14]" />
        </button>

        {/* Help Circle */}
        <button
          onClick={() => setIsHelpOpen(true)}
          className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800/60 transition-colors hidden sm:flex"
          aria-label="Documentation and help"
        >
          <HelpCircle className="w-4 h-4 md:w-5 md:h-5" />
        </button>

        {/* User Profile Capsule */}
        <div
          onClick={() => setActiveTab("settings")}
          className="flex items-center gap-2.5 pl-2 pr-3 py-1.5 rounded-full hover:bg-slate-800/50 cursor-pointer transition-colors border border-transparent hover:border-slate-800"
          title={
            currentUser
              ? `${currentUser.displayName} (${currentUser.department})`
              : "Settings"
          }
        >
          <div className="relative">
            <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-cyan-600 to-blue-500 p-[1.5px]">
              <div className="w-full h-full rounded-full bg-[#0D1424] flex items-center justify-center overflow-hidden font-semibold text-xs text-white">
                {(currentUser?.displayName || "E").charAt(0).toUpperCase()}
              </div>
            </div>
            <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-emerald-500 ring-2 ring-[#080C14]" />
          </div>

          <div className="hidden md:flex flex-col text-left">
            <span className="text-xs font-semibold text-slate-200 leading-none">
              {currentUser?.displayName || "Employee"}
            </span>
            <span className="text-[10px] text-cyan-400 font-medium mt-0.5 leading-none uppercase">
              {currentUser
                ? `${currentUser.role} • ${currentUser.department}`
                : "Unauthenticated"}
            </span>
          </div>

          <ChevronDown className="w-3.5 h-3.5 text-slate-400 hidden md:block" />
        </div>

        <button
          type="button"
          onClick={() => void logout()}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-800 text-xs font-semibold text-slate-300 hover:text-white transition-colors"
          title="Sign out and revoke session"
          aria-label="Sign out"
        >
          <LogOut className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Sign Out</span>
        </button>
      </div>
    </header>
  );
};
