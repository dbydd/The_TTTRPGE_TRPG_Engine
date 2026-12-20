import type { AcpSessionHub } from '../acp';
import type { ProjectManager } from '../db/projectManager';
import type { PiPuppetHub } from '../engine/piPuppetHub';
import type { PiSessionHub } from '../engine/piSessionHub';
import type { CampaignSnapshot, PiAgentProfile, PuppetCard } from '../types';
import type { CampaignDirectorService } from './campaignDirectorService';
import type { DiceMaidenService } from './diceMaidenService';
import type { ModelCatalogService } from './modelCatalogService';
import type { PiObservatoryService } from './piObservatoryService';
import type { ProjectWatcherService } from './projectWatcher';
import type { RealtimeHub } from './realtimeHub';
import type { StageOrchestrator } from './stageOrchestrator';
import type { StickerService } from './stickerService';
import type { TableOrchestrator } from './tableOrchestrator';
import type { TurnQueue } from './turnQueue';
import type { WorldBoxService } from './worldBoxService';

export interface ServerPaths {
  repoRoot: string;
  builtinStickersDir: string;
  webDistDir: string;
}

export interface ServerContext {
  projects: ProjectManager;
  realtime: RealtimeHub;
  projectWatcher: ProjectWatcherService;
  campaignDirector: CampaignDirectorService;
  stickers: StickerService;
  diceMaiden: DiceMaidenService;
  piPuppetHub: PiPuppetHub;
  piHub: PiSessionHub;
  stage: StageOrchestrator;
  table: TableOrchestrator;
  modelCatalog: ModelCatalogService;
  piObservatory: PiObservatoryService;
  /** Background AI turn queue; absent in hand-built test contexts (routes then run turns inline). */
  turns?: TurnQueue;
  worldBox?: WorldBoxService;
  acpHub?: AcpSessionHub;
  getMcpUrlBase?: () => string;
  paths: ServerPaths;
}

export function nowLabel(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function getKpAgent(camp: CampaignSnapshot): PiAgentProfile | undefined {
  return camp.agents.find((a) => a.kind === 'kp') ?? camp.agents[0];
}

export function getHumanAgent(camp: CampaignSnapshot): PiAgentProfile | undefined {
  return camp.agents.find((a) => a.kind === 'human_pl') ?? camp.agents[0];
}

export function getHumanBoundPuppet(camp: CampaignSnapshot): PuppetCard | undefined {
  const human = getHumanAgent(camp);
  if (human?.boundPuppetId) {
    const found = camp.puppets.find((p) => p.id === human.boundPuppetId);
    if (found) return found;
  }
  return camp.puppets.find((p) => p.roleType === 'pc') ?? camp.puppets[0];
}

export function buildDefaultAvatarSvg(label: string, accent = '#44b5ad'): string {
  const clean = (label || 'TR').trim().slice(0, 2).toUpperCase();
  const safeAccent = /^#[0-9a-fA-F]{3,8}$/.test(accent) ? accent : '#44b5ad';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="96" height="96" rx="18" fill="#131c19"/><rect x="3" y="3" width="90" height="90" rx="16" fill="none" stroke="${safeAccent}" stroke-opacity="0.45" stroke-width="2"/><text x="48" y="55" text-anchor="middle" fill="${safeAccent}" font-family="-apple-system,BlinkMacSystemFont,sans-serif" font-size="30" font-weight="700">${clean}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}
