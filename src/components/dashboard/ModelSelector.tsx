"use client";

import React, { useRef, useEffect } from "react";
import { Box, Check, ChevronDown, Sparkles } from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import { ModelBrandIcon } from "@/components/ui/ModelBrandIcon";

function getIconType(
  modelId: string,
  architecture: string
): "ibm" | "qwen" | "deepseek" | "zai" | "meta" | "nvidia" | "gpt" {
  const key = `${modelId} ${architecture}`.toLowerCase();
  if (key.includes("granite") || key.includes("ibm")) return "ibm";
  if (key.includes("deepseek")) return "deepseek";
  if (key.includes("qwen")) return "qwen";
  if (key.includes("glm") || key.includes("chatglm")) return "zai";
  if (key.includes("nemotron") || key.includes("nvidia")) return "nvidia";
  if (key.includes("llama")) return "meta";
  return "gpt";
}

function getActivationBadge(state: string): { label: string; cls: string } {
  if (state === "approved") return { label: "APPROVED", cls: "text-emerald-400" };
  if (state === "restricted") return { label: "RESTRICTED", cls: "text-amber-300" };
  if (state === "awaiting_review") return { label: "REVIEW", cls: "text-cyan-300" };
  if (state === "evaluating") return { label: "EVALUATING", cls: "text-indigo-300" };
  if (state === "stale") return { label: "STALE", cls: "text-rose-400" };
  if (state === "disabled") return { label: "DISABLED", cls: "text-slate-500" };
  return { label: "REGISTERED", cls: "text-slate-400" };
}

