"use client";

import React from "react";
import { X, Bell, CheckCircle2, AlertTriangle, Info, Clock } from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";

const NOTIFICATIONS = [
  {
    id: "notif-1",
    type: "success",
    title: "Model gpt-oss Synchronized",
    description: "Enterprise foundation weights verified across all US-East clusters with sub-150ms latency.",
    time: "5 minutes ago",
  },
  {
    id: "notif-2",
    type: "info",
    title: "Vector DB Indexed 14,000 Docs",
    description: "Milvus collection 'company-knowledge-v2' successfully refreshed with new engineering specs.",
    time: "28 minutes ago",
  },
  {
    id: "notif-3",
    type: "alert",
    title: "Token Usage Threshold Alert",
    description: "APAC division reached 80% of monthly allocated context token quota (334M tokens).",
    time: "2 hours ago",
  },
  {
    id: "notif-4",
    type: "info",
    title: "New Agent Registered",
    description: "Aravind R deployed 'Salesforce Sync Cron' to production automation tier.",
    time: "3 hours ago",
  },
];

export const NotificationsDrawer: React.FC = () => {
  const { isNotificationsOpen, setIsNotificationsOpen } = useDashboard();

  if (!isNotificationsOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm animate-in fade-in duration-150">
      <div
        className="fixed inset-0"
        onClick={() => setIsNotificationsOpen(false)}
      />

      <div className="relative w-full max-w-sm h-full bg-[#0B101D] border-l border-slate-800 p-5 shadow-2xl flex flex-col justify-between z-10 animate-in slide-in-from-right duration-200">
        <div>
          {/* Header */}
          <div className="flex items-center justify-between pb-4 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <Bell className="w-4 h-4 text-cyan-400" />
              <h3 className="text-sm font-bold text-white">Notifications</h3>
            </div>
            <button
              onClick={() => setIsNotificationsOpen(false)}
              className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* List */}
          <div className="flex flex-col gap-3 mt-4 overflow-y-auto max-h-[calc(100vh-140px)]">
            {NOTIFICATIONS.map((n) => (
              <div
                key={n.id}
                className="p-3 rounded-xl bg-[#080C14] border border-slate-800/80 hover:border-cyan-500/30 transition-colors"
              >
                <div className="flex items-start gap-2.5">
                  {n.type === "success" && (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  )}
                  {n.type === "alert" && (
                    <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  )}
                  {n.type === "info" && (
                    <Info className="w-4 h-4 text-cyan-400 shrink-0 mt-0.5" />
                  )}

                  <div className="flex flex-col min-w-0">
                    <span className="text-xs font-semibold text-white">
                      {n.title}
                    </span>
                    <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
                      {n.description}
                    </p>
                    <span className="text-[10px] text-slate-500 mt-1 flex items-center gap-1">
                      <Clock className="w-2.5 h-2.5" /> {n.time}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <button
          onClick={() => setIsNotificationsOpen(false)}
          className="w-full py-2.5 rounded-xl bg-slate-800/80 hover:bg-slate-700 text-xs font-medium text-slate-300 hover:text-white transition-colors"
        >
          Dismiss All
        </button>
      </div>
    </div>
  );
};
