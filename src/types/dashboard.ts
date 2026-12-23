import type { DocumentCitation } from '@/lib/documents/types';

export type NavigationTab =
  | 'home'
  | 'chat'
  | 'agents'
  | 'models'
  | 'knowledge'
  | 'automation'
  | 'projects'
  | 'team'
  | 'analytics'
  | 'settings';

export interface AIModel {
  id: string;
  name: string;
  tag: string;
  provider: string;
  isPrimary?: boolean;
  isSecondary?: boolean;
  isRecommended?: boolean;
  description: string;
  contextWindow: string;
  latencyMs: number;
  costPer1k: string;
  badgeColor?: string;
  iconType: 'gpt' | 'ibm' | 'deepseek' | 'zai' | 'kimi' | 'qwen' | 'nvidia' | 'minimax' | 'meta';
}

export type AgentColor = 'purple' | 'blue' | 'green' | 'amber' | 'magenta' | 'teal';

export interface AIAgent {
  id: string;
  name: string;
  shortName: string;
  role: string;
  tagline: string;
  description: string;
  color: AgentColor;
  iconName: string;
  status: 'idle' | 'busy' | 'active' | 'deploying';
  currentTask?: string;
  model: string;
  accuracy: string;
  runsToday: number;
  capabilities: string[];
  systemInstructions: string;
}

export interface QuickActionItem {
  id: string;
  title: string;
  subtitle: string;
  icon: string;
  category: string;
  defaultPrompt: string;
  color: string;
}

export interface ProjectItem {
  id: string;
  title: string;
  type: string;
  timeAgo: string;
  iconType: 'layers' | 'megaphone' | 'document' | 'headphones';
  iconColor: string;
  status: 'completed' | 'in_progress' | 'queued';
  description: string;
  agentsUsed: string[];
}

export interface TeamActivityItem {
  id: string;
  user: string;
  initials: string;
  color: string;
  action: string;
  target?: string;
  model?: string;
  timeAgo: string;
}

export interface PlatformUsageData {
  aiRequests: {
    value: string;
    growth: string;
    isPositive: boolean;
  };
  contextTokens: {
    value: string;
    growth: string;
    isPositive: boolean;
  };
  activeAgents: {
    value: number;
    growth: string;
    isPositive: boolean;
  };
}

export interface SystemServiceStatus {
  name: string;
  status: 'operational' | 'degraded' | 'outage';
  latency: string;
  uptime: string;
}

export interface SearchResultItem {
  id: string;
  title: string;
  type: 'Agent' | 'Model' | 'Project' | 'Document' | 'Chat' | 'Automation';
  subtitle: string;
  targetTab: NavigationTab;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  timestamp: string;
  model?: string;
  agentName?: string;
  isError?: boolean;
  citations?: DocumentCitation[] | null;
}

export interface ClusterLoadedModel {
  id: string;
  ownedBy?: string;
}

export interface ClusterVaultModel {
  filename: string;
  sizeGB: number;
}

export interface ClusterDatabaseHealth {
  ready: boolean;
  latencyMs: number;
  message: string;
}

export interface ClusterHealth {
  status: 'checking' | 'operational' | 'loading' | 'offline' | 'error';
  ready: boolean;
  provider: string;
  latencyMs: number;
  endpoint?: string;
  loadedModels: ClusterLoadedModel[];
  vaultModels?: ClusterVaultModel[];
  activeModel?: string | null;
  database?: ClusterDatabaseHealth;
  scheduler?: {
    maxConcurrent: number;
    activeCount: number;
    queuedCount: number;
    maxQueueSize: number;
    queueTimeoutMs: number;
    activeModelId: string | null;
  };
  message?: string;
  checkedAt?: string;
}