export const ModelSelector: React.FC = () => {
  const {
    models,
    modelsLoading,
    modelsError,
    selectedModel,
    setSelectedModel,
    isAutoModelRouting,
    setIsAutoModelRouting,
    isModelDropdownOpen,
    setIsModelDropdownOpen,
    clusterHealth,
  } = useDashboard();

  const dropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setIsModelDropdownOpen(false);
      }
    };
    if (isModelDropdownOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isModelDropdownOpen, setIsModelDropdownOpen]);

  const currentLabel = isAutoModelRouting
    ? "Auto-Route (Approved Policy)"
    : selectedModel
    ? selectedModel.displayName
    : modelsLoading
    ? "Loading Registry..."
    : modelsError
    ? "Registry Unavailable"
    : "No Model Registered";

  return (
    <div className="relative inline-block text-left z-20" ref={dropdownRef}>
      <button
        type="button"
        onClick={() => setIsModelDropdownOpen(!isModelDropdownOpen)}
        className="flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-[#0D1424]/90 border border-cyan-500/30 hover:border-cyan-400 text-xs font-medium text-slate-200 shadow-[0_0_15px_-3px_rgba(0,229,255,0.15)] hover:shadow-[0_0_20px_-3px_rgba(0,229,255,0.3)] transition-all"
        aria-expanded={isModelDropdownOpen}
      >
        {isAutoModelRouting ? (
          <Sparkles className="w-4 h-4 text-cyan-400" />
        ) : (
          <Box className="w-4 h-4 text-cyan-400" />
        )}
        <span className="text-slate-400">Model:</span>
        <span className="font-semibold text-white tracking-wide">{currentLabel}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-200 ${
            isModelDropdownOpen ? "rotate-180 text-cyan-400" : ""
          }`}
        />
      </button>

      {isModelDropdownOpen && (
        <div className="absolute right-0 mt-2 w-84 min-w-[20rem] rounded-2xl bg-[#0A0F1D]/98 border border-cyan-500/30 shadow-[0_12px_36px_rgba(0,0,0,0.7),0_0_25px_rgba(0,229,255,0.15)] backdrop-blur-xl p-2 z-50 animate-in fade-in zoom-in-95 duration-150">
          <div className="px-3 py-2 text-[11px] font-semibold text-cyan-400/90 tracking-wide uppercase border-b border-slate-800/80 mb-1 flex items-center justify-between">
            <span>Controlled Model Router</span>
            <span className="text-[10px] text-slate-500 font-normal">
              {models.filter((m) => m.activationState === "approved" || m.activationState === "restricted").length}/{models.length} Approved
            </span>
          </div>

          <button
            type="button"
            onClick={() => {
              setIsAutoModelRouting(true);
              setIsModelDropdownOpen(false);
            }}
            className={`w-full mb-1.5 flex items-center justify-between px-3 py-2.5 rounded-xl text-left transition-all ${
              isAutoModelRouting
                ? "bg-gradient-to-r from-cyan-950/70 to-blue-950/70 border border-cyan-500/50"
                : "hover:bg-[#111A2E] border border-slate-800/60"
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <Sparkles className="w-4 h-4 text-cyan-400 shrink-0" />
              <div className="flex flex-col min-w-0">
                <span className="text-xs font-semibold text-white">
                  Automatic Policy Router
                </span>
                <span className="text-[10px] text-slate-400 truncate">
                  Selects approved local models by task capability &amp; health
                </span>
              </div>
            </div>
            {isAutoModelRouting && (
              <div className="w-5 h-5 rounded-full bg-cyan-500 flex items-center justify-center shrink-0 ml-2">
                <Check className="w-3 h-3 text-[#080C14] stroke-[3]" />
              </div>
            )}
          </button>

          {modelsError ? (
            <div className="p-3 text-xs text-rose-300 bg-rose-950/30 border border-rose-500/30 rounded-xl">
              {modelsError}
            </div>
          ) : (
            <div className="flex flex-col gap-1 max-h-72 overflow-y-auto pr-1">
              {models.map((model) => {
                const isSelected = !isAutoModelRouting && selectedModel?.id === model.id;
                const runtimeBadge =
                  model.loaded && model.healthy
                    ? { label: "ONLINE", cls: "text-emerald-400" }
                    : model.downloaded && model.validated
                    ? { label: "OFFLINE", cls: "text-slate-400" }
                    : { label: "MISSING", cls: "text-rose-400" };
                const actBadge = getActivationBadge(model.activationState);

                return (
                  <button
                    type="button"
                    key={model.id}
                    onClick={() => {
                      setSelectedModel(model);
                      setIsModelDropdownOpen(false);
                    }}
                    className={`group relative flex items-center justify-between px-3 py-2 rounded-xl text-left transition-all ${
                      isSelected
                        ? "bg-gradient-to-r from-cyan-950/60 to-blue-950/60 border border-cyan-500/50"
                        : "hover:bg-[#111A2E] border border-transparent"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="shrink-0">
                        <ModelBrandIcon
                          type={getIconType(model.id, model.architecture)}
                          size={18}
                        />
                      </div>
                      <div className="flex flex-col min-w-0">
                        <div className="flex items-baseline gap-1.5 truncate">
                          <span className="text-xs font-semibold truncate text-slate-200 group-hover:text-white">
                            {model.displayName}
                          </span>
                          <span className={`text-[9px] font-mono ${actBadge.cls}`}>
                            {actBadge.label}
                          </span>
                          <span className={`text-[9px] font-mono ${runtimeBadge.cls}`}>
                            {runtimeBadge.label}
                          </span>
                        </div>
                        <span className="text-[10px] text-slate-500 truncate">
                          {model.quantization} • ctx {model.configuredContextLimit}
                        </span>
                      </div>
                    </div>

                    {isSelected && (
                      <div className="w-5 h-5 rounded-full bg-cyan-500 flex items-center justify-center shrink-0 ml-2">
                        <Check className="w-3 h-3 text-[#080C14] stroke-[3]" />
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <div className="mt-2 pt-2 border-t border-slate-800/80 px-2 flex items-center justify-between text-[11px] text-slate-400">
            <span>
              Runtime:{" "}
              <strong className={clusterHealth.ready ? "text-emerald-400" : "text-rose-300"}>
                {clusterHealth.activeModel || "Offline"}
              </strong>
            </span>
            <span className="text-slate-500">Local only • No external APIs</span>
          </div>
        </div>
      )}
    </div>
  );
};
