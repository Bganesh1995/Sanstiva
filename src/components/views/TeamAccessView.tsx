"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Users,
  ShieldCheck,
  ShieldAlert,
  RefreshCw,
  ScrollText,
  Lock,
  Loader2,
} from "lucide-react";
import { useDashboard } from "@/context/DashboardContext";
import type { AuditRecordEntry } from "@/lib/auth/types";
import type { EmployeeDirectoryItem } from "@/lib/persistence/types";

export const TeamAccessView: React.FC = () => {
  const {
    currentUser,
    authMode,
    authPolicySummary,
    employeeDirectory,
    authorizedFetch,
  } = useDashboard();

  const [loading, setLoading] = useState(false);
  const [adminEmployees, setAdminEmployees] = useState<EmployeeDirectoryItem[]>([]);
  const [employeesPolicyError, setEmployeesPolicyError] = useState<string | null>(
    null
  );
  const [auditRecords, setAuditRecords] = useState<AuditRecordEntry[]>([]);
  const [auditPolicyError, setAuditPolicyError] = useState<string | null>(null);

  const loadGovernanceData = useCallback(async () => {
    if (!currentUser) return;
    setLoading(true);
    try {
      const [empRes, auditRes] = await Promise.all([
        authorizedFetch("/api/admin/employees"),
        authorizedFetch("/api/admin/audit"),
      ]);

      const empData = (await empRes.json()) as {
        employees?: EmployeeDirectoryItem[];
        error?: string;
      };
      if (empRes.ok && Array.isArray(empData.employees)) {
        setAdminEmployees(empData.employees);
        setEmployeesPolicyError(null);
      } else {
        setAdminEmployees([]);
        setEmployeesPolicyError(
          empData.error || `HTTP ${empRes.status}: Access denied.`
        );
      }

      const auditData = (await auditRes.json()) as {
        records?: AuditRecordEntry[];
        error?: string;
      };
      if (auditRes.ok && Array.isArray(auditData.records)) {
        setAuditRecords(auditData.records);
        setAuditPolicyError(null);
      } else {
        setAuditRecords([]);
        setAuditPolicyError(
          auditData.error || `HTTP ${auditRes.status}: Access denied.`
        );
      }
    } finally {
      setLoading(false);
    }
  }, [authorizedFetch, currentUser]);

  useEffect(() => {
    void loadGovernanceData();
  }, [loadGovernanceData]);

  return (
    <div className="flex flex-col gap-6 max-w-7xl mx-auto w-full pb-8">
      {/* Header */}
      <div className="p-6 rounded-2xl bg-[#090E1A] border border-[#18243E] flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Users className="w-5 h-5 text-cyan-400" />
            <h2 className="text-xl font-bold text-white tracking-tight">
              Identity, Authorization &amp; Audit Governance
            </h2>
          </div>
          <p className="text-xs text-slate-400 max-w-2xl">
            PostgreSQL-backed employee sessions, role &amp; department enforcement,
            explicit resource grant isolation, and server-side audit ledger.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadGovernanceData()}
          disabled={loading}
          className="flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 font-bold text-xs transition-all shrink-0 disabled:opacity-50"
        >
          {loading ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <RefreshCw className="w-4 h-4" />
          )}
          <span>Refresh Governance</span>
        </button>
      </div>

      {/* Active Session & Explicit Policy */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Lock className="w-4 h-4 text-cyan-400" />
            Authenticated Server Session
          </h3>
          {currentUser && (
            <div className="grid grid-cols-2 gap-2.5 text-xs">
              <div className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Employee</span>
                <span className="text-white font-semibold">
                  {currentUser.displayName}
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Role / Auth</span>
                <span className="text-cyan-300 font-mono uppercase">
                  {currentUser.role} ({authMode || currentUser.authMethod})
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Department</span>
                <span className="text-slate-200 font-mono">
                  {currentUser.department}
                </span>
              </div>
              <div className="p-2.5 rounded-xl bg-[#080C14] border border-slate-800">
                <span className="text-[10px] text-slate-500 block">Groups</span>
                <span className="text-slate-200 font-mono">
                  {currentUser.groups.join(", ") || "none"}
                </span>
              </div>
            </div>
          )}
          <p className="text-[11px] text-slate-400">
            Session cookies are server-validated SHA-256 digests (`HttpOnly; SameSite=Lax`)
            paired with per-session CSRF token validation (`X-Sanctiva-CSRF`).
          </p>
        </div>

        <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-3">
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            Explicit Authorization Policy
          </h3>
          <p className="text-xs text-slate-300 leading-relaxed">
            {authPolicySummary ||
              "Resource access enforces ownership, department/shared visibility, and explicit resource grants. Administrators do not bypass private employee resources."}
          </p>
          <div className="text-[11px] text-slate-400">
            Collaboration Directory ({employeeDirectory.length} active coworkers available for explicit sharing).
          </div>
        </div>
      </div>

      {/* Admin Governance: Employee Table */}
      <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800">
        <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-cyan-400" />
          Employee Roster (Admin Policy Protected)
        </h3>

        {employeesPolicyError ? (
          <div className="p-4 rounded-xl bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{employeesPolicyError}</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-[#080C14] text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                <tr>
                  <th className="p-3">Employee</th>
                  <th className="p-3">Role</th>
                  <th className="p-3">Department</th>
                  <th className="p-3">Groups</th>
                  <th className="p-3">Last Login</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {adminEmployees.map((emp) => (
                  <tr key={emp.id} className="hover:bg-[#10182B] transition-colors">
                    <td className="p-3 font-semibold text-white">
                      <div>{emp.displayName}</div>
                      <div className="text-[10px] text-slate-500 font-normal">
                        {emp.email}
                      </div>
                    </td>
                    <td className="p-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                          emp.role === "admin"
                            ? "bg-cyan-500/15 border border-cyan-500/30 text-cyan-300"
                            : "bg-slate-900 border border-slate-800 text-slate-300"
                        }`}
                      >
                        {emp.role}
                      </span>
                    </td>
                    <td className="p-3 font-mono text-slate-300">{emp.department}</td>
                    <td className="p-3 font-mono text-[11px] text-slate-400">
                      {emp.groups.join(", ") || "—"}
                    </td>
                    <td className="p-3 text-slate-400">
                      {emp.lastLoginAt
                        ? new Date(emp.lastLoginAt).toLocaleString()
                        : "Never"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Admin Governance: Audit Ledger */}
      <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800">
        <h3 className="text-sm font-bold text-white mb-3 flex items-center gap-2">
          <ScrollText className="w-4 h-4 text-cyan-400" />
          PostgreSQL Audit Ledger (Admin Policy Protected)
        </h3>

        {auditPolicyError ? (
          <div className="p-4 rounded-xl bg-amber-950/30 border border-amber-500/30 text-xs text-amber-200 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
            <span>{auditPolicyError}</span>
          </div>
        ) : (
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-left text-xs text-slate-300">
              <thead className="bg-[#080C14] text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800 sticky top-0">
                <tr>
                  <th className="p-2.5">Timestamp</th>
                  <th className="p-2.5">Actor</th>
                  <th className="p-2.5">Action</th>
                  <th className="p-2.5">Decision</th>
                  <th className="p-2.5">Target / Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {auditRecords.map((rec) => (
                  <tr key={rec.id} className="hover:bg-[#10182B]">
                    <td className="p-2.5 font-mono text-[11px] text-slate-400 whitespace-nowrap">
                      {new Date(rec.createdAt).toLocaleString()}
                    </td>
                    <td className="p-2.5 font-mono text-[11px] text-slate-200">
                      {rec.actorId || "anonymous"}
                    </td>
                    <td className="p-2.5 font-mono text-[11px] text-cyan-300">
                      {rec.action}
                    </td>
                    <td className="p-2.5">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                          rec.decision === "allow"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {rec.decision}
                      </span>
                    </td>
                    <td className="p-2.5 text-[11px] text-slate-400">
                      {rec.resourceType ? `[${rec.resourceType}${rec.resourceId ? `:${rec.resourceId.slice(0, 8)}` : ""}] ` : ""}
                      {rec.reason || ""}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
