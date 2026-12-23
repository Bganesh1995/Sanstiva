"use client";

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  ReactNode,
} from "react";
import {
  NavigationTab,
  AIAgent,
  QuickActionItem,
  ChatMessage,
  ClusterHealth,
} from "@/types/dashboard";
import type {
  InferenceRunTelemetry,
  ModelBenchmarkSummary,
  ModelRegistryEntry,
  SchedulerRuntimeStatus,
  SyncVaultSummary,
} from "@/lib/models/types";
import type {
  BenchmarkCaseDefinition,
  BenchmarkCaseResultRecord,
  BenchmarkJobRecord,
  ModelApprovalHistoryRecord,
  ModelCapabilityProfileRecord,
  RoutableTaskCategory,
} from "@/lib/benchmarks/types";
import type {
  CategoryThresholdRule,
  RoutingDecisionRecord,
  RoutingPolicyRecord,
  RoutingRankingWeights,
} from "@/lib/routing/types";
import type {
  AuthenticatedEmployee,
  GrantPermission,
  ResourceGrantRecord,
  ResourceType,
  ResourceVisibility,
} from "@/lib/auth/types";
import type {
  ConversationRecord,
  PersistedMessageRecord,
  ProjectRecord,
  ProjectStatus,
  TaskEventRecord,
  TaskRecord,
  TaskStatus,
} from "@/lib/persistence/types";
import type {
  CoordinationEventRecord,
  CoordinationRunRecord,
  CoordinationSubtaskRecord,
} from "@/lib/coordination/types";
import type {
  PromptRoleKey,
  PromptTemplateSummary,
  PromptTemplateVersionRecord,
} from "@/lib/prompts/types";
import type { TokenReservationRecord } from "@/lib/tokens/budgetManager";
import type {
  DocumentCitation,
  DocumentRecord,
  KnowledgeClusterHealth,
} from "@/lib/documents/types";
import type {
  AgentDefinitionRecord,
  AgentTaskJobRecord,
  AgentTaskStepRecord,
  AgentToolCallRecord,
  AgentWorkerHeartbeat,
  ReportDraftRecord,
} from "@/lib/agents/types";

export interface LastContextTelemetry {
  promptRole: string;
  promptVersion: number;
  tokenizerSource: string;
  tokenizerExact: boolean;
  inputTokens: number;
  inputBudget: number;
  reservedOutput: number;
  outputLimit: number;
  summarizedCount: number;
  taskBudgetRemaining?: number;
  routingDecisionId?: string | null;
  routingPolicyVersion?: number | null;
  taskCategory?: string | null;
  fallbackUsed?: boolean;
}

interface DevEmployeeInfo {
  id: string;
  email: string;
  displayName: string;
  role: "employee" | "admin";
  department: string;
  groups: string[];
}

interface DirectoryEmployeeItem {
  id: string;
  displayName: string;
  department: string;
  groups: string[];
}

interface SessionApiPayload {
  authenticated?: boolean;
  authMode?: "oidc" | "dev";
  devAuthEnabled?: boolean;
  devEmployees?: DevEmployeeInfo[];
  employee?: AuthenticatedEmployee;
  csrfToken?: string | null;
  expiresAt?: string;
  policy?: {
    version: string;
    summary: string;
    adminBypassPrivateResources: boolean;
  };
  error?: string;
}

interface ModelsApiResponse {
  databaseReady?: boolean;
  models?: ModelRegistryEntry[];
  readiness?: ClusterHealth;
  scheduler?: SchedulerRuntimeStatus;
  recentRuns?: InferenceRunTelemetry[];
  routingPolicy?: RoutingPolicyRecord;
  benchmarkJobs?: BenchmarkJobRecord[];
  error?: string;
}

interface BenchmarkResult {
  ok: boolean;
  error?: string;
  benchmark?: ModelBenchmarkSummary;
}

interface DashboardContextType {
  authLoading: boolean;
  authMode: "oidc" | "dev" | null;
  devAuthEnabled: boolean;
  devEmployees: DevEmployeeInfo[];
  authError: string | null;
  currentUser: AuthenticatedEmployee | null;
  csrfToken: string | null;
  authPolicySummary: string | null;
  refreshSession: () => Promise<void>;
  loginDevEmployee: (employeeId: string) => Promise<void>;
  logout: () => Promise<void>;
  authorizedFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

  activeTab: NavigationTab;
  setActiveTab: (tab: NavigationTab) => void;
  models: ModelRegistryEntry[];
  modelsLoading: boolean;
  modelsError: string | null;
  selectedModel: ModelRegistryEntry | null;
  setSelectedModel: (model: ModelRegistryEntry) => void;
  isAutoModelRouting: boolean;
  setIsAutoModelRouting: (auto: boolean) => void;
  schedulerStatus: SchedulerRuntimeStatus | null;
  recentRuns: InferenceRunTelemetry[];
  benchmarkDatasets: Array<{
    version: string;
    name: string;
    description: string;
    checksumSha256: string;
    isActive: boolean;
    devCount: number;
    heldOutCount: number;
    createdAt: string;
  }>;
  benchmarkJobs: BenchmarkJobRecord[];
  capabilityProfiles: ModelCapabilityProfileRecord[];
  modelApprovalHistory: ModelApprovalHistoryRecord[];
  activeRoutingPolicy: RoutingPolicyRecord | null;
  routingPolicies: RoutingPolicyRecord[];
  routingDecisions: RoutingDecisionRecord[];
  refreshBenchmarksAndRouting: () => Promise<void>;
  enqueueFullBenchmark: (
    modelId: string,
    splitMode?: "held_out" | "all"
  ) => Promise<{ ok: boolean; job?: BenchmarkJobRecord; profileId?: string; error?: string }>;
  cancelBenchmarkJobItem: (jobId: number) => Promise<{ ok: boolean; error?: string }>;
  fetchCapabilityProfileDetail: (profileId: string) => Promise<{
    ok: boolean;
    profile?: ModelCapabilityProfileRecord;
    job?: BenchmarkJobRecord | null;
    results?: BenchmarkCaseResultRecord[];
    error?: string;
  }>;
  fetchBenchmarkDatasetCases: () => Promise<{
    ok: boolean;
    cases?: BenchmarkCaseDefinition[];
    error?: string;
  }>;
  reviewCapabilityProfileItem: (
    modelId: string,
    payload: {
      profileId: string;
      humanReviewStatus: "approved" | "rejected" | "needs_changes";
      reviewNotes?: string;
      caseVerdicts?: Array<{ resultId: number; verdict: "approved" | "rejected" }>;
    }
  ) => Promise<{ ok: boolean; profile?: ModelCapabilityProfileRecord; error?: string }>;
  updateModelActivation: (
    modelId: string,
    payload: {
      action: "approve" | "restrict" | "disable" | "rollback";
      profileId?: string;
      approvedCategories?: RoutableTaskCategory[];
      reason?: string;
    }
  ) => Promise<{ ok: boolean; state?: string; error?: string }>;
  updateModelConfig: (
    modelId: string,
    payload: {
      endpointUrl?: string | null;
      configuredContextLimit?: number;
      dataLocationPolicy?: "local_only" | "private_network";
      hardwareTier?: string;
    }
  ) => Promise<{ ok: boolean; markedStale?: boolean; error?: string }>;
  syncModelsVault: () => Promise<{
    ok: boolean;
    summary?: SyncVaultSummary;
    error?: string;
  }>;
  removeModelEntry: (
    modelId: string,
    deleteFile?: boolean
  ) => Promise<{ ok: boolean; deletedFile?: boolean; error?: string }>;
  saveRoutingPolicy: (payload: {
    policyName: string;
    description: string;
    categoryThresholds: Record<RoutableTaskCategory, CategoryThresholdRule>;
    rankingWeights: RoutingRankingWeights;
    fallbackEnabled: boolean;
  }) => Promise<{ ok: boolean; policy?: RoutingPolicyRecord; error?: string }>;
  rollbackRoutingPolicyVersion: (
    targetVersion?: number
  ) => Promise<{ ok: boolean; policy?: RoutingPolicyRecord; error?: string }>;
  isModelDropdownOpen: boolean;
  setIsModelDropdownOpen: (open: boolean) => void;
  isSearchOpen: boolean;
  setIsSearchOpen: (open: boolean) => void;
  isNotificationsOpen: boolean;
  setIsNotificationsOpen: (open: boolean) => void;
  isHelpOpen: boolean;
  setIsHelpOpen: (open: boolean) => void;
  selectedAgent: AIAgent | null;
  setSelectedAgent: (agent: AIAgent | null) => void;
  activeQuickAction: QuickActionItem | null;
  setActiveQuickAction: (action: QuickActionItem | null) => void;
  selectedProject: ProjectRecord | null;
  setSelectedProject: (project: ProjectRecord | null) => void;
  isSystemStatusOpen: boolean;
  setIsSystemStatusOpen: (open: boolean) => void;
  isMobileSidebarOpen: boolean;
  setIsMobileSidebarOpen: (open: boolean) => void;
  promptInputValue: string;
  setPromptInputValue: (val: string) => void;

