import { createObservableStore, type ObservableStore } from '../mvvm/observableStore';
import { seedAgentLiveTrace, type AppModelState } from '../models/appStore';
import type { CampaignRepository } from '../models/campaignRepository';
import type { ManagementViewModel } from './managementViewModel';
import type {
  AgentLLMConfig,
  AgentPiInspection,
  AgentTraceItem,
  McpServerConfigItem,
  PiAgentProfile,
  SharedAgentRef,
  UserRole,
} from '../types/trpg';

export type AgentTimelineFilter = 'all' | 'thinking' | 'tools' | 'triggers';

export interface AgentWorkbenchState {
  activeAgentId: string | null;
  inspection: AgentPiInspection | null;
  loading: boolean;
  error: string | null;
  lastRefreshedAt: string | null;
}

export interface AgentWorkbenchViewModel {
  store: ObservableStore<AgentWorkbenchState>;
  loadInspection: (
    agentId: string,
    viewerRole?: UserRole,
    limit?: number
  ) => Promise<AgentPiInspection | null>;
  refresh: () => Promise<AgentPiInspection | null>;
  saveAgentConfig: (
    agentId: string,
    payload: {
      llmConfig?: Partial<AgentLLMConfig>;
      allowSelfEdit?: boolean;
      plugins?: string[];
      codemodeEnabled?: boolean | null;
      bashEnabled?: boolean | null;
      sharedRef?: SharedAgentRef | null;
      mcpServers?: Record<string, McpServerConfigItem>;
    }
  ) => Promise<void>;
  saveProfile: (
    agentId: string,
    payload: {
      name?: string;
      bio?: string;
      titleBadge?: string;
      avatarUrl?: string;
      accentColor?: string;
      diceColor?: string;
      archetype?: string;
    }
  ) => Promise<void>;
  saveWorkspaceFile: (agentId: string, path: string, content: string) => Promise<void>;
  triggerSelfEdit: (agentId: string, prompt?: string) => Promise<void>;
  toggleGlobalMcpOverride: (
    agent: PiAgentProfile,
    serverName: string,
    currentlyEnabled: boolean
  ) => Promise<void>;
  reset: () => void;
}

export function filterAgentTimeline(
  items: AgentTraceItem[],
  filter: AgentTimelineFilter,
  search: string
): AgentTraceItem[] {
  const byCategory = items.filter((item) => {
    switch (filter) {
      case 'all':
        return true;
      case 'thinking':
        return item.kind === 'thinking' || Boolean(item.thinking && item.thinking.trim());
      case 'tools':
        return item.kind === 'tool_call' || item.kind === 'tool_result';
      case 'triggers':
        return (
          item.kind === 'trigger' || item.kind === 'system' || item.kind === 'compaction'
        );
      default:
        return true;
    }
  });

  const tokens = search
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);

  if (tokens.length === 0) return byCategory;

  return byCategory.filter((item) => {
    const haystack = [
      item.title,
      item.kind,
      item.customType || '',
      item.channelName || '',
      item.model || '',
      item.thinking || '',
      item.text || '',
      item.toolName || '',
      item.toolArgs || '',
      item.toolResultText || '',
    ]
      .join(' ')
      .toLowerCase();

    for (let i = 0; i < tokens.length; i++) {
      if (!haystack.includes(tokens[i])) return false;
    }
    return true;
  });
}

export function createAgentWorkbenchViewModel(
  appStore: ObservableStore<AppModelState>,
  repo: Pick<CampaignRepository, 'inspectAgentPi'>,
  managementVM: Pick<
    ManagementViewModel,
    'updateAgentConfig' | 'updateAgentProfile' | 'saveAgentWorkspaceFile' | 'runAgentSelfEdit'
  >
): AgentWorkbenchViewModel {
  const store = createObservableStore<AgentWorkbenchState>({
    activeAgentId: null,
    inspection: null,
    loading: false,
    error: null,
    lastRefreshedAt: null,
  });

  let requestGen = 0;
  let lastLimit = 80;

  const loadInspection: AgentWorkbenchViewModel['loadInspection'] = async (
    agentId,
    viewerRole,
    limit = 80
  ) => {
    const myGen = ++requestGen;
    lastLimit = limit;
    const role = viewerRole ?? appStore.getState().userRole;
    const prev = store.getState();
    const switchedAgent = prev.activeAgentId !== agentId;

    store.setState({
      activeAgentId: agentId,
      inspection: switchedAgent ? null : prev.inspection,
      loading: true,
      error: null,
    });

    try {
      const inspection = await repo.inspectAgentPi(agentId, role, limit);
      if (myGen !== requestGen) return null;
      if (inspection.live) {
        seedAgentLiveTrace(appStore, agentId, inspection.live);
      }
      store.setState({
        activeAgentId: agentId,
        inspection,
        loading: false,
        error: null,
        lastRefreshedAt: new Date().toISOString(),
      });
      return inspection;
    } catch (err) {
      if (myGen !== requestGen) return null;
      store.setState({
        loading: false,
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  };

  const refresh: AgentWorkbenchViewModel['refresh'] = async () => {
    const targetId = store.getState().activeAgentId || appStore.getState().inspectedAgentId;
    if (!targetId) return null;
    return loadInspection(targetId, appStore.getState().userRole, lastLimit);
  };

  const saveAgentConfig: AgentWorkbenchViewModel['saveAgentConfig'] = async (
    agentId,
    payload
  ) => {
    await managementVM.updateAgentConfig(agentId, payload);
    if (store.getState().activeAgentId === agentId) {
      await loadInspection(agentId, appStore.getState().userRole, lastLimit);
    }
  };

  const saveProfile: AgentWorkbenchViewModel['saveProfile'] = async (agentId, payload) => {
    await managementVM.updateAgentProfile(agentId, payload);
    if (store.getState().activeAgentId === agentId) {
      await loadInspection(agentId, appStore.getState().userRole, lastLimit);
    }
  };

  const saveWorkspaceFile: AgentWorkbenchViewModel['saveWorkspaceFile'] = async (
    agentId,
    path,
    content
  ) => {
    await managementVM.saveAgentWorkspaceFile(agentId, path, content);
    if (store.getState().activeAgentId === agentId) {
      await loadInspection(agentId, appStore.getState().userRole, lastLimit);
    }
  };

  const triggerSelfEdit: AgentWorkbenchViewModel['triggerSelfEdit'] = async (agentId, prompt) => {
    await managementVM.runAgentSelfEdit(agentId, prompt);
    if (store.getState().activeAgentId === agentId) {
      await loadInspection(agentId, appStore.getState().userRole, lastLimit);
    }
  };

  const toggleGlobalMcpOverride: AgentWorkbenchViewModel['toggleGlobalMcpOverride'] = async (
    agent,
    serverName,
    currentlyEnabled
  ) => {
    const nextServers: Record<string, McpServerConfigItem> = {
      ...(agent.mcpServers || {}),
      [serverName]: {
        ...(agent.mcpServers?.[serverName] || {}),
        enabled: !currentlyEnabled,
      },
    };
    await saveAgentConfig(agent.id, { mcpServers: nextServers });
  };

  const reset: AgentWorkbenchViewModel['reset'] = () => {
    requestGen += 1;
    store.setState({
      activeAgentId: null,
      inspection: null,
      loading: false,
      error: null,
      lastRefreshedAt: null,
    });
  };

  return {
    store,
    loadInspection,
    refresh,
    saveAgentConfig,
    saveProfile,
    saveWorkspaceFile,
    triggerSelfEdit,
    toggleGlobalMcpOverride,
    reset,
  };
}
