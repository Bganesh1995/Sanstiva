"use client";

import React, { useState, useMemo } from "react";
import { Search, X, Bot, Box, Folder, FileText, Zap, ArrowRight } from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import { SEARCH_INDEX } from "@/data/sampleData";
import { SearchResultItem } from "@/types/dashboard";

export const GlobalSearchModal: React.FC = () => {
  const { isSearchOpen, setIsSearchOpen, setActiveTab } = useDashboard();
  const [query, setQuery] = useState("");

  const filteredResults = useMemo(() => {
    if (!query.trim()) return SEARCH_INDEX;
    const q = query.toLowerCase();
    return SEARCH_INDEX.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.type.toLowerCase().includes(q)
    );
  }, [query]);

  if (!isSearchOpen) return null;

  const handleSelect = (item: SearchResultItem) => {
    setActiveTab(item.targetTab);
    setIsSearchOpen(false);
  };

  const getTypeIcon = (type: string) => {
    switch (type) {
      case "Agent":
        return <Bot className="w-4 h-4 text-purple-400" />;
      case "Model":
        return <Box className="w-4 h-4 text-cyan-400" />;
      case "Project":
        return <Folder className="w-4 h-4 text-blue-400" />;
      case "Document":
        return <FileText className="w-4 h-4 text-emerald-400" />;
      case "Automation":
        return <Zap className="w-4 h-4 text-pink-400" />;
      default:
        return <Search className="w-4 h-4 text-slate-400" />;
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 px-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150">
      <div
        className="fixed inset-0"
        onClick={() => setIsSearchOpen(false)}
      />

      <div className="relative w-full max-w-2xl rounded-2xl bg-[#0B101D] border border-cyan-500/40 shadow-[0_16px_50px_rgba(0,0,0,0.8),0_0_30px_rgba(0,229,255,0.2)] overflow-hidden z-10">
        {/* Search Input Bar */}
        <div className="flex items-center px-4 py-3.5 border-b border-slate-800 gap-3">
          <Search className="w-5 h-5 text-cyan-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type to search agents, models, projects, documents, or knowledge..."
            autoFocus
            className="flex-1 bg-transparent text-sm md:text-base text-white placeholder-slate-400 focus:outline-none"
          />
          <button
            onClick={() => setIsSearchOpen(false)}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Results List */}
        <div className="max-h-96 overflow-y-auto p-2 flex flex-col gap-1">
          {filteredResults.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-400">
              No matching assets found for &ldquo;{query}&rdquo;
            </div>
          ) : (
            filteredResults.map((item) => (
              <div
                key={item.id}
                onClick={() => handleSelect(item)}
                className="group flex items-center justify-between p-3 rounded-xl hover:bg-[#121B30] border border-transparent hover:border-cyan-500/30 transition-all cursor-pointer"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-lg bg-slate-900 border border-slate-800 flex items-center justify-center shrink-0">
                    {getTypeIcon(item.type)}
                  </div>
                  <div className="flex flex-col min-w-0">
                    <span className="text-sm font-semibold text-white group-hover:text-cyan-300 transition-colors truncate">
                      {item.title}
                    </span>
                    <span className="text-xs text-slate-400 truncate">
                      {item.subtitle}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span className="px-2 py-0.5 rounded-full bg-slate-800/80 text-[10px] text-slate-300 font-medium">
                    {item.type}
                  </span>
                  <ArrowRight className="w-4 h-4 text-slate-500 group-hover:text-cyan-400 group-hover:translate-x-0.5 transition-all" />
                </div>
              </div>
            ))
          )}
        </div>

        {/* Footer shortcuts */}
        <div className="px-4 py-2 bg-[#080C14] border-t border-slate-800 flex items-center justify-between text-[11px] text-slate-400">
          <span>Navigate with mouse or keyboard</span>
          <span>ESC to close</span>
        </div>
      </div>
    </div>
  );
};