  chatMessages: ChatMessage[];
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  activeConversation: ConversationRecord | null;
  activeConversationGrants: ResourceGrantRecord[];
  conversationsLoading: boolean;
  refreshConversations: () => Promise<void>;
  selectConversation: (conversationId: string) => Promise<{ ok: boolean; error?: string }>;
  startDraftConversation: () => void;
  updateConversationMeta: (
    conversationId: string,
    updates: { title?: string; visibility?: ResourceVisibility; department?: string }
  ) => Promise<{ ok: boolean; error?: string }>;
  deleteConversationById: (
    conversationId: string
  ) => Promise<{ ok: boolean; error?: string }>;

  tasks: TaskRecord[];
  tasksLoading: boolean;
  employeeDirectory: DirectoryEmployeeItem[];
  promptTemplates: PromptTemplateSummary[];
  selectedPromptRole: PromptRoleKey;
  setSelectedPromptRole: (role: PromptRoleKey) => void;
  linkedTaskId: string | null;
  setLinkedTaskId: (taskId: string | null) => void;
  lastContextMeta: LastContextTelemetry | null;
  refreshPrompts: () => Promise<void>;
  fetchPromptVersions: (roleKey: PromptRoleKey) => Promise<{
    ok: boolean;
    versions?: PromptTemplateVersionRecord[];
    error?: string;
  }>;
  createNewPromptVersion: (input: {
    roleKey: PromptRoleKey;
    systemInstructions: string;
    changeNotes?: string;
    publishImmediately?: boolean;
  }) => Promise<{ ok: boolean; error?: string }>;
  publishExistingPromptVersion: (
    roleKey: PromptRoleKey,
    version: number
  ) => Promise<{ ok: boolean; error?: string }>;
  projects: ProjectRecord[];
  projectsLoading: boolean;
  refreshProjects: () => Promise<void>;
  createProjectItem: (input: {
    name: string;
    description?: string;
    status?: ProjectStatus;
    visibility?: ResourceVisibility;
    department?: string | null;
    targetDate?: string | null;
    organizationType?: "internal" | "client";
    clientOrgName?: string | null;
  }) => Promise<{ ok: boolean; project?: ProjectRecord; error?: string }>;
  updateProjectItem: (
    projectId: string,
    updates: {
      name?: string;
      description?: string;
      status?: ProjectStatus;
      visibility?: ResourceVisibility;
      department?: string | null;
      targetDate?: string | null;
    }
  ) => Promise<{ ok: boolean; project?: ProjectRecord; error?: string }>;
  deleteProjectItem: (projectId: string) => Promise<{ ok: boolean; error?: string }>;
  fetchProjectDetail: (projectId: string) => Promise<{
    ok: boolean;
    project?: ProjectRecord;
    tasks?: TaskRecord[];
    grants?: ResourceGrantRecord[];
    error?: string;
  }>;

  coordinationRuns: CoordinationRunRecord[];
  coordinationLoading: boolean;
  refreshCoordinationRuns: () => Promise<void>;
  submitCoordinationRun: (input: {
    prompt: string;
    maxTotalTokens?: number;
    maxSteps?: number;
    maxDurationMs?: number;
  }) => Promise<{
    ok: boolean;
    run?: CoordinationRunRecord;
    subtasks?: CoordinationSubtaskRecord[];
    error?: string;
  }>;
  fetchCoordinationRunDetail: (runId: string) => Promise<{
    ok: boolean;
    run?: CoordinationRunRecord;
    subtasks?: CoordinationSubtaskRecord[];
    events?: CoordinationEventRecord[];
    drafts?: ReportDraftRecord[];
    error?: string;
  }>;
  respondCoordinationClarification: (
    runId: string,
    answer: string
  ) => Promise<{
    ok: boolean;
    run?: CoordinationRunRecord;
    subtasks?: CoordinationSubtaskRecord[];
    error?: string;
  }>;
  cancelCoordinationRunItem: (runId: string) => Promise<{
    ok: boolean;
    run?: CoordinationRunRecord;
    subtasks?: CoordinationSubtaskRecord[];
    error?: string;
  }>;

  refreshTasks: () => Promise<void>;
  agentDefinitions: AgentDefinitionRecord[];
  agentWorkerStatus: AgentWorkerHeartbeat | null;
  privateReportDrafts: ReportDraftRecord[];
  selectedDispatchAgentId: string;
  setSelectedDispatchAgentId: (agentId: string) => void;
  refreshAgentsAndDrafts: () => Promise<void>;
  fetchTaskDetail: (taskId: string) => Promise<{
    ok: boolean;
    task?: TaskRecord;
    job?: AgentTaskJobRecord | null;
    steps?: AgentTaskStepRecord[];
    toolCalls?: AgentToolCallRecord[];
    drafts?: ReportDraftRecord[];
    events?: TaskEventRecord[];
    reservations?: TokenReservationRecord[];
    grants?: ResourceGrantRecord[];
    error?: string;
  }>;
  createTaskItem: (input: {
    title: string;
    description?: string;
    visibility?: ResourceVisibility;
    conversationId?: string | null;
    projectId?: string | null;
    dueDate?: string | null;
    assignedAgent?: string | null;
    agentId?: string;
    modelId?: string | null;
    executionMode?: "manual" | "durable_worker";
    approvalRequired?: boolean;
    maxTotalTokens?: number;
    maxSteps?: number;
    maxDurationMs?: number;
  }) => Promise<{ ok: boolean; task?: TaskRecord; error?: string }>;
  approveTaskItem: (taskId: string) => Promise<{ ok: boolean; error?: string }>;
  cancelTaskItem: (taskId: string) => Promise<{ ok: boolean; error?: string }>;
  retryTaskItem: (
    taskId: string,
    agentId?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  updateTaskItem: (
    taskId: string,
    updates: {
      title?: string;
      description?: string;
      status?: TaskStatus;
      visibility?: ResourceVisibility;
      projectId?: string | null;
      dueDate?: string | null;
    }
  ) => Promise<{ ok: boolean; task?: TaskRecord; error?: string }>;
  appendTaskEventItem: (
    taskId: string,
    eventType: string,
    payload?: Record<string, unknown>
  ) => Promise<{ ok: boolean; event?: TaskEventRecord; error?: string }>;
  deleteTaskItem: (taskId: string) => Promise<{ ok: boolean; error?: string }>;
  addResourceGrant: (
    resourceType: ResourceType,
    resourceId: string,
    grant: {
      granteeType: "employee" | "group" | "department";
      granteeId: string;
      permission: GrantPermission;
    }
  ) => Promise<{ ok: boolean; error?: string }>;
  removeResourceGrantItem: (
    resourceType: ResourceType,
    resourceId: string,
    grantId: number
  ) => Promise<{ ok: boolean; error?: string }>;

  isStreaming: boolean;
  clusterHealth: ClusterHealth;
  totalTokensGenerated: number;
  documents: DocumentRecord[];
  documentsLoading: boolean;
  knowledgeHealth: KnowledgeClusterHealth | null;
  useKnowledgeGrounding: boolean;
  setUseKnowledgeGrounding: (enabled: boolean) => void;
  selectedKnowledgeDocIds: string[];
  setSelectedKnowledgeDocIds: (docIds: string[]) => void;
  refreshDocuments: () => Promise<void>;
  refreshClusterHealth: () => Promise<void>;
  refreshModels: () => Promise<void>;
  runModelBenchmark: (modelId: string) => Promise<BenchmarkResult>;
  cancelGeneration: () => void;
  sendChatMessage: (
    content: string,
    modelId?: string,
    agentName?: string,
    options?: {
      forceNewConversation?: boolean;
      promptRole?: PromptRoleKey;
      taskId?: string | null;
      autoRoute?: boolean;
      useKnowledgeBase?: boolean;
      documentIds?: string[];
    }
  ) => Promise<void>;
  executePromptFromDashboard: (prompt: string, agentName?: string) => void;
}

const DashboardContext = createContext<DashboardContextType | undefined>(undefined);

function buildWelcomeMessage(user?: AuthenticatedEmployee | null): ChatMessage {
  const greetingName = user ? user.displayName : "Employee";
  return {
    id: "msg-welcome",
    role: "assistant",
    content: `Hello ${greetingName}! I am Sanctiva AI, connected to your persistent PostgreSQL workspace and local llama.cpp inference scheduler.`,
    timestamp: "Ready",
  };
}

function mapPersistedMessages(
  rows: PersistedMessageRecord[]
): ChatMessage[] {
  return rows.map((row) => ({
    id: row.id,
    role: row.role,
    content: row.content,
    timestamp: new Date(row.createdAt).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    }),
    model: row.modelId ?? undefined,
    isError: row.isError,
    citations: row.citations ?? null,
  }));
}

function decodeCitationsHeader(b64: string | null): DocumentCitation[] | null {
  if (!b64) return null;
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    const json = new TextDecoder("utf-8").decode(bytes);
    const parsed = JSON.parse(json) as unknown;
    return Array.isArray(parsed) ? (parsed as DocumentCitation[]) : null;
  } catch {
    return null;
  }
}

