import type { ServerWebSocket } from 'bun';
import type { ProjectManager } from '../db/projectManager';
import {
  attachCampaignAgentsTelemetry,
  type LiveAgentTelemetryOverride,
  warmCampaignUpstreamPricing,
} from '../engine/agentTelemetry';
import type { PiPuppetHub } from '../engine/piPuppetHub';
import type {
  AgentLiveTraceEvent,
  CampaignSnapshot,
  PiAgentProfile,
  UserRole,
  WidgetHostDispatchEvent,
} from '../types';
import {
  canReceiveAgentTrace,
  parseViewerRole,
  projectCampaignForRole,
} from './visibilityProjection';

export interface RealtimeHubDeps {
  projects: ProjectManager;
  piPuppetHub: PiPuppetHub;
}

export class RealtimeHub {
  readonly wsClients = new Map<ServerWebSocket<unknown>, UserRole>();
  private readonly projects: ProjectManager;
  private readonly piPuppetHub: PiPuppetHub;
  private telemetryOverrideProvider?: (
    projectId: string,
    agentId: string
  ) => LiveAgentTelemetryOverride | null;

  constructor(deps: RealtimeHubDeps) {
    this.projects = deps.projects;
    this.piPuppetHub = deps.piPuppetHub;
  }

  setTelemetryOverrideProvider(
    provider: (projectId: string, agentId: string) => LiveAgentTelemetryOverride | null
  ): void {
    this.telemetryOverrideProvider = provider;
  }

  private enrichCampaign(camp: CampaignSnapshot): CampaignSnapshot {
    const store = this.projects.getStore(camp.id);
    warmCampaignUpstreamPricing(camp, () => {
      if (this.wsClients.size > 0) {
        try {
          this.broadcastCampaign(store.load());
        } catch {
          // ignore if store unavailable
        }
      }
    });
    return attachCampaignAgentsTelemetry(
      store.getProjectDir(),
      camp,
      this.telemetryOverrideProvider
    );
  }

  addClient(ws: ServerWebSocket<unknown>, initialRole: UserRole = 'human_pl'): void {
    this.wsClients.set(ws, initialRole);
  }

  setClientRole(ws: ServerWebSocket<unknown>, rawRole?: string | null): UserRole {
    const role = parseViewerRole(rawRole);
    this.wsClients.set(ws, role);
    return role;
  }

  removeClient(ws: ServerWebSocket<unknown>): void {
    this.wsClients.delete(ws);
  }

  buildPayload(viewerRole: UserRole = 'human_pl') {
    const store = this.projects.getStore();
    const rawCamp = this.enrichCampaign(store.load());
    return {
      campaign: projectCampaignForRole(rawCamp, viewerRole),
      checkpoints: store.listCheckpoints(),
      storage: store.getStorageSummary(),
    };
  }

  broadcastCampaign(
    camp: CampaignSnapshot,
    notice?: { text: string; targetTab: string }
  ): void {
    // Reactive Puppet Listener Hook: automatically diff & inject state/outfit/lore/location updates into active Puppet Pi sessions!
    void this.piPuppetHub.syncPuppetStateHooks(camp.id, camp).catch(() => {});
    const enrichedCamp = this.enrichCampaign(camp);
    const store = this.projects.getStore();
    const checkpoints = store.listCheckpoints();
    const storage = store.getStorageSummary();

    // Cache serialized payload per viewer role to avoid duplicate projection work across clients
    const encodedByRole = new Map<UserRole, string>();
    const encodeFor = (role: UserRole): string => {
      let cached = encodedByRole.get(role);
      if (!cached) {
        cached = JSON.stringify({
          type: 'campaign_sync',
          campaign: projectCampaignForRole(enrichedCamp, role),
          checkpoints,
          storage,
          notice,
        });
        encodedByRole.set(role, cached);
      }
      return cached;
    };

    for (const [ws, role] of this.wsClients.entries()) {
      try {
        ws.send(encodeFor(role));
      } catch {
        this.wsClients.delete(ws);
      }
    }
  }

  broadcastAgentActivity(
    camp: CampaignSnapshot,
    agentId: string,
    activityState: NonNullable<PiAgentProfile['activityState']>,
    statusText?: string,
    steps?: { label: string; done: boolean }[],
    channelId?: string
  ): void {
    const target = camp.agents.find((a) => a.id === agentId);
    if (!target) return;
    target.activityState = activityState;
    if (statusText) target.status = statusText;
    if (activityState === 'idle' || activityState === 'error') {
      target.activityChannelId = undefined;
      target.activitySteps = undefined;
      target.activityStartedAt = undefined;
    } else {
      target.activityChannelId = channelId;
      target.activityStartedAt = target.activityStartedAt || Date.now();
      target.activitySteps = steps;
    }
    this.broadcastCampaign(camp);
  }

  broadcastAgentTrace(
    projectId: string,
    agentId: string,
    event: AgentLiveTraceEvent
  ): void {
    const camp = this.projects.getStore().load();
    const payload = JSON.stringify({
      type: 'agent_trace',
      projectId,
      agentId,
      event,
    });
    for (const [ws, role] of this.wsClients.entries()) {
      if (!canReceiveAgentTrace(camp, agentId, role)) continue;
      try {
        ws.send(payload);
      } catch {
        this.wsClients.delete(ws);
      }
    }
  }

  /**
   * Broadcasts a live `host_to_widget` / left-pane event straight to all connected clients,
   * which forward it via `postMessage` into matching right-hand programmable widget tabs.
   */
  broadcastWidgetEvent(event: WidgetHostDispatchEvent): void {
    const payload = JSON.stringify({
      type: 'widget_event',
      event,
    });
    for (const [ws] of this.wsClients.entries()) {
      try {
        ws.send(payload);
      } catch {
        this.wsClients.delete(ws);
      }
    }
  }
}
