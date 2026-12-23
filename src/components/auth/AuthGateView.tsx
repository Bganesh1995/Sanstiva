"use client";

import React from "react";
import {
  ShieldCheck,
  Lock,
  LogIn,
  Users,
  AlertTriangle,
  Loader2,
  Building2,
} from "lucide-react";
import { SanctivaLogo } from "@/components/ui/SanctivaLogo";
import { useDashboard } from "@/context/DashboardContext";

export const AuthGateView: React.FC = () => {
  const {
    authLoading,
    authMode,
    devAuthEnabled,
    devEmployees,
    authError,
    authPolicySummary,
    loginDevEmployee,
  } = useDashboard();

  const [signingInId, setSigningInId] = React.useState<string | null>(null);

  const handleDevLogin = async (employeeId: string) => {
    setSigningInId(employeeId);
    try {
      await loginDevEmployee(employeeId);
    } finally {
      setSigningInId(null);
    }
  };

  if (authLoading) {
    return (
      <div className="min-h-screen w-screen bg-[#080C14] text-slate-100 flex items-center justify-center p-6">
        <div className="flex flex-col items-center gap-4 p-8 rounded-3xl bg-[#0B101D] border border-[#18243E] shadow-2xl max-w-sm w-full text-center">
          <SanctivaLogo size="md" showText={true} />
          <Loader2 className="w-6 h-6 text-cyan-400 animate-spin" />
          <p className="text-xs text-slate-400">
            Validating server session and local PostgreSQL connection...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen w-screen bg-gradient-to-b from-[#080C14] via-[#0A0F1D] to-[#070B16] text-slate-100 flex items-center justify-center p-4 md:p-8">
      <div className="w-full max-w-2xl rounded-3xl bg-[#090E1A] border border-[#18243E] shadow-[0_20px_60px_rgba(0,0,0,0.6)] overflow-hidden">
        {/* Header */}
        <div className="p-6 md:p-8 border-b border-[#18243E] bg-gradient-to-r from-[#091021] via-[#0D172E] to-[#080C17] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <SanctivaLogo size="md" showText={true} />
          <div className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 text-[11px] font-semibold text-cyan-300 w-fit">
            <Lock className="w-3.5 h-3.5" />
            <span>
              {authMode === "dev" && devAuthEnabled
                ? "Local Development Auth Mode"
                : "Enterprise OIDC SSO Required"}
            </span>
          </div>
        </div>

        {/* Body */}
        <div className="p-6 md:p-8 flex flex-col gap-6">
          <div>
            <h1 className="text-xl font-bold text-white tracking-tight mb-1.5">
              Sign in to Sanctiva Internal AI
            </h1>
            <p className="text-xs text-slate-400 leading-relaxed">
              Every conversation, task, model runtime query, and inference request
              requires an authenticated employee session verified server-side in
              PostgreSQL.
            </p>
          </div>

          {authError && (
            <div className="p-3.5 rounded-xl bg-rose-950/35 border border-rose-500/40 flex items-start gap-2.5 text-xs text-rose-200">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          {/* OIDC Login Section */}
          {authMode === "oidc" && (
            <div className="p-5 rounded-2xl bg-[#0B101D] border border-slate-800 flex flex-col gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-cyan-500/15 border border-cyan-500/30 flex items-center justify-center text-cyan-400 shrink-0">
                  <ShieldCheck className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-white">
                    Company Identity Provider (OIDC + PKCE)
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Sign in with your organization SSO account. Tokens are verified
                    and retained only on the server; HttpOnly session cookies
                    protect your workspace.
                  </p>
                </div>
              </div>

              <a
                href="/api/auth/oidc/login?redirectTo=/"
                className="w-full py-3 px-4 rounded-xl bg-cyan-400 hover:bg-cyan-300 text-slate-950 font-bold text-xs flex items-center justify-center gap-2 shadow-[0_0_20px_rgba(0,229,255,0.3)] transition-all"
              >
                <LogIn className="w-4 h-4" />
                <span>Sign in with Company OIDC</span>
              </a>
            </div>
          )}

          {/* Non-production Development Switcher */}
          {devAuthEnabled && (
            <div className="p-5 rounded-2xl bg-[#0B101D] border border-amber-500/30 flex flex-col gap-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-300 shrink-0">
                    <Users className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-white">
                      Development Employee Identity Switcher
                    </h2>
                    <p className="text-[11px] text-amber-200/80 mt-0.5">
                      Available only outside production (<code className="font-mono">NODE_ENV !== production</code> with explicit <code className="font-mono">ALLOW_DEV_AUTH=true</code>).
                    </p>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {devEmployees.map((emp) => {
                  const busy = signingInId === emp.id;
                  return (
                    <button
                      key={emp.id}
                      type="button"
                      disabled={signingInId !== null}
                      onClick={() => void handleDevLogin(emp.id)}
                      className="text-left p-3.5 rounded-xl bg-[#080C14] hover:bg-[#10182B] border border-slate-800 hover:border-cyan-500/40 transition-all flex flex-col justify-between gap-2 disabled:opacity-50"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-1 mb-1">
                          <span className="text-xs font-bold text-white truncate">
                            {emp.displayName}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                              emp.role === "admin"
                                ? "bg-cyan-500/20 text-cyan-300"
                                : "bg-slate-800 text-slate-300"
                            }`}
                          >
                            {emp.role}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {emp.email}
                        </div>
                        <div className="text-[10px] text-slate-500 flex items-center gap-1 mt-1">
                          <Building2 className="w-3 h-3" />
                          <span>{emp.department}</span>
                        </div>
                      </div>

                      <div className="pt-2 border-t border-slate-800/80 text-[11px] font-semibold text-cyan-400 flex items-center gap-1.5">
                        {busy ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <LogIn className="w-3 h-3" />
                        )}
                        <span>{busy ? "Signing in..." : "Sign in as employee"}</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Explicit Authorization Policy Footer */}
          {authPolicySummary && (
            <div className="p-3.5 rounded-xl bg-[#080C14] border border-slate-800/80 text-[11px] text-slate-400 leading-relaxed">
              <span className="text-slate-200 font-semibold">Authorization Policy: </span>
              {authPolicySummary}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