function readCsrfCookieFromDocument(): string | null {
  if (typeof document === "undefined") return null;
  const parts = document.cookie.split(";").map((s) => s.trim());
  const match = parts.find((p) => p.startsWith("sanctiva_csrf="));
  if (!match) return null;
  const val = match.slice("sanctiva_csrf=".length).trim();
  return val ? decodeURIComponent(val) : null;
}

export const DashboardProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"oidc" | "dev" | null>(null);
  const [devAuthEnabled, setDevAuthEnabled] = useState(false);
  const [devEmployees, setDevEmployees] = useState<DevEmployeeInfo[]>([]);
  const [authError, setAuthError] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<AuthenticatedEmployee | null>(null);
  const [csrfToken, setCsrfToken] = useState<string | null>(null);
  const [authPolicySummary, setAuthPolicySummary] = useState<string | null>(null);

  const csrfTokenRef = useRef<string | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavigationTab>("home");

  const [models, setModels] = useState<ModelRegistryEntry[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [selectedModelId, setSelectedModelId] = useState<string | null>(null);
  const [isAutoModelRouting, setIsAutoModelRouting] = useState<boolean>(true);
  const [schedulerStatus, setSchedulerStatus] = useState<SchedulerRuntimeStatus | null>(null);
  const [recentRuns, setRecentRuns] = useState<InferenceRunTelemetry[]>([]);
  const [benchmarkDatasets, setBenchmarkDatasets] = useState<
    DashboardContextType["benchmarkDatasets"]
  >([]);
  const [benchmarkJobs, setBenchmarkJobs] = useState<BenchmarkJobRecord[]>([]);
  const [capabilityProfiles, setCapabilityProfiles] = useState<
    ModelCapabilityProfileRecord[]
  >([]);
  const [modelApprovalHistory, setModelApprovalHistory] = useState<
    ModelApprovalHistoryRecord[]
  >([]);
  const [activeRoutingPolicy, setActiveRoutingPolicy] =
    useState<RoutingPolicyRecord | null>(null);
  const [routingPolicies, setRoutingPolicies] = useState<RoutingPolicyRecord[]>([]);
  const [routingDecisions, setRoutingDecisions] = useState<
    RoutingDecisionRecord[]
  >([]);

  const [isModelDropdownOpen, setIsModelDropdownOpen] = useState(false);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState<AIAgent | null>(null);
  const [activeQuickAction, setActiveQuickAction] = useState<QuickActionItem | null>(null);
  const [selectedProject, setSelectedProject] = useState<ProjectRecord | null>(null);
  const [isSystemStatusOpen, setIsSystemStatusOpen] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);
  const [promptInputValue, setPromptInputValue] = useState("");
  const [isStreaming, setIsStreaming] = useState(false);
  const [totalTokensGenerated, setTotalTokensGenerated] = useState(0);

  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [activeConversationId, setActiveConversationIdState] = useState<string | null>(null);
  const [activeConversationGrants, setActiveConversationGrants] = useState<
    ResourceGrantRecord[]
  >([]);
  const [conversationsLoading, setConversationsLoading] = useState(false);

  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [projectsLoading, setProjectsLoading] = useState(false);
  const [coordinationRuns, setCoordinationRuns] = useState<CoordinationRunRecord[]>([]);
  const [coordinationLoading, setCoordinationLoading] = useState(false);
  const [employeeDirectory, setEmployeeDirectory] = useState<DirectoryEmployeeItem[]>([]);
  const [promptTemplates, setPromptTemplates] = useState<PromptTemplateSummary[]>([]);
  const [selectedPromptRole, setSelectedPromptRole] = useState<PromptRoleKey>("coordinator");
  const [linkedTaskId, setLinkedTaskId] = useState<string | null>(null);
  const [lastContextMeta, setLastContextMeta] = useState<LastContextTelemetry | null>(null);
  const [documents, setDocuments] = useState<DocumentRecord[]>([]);
  const [documentsLoading, setDocumentsLoading] = useState(false);
  const [knowledgeHealth, setKnowledgeHealth] =
    useState<KnowledgeClusterHealth | null>(null);
  const [useKnowledgeGrounding, setUseKnowledgeGrounding] = useState(false);
  const [selectedKnowledgeDocIds, setSelectedKnowledgeDocIds] = useState<
    string[]
  >([]);
  const [agentDefinitions, setAgentDefinitions] = useState<AgentDefinitionRecord[]>([]);
  const [agentWorkerStatus, setAgentWorkerStatus] =
    useState<AgentWorkerHeartbeat | null>(null);
  const [privateReportDrafts, setPrivateReportDrafts] = useState<
    ReportDraftRecord[]
  >([]);
  const [selectedDispatchAgentId, setSelectedDispatchAgentId] = useState<string>(
    "knowledge-analyst"
  );

  const abortControllerRef = useRef<AbortController | null>(null);

  const [clusterHealth, setClusterHealth] = useState<ClusterHealth>({
    status: "checking",
    ready: false,
    provider: "llama.cpp",
    latencyMs: 0,
    loadedModels: [],
    activeModel: null,
    message: "Checking local llama.cpp server readiness...",
  });

  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([
    buildWelcomeMessage(null),
  ]);

  const setActiveConversationId = useCallback((id: string | null) => {
    activeConversationIdRef.current = id;
    setActiveConversationIdState(id);
  }, []);

  const clearAuthenticatedWorkspaceState = useCallback(
    (nextUser: AuthenticatedEmployee | null = null) => {
      setModels([]);
      setModelsError(null);
      setSelectedModelId(null);
      setIsAutoModelRouting(true);
      setSchedulerStatus(null);
      setRecentRuns([]);
      setBenchmarkDatasets([]);
      setBenchmarkJobs([]);
      setCapabilityProfiles([]);
      setModelApprovalHistory([]);
      setActiveRoutingPolicy(null);
      setRoutingPolicies([]);
      setRoutingDecisions([]);
      setTotalTokensGenerated(0);
      setConversations([]);
      setActiveConversationId(null);
      setActiveConversationGrants([]);
      setTasks([]);
      setProjects([]);
      setCoordinationRuns([]);
      setSelectedProject(null);
      setEmployeeDirectory([]);
      setPromptTemplates([]);
      setLinkedTaskId(null);
      setLastContextMeta(null);
      setDocuments([]);
      setKnowledgeHealth(null);
      setUseKnowledgeGrounding(false);
      setSelectedKnowledgeDocIds([]);
      setAgentDefinitions([]);
      setAgentWorkerStatus(null);
      setPrivateReportDrafts([]);
      setChatMessages([buildWelcomeMessage(nextUser)]);
    },
    [setActiveConversationId]
  );

  const authorizedFetch = useCallback(
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const headers = new Headers(init?.headers ?? {});
      const method = (init?.method ?? "GET").toUpperCase();
      if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        const token = csrfTokenRef.current ?? readCsrfCookieFromDocument();
        if (token && !headers.has("X-Sanctiva-CSRF")) {
          headers.set("X-Sanctiva-CSRF", token);
        }
      }

      const response = await fetch(input, {
        ...init,
        headers,
        cache: init?.cache ?? "no-store",
      });

      if (response.status === 401) {
        csrfTokenRef.current = null;
        setCsrfToken(null);
        setCurrentUser(null);
        clearAuthenticatedWorkspaceState(null);
      }

      return response;
    },
    [clearAuthenticatedWorkspaceState]
  );

  const refreshSession = useCallback(async () => {
    setAuthLoading(true);
    try {
      const res = await fetch("/api/auth/session", { cache: "no-store" });
      const data = (await res.json()) as SessionApiPayload;

      if (data.authMode) {
        setAuthMode(data.authMode);
      }
      setDevAuthEnabled(Boolean(data.devAuthEnabled));
      setDevEmployees(Array.isArray(data.devEmployees) ? data.devEmployees : []);
      if (data.policy?.summary) {
        setAuthPolicySummary(data.policy.summary);
      }

      if (!res.ok || !data.authenticated || !data.employee) {
        csrfTokenRef.current = null;
        setCsrfToken(null);
        setCurrentUser(null);
        if (res.status !== 401 && data.error) {
          setAuthError(data.error);
        } else {
          setAuthError(null);
        }
        clearAuthenticatedWorkspaceState(null);
        return;
      }

      const nextCsrf = data.csrfToken ?? readCsrfCookieFromDocument();
      csrfTokenRef.current = nextCsrf;
      setCsrfToken(nextCsrf);
      setCurrentUser(data.employee);
      setAuthError(null);
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Network error";
      setAuthError(`Unable to verify Sanctiva session: ${detail}`);
      csrfTokenRef.current = null;
      setCsrfToken(null);
      setCurrentUser(null);
    } finally {
      setAuthLoading(false);
    }
  }, [clearAuthenticatedWorkspaceState]);

  const loginDevEmployee = useCallback(
    async (employeeId: string) => {
      setAuthError(null);
      try {
        const res = await fetch("/api/auth/dev/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ employeeId }),
        });
        const data = (await res.json()) as SessionApiPayload;
        if (!res.ok || !data.authenticated || !data.employee) {
          setAuthError(data.error || `Sign in failed (HTTP ${res.status}).`);
          return;
        }

        const nextCsrf = data.csrfToken ?? readCsrfCookieFromDocument();
        csrfTokenRef.current = nextCsrf;
        setCsrfToken(nextCsrf);
        clearAuthenticatedWorkspaceState(data.employee);
        setCurrentUser(data.employee);
        setActiveTab("home");
      } catch (err) {
        const detail = err instanceof Error ? err.message : "Network error";
        setAuthError(`Sign in failed: ${detail}`);
      }
    },
    [clearAuthenticatedWorkspaceState]
  );

  const logout = useCallback(async () => {
    try {
      await authorizedFetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Clear local session state regardless of network hiccup
    }
    csrfTokenRef.current = null;
    setCsrfToken(null);
    setCurrentUser(null);
    clearAuthenticatedWorkspaceState(null);
    await refreshSession();
  }, [authorizedFetch, clearAuthenticatedWorkspaceState, refreshSession]);

  const selectedModel =
    models.find((m) => m.id === selectedModelId) ??
    models.find((m) => m.loaded && m.healthy) ??
    models.find((m) => m.isDefaultConfigured) ??
    models[0] ??
    null;

  const setSelectedModel = useCallback((model: ModelRegistryEntry) => {
    setIsAutoModelRouting(false);
    setSelectedModelId(model.id);
  }, []);

  const refreshClusterHealth = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await authorizedFetch("/api/models/health", { cache: "no-store" });
      if (res.ok) {
        const data = (await res.json()) as ClusterHealth;
        setClusterHealth(data);
        if (data.scheduler) {
          setSchedulerStatus(data.scheduler);
        }
      } else {
        setClusterHealth((prev) => ({
          ...prev,
          status: "error",
          ready: false,
          message: `Health probe failed with HTTP ${res.status}`,
        }));
      }
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Network error";
      setClusterHealth((prev) => ({
        ...prev,
        status: "offline",
        ready: false,
        message: `Could not reach Sanctiva health endpoint: ${detail}`,
      }));
    }
  }, [authorizedFetch, currentUser]);

  const refreshModels = useCallback(async () => {
    if (!currentUser) return;
    setModelsLoading(true);
    try {
      const res = await authorizedFetch("/api/models", { cache: "no-store" });
      const data = (await res.json()) as ModelsApiResponse;

      if (!res.ok || !data.databaseReady || !Array.isArray(data.models)) {
        setModelsError(
          data.error || `Failed to load persistent model registry (HTTP ${res.status}).`
        );
        return;
      }

      setModelsError(null);
      setModels(data.models);
      if (data.readiness) {
        setClusterHealth(data.readiness);
      }
      if (data.scheduler) {
        setSchedulerStatus(data.scheduler);
      }
      if (Array.isArray(data.recentRuns)) {
        setRecentRuns(data.recentRuns);
        const reportedTotal = data.recentRuns.reduce(
          (acc, run) => acc + (run.completionTokens ?? 0),
          0
        );
        setTotalTokensGenerated(reportedTotal);
      }
      if (data.routingPolicy) {
        setActiveRoutingPolicy(data.routingPolicy);
      }
      if (Array.isArray(data.benchmarkJobs)) {
        setBenchmarkJobs(data.benchmarkJobs);
      }

      setSelectedModelId((prevId) => {
        if (prevId && data.models?.some((m) => m.id === prevId)) {
          return prevId;
        }
        const preferred =
          data.models?.find((m) => m.loaded && m.healthy) ??
          data.models?.find((m) => m.isDefaultConfigured) ??
          data.models?.[0];
        return preferred ? preferred.id : null;
      });
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Network error";
      setModelsError(`Unable to query /api/models: ${detail}`);
    } finally {
      setModelsLoading(false);
    }
  }, [authorizedFetch, currentUser]);

  const selectConversation = useCallback(
    async (conversationId: string): Promise<{ ok: boolean; error?: string }> => {
      if (!currentUser) return { ok: false, error: "Not authenticated." };
      try {
        const res = await authorizedFetch(`/api/conversations/${conversationId}`);
        const data = (await res.json()) as {
          conversation?: ConversationRecord;
          messages?: PersistedMessageRecord[];
          grants?: ResourceGrantRecord[];
          error?: string;
        };

        if (!res.ok || !data.conversation) {
          return {
            ok: false,
            error: data.error || `Failed to open conversation (HTTP ${res.status}).`,
          };
        }

        setActiveConversationId(data.conversation.id);
        setActiveConversationGrants(Array.isArray(data.grants) ? data.grants : []);
        const mapped = mapPersistedMessages(data.messages ?? []);
        setChatMessages(
          mapped.length > 0 ? mapped : [buildWelcomeMessage(currentUser)]
        );
        return { ok: true };
      } catch (err) {
        const detail = err instanceof Error ? err.message : "Network error";
        return { ok: false, error: detail };
      }
    },
    [authorizedFetch, currentUser, setActiveConversationId]
  );

  const refreshConversations = useCallback(async () => {
    if (!currentUser) return;
    setConversationsLoading(true);
    try {
      const res = await authorizedFetch("/api/conversations");
      const data = (await res.json()) as {
        conversations?: ConversationRecord[];
      };
      if (res.ok && Array.isArray(data.conversations)) {
        setConversations(data.conversations);
        const currentId = activeConversationIdRef.current;
        if (
          currentId &&
          !data.conversations.some((c) => c.id === currentId)
        ) {
          setActiveConversationId(null);
          setActiveConversationGrants([]);
          setChatMessages([buildWelcomeMessage(currentUser)]);
        } else if (!currentId && data.conversations.length > 0) {
          await selectConversation(data.conversations[0].id);
        }
      }
    } finally {
      setConversationsLoading(false);
    }
  }, [
    authorizedFetch,
    currentUser,
    selectConversation,
    setActiveConversationId,
  ]);

  const startDraftConversation = useCallback(() => {
    setActiveConversationId(null);
    setActiveConversationGrants([]);
    setChatMessages([buildWelcomeMessage(currentUser)]);
  }, [currentUser, setActiveConversationId]);

  const updateConversationMeta = useCallback(
    async (
      conversationId: string,
      updates: { title?: string; visibility?: ResourceVisibility; department?: string }
    ): Promise<{ ok: boolean; error?: string }> => {
      const res = await authorizedFetch(`/api/conversations/${conversationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await refreshConversations();
      if (activeConversationIdRef.current === conversationId) {
        await selectConversation(conversationId);
      }
      return { ok: true };
    },
    [authorizedFetch, refreshConversations, selectConversation]
  );

  const deleteConversationById = useCallback(
    async (conversationId: string): Promise<{ ok: boolean; error?: string }> => {
      const res = await authorizedFetch(`/api/conversations/${conversationId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      if (activeConversationIdRef.current === conversationId) {
        startDraftConversation();
      }
      await refreshConversations();
      return { ok: true };
    },
    [authorizedFetch, refreshConversations, startDraftConversation]
  );

  const refreshTasks = useCallback(async () => {
    if (!currentUser) return;
    setTasksLoading(true);
    try {
      const res = await authorizedFetch("/api/tasks");
      const data = (await res.json()) as {
        tasks?: TaskRecord[];
        worker?: AgentWorkerHeartbeat;
      };
      if (res.ok) {
        if (Array.isArray(data.tasks)) {
          setTasks(data.tasks);
        }
        if (data.worker) {
          setAgentWorkerStatus(data.worker);
        }
      }
    } finally {
      setTasksLoading(false);
    }
  }, [authorizedFetch, currentUser]);

  const refreshProjects = useCallback(async () => {
    if (!currentUser) return;
    setProjectsLoading(true);
    try {
      const res = await authorizedFetch("/api/projects");
      const data = (await res.json()) as { projects?: ProjectRecord[] };
      if (res.ok && Array.isArray(data.projects)) {
        setProjects(data.projects);
      }
    } finally {
      setProjectsLoading(false);
    }
  }, [authorizedFetch, currentUser]);

  const fetchProjectDetail = useCallback(
    async (projectId: string) => {
      const res = await authorizedFetch(`/api/projects/${projectId}`);
      const data = (await res.json()) as {
        project?: ProjectRecord;
        tasks?: TaskRecord[];
        grants?: ResourceGrantRecord[];
        error?: string;
      };
      if (!res.ok || !data.project) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        project: data.project,
        tasks: data.tasks ?? [],
        grants: data.grants ?? [],
      };
    },
    [authorizedFetch]
  );

  const createProjectItem = useCallback(
    async (input: {
      name: string;
      description?: string;
      status?: ProjectStatus;
      visibility?: ResourceVisibility;
      department?: string | null;
      targetDate?: string | null;
      organizationType?: "internal" | "client";
      clientOrgName?: string | null;
    }) => {
      const res = await authorizedFetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await res.json()) as {
        project?: ProjectRecord;
        error?: string;
      };
      if (!res.ok || !data.project) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await refreshProjects();
      return { ok: true, project: data.project };
    },
    [authorizedFetch, refreshProjects]
  );

  const updateProjectItem = useCallback(
    async (
      projectId: string,
      updates: {
        name?: string;
        description?: string;
        status?: ProjectStatus;
        visibility?: ResourceVisibility;
        department?: string | null;
        targetDate?: string | null;
      }
    ) => {
      const res = await authorizedFetch(`/api/projects/${projectId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const data = (await res.json()) as {
        project?: ProjectRecord;
        error?: string;
      };
      if (!res.ok || !data.project) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await Promise.all([refreshProjects(), refreshTasks()]);
      return { ok: true, project: data.project };
    },
    [authorizedFetch, refreshProjects, refreshTasks]
  );

  const deleteProjectItem = useCallback(
    async (projectId: string) => {
      const res = await authorizedFetch(`/api/projects/${projectId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await Promise.all([refreshProjects(), refreshTasks()]);
      return { ok: true };
    },
    [authorizedFetch, refreshProjects, refreshTasks]
  );

  const refreshCoordinationRuns = useCallback(async () => {
    if (!currentUser) return;
    setCoordinationLoading(true);
    try {
      const res = await authorizedFetch("/api/coordination");
      const data = (await res.json()) as {
        runs?: CoordinationRunRecord[];
        worker?: AgentWorkerHeartbeat;
        agents?: AgentDefinitionRecord[];
      };
      if (res.ok) {
        if (Array.isArray(data.runs)) {
          setCoordinationRuns(data.runs);
        }
        if (data.worker) {
          setAgentWorkerStatus(data.worker);
        }
        if (Array.isArray(data.agents)) {
          setAgentDefinitions(data.agents);
        }
      }
    } finally {
      setCoordinationLoading(false);
    }
  }, [authorizedFetch, currentUser]);

  const submitCoordinationRun = useCallback(
    async (input: {
      prompt: string;
      maxTotalTokens?: number;
      maxSteps?: number;
      maxDurationMs?: number;
    }) => {
      const res = await authorizedFetch("/api/coordination", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await res.json()) as {
        run?: CoordinationRunRecord;
        subtasks?: CoordinationSubtaskRecord[];
        error?: string;
      };
      await refreshCoordinationRuns();
      if (!res.ok) {
        return {
          ok: false,
          run: data.run,
          error: data.error || `HTTP ${res.status}`,
        };
      }
      return {
        ok: true,
        run: data.run,
        subtasks: data.subtasks ?? [],
      };
    },
    [authorizedFetch, refreshCoordinationRuns]
  );

  const fetchCoordinationRunDetail = useCallback(
    async (runId: string) => {
      const res = await authorizedFetch(`/api/coordination/${runId}`);
      const data = (await res.json()) as {
        run?: CoordinationRunRecord;
        subtasks?: CoordinationSubtaskRecord[];
        events?: CoordinationEventRecord[];
        drafts?: ReportDraftRecord[];
        error?: string;
      };
      if (!res.ok || !data.run) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        run: data.run,
        subtasks: data.subtasks ?? [],
        events: data.events ?? [],
        drafts: data.drafts ?? [],
      };
    },
    [authorizedFetch]
  );

  const respondCoordinationClarification = useCallback(
    async (runId: string, answer: string) => {
      const res = await authorizedFetch(`/api/coordination/${runId}/respond`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answer }),
      });
      const data = (await res.json()) as {
        run?: CoordinationRunRecord;
        subtasks?: CoordinationSubtaskRecord[];
        error?: string;
      };
      await refreshCoordinationRuns();
      if (!res.ok || !data.run) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        run: data.run,
        subtasks: data.subtasks ?? [],
      };
    },
    [authorizedFetch, refreshCoordinationRuns]
  );

  const cancelCoordinationRunItem = useCallback(
    async (runId: string) => {
      const res = await authorizedFetch(`/api/coordination/${runId}/cancel`, {
        method: "POST",
      });
      const data = (await res.json()) as {
        run?: CoordinationRunRecord;
        subtasks?: CoordinationSubtaskRecord[];
        error?: string;
      };
      await refreshCoordinationRuns();
      if (!res.ok || !data.run) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        run: data.run,
        subtasks: data.subtasks ?? [],
      };
    },
    [authorizedFetch, refreshCoordinationRuns]
  );

  const refreshAgentsAndDrafts = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await authorizedFetch("/api/agents");
      const data = (await res.json()) as {
        agents?: AgentDefinitionRecord[];
        worker?: AgentWorkerHeartbeat;
        drafts?: ReportDraftRecord[];
      };
      if (res.ok) {
        if (Array.isArray(data.agents)) {
          setAgentDefinitions(data.agents);
        }
        if (data.worker) {
          setAgentWorkerStatus(data.worker);
        }
        if (Array.isArray(data.drafts)) {
          setPrivateReportDrafts(data.drafts);
        }
      }
    } catch {
      // Non-critical agent registry load
    }
  }, [authorizedFetch, currentUser]);

  const refreshBenchmarksAndRouting = useCallback(async () => {
    if (!currentUser) return;
    try {
      const [benchRes, routeRes] = await Promise.all([
        authorizedFetch("/api/models/benchmarks"),
        authorizedFetch("/api/routing/policy"),
      ]);
      if (benchRes.ok) {
        const bData = (await benchRes.json()) as {
          datasets?: DashboardContextType["benchmarkDatasets"];
          jobs?: BenchmarkJobRecord[];
          profiles?: ModelCapabilityProfileRecord[];
          history?: ModelApprovalHistoryRecord[];
        };
        if (Array.isArray(bData.datasets)) setBenchmarkDatasets(bData.datasets);
        if (Array.isArray(bData.jobs)) setBenchmarkJobs(bData.jobs);
        if (Array.isArray(bData.profiles)) setCapabilityProfiles(bData.profiles);
        if (Array.isArray(bData.history)) setModelApprovalHistory(bData.history);
      }
      if (routeRes.ok) {
        const rData = (await routeRes.json()) as {
          activePolicy?: RoutingPolicyRecord;
          policies?: RoutingPolicyRecord[];
          decisions?: RoutingDecisionRecord[];
        };
        if (rData.activePolicy) setActiveRoutingPolicy(rData.activePolicy);
        if (Array.isArray(rData.policies)) setRoutingPolicies(rData.policies);
        if (Array.isArray(rData.decisions)) setRoutingDecisions(rData.decisions);
      }
    } catch {
      // Non-critical phase 9 dashboard hydration
    }
  }, [authorizedFetch, currentUser]);

  const enqueueFullBenchmark = useCallback(
    async (modelId: string, splitMode: "held_out" | "all" = "held_out") => {
      const res = await authorizedFetch("/api/models/benchmarks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modelId, splitMode }),
      });
      const data = (await res.json()) as {
        job?: BenchmarkJobRecord;
        profileId?: string;
        error?: string;
      };
      await Promise.all([refreshModels(), refreshBenchmarksAndRouting()]);
      if (!res.ok || !data.job) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, job: data.job, profileId: data.profileId };
    },
    [authorizedFetch, refreshBenchmarksAndRouting, refreshModels]
  );

  const cancelBenchmarkJobItem = useCallback(
    async (jobId: number) => {
      const res = await authorizedFetch(`/api/models/benchmarks/${jobId}/cancel`, {
        method: "POST",
      });
      const data = (await res.json()) as { error?: string };
      await Promise.all([refreshModels(), refreshBenchmarksAndRouting()]);
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true };
    },
    [authorizedFetch, refreshBenchmarksAndRouting, refreshModels]
  );

  const fetchCapabilityProfileDetail = useCallback(
    async (profileId: string) => {
      const res = await authorizedFetch(`/api/models/profiles/${profileId}`);
      const data = (await res.json()) as {
        profile?: ModelCapabilityProfileRecord;
        job?: BenchmarkJobRecord | null;
        results?: BenchmarkCaseResultRecord[];
        error?: string;
      };
      if (!res.ok || !data.profile) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        profile: data.profile,
        job: data.job ?? null,
        results: data.results ?? [],
      };
    },
    [authorizedFetch]
  );

  const fetchBenchmarkDatasetCases = useCallback(async () => {
    const res = await authorizedFetch("/api/models/benchmarks?includeCases=true");
    const data = (await res.json()) as {
      cases?: BenchmarkCaseDefinition[];
      error?: string;
    };
    if (!res.ok) {
      return { ok: false, error: data.error || `HTTP ${res.status}` };
    }
    return { ok: true, cases: data.cases ?? [] };
  }, [authorizedFetch]);

  const reviewCapabilityProfileItem = useCallback(
    async (
      modelId: string,
      payload: {
        profileId: string;
        humanReviewStatus: "approved" | "rejected" | "needs_changes";
        reviewNotes?: string;
        caseVerdicts?: Array<{ resultId: number; verdict: "approved" | "rejected" }>;
      }
    ) => {
      const res = await authorizedFetch(`/api/models/${modelId}/activation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "review_profile", ...payload }),
      });
      const data = (await res.json()) as {
        profile?: ModelCapabilityProfileRecord;
        error?: string;
      };
      await Promise.all([refreshModels(), refreshBenchmarksAndRouting()]);
      if (!res.ok || !data.profile) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, profile: data.profile };
    },
    [authorizedFetch, refreshBenchmarksAndRouting, refreshModels]
  );

  const updateModelActivation = useCallback(
    async (
      modelId: string,
      payload: {
        action: "approve" | "restrict" | "disable" | "rollback";
        profileId?: string;
        approvedCategories?: RoutableTaskCategory[];
        reason?: string;
      }
    ) => {
      const res = await authorizedFetch(`/api/models/${modelId}/activation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        state?: string;
        error?: string;
      };
      await Promise.all([refreshModels(), refreshBenchmarksAndRouting()]);
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, state: data.state };
    },
    [authorizedFetch, refreshBenchmarksAndRouting, refreshModels]
  );

  const updateModelConfig = useCallback(
    async (
      modelId: string,
      payload: {
        endpointUrl?: string | null;
        configuredContextLimit?: number;
        dataLocationPolicy?: "local_only" | "private_network";
        hardwareTier?: string;
      }
    ) => {
      const res = await authorizedFetch(`/api/models/${modelId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = (await res.json()) as {
        markedStale?: boolean;
        error?: string;
      };
      await Promise.all([refreshModels(), refreshBenchmarksAndRouting()]);
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, markedStale: Boolean(data.markedStale) };
    },
    [authorizedFetch, refreshBenchmarksAndRouting, refreshModels]
  );

  const syncModelsVault = useCallback(async () => {
    const res = await authorizedFetch("/api/models/sync", {
      method: "POST",
    });
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      summary?: SyncVaultSummary;
      models?: ModelRegistryEntry[];
      readiness?: ModelsApiResponse["readiness"];
      error?: string;
    } | null;
    if (!res.ok) {
      return { ok: false, error: data?.error || `HTTP ${res.status}` };
    }
    if (!data?.summary || !Array.isArray(data.models)) {
      return { ok: false, error: "Model Sync returned an incomplete response." };
    }
    setModels(data.models);
    setModelsError(null);
    if (data.readiness) setClusterHealth(data.readiness);
    const syncedModels = data.models;
    setSelectedModelId((prevId) => {
      if (syncedModels.some((model) => model.id === prevId)) return prevId;
      const preferred =
        syncedModels.find((model) => model.loaded && model.healthy) ??
        syncedModels.find((model) => model.isDefaultConfigured) ??
        syncedModels[0];
      return preferred?.id ?? null;
    });
    void refreshBenchmarksAndRouting();
    return { ok: true, summary: data.summary };
  }, [authorizedFetch, refreshBenchmarksAndRouting]);

  const removeModelEntry = useCallback(
    async (modelId: string, deleteFile = false) => {
      const res = await authorizedFetch(`/api/models/${modelId}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deleteFile }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        deletedFile?: boolean;
        error?: string;
      };
      await Promise.all([refreshModels(), refreshBenchmarksAndRouting()]);
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, deletedFile: Boolean(data.deletedFile) };
    },
    [authorizedFetch, refreshBenchmarksAndRouting, refreshModels]
  );

  const saveRoutingPolicy = useCallback(
    async (payload: {
      policyName: string;
      description: string;
      categoryThresholds: Record<RoutableTaskCategory, CategoryThresholdRule>;
      rankingWeights: RoutingRankingWeights;
      fallbackEnabled: boolean;
    }) => {
      const res = await authorizedFetch("/api/routing/policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "activate", ...payload }),
      });
      const data = (await res.json()) as {
        policy?: RoutingPolicyRecord;
        error?: string;
      };
      await refreshBenchmarksAndRouting();
      if (!res.ok || !data.policy) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, policy: data.policy };
    },
    [authorizedFetch, refreshBenchmarksAndRouting]
  );

  const rollbackRoutingPolicyVersion = useCallback(
    async (targetVersion?: number) => {
      const res = await authorizedFetch("/api/routing/policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "rollback", targetVersion }),
      });
      const data = (await res.json()) as {
        policy?: RoutingPolicyRecord;
        error?: string;
      };
      await refreshBenchmarksAndRouting();
      if (!res.ok || !data.policy) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, policy: data.policy };
    },
    [authorizedFetch, refreshBenchmarksAndRouting]
  );

  const refreshDirectory = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await authorizedFetch("/api/employees/directory");
      const data = (await res.json()) as { employees?: DirectoryEmployeeItem[] };
      if (res.ok && Array.isArray(data.employees)) {
        setEmployeeDirectory(data.employees);
      }
    } catch {
      // Non-critical directory fetch
    }
  }, [authorizedFetch, currentUser]);

  const refreshPrompts = useCallback(async () => {
    if (!currentUser) return;
    try {
      const res = await authorizedFetch("/api/prompts");
      const data = (await res.json()) as {
        templates?: PromptTemplateSummary[];
      };
      if (res.ok && Array.isArray(data.templates)) {
        setPromptTemplates(data.templates);
      }
    } catch {
      // Non-critical prompt listing fetch
    }
  }, [authorizedFetch, currentUser]);

  const refreshDocuments = useCallback(async () => {
    if (!currentUser) return;
    setDocumentsLoading(true);
    try {
      const res = await authorizedFetch("/api/documents");
      const data = (await res.json()) as {
        documents?: DocumentRecord[];
        health?: KnowledgeClusterHealth;
      };
      if (res.ok) {
        if (Array.isArray(data.documents)) {
          setDocuments(data.documents);
        }
        if (data.health) {
          setKnowledgeHealth(data.health);
        }
      }
    } catch {
      // Non-critical document inventory fetch
    } finally {
      setDocumentsLoading(false);
    }
  }, [authorizedFetch, currentUser]);

  const fetchPromptVersions = useCallback(
    async (roleKey: PromptRoleKey) => {
      const res = await authorizedFetch(`/api/prompts/${roleKey}/versions`);
      const data = (await res.json()) as {
        versions?: PromptTemplateVersionRecord[];
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, versions: data.versions ?? [] };
    },
    [authorizedFetch]
  );

  const createNewPromptVersion = useCallback(
    async (input: {
      roleKey: PromptRoleKey;
      systemInstructions: string;
      changeNotes?: string;
      publishImmediately?: boolean;
    }) => {
      const res = await authorizedFetch("/api/prompts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await res.json()) as {
        templates?: PromptTemplateSummary[];
        error?: string;
      };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      if (Array.isArray(data.templates)) {
        setPromptTemplates(data.templates);
      } else {
        await refreshPrompts();
      }
      return { ok: true };
    },
    [authorizedFetch, refreshPrompts]
  );

  const publishExistingPromptVersion = useCallback(
    async (roleKey: PromptRoleKey, version: number) => {
      const res = await authorizedFetch(`/api/prompts/${roleKey}/publish`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await refreshPrompts();
      return { ok: true };
    },
    [authorizedFetch, refreshPrompts]
  );

  const fetchTaskDetail = useCallback(
    async (taskId: string) => {
      const res = await authorizedFetch(`/api/tasks/${taskId}`);
      const data = (await res.json()) as {
        task?: TaskRecord;
        job?: AgentTaskJobRecord | null;
        steps?: AgentTaskStepRecord[];
        toolCalls?: AgentToolCallRecord[];
        drafts?: ReportDraftRecord[];
        events?: TaskEventRecord[];
        reservations?: TokenReservationRecord[];
        grants?: ResourceGrantRecord[];
        error?: string;
      };
      if (!res.ok || !data.task) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return {
        ok: true,
        task: data.task,
        job: data.job ?? null,
        steps: data.steps ?? [],
        toolCalls: data.toolCalls ?? [],
        drafts: data.drafts ?? [],
        events: data.events ?? [],
        reservations: data.reservations ?? [],
        grants: data.grants ?? [],
      };
    },
    [authorizedFetch]
  );

  const createTaskItem = useCallback(
    async (input: {
      title: string;
      description?: string;
      visibility?: ResourceVisibility;
      conversationId?: string | null;
      projectId?: string | null;
      dueDate?: string | null;
      assignedAgent?: string | null;
      agentId?: string;
      modelId?: string | null;
      executionMode?: "manual" | "durable_worker";
      approvalRequired?: boolean;
      maxTotalTokens?: number;
      maxSteps?: number;
      maxDurationMs?: number;
    }) => {
      const res = await authorizedFetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
      });
      const data = (await res.json()) as { task?: TaskRecord; error?: string };
      if (!res.ok || !data.task) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await Promise.all([refreshTasks(), refreshProjects()]);
      return { ok: true, task: data.task };
    },
    [authorizedFetch, refreshProjects, refreshTasks]
  );

  const approveTaskItem = useCallback(
    async (taskId: string) => {
      const res = await authorizedFetch(`/api/tasks/${taskId}/approve`, {
        method: "POST",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await Promise.all([refreshTasks(), refreshAgentsAndDrafts()]);
      return { ok: true };
    },
    [authorizedFetch, refreshAgentsAndDrafts, refreshTasks]
  );

  const cancelTaskItem = useCallback(
    async (taskId: string) => {
      const res = await authorizedFetch(`/api/tasks/${taskId}/cancel`, {
        method: "POST",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await refreshTasks();
      return { ok: true };
    },
    [authorizedFetch, refreshTasks]
  );

  const retryTaskItem = useCallback(
    async (taskId: string, agentId?: string) => {
      const res = await authorizedFetch(`/api/tasks/${taskId}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agentId }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await refreshTasks();
      return { ok: true };
    },
    [authorizedFetch, refreshTasks]
  );

  const updateTaskItem = useCallback(
    async (
      taskId: string,
      updates: {
        title?: string;
        description?: string;
        status?: TaskStatus;
        visibility?: ResourceVisibility;
        projectId?: string | null;
        dueDate?: string | null;
      }
    ) => {
      const res = await authorizedFetch(`/api/tasks/${taskId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updates),
      });
      const data = (await res.json()) as { task?: TaskRecord; error?: string };
      if (!res.ok || !data.task) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await Promise.all([refreshTasks(), refreshProjects()]);
      return { ok: true, task: data.task };
    },
    [authorizedFetch, refreshProjects, refreshTasks]
  );

  const appendTaskEventItem = useCallback(
    async (
      taskId: string,
      eventType: string,
      payload?: Record<string, unknown>
    ) => {
      const res = await authorizedFetch(`/api/tasks/${taskId}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventType, payload }),
      });
      const data = (await res.json()) as { event?: TaskEventRecord; error?: string };
      if (!res.ok || !data.event) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      return { ok: true, event: data.event };
    },
    [authorizedFetch]
  );

  const deleteTaskItem = useCallback(
    async (taskId: string) => {
      const res = await authorizedFetch(`/api/tasks/${taskId}`, {
        method: "DELETE",
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      await refreshTasks();
      return { ok: true };
    },
    [authorizedFetch, refreshTasks]
  );

  const addResourceGrant = useCallback(
    async (
      resourceType: ResourceType,
      resourceId: string,
      grant: {
        granteeType: "employee" | "group" | "department";
        granteeId: string;
        permission: GrantPermission;
      }
    ): Promise<{ ok: boolean; error?: string }> => {
      const segment =
        resourceType === "conversation"
          ? "conversations"
          : resourceType === "document"
            ? "documents"
            : resourceType === "project"
              ? "projects"
              : "tasks";
      const res = await authorizedFetch(`/api/${segment}/${resourceId}/grants`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(grant),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      if (
        resourceType === "conversation" &&
        activeConversationIdRef.current === resourceId
      ) {
        await selectConversation(resourceId);
      }
      return { ok: true };
    },
    [authorizedFetch, selectConversation]
  );

  const removeResourceGrantItem = useCallback(
    async (
      resourceType: ResourceType,
      resourceId: string,
      grantId: number
    ): Promise<{ ok: boolean; error?: string }> => {
      const segment =
        resourceType === "conversation"
          ? "conversations"
          : resourceType === "document"
            ? "documents"
            : resourceType === "project"
              ? "projects"
              : "tasks";
      const res = await authorizedFetch(
        `/api/${segment}/${resourceId}/grants?grantId=${grantId}`,
        { method: "DELETE" }
      );
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        return { ok: false, error: data.error || `HTTP ${res.status}` };
      }
      if (
        resourceType === "conversation" &&
        activeConversationIdRef.current === resourceId
      ) {
        await selectConversation(resourceId);
      }
      return { ok: true };
    },
    [authorizedFetch, selectConversation]
  );

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  useEffect(() => {
    if (!currentUser) return;
    setChatMessages([buildWelcomeMessage(currentUser)]);
    void refreshClusterHealth();
    void refreshModels();
    void refreshConversations();
    void refreshTasks();
    void refreshProjects();
    void refreshCoordinationRuns();
    void refreshDirectory();
    void refreshPrompts();
    void refreshDocuments();
    void refreshAgentsAndDrafts();
    void refreshBenchmarksAndRouting();
  }, [
    currentUser,
    refreshAgentsAndDrafts,
    refreshBenchmarksAndRouting,
    refreshClusterHealth,
    refreshConversations,
    refreshCoordinationRuns,
    refreshDirectory,
    refreshDocuments,
    refreshModels,
    refreshProjects,
    refreshPrompts,
    refreshTasks,
  ]);

  const runModelBenchmark = useCallback(
    async (modelId: string): Promise<BenchmarkResult> => {
      try {
        const res = await authorizedFetch("/api/models/benchmark", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ modelId }),
        });

        const payload = (await res.json()) as {
          error?: string;
          benchmark?: ModelBenchmarkSummary;
          models?: ModelRegistryEntry[];
          scheduler?: SchedulerRuntimeStatus;
          recentRuns?: InferenceRunTelemetry[];
        };

        if (!res.ok) {
          void refreshModels();
          return {
            ok: false,
            error: payload.error || `Benchmark failed (HTTP ${res.status}).`,
          };
        }

        if (Array.isArray(payload.models)) {
          setModels(payload.models);
        }
        if (payload.scheduler) {
          setSchedulerStatus(payload.scheduler);
        }
        if (Array.isArray(payload.recentRuns)) {
          setRecentRuns(payload.recentRuns);
        }
        void refreshClusterHealth();

        return { ok: true, benchmark: payload.benchmark };
      } catch (err) {
        const detail = err instanceof Error ? err.message : "Network error";
        return { ok: false, error: `Benchmark request failed: ${detail}` };
      }
    },
    [authorizedFetch, refreshClusterHealth, refreshModels]
  );

  const cancelGeneration = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  }, []);

  const sendChatMessage = useCallback(
    async (
      content: string,
      modelId?: string,
      agentName?: string,
      options?: {
        forceNewConversation?: boolean;
        promptRole?: PromptRoleKey;
        taskId?: string | null;
        autoRoute?: boolean;
        useKnowledgeBase?: boolean;
        documentIds?: string[];
      }
    ) => {
      if (!content.trim() || isStreaming || !currentUser) return;

      const forceNew = Boolean(options?.forceNewConversation);
      const targetConversationId = forceNew ? null : activeConversationIdRef.current;
      const effectiveTaskId =
        options?.taskId !== undefined ? options.taskId : linkedTaskId;
      const effectivePromptRole =
        options?.promptRole ?? (!agentName ? selectedPromptRole : undefined);

      const targetModelId =
        modelId ||
        (isAutoModelRouting ? "auto" : selectedModel?.id || "auto");
      const displayLabel = isAutoModelRouting
        ? "Auto-Route Policy"
        : selectedModel?.displayName || clusterHealth.activeModel || "Configured Model";

      const userMsg: ChatMessage = {
        id: `msg-${Date.now()}`,
        role: "user",
        content,
        timestamp: "Just now",
      };

      const assistantMsgId = `msg-reply-${Date.now()}`;
      const initialAssistantMsg: ChatMessage = {
        id: assistantMsgId,
        role: "assistant",
        content: "",
        timestamp: "Just now",
        model: displayLabel,
        agentName,
      };

      const priorHistory = forceNew ? [] : chatMessages;
      setChatMessages([...priorHistory, userMsg, initialAssistantMsg]);
      if (forceNew) {
        setActiveConversationId(null);
        setActiveConversationGrants([]);
      }
      setIsStreaming(true);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        const threadHistory = [...priorHistory, userMsg]
          .filter((m) => !m.isError && m.id !== "msg-welcome")
          .map((m) => ({
            role: m.role,
            content: m.content,
          }));

        const effectiveUseKnowledge =
          options?.useKnowledgeBase ?? useKnowledgeGrounding;
        const effectiveDocIds =
          options?.documentIds ??
          (selectedKnowledgeDocIds.length > 0
            ? selectedKnowledgeDocIds
            : undefined);

        const response = await authorizedFetch("/api/chat", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            conversationId: targetConversationId ?? undefined,
            taskId: effectiveTaskId ?? undefined,
            promptRole: effectivePromptRole,
            autoRoute: options?.autoRoute,
            useKnowledgeBase: effectiveUseKnowledge,
            documentIds: effectiveDocIds,
            messages: threadHistory,
            model: targetModelId,
            agentName: agentName || selectedAgent?.name,
          }),
          signal: controller.signal,
        });

        const citationsFromHeader = decodeCitationsHeader(
          response.headers.get("X-Sanctiva-Citations-B64")
        );
        if (citationsFromHeader && citationsFromHeader.length > 0) {
          setChatMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? { ...m, citations: citationsFromHeader }
                : m
            )
          );
        }

        const returnedConversationId = response.headers.get(
          "X-Sanctiva-Conversation-Id"
        );
        if (returnedConversationId) {
          setActiveConversationId(returnedConversationId);
        }

        const pRole = response.headers.get("X-Sanctiva-Prompt-Role");
        const pVer = Number(response.headers.get("X-Sanctiva-Prompt-Version"));
        const tokSource = response.headers.get("X-Sanctiva-Tokenizer-Source");
        const inTok = Number(response.headers.get("X-Sanctiva-Input-Tokens"));
        const inBud = Number(response.headers.get("X-Sanctiva-Input-Budget"));
        const resOut = Number(response.headers.get("X-Sanctiva-Reserved-Output"));
        const outLim = Number(response.headers.get("X-Sanctiva-Output-Limit"));
        const sumCnt = Number(response.headers.get("X-Sanctiva-Summarized-Count"));
        const remTask = response.headers.get("X-Sanctiva-Task-Budget-Remaining");
        const routeId = response.headers.get("X-Sanctiva-Routing-Decision");
        const routePol = Number(response.headers.get("X-Sanctiva-Routing-Policy-Version"));
        const taskCat = response.headers.get("X-Sanctiva-Task-Category");
        const fbUsed = response.headers.get("X-Sanctiva-Fallback-Used") === "true";
        if (pRole && Number.isFinite(inTok)) {
          setLastContextMeta({
            promptRole: pRole,
            promptVersion: Number.isFinite(pVer) && pVer > 0 ? pVer : 1,
            tokenizerSource: tokSource || "heuristic-estimate",
            tokenizerExact: response.headers.get("X-Sanctiva-Tokenizer-Exact") === "true",
            inputTokens: inTok,
            inputBudget: Number.isFinite(inBud) ? inBud : 3584,
            reservedOutput: Number.isFinite(resOut) ? resOut : 512,
            outputLimit: Number.isFinite(outLim) ? outLim : 512,
            summarizedCount: Number.isFinite(sumCnt) ? sumCnt : 0,
            taskBudgetRemaining:
              remTask !== null && Number.isFinite(Number(remTask))
                ? Number(remTask)
                : undefined,
            routingDecisionId: routeId,
            routingPolicyVersion: Number.isFinite(routePol) && routePol > 0 ? routePol : null,
            taskCategory: taskCat,
            fallbackUsed: fbUsed,
          });
        }

        const servedModel = response.headers.get("X-Sanctiva-Model");
        if (servedModel) {
          setChatMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, model: servedModel } : m
            )
          );
        }

        if (!response.ok || !response.body) {
          let errorDetail = `Inference request failed (HTTP ${response.status}).`;
          try {
            const rawText = await response.text();
            if (rawText) {
              try {
                const parsed = JSON.parse(rawText) as { error?: string };
                errorDetail = parsed.error || rawText;
              } catch {
                errorDetail = rawText;
              }
            }
          } catch {
            // Keep HTTP status fallback
          }

          setChatMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: errorDetail,
                    isError: true,
                  }
                : m
            )
          );
          void refreshClusterHealth();
          void refreshModels();
          void refreshConversations();
          void refreshTasks();
          return;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let accumulatedText = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          const chunk = decoder.decode(value, { stream: true });
          accumulatedText += chunk;

          setChatMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId ? { ...m, content: accumulatedText } : m
            )
          );
        }

        if (!accumulatedText.trim()) {
          setChatMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content:
                      "No tokens were received from the local inference server.",
                    isError: true,
                  }
                : m
            )
          );
        }
        void refreshModels();
        void refreshConversations();
        void refreshTasks();
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          setChatMessages((prev) =>
            prev.map((m) =>
              m.id === assistantMsgId
                ? {
                    ...m,
                    content: m.content
                      ? `${m.content}\n\n_(Generation stopped by user)_`
                      : "Generation cancelled before any tokens arrived.",
                  }
                : m
            )
          );
          void refreshModels();
          void refreshConversations();
          void refreshTasks();
          return;
        }

        const detail = err instanceof Error ? err.message : "Network connection failed";
        setChatMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? {
                  ...m,
                  content: `Unable to reach Sanctiva inference gateway: ${detail}`,
                  isError: true,
                }
              : m
          )
        );
        void refreshClusterHealth();
        void refreshModels();
      } finally {
        abortControllerRef.current = null;
        setIsStreaming(false);
      }
    },
    [
      authorizedFetch,
      chatMessages,
      clusterHealth.activeModel,
      currentUser,
      isStreaming,
      isAutoModelRouting,
      linkedTaskId,
      refreshClusterHealth,
      refreshConversations,
      refreshModels,
      refreshTasks,
      selectedAgent?.name,
      selectedModel?.displayName,
      selectedModel?.id,
      selectedPromptRole,
      selectedKnowledgeDocIds,
      setActiveConversationId,
      useKnowledgeGrounding,
    ]
  );

  const executePromptFromDashboard = useCallback(
    (prompt: string, agentName?: string) => {
      setPromptInputValue(prompt);
      setActiveTab("chat");
      void sendChatMessage(prompt, undefined, agentName, {
        forceNewConversation: true,
      });
    },
    [sendChatMessage]
  );

  const activeConversation =
    conversations.find((c) => c.id === activeConversationId) ?? null;

  return (
    <DashboardContext.Provider
      value={{
        authLoading,
        authMode,
        devAuthEnabled,
        devEmployees,
        authError,
        currentUser,
        csrfToken,
        authPolicySummary,
        refreshSession,
        loginDevEmployee,
        logout,
        authorizedFetch,

        activeTab,
        setActiveTab,
        models,
        modelsLoading,
        modelsError,
        selectedModel,
        setSelectedModel,
        isAutoModelRouting,
        setIsAutoModelRouting,
        schedulerStatus,
        recentRuns,
        benchmarkDatasets,
        benchmarkJobs,
        capabilityProfiles,
        modelApprovalHistory,
        activeRoutingPolicy,
        routingPolicies,
        routingDecisions,
        refreshBenchmarksAndRouting,
        enqueueFullBenchmark,
        cancelBenchmarkJobItem,
        fetchCapabilityProfileDetail,
        fetchBenchmarkDatasetCases,
        reviewCapabilityProfileItem,
        updateModelActivation,
        updateModelConfig,
        syncModelsVault,
        removeModelEntry,
        saveRoutingPolicy,
        rollbackRoutingPolicyVersion,
        isModelDropdownOpen,
        setIsModelDropdownOpen,
        isSearchOpen,
        setIsSearchOpen,
        isNotificationsOpen,
        setIsNotificationsOpen,
        isHelpOpen,
        setIsHelpOpen,
        selectedAgent,
        setSelectedAgent,
        activeQuickAction,
        setActiveQuickAction,
        selectedProject,
        setSelectedProject,
        isSystemStatusOpen,
        setIsSystemStatusOpen,
        isMobileSidebarOpen,
        setIsMobileSidebarOpen,
        promptInputValue,
        setPromptInputValue,

        chatMessages,
        conversations,
        activeConversationId,
        activeConversation,
        activeConversationGrants,
        conversationsLoading,
        refreshConversations,
        selectConversation,
        startDraftConversation,
        updateConversationMeta,
        deleteConversationById,

        tasks,
        tasksLoading,
        employeeDirectory,
        promptTemplates,
        selectedPromptRole,
        setSelectedPromptRole,
        linkedTaskId,
        setLinkedTaskId,
        lastContextMeta,
        refreshPrompts,
        fetchPromptVersions,
        createNewPromptVersion,
        publishExistingPromptVersion,
        refreshTasks,
        projects,
        projectsLoading,
        refreshProjects,
        createProjectItem,
        updateProjectItem,
        deleteProjectItem,
        fetchProjectDetail,
        coordinationRuns,
        coordinationLoading,
        refreshCoordinationRuns,
        submitCoordinationRun,
        fetchCoordinationRunDetail,
        respondCoordinationClarification,
        cancelCoordinationRunItem,
        agentDefinitions,
        agentWorkerStatus,
        privateReportDrafts,
        selectedDispatchAgentId,
        setSelectedDispatchAgentId,
        refreshAgentsAndDrafts,
        fetchTaskDetail,
        createTaskItem,
        approveTaskItem,
        cancelTaskItem,
        retryTaskItem,
        updateTaskItem,
        appendTaskEventItem,
        deleteTaskItem,
        addResourceGrant,
        removeResourceGrantItem,

        isStreaming,
        clusterHealth,
        totalTokensGenerated,
        documents,
        documentsLoading,
        knowledgeHealth,
        useKnowledgeGrounding,
        setUseKnowledgeGrounding,
        selectedKnowledgeDocIds,
        setSelectedKnowledgeDocIds,
        refreshDocuments,
        refreshClusterHealth,
        refreshModels,
        runModelBenchmark,
        cancelGeneration,
        sendChatMessage,
        executePromptFromDashboard,
      }}
    >
      {children}
    </DashboardContext.Provider>
  );
};

export const useDashboard = () => {
  const context = useContext(DashboardContext);
  if (!context) {
    throw new Error("useDashboard must be used within a DashboardProvider");
  }
  return context;
};
