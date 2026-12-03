import React from 'react';
import {
  useAppSelector,
  useManagementViewModel,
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

export const WorkbenchModals: React.FC = () => {
  const workspaceVM = useWorkspaceViewModel();
  const managementVM = useManagementViewModel();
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
  }));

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
  } = state;

  const inspectedPuppet = inspectedPuppetId
    ? campaign.puppets.find((p) => p.id === inspectedPuppetId) || null
    : null;
  const inspectedAgent = inspectedAgentId
    ? campaign.agents.find((a) => a.id === inspectedAgentId) || null
    : null;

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
    </>
  );
};
