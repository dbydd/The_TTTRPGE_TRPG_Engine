import { getApiViewerRole, setApiViewerRole, trpgApi } from '../api/client';
import type {
  AgentLiveTraceEvent,
  CampaignSnapshot,
  CheckpointInfo,
  CustomProviderProbe,
  LiveTextStreamEvent,
  MobileTabId,
  StorageSummary,
  UserRole,
  WidgetHostDispatchEvent,
} from '../types/trpg';

export interface CampaignPayload {
  campaign: CampaignSnapshot;
  checkpoints?: CheckpointInfo[];
  storage?: StorageSummary;
}

export interface RealtimeSyncEvent extends CampaignPayload {
  notice?: { text: string; targetTab: MobileTabId };
}

export interface AgentTraceWsPayload {
  projectId: string;
  agentId: string;
  event: AgentLiveTraceEvent;
}

export type PiStatusPayload = Awaited<ReturnType<typeof trpgApi.getPiStatus>>;

export type TrpgApiClient = typeof trpgApi;

/** Lifecycle of the realtime socket, surfaced so the UI can show drops. */
export type RealtimeStatus = 'connecting' | 'online' | 'reconnecting';

export interface CampaignRepository extends TrpgApiClient {
  setViewerRole?: (role: UserRole) => void;
  connectRealtime: (
    onSync: (event: RealtimeSyncEvent) => void,
    onAgentTrace?: (payload: AgentTraceWsPayload) => void,
    onWidgetEvent?: (event: WidgetHostDispatchEvent) => void,
    onStatus?: (status: RealtimeStatus) => void,
    onTextStream?: (event: LiveTextStreamEvent, projectId?: string) => void
  ) => () => void;
}

let activeRealtimeSocket: WebSocket | null = null;
let currentRealtimeRole: UserRole = getApiViewerRole();

export const httpCampaignRepository: CampaignRepository = {
  ...trpgApi,

  setViewerRole(role: UserRole) {
    currentRealtimeRole = role;
    setApiViewerRole(role);
    if (activeRealtimeSocket && activeRealtimeSocket.readyState === WebSocket.OPEN) {
      try {
        activeRealtimeSocket.send(JSON.stringify({ type: 'set_role', role }));
      } catch {
        // reconnect will carry the latest role in query string
      }
    }
  },

  discoverModels(extraProviders?: CustomProviderProbe[]) {
    return trpgApi.discoverModels(
      extraProviders?.map((p) => ({
        ...(p.id ? { id: p.id } : {}),
        ...(p.name ? { name: p.name } : {}),
        ...(p.api ? { api: p.api } : {}),
        baseUrl: p.baseUrl,
        ...(p.apiKey ? { apiKey: p.apiKey } : {}),
      }))
    );
  },

  connectRealtime(
    onSync: (event: RealtimeSyncEvent) => void,
    onAgentTrace?: (payload: AgentTraceWsPayload) => void,
    onWidgetEvent?: (event: WidgetHostDispatchEvent) => void,
    onStatus?: (status: RealtimeStatus) => void,
    onTextStream?: (event: LiveTextStreamEvent, projectId?: string) => void
  ): () => void {
    if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
      return () => {};
    }

    let disposed = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let attempt = 0;
    let everOpened = false;
    const reportStatus = (status: RealtimeStatus) => {
      try {
        onStatus?.(status);
      } catch {
        // status listeners must not break the socket loop
      }
    };

    const clearTimers = () => {
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (heartbeatTimer !== null) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    };

    const scheduleReconnect = () => {
      if (disposed || reconnectTimer !== null) return;
      const delayMs = Math.min(3000, 500 * Math.pow(1.6, attempt));
      attempt = Math.min(attempt + 1, 6);
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        openSocket();
      }, delayMs);
    };

    const openSocket = () => {
      if (disposed) return;
      if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
        return;
      }
      clearTimers();

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      let socket: WebSocket;
      try {
        socket = new WebSocket(
          `${proto}//${window.location.host}/ws?role=${encodeURIComponent(currentRealtimeRole)}`
        );
      } catch {
        scheduleReconnect();
        return;
      }
      ws = socket;
      activeRealtimeSocket = socket;

      socket.onopen = () => {
        if (disposed || ws !== socket) {
          socket.close();
          return;
        }
        attempt = 0;
        everOpened = true;
        reportStatus('online');
        try {
          socket.send(JSON.stringify({ type: 'set_role', role: currentRealtimeRole }));
        } catch {
          // ignore
        }
        heartbeatTimer = setInterval(() => {
          if (socket.readyState === WebSocket.OPEN) {
            try {
              socket.send('{"type":"ping"}');
            } catch {
              // onclose will reconnect
            }
          }
        }, 20_000);
      };

      socket.onmessage = (ev) => {
        if (disposed || ws !== socket) return;
        try {
          const msg = JSON.parse(ev.data) as {
            type?: string;
            projectId?: string;
            agentId?: string;
            event?: AgentLiveTraceEvent | WidgetHostDispatchEvent | LiveTextStreamEvent;
            campaign?: CampaignSnapshot;
            checkpoints?: CheckpointInfo[];
            storage?: StorageSummary;
            notice?: { text: string; targetTab: MobileTabId };
          };
          if (msg.type === 'campaign_sync' && msg.campaign) {
            onSync({
              campaign: msg.campaign,
              checkpoints: msg.checkpoints,
              storage: msg.storage,
              notice: msg.notice,
            });
          } else if (msg.type === 'agent_trace' && msg.agentId && msg.event) {
            onAgentTrace?.({
              projectId: msg.projectId || '',
              agentId: msg.agentId,
              event: msg.event as AgentLiveTraceEvent,
            });
          } else if (msg.type === 'widget_event' && msg.event) {
            onWidgetEvent?.(msg.event as WidgetHostDispatchEvent);
          } else if (msg.type === 'text_stream' && msg.event) {
            onTextStream?.(msg.event as LiveTextStreamEvent, msg.projectId);
          }
        } catch {
          // ignore malformed frame
        }
      };

      socket.onerror = () => {
        // Close will follow and trigger scheduleReconnect
      };

      socket.onclose = () => {
        if (ws === socket) {
          ws = null;
        }
        if (activeRealtimeSocket === socket) {
          activeRealtimeSocket = null;
        }
        if (heartbeatTimer !== null) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (!disposed) {
          reportStatus(everOpened ? 'reconnecting' : 'connecting');
          scheduleReconnect();
        }
      };
    };

    const ensureConnected = () => {
      if (disposed) return;
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        attempt = 0;
        clearTimers();
        openSocket();
      }
    };

    const handleVisibility = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
        ensureConnected();
      }
    };

    window.addEventListener('online', ensureConnected);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibility);
    }

    reportStatus('connecting');
    openSocket();

    return () => {
      disposed = true;
      clearTimers();
      window.removeEventListener('online', ensureConnected);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', handleVisibility);
      }
      if (ws) {
        if (activeRealtimeSocket === ws) {
          activeRealtimeSocket = null;
        }
        try {
          ws.close();
        } catch {
          // ignore
        }
        ws = null;
      }
    };
  },
};
