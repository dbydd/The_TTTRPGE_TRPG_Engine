import fs from 'node:fs';
import path from 'node:path';
import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { createHindsightExtension } from '@dbydd/pi-hindsight-s1enhanced';
import type {
  CampaignSnapshot,
  HindsightRagConfig,
  PiAgentProfile,
  PuppetCard,
} from '../types';
import { getSharedAgentHindsightBankId } from './sharedAgentVault';

function sanitizeBankPart(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'default'
  );
}

/**
 * Strips trailing `/v1` or `/v1/systemone` because `system-one-core`'s
 * `HttpSystemOneProvider` appends `/v1/systemone` onto `baseUrl`.
 */
function normalizeSystemOneOrigin(raw: string): string {
  return raw
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/v1\/systemone$/i, '')
    .replace(/\/v1$/i, '');
}

export function getProjectBankPrefix(projectId: string): string {
  return `tttrpge-${sanitizeBankPart(projectId)}-`;
}

export function getPublicBankId(projectId: string): string {
  return `${getProjectBankPrefix(projectId)}public`;
}

/**
 * Clears all Hindsight memory banks strictly scoped to `projectId` (`tttrpge-<projectId>-*`).
 * Never touches banks belonging to any other project or user workspace.
 */
export async function clearProjectHindsightBanks(camp: CampaignSnapshot): Promise<string[]> {
  const hs = resolveEffectiveHindsightConfig(camp);
  if (!hs) return [];
  const prefix = getProjectBankPrefix(camp.id);
  const headers: Record<string, string> = {};
  if (hs.apiKey) headers.Authorization = `Bearer ${hs.apiKey}`;

  const bankIds = new Set<string>([
    getPublicBankId(camp.id),
    ...camp.agents.filter((a) => a.kind !== 'human_pl').map((a) => getAgentPrivateBankId(camp.id, a.id)),
    ...camp.puppets.map((p) => getPuppetPrivateBankId(camp.id, p.id)),
  ]);

  try {
    const listRes = await fetch(`${hs.baseUrl}/v1/default/banks`, {
      headers,
      signal: AbortSignal.timeout(4000),
    });
    if (listRes.ok) {
      const data = (await listRes.json()) as { banks?: Array<{ bank_id?: string }> };
      for (const b of data.banks || []) {
        if (b.bank_id && b.bank_id.startsWith(prefix)) {
          bankIds.add(b.bank_id);
        }
      }
    }
  } catch {
    // Hindsight server may be offline; best-effort only
  }

  const cleared: string[] = [];
  for (const bankId of bankIds) {
    if (!bankId.startsWith(prefix)) continue;
    try {
      const delRes = await fetch(
        `${hs.baseUrl}/v1/default/banks/${encodeURIComponent(bankId)}/memories`,
        {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(4000),
        }
      );
      if (delRes.ok) cleared.push(bankId);
    } catch {
      // ignore individual bank failure
    }
  }
  return cleared;
}

export function getAgentPrivateBankId(
  projectId: string,
  agentId: string,
  agent?: Pick<PiAgentProfile, 'sharedRef'>
): string {
  if (agent?.sharedRef?.sharedId && agent.sharedRef.syncMemoryBank !== false) {
    return getSharedAgentHindsightBankId(agent.sharedRef.sharedId);
  }
  return `tttrpge-${sanitizeBankPart(projectId)}-agent-${sanitizeBankPart(agentId)}`;
}

export function getPuppetPrivateBankId(projectId: string, puppetId: string): string {
  return `tttrpge-${sanitizeBankPart(projectId)}-puppet-${sanitizeBankPart(puppetId)}`;
}

export function resolveEffectiveHindsightConfig(
  camp: CampaignSnapshot
): HindsightRagConfig | null {
  const hs = camp.modelConfig.hindsight;
  if (!hs?.enabled) return null;
  const baseUrl = (hs.baseUrl || 'http://127.0.0.1:8888').trim().replace(/\/+$/, '');
  if (!baseUrl) return null;
  return {
    enabled: true,
    baseUrl,
    ...(hs.apiKey?.trim() ? { apiKey: hs.apiKey.trim() } : {}),
    enableForPuppets: hs.enableForPuppets !== false,
    decisionRouting: hs.decisionRouting !== false,
    autoRetain: hs.autoRetain !== false,
    recallBudget: hs.recallBudget || 'mid',
    ...(typeof hs.maxRecallTokens === 'number' && hs.maxRecallTokens > 0
      ? { maxRecallTokens: Math.round(hs.maxRecallTokens) }
      : {}),
  };
}

function buildSystemOneBlock(camp: CampaignSnapshot, decisionRouting: boolean) {
  const s1 = camp.modelConfig.systemOne;
  const rawBase = s1?.baseUrl || camp.modelConfig.agentBaseUrl || '';
  const enabled = decisionRouting && s1?.mode !== 'off' && Boolean(rawBase);
  const origin = normalizeSystemOneOrigin(rawBase);
  const model = s1?.model?.trim() || camp.modelConfig.agentModel || '';
  const apiKey = s1?.apiKey || camp.modelConfig.agentApiKey || '';
  return {
    enabled,
    baseUrl: origin,
    model,
    ...(apiKey ? { apiKey } : {}),
  };
}

