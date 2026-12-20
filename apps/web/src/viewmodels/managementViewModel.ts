import type { ObservableStore } from '../mvvm/observableStore';
import { applyServerPayload, type AppModelState } from '../models/appStore';
import type { CampaignRepository, PiStatusPayload } from '../models/campaignRepository';
import {
  canonicalEndpointKey,
  createProviderId,
  deriveGenericProviderName,
  deriveProjectProviders,
  normalizeModelProtocol,
  normalizeProviderBaseUrl,
  type ModelPickerViewModel,
} from './modelPickerViewModel';
import type {
  AcpPresetItem,
  AcpProbeResponse,
  AgentContextFileItem,
  AgentLLMConfig,
  AssetCategory,
  AssetItem,
  ExportFormat,
  McpServerConfigItem,
  ModelProviderConfig,
  ModelRoutingConfig,
  PuppetControlMode,
  PuppetLLMConfig,
  QuickStartConfigPayload,
  SharedAgentRef,
  SharedAgentSummary,
} from '../types/trpg';

export interface ManagementViewModel {
  updateSettings: (
    patch: Partial<ModelRoutingConfig> & {
      applyToAllAgents?: boolean;
      applyToAllPuppets?: boolean;
    }
  ) => Promise<void>;
  upsertProjectProvider: (provider: ModelProviderConfig) => Promise<ModelProviderConfig[]>;
  removeProjectProvider: (providerId: string) => Promise<ModelProviderConfig[]>;
  getAcpPresets: () => Promise<AcpPresetItem[]>;
  probeAcp: (payload: {
    command: string;
    args?: string[];
    authMethodId?: string;
  }) => Promise<AcpProbeResponse>;
  applyQuickStart: (payload: QuickStartConfigPayload) => Promise<void>;
  updateProjectSettings: (patch: {
    maxAutonomousTurns?: number;
    humanControlMode?: PuppetControlMode;
    diceRuleset?: import('../types/trpg').DiceRulesetId;
  }) => Promise<void>;
  saveCheckpoint: (label?: string) => Promise<void>;
  restoreCheckpoint: (ckptId: string) => Promise<void>;
  updateAgentConfig: (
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
  updateAgentProfile: (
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
  saveAgentWorkspaceFile: (agentId: string, path: string, content: string) => Promise<void>;
  runAgentSelfEdit: (agentId: string, prompt?: string) => Promise<void>;
  updatePuppetConfig: (
    puppetId: string,
    payload: {
      description?: string;
      personality?: string;
      actingContract?: string;
      titleLine?: string;
      hp?: number;
      cognition?: number;
      condition?: string;
      inventory?: string[];
      llmConfig?: Partial<PuppetLLMConfig>;
    }
  ) => Promise<void>;
  switchPuppetOutfit: (puppetId: string, outfitId: string) => Promise<void>;
  addPuppetOutfit: (
    puppetId: string,
    newOutfit: {
      name: string;
      description: string;
      avatarUrl: string;
      visualPromptNote: string;
    }
  ) => Promise<void>;
  updatePuppetVisual: (
    puppetId: string,
    payload: { avatarUrl?: string; turnaroundUrl?: string }
  ) => Promise<void>;
  bindAssetToPuppet: (
    puppetId: string,
    mode: 'avatar' | 'turnaround' | 'outfit',
    asset: AssetItem
  ) => Promise<void>;
  bindAssetToPlayer: (agentId: string, asset: AssetItem) => Promise<void>;
  createAgent: (payload: {
    name: string;
    archetype?: string;
    titleBadge?: string;
    boundPuppetId?: string;
  }) => Promise<void>;
  createPuppet: (payload: {
    name: string;
    roleType: 'pc' | 'npc';
    titleLine?: string;
    description?: string;
    personality?: string;
    ownerPlayerId?: string;
  }) => Promise<void>;
  uploadAsset: (params: {
    file: File;
    name: string;
    category: AssetCategory;
    description?: string;
    tags?: string;
  }) => Promise<void>;
  importSillyTavernCard: (file: File) => Promise<void>;
  importLore: (
    worldInfo: Record<string, unknown>,
    layer: 'L1_public' | 'L2_discovered' | 'L4_kp_secret'
  ) => Promise<void>;
  getExportPreview: (
    format: ExportFormat
  ) => Promise<{ filename: string; mime: string; content: string }>;
  getPiStatus: () => Promise<PiStatusPayload>;
  getPuppetContextFiles: (
    puppetId: string
  ) => Promise<{ puppetId: string; puppetName: string; contextFiles: AgentContextFileItem[] }>;
  savePuppetContextFile: (
    puppetId: string,
    path: string,
    content: string
  ) => Promise<{ savedPath: string; scope: string; contextFiles: AgentContextFileItem[] }>;
  exportAgentBundle: (agentId: string, sharedId?: string) => Promise<{ bundle: Record<string, unknown> }>;
  importAgentBundle: (payload: {
    bundle: Record<string, unknown>;
    boundPuppetId?: string;
    createPuppet?: boolean;
  }) => Promise<void>;
  publishAgentToSharedVault: (
    agentId: string,
    payload?: { sharedId?: string; vaultDir?: string; linkAsSharedRef?: boolean }
  ) => Promise<{ sharedId: string; vaultDir: string; agentDir: string; summary: SharedAgentSummary }>;
  updateAgentSharedRef: (agentId: string, sharedRef: SharedAgentRef | null) => Promise<void>;
  listSharedAgents: (vaultDir?: string) => Promise<{ vaultDir: string; agents: SharedAgentSummary[] }>;
  mountSharedAgent: (
    sharedId: string,
    payload?: {
      mode?: 'reference' | 'copy';
      vaultDir?: string;
      boundPuppetId?: string;
      createPuppet?: boolean;
    }
  ) => Promise<void>;
}

export function createManagementViewModel(
  store: ObservableStore<AppModelState>,
  repo: CampaignRepository,
  modelPickerVM?: Pick<ModelPickerViewModel, 'invalidateCatalog' | 'loadCatalog'>
): ManagementViewModel {
  const updateSettings: ManagementViewModel['updateSettings'] = async (patch) => {
    const res = await repo.updateSettings(patch);
    const maybeStorage = (res as { storage?: AppModelState['storage'] }).storage;
    store.setState((prev) => ({
      ...prev,
      campaign: res.campaign,
      ...(maybeStorage ? { storage: maybeStorage } : {}),
    }));
    if (
      patch.providers !== undefined ||
      patch.agentBaseUrl !== undefined ||
      patch.puppetBaseUrl !== undefined ||
      patch.fallbackBaseUrl !== undefined ||
      patch.systemOne !== undefined
    ) {
      modelPickerVM?.invalidateCatalog();
    }
  };

  const upsertProjectProvider: ManagementViewModel['upsertProjectProvider'] = async (provider) => {
    const baseUrl = normalizeProviderBaseUrl(provider.baseUrl);
    if (!baseUrl) {
      throw new Error('供应商 Base URL 不能为空');
    }
    const existing = deriveProjectProviders(store.getState().campaign?.modelConfig);
    const api = normalizeModelProtocol(provider.api);
    const name = provider.name?.trim() || deriveGenericProviderName(baseUrl);
    const trimmedId = provider.id?.trim();
    const existingIdx = trimmedId ? existing.findIndex((p) => p.id === trimmedId) : -1;
    const id =
      existingIdx >= 0
        ? existing[existingIdx].id
        : trimmedId ||
          createProviderId(
            name,
            baseUrl,
            api,
            new Set(existing.map((p) => p.id))
          );

    const normalized: ModelProviderConfig = {
      id,
      name,
      api,
      baseUrl,
      apiKey: (provider.apiKey || '').trim(),
      enabled: provider.enabled !== false,
    };

    const nextProviders =
      existingIdx >= 0
        ? existing.map((p, idx) => (idx === existingIdx ? normalized : p))
        : [...existing, normalized];

    await updateSettings({ providers: nextProviders });
    modelPickerVM?.invalidateCatalog();
    await modelPickerVM?.loadCatalog(true);
    return nextProviders;
  };

  const removeProjectProvider: ManagementViewModel['removeProjectProvider'] = async (
    providerId
  ) => {
    const existing = deriveProjectProviders(store.getState().campaign?.modelConfig);
    const nextProviders = existing.filter((p) => p.id !== providerId);
    await updateSettings({ providers: nextProviders });
    modelPickerVM?.invalidateCatalog();
    await modelPickerVM?.loadCatalog(true);
    return nextProviders;
  };

  const getAcpPresets: ManagementViewModel['getAcpPresets'] = async () => {
    const res = await repo.getAcpPresets();
    return res.presets || [];
  };

  const probeAcp: ManagementViewModel['probeAcp'] = (payload) => repo.probeAcp(payload);

  const applyQuickStart: ManagementViewModel['applyQuickStart'] = async (payload) => {
    if (payload.connectionKind === 'acp') {
      const cleanCmd = (payload.acpCommand || 'omp').trim();
      const cleanArgs = (payload.acpArgs || []).map((a) => a.trim()).filter(Boolean);
      const primaryModel = payload.primaryModel.trim();
      const puppetModel = payload.puppetModel.trim() || primaryModel;
      const modeId = payload.acpModeId?.trim() || undefined;
      await updateSettings({
        agentMode: 'acp_live',
        acpCommand: cleanCmd,
        acpArgs: cleanArgs,
        acpModel: primaryModel || undefined,
        acpModeId: modeId,
        puppetLiveEnabled: true,
        puppetRunMode: 'acp',
        puppetAcpCommand: cleanCmd,
        puppetAcpArgs: cleanArgs,
        puppetAcpModel: puppetModel || undefined,
        puppetAcpModeId: modeId,
        applyToAllAgents: true,
        applyToAllPuppets: true,
      });
      return;
    }

    const cleanUrl = normalizeProviderBaseUrl(payload.baseUrl);
    if (!cleanUrl) {
      throw new Error('Base URL 不能为空');
    }
    const api = normalizeModelProtocol(payload.api);
    const cleanKey = (payload.apiKey || '').trim();
    const primaryModel = payload.primaryModel.trim();
    const puppetModel = payload.puppetModel.trim() || primaryModel;
    const providerName = payload.providerName.trim() || deriveGenericProviderName(cleanUrl);

    const existing = deriveProjectProviders(store.getState().campaign?.modelConfig);
    const urlKey = canonicalEndpointKey(cleanUrl);
    const matchIdx = existing.findIndex(
      (p) => canonicalEndpointKey(p.baseUrl) === urlKey && normalizeModelProtocol(p.api) === api
    );
    const nextProvider: ModelProviderConfig = {
      id:
        matchIdx >= 0
          ? existing[matchIdx].id
          : createProviderId(
              providerName,
              cleanUrl,
              api,
              new Set(existing.map((p) => p.id))
            ),
      name: providerName,
      api,
      baseUrl: cleanUrl,
      apiKey: cleanKey,
      enabled: true,
    };
    const nextProviders =
      matchIdx >= 0
        ? existing.map((p, idx) => (idx === matchIdx ? nextProvider : p))
        : [...existing, nextProvider];

    await updateSettings({
      providers: nextProviders,
      agentMode: 'magpie_live',
      agentApi: api,
      agentBaseUrl: cleanUrl,
      agentApiKey: cleanKey,
      agentModel: primaryModel,
      puppetLiveEnabled: true,
      puppetRunMode: 'llm_api',
      puppetApi: api,
      puppetBaseUrl: cleanUrl,
      puppetApiKey: cleanKey,
      puppetModel,
      applyToAllAgents: true,
      applyToAllPuppets: true,
    });
    modelPickerVM?.invalidateCatalog();
  };

  const updateProjectSettings: ManagementViewModel['updateProjectSettings'] = async (patch) => {
    const res = await repo.updateProjectSettings(patch);
    store.setState((prev) => ({
      ...prev,
      campaign: res.campaign,
      controlMode: res.campaign.humanControlMode ?? prev.controlMode,
    }));
  };

  const saveCheckpoint: ManagementViewModel['saveCheckpoint'] = async (label) => {
    const res = await repo.saveCheckpoint(label);
    store.setState({ checkpoints: res.checkpoints });
  };

  const restoreCheckpoint: ManagementViewModel['restoreCheckpoint'] = async (ckptId) => {
    const res = await repo.restoreCheckpoint(ckptId);
    applyServerPayload(store, res, { resetRoundBaseline: true });
    store.setState({ settingsOpen: false });
  };

  const updateAgentConfig: ManagementViewModel['updateAgentConfig'] = async (
    agentId,
    payload
  ) => {
    const res = await repo.updateAgentConfig(agentId, payload);
    store.setState({ campaign: res.campaign });
  };

  const updateAgentProfile: ManagementViewModel['updateAgentProfile'] = async (
    agentId,
    payload
  ) => {
    const res = await repo.updateAgentProfile(agentId, payload);
    store.setState({ campaign: res.campaign });
  };

  const saveAgentWorkspaceFile: ManagementViewModel['saveAgentWorkspaceFile'] = async (
    agentId,
    path,
    content
  ) => {
    const res = await repo.saveAgentWorkspaceFile(agentId, path, content);
    store.setState({ campaign: res.campaign });
  };

  const runAgentSelfEdit: ManagementViewModel['runAgentSelfEdit'] = async (
    agentId,
    prompt
  ) => {
    const res = await repo.triggerAgentSelfModify(agentId, prompt);
    store.setState({ campaign: res.campaign });
  };

  const updatePuppetConfig: ManagementViewModel['updatePuppetConfig'] = async (
    puppetId,
    payload
  ) => {
    const res = await repo.updatePuppetConfig(puppetId, payload);
    store.setState({ campaign: res.campaign });
  };

  const switchPuppetOutfit: ManagementViewModel['switchPuppetOutfit'] = async (
    puppetId,
    outfitId
  ) => {
    const res = await repo.switchOutfit(puppetId, { outfitId });
    store.setState({ campaign: res.campaign });
  };

  const addPuppetOutfit: ManagementViewModel['addPuppetOutfit'] = async (
    puppetId,
    newOutfit
  ) => {
    const res = await repo.switchOutfit(puppetId, { newOutfit });
    store.setState({ campaign: res.campaign });
  };

  const updatePuppetVisual: ManagementViewModel['updatePuppetVisual'] = async (
    puppetId,
    payload
  ) => {
    const res = await repo.updatePuppetVisuals(puppetId, payload);
    store.setState({ campaign: res.campaign });
  };

  const bindAssetToPuppet: ManagementViewModel['bindAssetToPuppet'] = async (
    puppetId,
    mode,
    asset
  ) => {
    if (mode === 'turnaround') {
      await updatePuppetVisual(puppetId, { turnaroundUrl: asset.url });
    } else if (mode === 'outfit') {
      await addPuppetOutfit(puppetId, {
        name: asset.name,
        description: asset.description || '从素材库绑定的剧情服装',
        avatarUrl: asset.url,
        visualPromptNote: asset.description || `穿着「${asset.name}」造型`,
      });
    } else {
      await updatePuppetVisual(puppetId, { avatarUrl: asset.url });
    }
  };

  const bindAssetToPlayer: ManagementViewModel['bindAssetToPlayer'] = async (
    agentId,
    asset
  ) => {
    await updateAgentProfile(agentId, { avatarUrl: asset.url });
  };

  const createAgent: ManagementViewModel['createAgent'] = async (payload) => {
    const res = await repo.createAgent(payload);
    store.setState({ campaign: res.campaign });
  };

  const createPuppet: ManagementViewModel['createPuppet'] = async (payload) => {
    const res = await repo.createPuppet(payload);
    store.setState({ campaign: res.campaign });
  };

  const uploadAsset: ManagementViewModel['uploadAsset'] = async (params) => {
    const res = await repo.uploadAsset(params);
    store.setState({ campaign: res.campaign });
  };

  const importSillyTavernCard: ManagementViewModel['importSillyTavernCard'] = async (file) => {
    const res = await repo.importSillyTavernCard(file);
    store.setState({ campaign: res.campaign });
  };

  const importLore: ManagementViewModel['importLore'] = async (worldInfo, layer) => {
    const res = await repo.importWorldInfo(worldInfo, layer);
    store.setState({ campaign: res.campaign });
  };

  const getExportPreview: ManagementViewModel['getExportPreview'] = (format) =>
    repo.getExportPreview(format, store.getState().userRole);

  const getPiStatus: ManagementViewModel['getPiStatus'] = () => repo.getPiStatus();

  const getPuppetContextFiles: ManagementViewModel['getPuppetContextFiles'] = (puppetId) =>
    repo.getPuppetContextFiles(puppetId);

  const savePuppetContextFile: ManagementViewModel['savePuppetContextFile'] = (
    puppetId,
    path,
    content
  ) => repo.savePuppetContextFile(puppetId, path, content);

  const exportAgentBundle: ManagementViewModel['exportAgentBundle'] = (agentId, sharedId) =>
    repo.exportAgentBundle(agentId, sharedId);

  const importAgentBundle: ManagementViewModel['importAgentBundle'] = async (payload) => {
    const res = await repo.importAgentBundle(payload);
    store.setState({ campaign: res.campaign });
  };

  const publishAgentToSharedVault: ManagementViewModel['publishAgentToSharedVault'] = async (
    agentId,
    payload
  ) => {
    const res = await repo.publishAgentToSharedVault(agentId, payload);
    store.setState({ campaign: res.campaign });
    return {
      sharedId: res.sharedId,
      vaultDir: res.vaultDir,
      agentDir: res.agentDir,
      summary: res.summary,
    };
  };

  const updateAgentSharedRef: ManagementViewModel['updateAgentSharedRef'] = async (
    agentId,
    sharedRef
  ) => {
    const res = await repo.updateAgentSharedRef(agentId, sharedRef);
    store.setState({ campaign: res.campaign });
  };

  const listSharedAgents: ManagementViewModel['listSharedAgents'] = (vaultDir) =>
    repo.listSharedAgents(vaultDir);

  const mountSharedAgent: ManagementViewModel['mountSharedAgent'] = async (sharedId, payload) => {
    const res = await repo.mountSharedAgent(sharedId, payload);
    store.setState({ campaign: res.campaign });
  };

  return {
    updateSettings,
    upsertProjectProvider,
    removeProjectProvider,
    getAcpPresets,
    probeAcp,
    applyQuickStart,
    updateProjectSettings,
    saveCheckpoint,
    restoreCheckpoint,
    updateAgentConfig,
    updateAgentProfile,
    saveAgentWorkspaceFile,
    runAgentSelfEdit,
    updatePuppetConfig,
    switchPuppetOutfit,
    addPuppetOutfit,
    updatePuppetVisual,
    bindAssetToPuppet,
    bindAssetToPlayer,
    createAgent,
    createPuppet,
    uploadAsset,
    importSillyTavernCard,
    importLore,
    getExportPreview,
    getPiStatus,
    getPuppetContextFiles,
    savePuppetContextFile,
    exportAgentBundle,
    importAgentBundle,
    publishAgentToSharedVault,
    updateAgentSharedRef,
    listSharedAgents,
    mountSharedAgent,
  };
}
