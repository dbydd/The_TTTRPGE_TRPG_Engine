import React, { useState } from 'react';
import {
  canonicalEndpointKey,
  useAppSelector,
  useAppearanceSelector,
  useAppearanceViewModel,
  useManagementViewModel,
  useModelPickerViewModel,
  useNoticeViewModel,
  useWorkspaceViewModel,
} from '../viewmodels';
import {
  PromptInspectorModal,
  PuppetInspectorModal,
  SettingsModal,
} from './Inspectors';
import { AgentWorkbenchModal } from './AgentWorkbenchModal';
import { AssetLibraryModal, ExportStudioModal } from './AssetExportModals';
import { CastRosterModal } from './ProjectRosterModals';
import {
  QuickStartModal,
  type AcpProbeInfo,
  type QuickStartApplyPayload,
} from './QuickStartModal';

export function markQuickStartDismissed(campaignId: string): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(`tttrpge.quickstart.dismissed.${campaignId}`, '1');
    }
  } catch {
    // ignore
  }
}

export function isQuickStartDismissed(campaignId: string): boolean {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage.getItem(`tttrpge.quickstart.dismissed.${campaignId}`) === '1';
    }
  } catch {
    // ignore
  }
  return false;
}

export const WorkbenchModals: React.FC = () => {
  const workspaceVM = useWorkspaceViewModel();
  const managementVM = useManagementViewModel();
  const modelPickerVM = useModelPickerViewModel();
  const appearanceVM = useAppearanceViewModel();
  const noticeVM = useNoticeViewModel();
  const purePlLock = useAppearanceSelector((s) => s.prefs.purePlLock);
  const state = useAppSelector((s) => ({
    campaign: s.campaign,
    checkpoints: s.checkpoints,
    storage: s.storage,
    userRole: s.userRole,
    inspectedPromptEntry: s.inspectedPromptEntry,
    inspectedPuppetId: s.inspectedPuppetId,
    inspectedAgentId: s.inspectedAgentId,
    settingsOpen: s.settingsOpen,
    assetsOpen: s.assetsOpen,
    exportOpen: s.exportOpen,
    rosterOpen: s.rosterOpen,
    quickStartOpen: s.quickStartOpen,
  }));

  const [qsDiscoveredModels, setQsDiscoveredModels] = useState<
    Array<{ id: string; displayName?: string; contextWindow?: number }>
  >([]);
  const [qsAcpProbeInfo, setQsAcpProbeInfo] = useState<AcpProbeInfo | null>(null);
  const [qsProbing, setQsProbing] = useState(false);
  const [qsProbeError, setQsProbeError] = useState<string | null>(null);
  const [qsSaving, setQsSaving] = useState(false);

  if (!state.campaign) return null;

  const {
    campaign,
    checkpoints,
    storage,
    userRole,
    inspectedPromptEntry,
    inspectedPuppetId,
    inspectedAgentId,
    settingsOpen,
    assetsOpen,
    exportOpen,
    rosterOpen,
    quickStartOpen,
  } = state;

  const inspectedPuppet = inspectedPuppetId
    ? campaign.puppets.find((p) => p.id === inspectedPuppetId) || null
    : null;
  const inspectedAgent = inspectedAgentId
    ? campaign.agents.find((a) => a.id === inspectedAgentId) || null
    : null;

  const handleCloseQuickStart = () => {
    markQuickStartDismissed(campaign.id);
    workspaceVM.closeQuickStart();
  };

  const handleQuickStartProbeModels = async (params: {
    baseUrl: string;
    apiKey: string;
    api: 'openai-completions' | 'openai-responses' | 'anthropic-messages';
  }) => {
    setQsProbing(true);
    setQsProbeError(null);
    try {
      const catalog = await modelPickerVM.probeCustomProvider(
        params.baseUrl,
        params.apiKey,
        undefined,
        params.api
      );
      if (!catalog) {
        setQsProbeError(modelPickerVM.store.getState().error || '未能连接到该模型端点');
        return;
      }
      const key = canonicalEndpointKey(params.baseUrl);
      const matched = catalog.models.filter((m) => canonicalEndpointKey(m.baseUrl) === key);
      const list = matched.length > 0 ? matched : catalog.models;
      setQsDiscoveredModels(
        list.map((m) => ({
          id: m.id,
          displayName: m.displayName || m.id,
          contextWindow: m.contextWindow,
        }))
      );
      if (list.length === 0) {
        const prov = catalog.providers.find((p) => canonicalEndpointKey(p.baseUrl) === key);
        setQsProbeError(prov?.error || '连接成功但未返回可用模型列表，可直接手动输入模型 ID。');
      }
    } catch (err) {
      setQsProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setQsProbing(false);
    }
  };

  const handleQuickStartProbeAcp = async (params: { command: string; args: string[] }) => {
    setQsProbing(true);
    setQsProbeError(null);
    try {
      const res = await managementVM.probeAcp({ command: params.command, args: params.args });
      if (!res.ok) {
        setQsAcpProbeInfo(null);
        setQsProbeError(res.error || `无法启动或握手 ACP 命令：${params.command}`);
        return;
      }
      setQsAcpProbeInfo({
        agentName: res.agentInfo?.title || res.agentInfo?.name || res.command,
        agentVersion: res.agentInfo?.version,
        models: (res.models || []).map((m) => ({
          id: m.value,
          displayName: m.name || m.value,
        })),
        modes: (res.modes || []).map((m) => ({
          id: m.value,
          name: m.name || m.value,
        })),
      });
    } catch (err) {
      setQsAcpProbeInfo(null);
      setQsProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setQsProbing(false);
    }
  };

  const handleQuickStartApply = async (payload: QuickStartApplyPayload) => {
    setQsSaving(true);
    setQsProbeError(null);
    try {
      await managementVM.applyQuickStart(payload);
      appearanceVM.setPreference('purePlLock', payload.purePlLock);
      markQuickStartDismissed(campaign.id);
      workspaceVM.closeQuickStart();
      noticeVM.push({
        tone: 'success',
        title: payload.connectionKind === 'acp' ? '已启用 ACP 智能体开团' : '模型配置已生效',
        detail:
          payload.connectionKind === 'acp'
            ? `已连接 ${payload.acpCommand}，全部 AI 玩家与人偶已切换就绪。`
            : `主控：${payload.primaryModel} · 人偶：${payload.puppetModel || payload.primaryModel}`,
      });
    } catch (err) {
      setQsProbeError(err instanceof Error ? err.message : String(err));
    } finally {
      setQsSaving(false);
    }
  };

  return (
    <>
      {rosterOpen && (
        <CastRosterModal
          agents={campaign.agents}
          puppets={campaign.puppets}
          onInspectAgent={workspaceVM.inspectAgent}
          onInspectPuppet={workspaceVM.inspectPuppet}
          onCreateAgent={managementVM.createAgent}
          onCreatePuppet={managementVM.createPuppet}
          onListSharedAgents={() => managementVM.listSharedAgents()}
          onMountSharedAgent={(sharedId, mode) =>
            managementVM.mountSharedAgent(sharedId, { mode })
          }
          onImportAgentBundle={(bundle) => managementVM.importAgentBundle({ bundle })}
          onClose={workspaceVM.closeRoster}
        />
      )}

      {inspectedPromptEntry && (
        <PromptInspectorModal
          entry={inspectedPromptEntry}
          puppet={campaign.puppets.find((p) => p.id === inspectedPromptEntry.speakerId)}
          allLore={campaign.lore}
          recentStage={campaign.stageEntries}
          onClose={() => workspaceVM.inspectPrompt(null)}
        />
      )}

      {inspectedPuppet && (
        <PuppetInspectorModal
          puppet={inspectedPuppet}
          allLore={campaign.lore}
          assets={campaign.assets}
          userRole={userRole}
          onSwitchOutfit={managementVM.switchPuppetOutfit}
          onAddOutfit={managementVM.addPuppetOutfit}
          onUpdatePuppetConfig={managementVM.updatePuppetConfig}
          onLoadContextFiles={managementVM.getPuppetContextFiles}
          onSaveContextFile={managementVM.savePuppetContextFile}
          onClose={() => workspaceVM.inspectPuppet(null)}
        />
      )}

      {inspectedAgent && (
        <AgentWorkbenchModal
          agent={inspectedAgent}
          allAgents={campaign.agents}
          assets={campaign.assets}
          userRole={userRole}
          onSelectAgent={workspaceVM.inspectAgent}
          onChangeRole={workspaceVM.setUserRole}
          onClose={() => workspaceVM.inspectAgent(null)}
        />
      )}

      {assetsOpen && (
        <AssetLibraryModal
          assets={campaign.assets}
          puppets={campaign.puppets}
          agents={campaign.agents}
          onUploadAsset={managementVM.uploadAsset}
          onImportSillyTavernCard={managementVM.importSillyTavernCard}
          onImportWorldInfo={managementVM.importLore}
          onBindAssetToPuppet={managementVM.bindAssetToPuppet}
          onBindAssetToPlayer={managementVM.bindAssetToPlayer}
          onClose={workspaceVM.closeAssets}
        />
      )}

      {exportOpen && <ExportStudioModal userRole={userRole} onClose={workspaceVM.closeExport} />}

      {settingsOpen && (
        <SettingsModal
          userRole={userRole}
          onChangeRole={workspaceVM.setUserRole}
          purePlLock={purePlLock}
          onTogglePurePlLock={(locked) => appearanceVM.setPreference('purePlLock', locked)}
          onOpenQuickStart={() => {
            workspaceVM.closeSettings();
            workspaceVM.openQuickStart();
          }}
          campaignTitle={campaign.title}
          activeProjectId={campaign.id}
          onOpenRoster={workspaceVM.openRoster}
          modelConfig={campaign.modelConfig}
          storage={storage}
          onUpdateModelConfig={managementVM.updateSettings}
          maxAutonomousTurns={campaign.maxAutonomousTurns ?? 3}
          diceRuleset={campaign.diceRuleset ?? 'graded_8tier'}
          onUpdateProjectSettings={managementVM.updateProjectSettings}
          checkpoints={checkpoints}
          onSaveCheckpoint={managementVM.saveCheckpoint}
          onRestoreCheckpoint={managementVM.restoreCheckpoint}
          onOpenAssets={workspaceVM.openAssets}
          onOpenExport={workspaceVM.openExport}
          onResetDemo={workspaceVM.resetCampaign}
          onClose={workspaceVM.closeSettings}
        />
      )}

      <QuickStartModal
        open={quickStartOpen}
        initialConnectionKind={campaign.modelConfig.agentMode === 'acp_live' ? 'acp' : 'llm_api'}
        initialBaseUrl={campaign.modelConfig.agentBaseUrl || ''}
        initialApiKey={campaign.modelConfig.agentApiKey || ''}
        initialPrimaryModel={
          campaign.modelConfig.agentMode === 'acp_live'
            ? campaign.modelConfig.acpModel || ''
            : campaign.modelConfig.agentModel && campaign.modelConfig.agentModel !== 'demo'
              ? campaign.modelConfig.agentModel
              : ''
        }
        initialPuppetModel={
          campaign.modelConfig.puppetRunMode === 'acp'
            ? campaign.modelConfig.puppetAcpModel || ''
            : campaign.modelConfig.puppetModel && campaign.modelConfig.puppetModel !== 'demo'
              ? campaign.modelConfig.puppetModel
              : ''
        }
        initialPurePlLock={purePlLock}
        initialAcpCommand={campaign.modelConfig.acpCommand || 'omp'}
        initialAcpArgs={
          campaign.modelConfig.acpArgs && campaign.modelConfig.acpArgs.length > 0
            ? campaign.modelConfig.acpArgs
            : ['--mode=acp']
        }
        initialAcpModeId={campaign.modelConfig.acpModeId || ''}
        discoveredModels={qsDiscoveredModels}
        acpProbeInfo={qsAcpProbeInfo}
        probingModels={qsProbing}
        probeError={qsProbeError}
        saving={qsSaving}
        onProbeModels={handleQuickStartProbeModels}
        onProbeAcp={handleQuickStartProbeAcp}
        onApply={handleQuickStartApply}
        onOpenFullSettings={() => {
          markQuickStartDismissed(campaign.id);
          workspaceVM.closeQuickStart();
          workspaceVM.openSettings();
        }}
        onClose={handleCloseQuickStart}
      />
    </>
  );
};