/**
 * Materializes an isolated `<agentDir>/hindsight.json` for one Player/KP AgentSession
 * and returns a configured Pi 1.7.0 `ExtensionFactory` backed by `@dbydd/pi-hindsight-s1enhanced`.
 *
 * Strict Firewall Guarantees:
 * - Never reads or modifies `~/.pi/agent/hindsight.json` (`ignoreHostGlobalConfig: true`)
 * - KP (`kind === 'kp'`): owns `tttrpge-<proj>-agent-kp-core` (private truth & prep) + R/W `tttrpge-<proj>-public`
 * - AI PL: owns `tttrpge-<proj>-agent-<id>` (private deductions) + Read-Only `tttrpge-<proj>-public`
 *   (ZERO read access to KP's bank or any other player's bank!)
 */
export function buildAgentHindsightExtension(params: {
  cwd: string;
  agentDir: string;
  camp: CampaignSnapshot;
  agent: PiAgentProfile;
}): {
  extensionFactory: ExtensionFactory;
  privateBankId: string;
  publicBankId: string;
} | null {
  const { cwd, agentDir, camp, agent } = params;
  const hs = resolveEffectiveHindsightConfig(camp);
  if (!hs) return null;

  const isKp = agent.kind === 'kp';
  const privateBankId = getAgentPrivateBankId(camp.id, agent.id, agent);
  const publicBankId = getPublicBankId(camp.id);
  const useDecision = Boolean(hs.decisionRouting);
  const systemOne = buildSystemOneBlock(camp, useDecision);

  const configPayload = {
    enabled: true,
    setupComplete: true,
    agentUse: 'conversation',
    scope: {
      mode: 'isolated-bank',
      projectId: `${camp.id}:${agent.id}`,
      projectIdStrategy: 'basename',
      includeSharedObservations: false,
      userScopeTags: [],
    },
    hindsight: {
      baseUrl: hs.baseUrl,
      ...(hs.apiKey ? { apiKey: hs.apiKey } : {}),
      timeoutMs: 12000,
    },
    banks: [
      {
        id: isKp ? 'kp-private' : 'player-private',
        alias: 'project',
        enabled: true,
        access: 'read-write',
        derive: 'manual',
        bankId: privateBankId,
        description: isKp
          ? `主持人 KP「${agent.name}」在跑团《${camp.title}》中的绝密真相、幕后设定、裁决记录与备团记忆。`
          : `玩家「${agent.name}」（控「${agent.boundPuppetName}」）在跑团《${camp.title}》中的私有推理笔记、线索整理与个人桌边对话记忆。`,
        recall: { enabled: true },
        retain: {
          enabled: Boolean(hs.autoRetain),
          mode: hs.autoRetain ? (systemOne.enabled ? 'decision' : 'auto') : 'explicit-only',
        },
      },
      {
        id: 'campaign-public',
        alias: 'user',
        enabled: true,
        access: isKp ? 'read-write' : 'read',
        derive: 'manual',
        bankId: publicBankId,
        description: `跑团《${camp.title}》的公开世界观设定（L1）、已公开解锁的调查线索（L2）与公开舞台演出史。`,
        recall: { enabled: true },
        retain: {
          enabled: isKp,
          mode: isKp ? 'explicit-only' : 'off',
        },
      },
    ],
    recall: {
      enabled: true,
      mode: systemOne.enabled ? 'decision' : 'auto',
      bankMode: systemOne.enabled ? 'decision' : 'fixed',
      budget: hs.recallBudget || 'mid',
      ...(hs.maxRecallTokens
        ? {
            maxTokens: hs.maxRecallTokens,
            userMaxTokens: Math.round(hs.maxRecallTokens * 0.6),
          }
        : {}),
      topK: 8,
      roles: ['user', 'assistant'],
      contextTurns: 3,
      queryPreamble: isKp
        ? `跑团《${camp.title}》KP 绝密真相、设定备忘、裁决记录与人物动机检索：`
        : `跑团《${camp.title}》玩家「${agent.name}」的私有推理笔记、线索整理、约定与历史对话检索：`,
      userQueryPreamble: `跑团《${camp.title}》公开规则、已解锁线索与历史舞台剧情检索：`,
      timeoutMs: 8000,
    },
    retain: {
      enabled: Boolean(hs.autoRetain),
      queuePath: path.join(agentDir, 'hindsight-queue.jsonl'),
      flushIntervalMs: 30000,
      timeoutMs: 12000,
    },
    decision: {
      enabled: systemOne.enabled,
      model: `${systemOne.model}`,
      threshold: camp.modelConfig.systemOne?.threshold ?? 0.55,
      fallback: {
        recallBanks: [isKp ? 'kp-private' : 'player-private', 'campaign-public'],
        retainBanks: hs.autoRetain ? [isKp ? 'kp-private' : 'player-private'] : [],
      },
      systemOne,
    },
    notifications: {
      startup: false,
      recall: false,
      retain: false,
    },
  };

  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, 'hindsight.json'),
    `${JSON.stringify(configPayload, null, 2)}\n`,
    'utf-8'
  );

  return {
    extensionFactory: createHindsightExtension({
      cwd,
      agentDir,
      ignoreHostGlobalConfig: true,
    }),
    privateBankId,
    publicBankId,
  };
}

