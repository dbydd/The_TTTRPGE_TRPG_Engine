import type { CampaignSnapshot, ModelRoutingConfig, PiAgentProfile, PuppetCard } from '../types';
import type { AcpCommandConfig } from './types';

export const DEFAULT_ACP_COMMAND = 'omp';
export const DEFAULT_ACP_ARGS = ['--mode=acp'];

/**
 * Normalizes `acpArgs` coming from JSON payloads (either `string[]` or a whitespace-delimited string).
 */
export function normalizeAcpArgs(raw: unknown): string[] | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (Array.isArray(raw)) {
    return raw
      .filter((item): item is string => typeof item === 'string')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
  }
  return undefined;
}

export function normalizeOptionalString(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed || undefined;
}

/**
 * Sanitizes ACP-related fields on a `ModelRoutingConfig` patch before saving to `project.json`.
 */
export function normalizeModelRoutingAcpFields(
  target: ModelRoutingConfig,
  patch: Partial<ModelRoutingConfig>
): void {
  if (
    patch.agentMode === 'demo' ||
    patch.agentMode === 'magpie_live' ||
    patch.agentMode === 'pi_cli_live' ||
    patch.agentMode === 'acp_live'
  ) {
    target.agentMode = patch.agentMode;
  }
  if ('acpCommand' in patch) {
    const clean = normalizeOptionalString(patch.acpCommand);
    if (clean) target.acpCommand = clean;
    else delete target.acpCommand;
  }
  if ('acpArgs' in patch) {
    const args = normalizeAcpArgs(patch.acpArgs);
    if (args !== undefined) target.acpArgs = args;
    else delete target.acpArgs;
  }
  if ('acpModel' in patch) {
    const clean = normalizeOptionalString(patch.acpModel);
    if (clean) target.acpModel = clean;
    else delete target.acpModel;
  }
  if ('acpModeId' in patch) {
    const clean = normalizeOptionalString(patch.acpModeId);
    if (clean) target.acpModeId = clean;
    else delete target.acpModeId;
  }
  if ('puppetRunMode' in patch) {
    if (patch.puppetRunMode === 'llm_api' || patch.puppetRunMode === 'acp') {
      target.puppetRunMode = patch.puppetRunMode;
    } else {
      delete target.puppetRunMode;
    }
  }
  if ('puppetAcpCommand' in patch) {
    const clean = normalizeOptionalString(patch.puppetAcpCommand);
    if (clean) target.puppetAcpCommand = clean;
    else delete target.puppetAcpCommand;
  }
  if ('puppetAcpArgs' in patch) {
    const args = normalizeAcpArgs(patch.puppetAcpArgs);
    if (args !== undefined) target.puppetAcpArgs = args;
    else delete target.puppetAcpArgs;
  }
  if ('puppetAcpModel' in patch) {
    const clean = normalizeOptionalString(patch.puppetAcpModel);
    if (clean) target.puppetAcpModel = clean;
    else delete target.puppetAcpModel;
  }
  if ('puppetAcpModeId' in patch) {
    const clean = normalizeOptionalString(patch.puppetAcpModeId);
    if (clean) target.puppetAcpModeId = clean;
    else delete target.puppetAcpModeId;
  }
}

export function shouldUseAcpForAgent(agent: PiAgentProfile, camp: CampaignSnapshot): boolean {
  if (agent.kind === 'human_pl') return false;
  if (agent.llmConfig.mode === 'acp_live') return true;
  if (agent.llmConfig.mode === 'demo' && camp.modelConfig.agentMode === 'acp_live') {
    const cmd = (agent.llmConfig.acpCommand || camp.modelConfig.acpCommand || DEFAULT_ACP_COMMAND).trim();
    return Boolean(cmd);
  }
  return false;
}

export function resolveAgentAcpConfig(
  agent: PiAgentProfile,
  camp: CampaignSnapshot
): AcpCommandConfig {
  const command = (
    agent.llmConfig.acpCommand ||
    camp.modelConfig.acpCommand ||
    DEFAULT_ACP_COMMAND
  ).trim();
  const args =
    agent.llmConfig.acpArgs !== undefined
      ? [...agent.llmConfig.acpArgs]
      : camp.modelConfig.acpArgs !== undefined
        ? [...camp.modelConfig.acpArgs]
        : [...DEFAULT_ACP_ARGS];
  const model =
    normalizeOptionalString(agent.llmConfig.model) ??
    normalizeOptionalString(camp.modelConfig.acpModel);
  const modeId =
    normalizeOptionalString(agent.llmConfig.acpModeId) ??
    normalizeOptionalString(camp.modelConfig.acpModeId);

  return {
    command: command || DEFAULT_ACP_COMMAND,
    args,
    ...(model ? { model } : {}),
    ...(modeId ? { modeId } : {}),
  };
}

export function shouldUseAcpForPuppet(puppet: PuppetCard, camp: CampaignSnapshot): boolean {
  if (puppet.llmConfig?.runMode === 'acp') return true;
  if (!puppet.llmConfig?.runMode && camp.modelConfig.puppetRunMode === 'acp') {
    const cmd = (
      puppet.llmConfig?.acpCommand ||
      camp.modelConfig.puppetAcpCommand ||
      camp.modelConfig.acpCommand ||
      DEFAULT_ACP_COMMAND
    ).trim();
    return Boolean(cmd);
  }
  return false;
}

export function resolvePuppetAcpConfig(
  puppet: PuppetCard,
  camp: CampaignSnapshot
): AcpCommandConfig {
  const command = (
    puppet.llmConfig?.acpCommand ||
    camp.modelConfig.puppetAcpCommand ||
    camp.modelConfig.acpCommand ||
    DEFAULT_ACP_COMMAND
  ).trim();
  const args =
    puppet.llmConfig?.acpArgs !== undefined
      ? [...puppet.llmConfig.acpArgs]
      : camp.modelConfig.puppetAcpArgs !== undefined
        ? [...camp.modelConfig.puppetAcpArgs]
        : camp.modelConfig.acpArgs !== undefined
          ? [...camp.modelConfig.acpArgs]
          : [...DEFAULT_ACP_ARGS];
  const model =
    normalizeOptionalString(puppet.llmConfig?.model) ??
    normalizeOptionalString(camp.modelConfig.puppetAcpModel) ??
    normalizeOptionalString(camp.modelConfig.acpModel);
  const modeId =
    normalizeOptionalString(puppet.llmConfig?.acpModeId) ??
    normalizeOptionalString(camp.modelConfig.puppetAcpModeId) ??
    normalizeOptionalString(camp.modelConfig.acpModeId);

  return {
    command: command || DEFAULT_ACP_COMMAND,
    args,
    ...(model ? { model } : {}),
    ...(modeId ? { modeId } : {}),
  };
}
