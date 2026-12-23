"use client";

import React from "react";
import { X, CheckCircle, Cpu, AlertCircle, RefreshCw } from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import { SYSTEM_SERVICES } from "@/data/sampleData";

export const SystemStatusModal: React.FC = () => {
  const {
    isSystemStatusOpen,
    setIsSystemStatusOpen,
    clusterHealth,
    refreshClusterHealth,
  } = useDashboard();

  if (!isSystemStatusOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md animate-in fade-in duration-150">
      <div
        className="fixed inset-0"
        onClick={() => setIsSystemStatusOpen(false)}
      />

      <div className="relative w-full max-w-lg rounded-3xl bg-[#0B101D] border border-cyan-500/40 shadow-[0_20px_50px_rgba(0,0,0,0.85),0_0_30px_rgba(0,229,255,0.2)] overflow-hidden z-10 flex flex-col">
        {/* Header */}
        <div className="p-5 border-b border-slate-800 flex items-center justify-between bg-gradient-to-r from-[#0C1E26] to-[#080C14]">
          <div className="flex items-center gap-2.5">
            <span className="relative flex h-3 w-3">
              {clusterHealth.ready && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              )}
              <span
                className={`relative inline-flex rounded-full h-3 w-3 ${
                  clusterHealth.ready
                    ? "bg-emerald-500"
                    : clusterHealth.status === "loading" || clusterHealth.status === "checking"
                    ? "bg-amber-400"
                    : "bg-rose-500"
                }`}
              />
            </span>
            <div>
              <h3 className="text-base font-bold text-white">
                Sanctiva Platform Health
              </h3>
              <p
                className={`text-xs font-medium ${
                  clusterHealth.ready
                    ? "text-emerald-400"
                    : clusterHealth.status === "loading" || clusterHealth.status === "checking"
                    ? "text-amber-300"
                    : "text-rose-300"
                }`}
              >
                {clusterHealth.ready
                  ? "Local llama.cpp Inference Operational"
                  : clusterHealth.status === "loading"
                  ? "Model Loading into VRAM"
                  : clusterHealth.status === "checking"
                  ? "Probing Local Services..."
                  : "Inference Server Offline"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => void refreshClusterHealth()}
              className="p-1.5 rounded-lg text-slate-400 hover:text-cyan-400 hover:bg-slate-800"
              title="Re-check inference readiness"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setIsSystemStatusOpen(false)}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 flex flex-col gap-3">
          <div className="text-xs text-slate-400 leading-relaxed">
            Real-time readiness verified via provider-specific <code className="text-cyan-300 font-mono">llama.cpp</code> probes (<code className="text-cyan-300 font-mono">/health</code> &amp; <code className="text-cyan-300 font-mono">/v1/models</code>):
          </div>

          {/* Active Local llama.cpp Readiness Card */}
          <div
            className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
              clusterHealth.ready
                ? "bg-cyan-950/30 border-cyan-500/40"
                : "bg-rose-950/25 border-rose-500/40"
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <div
                className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                  clusterHealth.ready
                    ? "bg-cyan-500/20 border-cyan-400/30 text-cyan-400"
                    : "bg-rose-500/20 border-rose-400/30 text-rose-400"
                }`}
              >
                {clusterHealth.ready ? (
                  <Cpu className="w-4 h-4" />
                ) : (
                  <AlertCircle className="w-4 h-4" />
                )}
              </div>
              <div className="min-w-0">
                <span className="text-xs font-bold text-white block truncate">
                  llama.cpp ({clusterHealth.activeModel || "No Active Model"})
                </span>
                <span className="text-[10px] text-slate-300 block truncate">
                  {clusterHealth.message || clusterHealth.endpoint || "Private Local Inference"}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <span className="text-xs font-mono text-cyan-400">
                {clusterHealth.latencyMs}ms
              </span>
              <span
                className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                  clusterHealth.ready
                    ? "bg-emerald-500/20 border-emerald-500/30 text-emerald-400"
                    : clusterHealth.status === "loading"
                    ? "bg-amber-500/20 border-amber-500/30 text-amber-300"
                    : "bg-rose-500/20 border-rose-500/30 text-rose-300"
                }`}
              >
                {clusterHealth.ready
                  ? "ONLINE"
                  : clusterHealth.status.toUpperCase()}
              </span>
            </div>
          </div>

          {clusterHealth.database && (
            <div
              className={`p-3 rounded-xl border flex items-center justify-between gap-3 ${
                clusterHealth.database.ready
                  ? "bg-emerald-950/20 border-emerald-500/30"
                  : "bg-rose-950/25 border-rose-500/40"
              }`}
            >
              <div className="min-w-0">
                <span className="text-xs font-bold text-white block">
                  PostgreSQL Persistence Registry
                </span>
                <span className="text-[10px] text-slate-300 block truncate">
                  {clusterHealth.database.message}
                </span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-xs font-mono text-cyan-400">
                  {clusterHealth.database.latencyMs}ms
                </span>
                <span
                  className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${
                    clusterHealth.database.ready
                      ? "bg-emerald-500/20 border-emerald-500/30 text-emerald-400"
                      : "bg-rose-500/20 border-rose-500/30 text-rose-300"
                  }`}
                >
                  {clusterHealth.database.ready ? "ONLINE" : "OFFLINE"}
                </span>
              </div>
            </div>
          )}

          <div className="flex flex-col gap-2">
            {SYSTEM_SERVICES.map((srv) => (
              <div
                key={srv.name}
                className="flex items-center justify-between p-3 rounded-xl bg-[#080C14] border border-slate-800/80"
              >
                <div className="flex items-center gap-2.5">
                  <CheckCircle className="w-4 h-4 text-emerald-400 shrink-0" />
                  <span className="text-xs font-semibold text-slate-200">
                    {srv.name}
                  </span>
                </div>

                <div className="flex items-center gap-3 text-xs">
                  <span className="text-slate-400 font-mono text-[11px]">
                    {srv.latency}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-[10px] font-semibold">
                    {srv.uptime}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 bg-[#080C14] border-t border-slate-800 flex items-center justify-between text-xs text-slate-400">
          <span>
            Inference Probe: <strong className="text-white">{clusterHealth.latencyMs}ms local</strong>
          </span>
          <button
            type="button"
            onClick={() => setIsSystemStatusOpen(false)}
            className="px-4 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-medium"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
};