/**
 * Materializes an isolated `<agentDir>/hindsight.json` for one Puppet (IC Stage) AgentSession.
 *
 * Strict IC Firewall:
 * - Reads ONLY `tttrpge-<proj>-puppet-<id>` (own IC experiences & L3 memories) + Read-Only `tttrpge-<proj>-public`
 * - ZERO access to `agent-*` OOC banks or `kp-core` L4 secrets!
 */
export function buildPuppetHindsightExtension(params: {
  cwd: string;
  agentDir: string;
  camp: CampaignSnapshot;
  puppet: PuppetCard;
}): {
  extensionFactory: ExtensionFactory;
  privateBankId: string;
  publicBankId: string;
} | null {
  const { cwd, agentDir, camp, puppet } = params;
  const hs = resolveEffectiveHindsightConfig(camp);
  if (!hs || hs.enableForPuppets === false) return null;

  const privateBankId = getPuppetPrivateBankId(camp.id, puppet.id);
  const publicBankId = getPublicBankId(camp.id);
  const systemOne = buildSystemOneBlock(camp, Boolean(hs.decisionRouting));

  const configPayload = {
    enabled: true,
    setupComplete: true,
    agentUse: 'conversation',
    scope: {
      mode: 'isolated-bank',
      projectId: `${camp.id}:puppet:${puppet.id}`,
      projectIdStrategy: 'basename',
      includeSharedObservations: false,
      userScopeTags: [],
    },
    hindsight: {
      baseUrl: hs.baseUrl,
      ...(hs.apiKey ? { apiKey: hs.apiKey } : {}),
      timeoutMs: 10000,
    },
    banks: [
      {
        id: 'puppet-self',
        alias: 'project',
        enabled: true,
        access: 'read-write',
        derive: 'manual',
        bankId: privateBankId,
        description: `舞台角色「${puppet.name}」（${puppet.titleLine}）的纯戏内亲历记忆、感官细节与 L3 私有记忆（不含任何 OOC 场外信息）。`,
        recall: { enabled: true },
        retain: {
          enabled: Boolean(hs.autoRetain),
          mode: hs.autoRetain ? 'auto' : 'explicit-only',
        },
      },
      {
        id: 'campaign-public',
        alias: 'user',
        enabled: true,
        access: 'read',
        derive: 'manual',
        bankId: publicBankId,
        description: `跑团《${camp.title}》中所有在场角色都能感知的公开规则（L1）、已公开线索（L2）与公开舞台史。`,
        recall: { enabled: true },
        retain: { enabled: false, mode: 'off' },
      },
    ],
    recall: {
      enabled: true,
      mode: systemOne.enabled ? 'decision' : 'auto',
      bankMode: systemOne.enabled ? 'decision' : 'fixed',
      budget: hs.recallBudget || 'low',
      ...(hs.maxRecallTokens
        ? {
            maxTokens: hs.maxRecallTokens,
            userMaxTokens: Math.round(hs.maxRecallTokens * 0.6),
          }
        : {}),
      topK: 6,
      roles: ['user', 'assistant'],
      contextTurns: 2,
      queryPreamble: `舞台角色「${puppet.name}」的亲历事件、感官记忆、人际细节与私有背景检索：`,
      userQueryPreamble: `跑团《${camp.title}》公开场景规则、已发现线索与过往舞台事件检索：`,
      timeoutMs: 6000,
    },
    retain: {
      enabled: Boolean(hs.autoRetain),
      queuePath: path.join(agentDir, 'hindsight-queue.jsonl'),
      flushIntervalMs: 45000,
      timeoutMs: 10000,
    },
    decision: {
      enabled: systemOne.enabled,
      model: `${systemOne.model}`,
      threshold: camp.modelConfig.systemOne?.threshold ?? 0.55,
      fallback: {
        recallBanks: ['puppet-self', 'campaign-public'],
        retainBanks: hs.autoRetain ? ['puppet-self'] : [],
      },
      systemOne,
    },
    notifications: {
      startup: false,
      recall: false,
      retain: false,
    },
  };

  fs.mkdirSync(agentDir, { recursive: true });
  fs.writeFileSync(
    path.join(agentDir, 'hindsight.json'),
    `${JSON.stringify(configPayload, null, 2)}\n`,
    'utf-8'
  );

  return {
    extensionFactory: createHindsightExtension({
      cwd,
      agentDir,
      ignoreHostGlobalConfig: true,
    }),
    privateBankId,
    publicBankId,
  };
}
