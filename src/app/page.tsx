"use client";

import React from "react";
import { DashboardProvider, useDashboard } from "@/context/DashboardContext";
import { LeftSidebar } from "@/components/sidebar/LeftSidebar";
import { TopBar } from "@/components/header/TopBar";
import { RightSidebar } from "@/components/right-sidebar/RightSidebar";
import { AuthGateView } from "@/components/auth/AuthGateView";

// Modals
import { GlobalSearchModal } from "@/components/modals/GlobalSearchModal";
import { AgentDetailModal } from "@/components/modals/AgentDetailModal";
import { QuickActionModal } from "@/components/modals/QuickActionModal";
import { NotificationsDrawer } from "@/components/modals/NotificationsDrawer";
import { SystemStatusModal } from "@/components/modals/SystemStatusModal";
import { ProjectDetailModal } from "@/components/modals/ProjectDetailModal";

// Views
import { HomeView } from "@/components/views/HomeView";
import { AIChatView } from "@/components/views/AIChatView";
import { AIAgentsView } from "@/components/views/AIAgentsView";
import { ModelsView } from "@/components/views/ModelsView";
import { KnowledgeBaseView } from "@/components/views/KnowledgeBaseView";
import { AutomationView } from "@/components/views/AutomationView";
import { ProjectsView } from "@/components/views/ProjectsView";
import { TeamAccessView } from "@/components/views/TeamAccessView";
import { AnalyticsView } from "@/components/views/AnalyticsView";
import { SettingsView } from "@/components/views/SettingsView";

function DashboardContent() {
  const { activeTab, authLoading, currentUser } = useDashboard();

  if (authLoading || !currentUser) {
    return <AuthGateView />;
  }

  const renderActiveView = () => {
    switch (activeTab) {
      case "home":
        return <HomeView />;
      case "chat":
        return <AIChatView />;
      case "agents":
        return <AIAgentsView />;
      case "models":
        return <ModelsView />;
      case "knowledge":
        return <KnowledgeBaseView />;
      case "automation":
        return <AutomationView />;
      case "projects":
        return <ProjectsView />;
      case "team":
        return <TeamAccessView />;
      case "analytics":
        return <AnalyticsView />;
      case "settings":
        return <SettingsView />;
      default:
        return <HomeView />;
    }
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[#080C14] text-slate-100">
      {/* 1. Left Sidebar Navigation */}
      <LeftSidebar />

      {/* 2. Center Main Work Area */}
      <div className="flex flex-col flex-1 min-w-0 h-full overflow-hidden">
        {/* Top Header Bar */}
        <TopBar />

        {/* Viewport Content Scrollable Area */}
        <main className="flex-1 overflow-y-auto p-4 md:p-6 lg:p-8 bg-gradient-to-b from-[#080C14] via-[#0A0F1D] to-[#070B16]">
          {renderActiveView()}
        </main>
      </div>

      {/* 3. Right Sidebar Telemetry & System Status */}
      <RightSidebar />

      {/* 4. Global Interactive Modals & Drawers */}
      <GlobalSearchModal />
      <AgentDetailModal />
      <QuickActionModal />
      <NotificationsDrawer />
      <SystemStatusModal />
      <ProjectDetailModal />
    </div>
  );
}

export default function Page() {
  return (
    <DashboardProvider>
      <DashboardContent />
    </DashboardProvider>
  );
}
