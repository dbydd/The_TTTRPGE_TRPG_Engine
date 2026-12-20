import type {
  WorldBoxBlueprint,
  WorldBoxEffectiveLandmark,
  WorldBoxEffectiveRegion,
  WorldBoxFogBindingView,
  WorldBoxFogChronicleView,
  WorldBoxFogLandmarkView,
  WorldBoxFogRegionView,
  WorldBoxFogView,
  WorldBoxKpView,
  WorldBoxLiveCache,
  WorldBoxPersistedState,
  WorldBoxRole,
  WorldBoxTerrainOp,
  WorldBoxView,
  WorldBoxVisibility,
} from './types';
import { pointInHalfOpenRect } from './blueprint';

export function isKpRole(role: WorldBoxRole | string): boolean {
  return role === 'kp' || role === 'human_kp';
}

export function isVisibleToViewer(params: {
  visibility: WorldBoxVisibility;
  revealedTo?: readonly string[];
  viewerId: string;
  regionVisible?: boolean;
}): boolean {
  if (params.visibility === 'kp_only') return false;
  if (params.visibility === 'public') return true;
  // visibility === 'discovered'
  if (params.revealedTo?.includes(params.viewerId) || params.revealedTo?.includes('*')) {
    return true;
  }
  return Boolean(params.regionVisible);
}

export function buildEffectiveRegions(
  state: WorldBoxPersistedState,
  blueprint: WorldBoxBlueprint | null,
): WorldBoxEffectiveRegion[] {
  if (!blueprint) return [];
  return blueprint.regions.map((region) => {
    const ov = state.regionOverrides[region.id];
    const sampled = state.lastSnapshot?.regionSamples?.[region.id]?.matched;
    return {
      ...region,
      visibility: ov?.visibility ?? region.defaultVisibility,
      revealedTo: ov?.revealedTo ? [...ov.revealedTo] : [],
      overlayTags: ov?.overlayTags ?? region.overlayTags ?? [],
      notes: ov?.notes,
      sampledActors: sampled,
    };
  });
}

export function buildEffectiveLandmarks(
  state: WorldBoxPersistedState,
  blueprint: WorldBoxBlueprint | null,
): WorldBoxEffectiveLandmark[] {
  if (!blueprint) return [];
  return blueprint.landmarks.map((lm) => {
    const ov = state.landmarkOverrides[lm.id];
    return {
      ...lm,
      visibility: ov?.visibility ?? lm.defaultVisibility,
      revealedTo: ov?.revealedTo ? [...ov.revealedTo] : [],
    };
  });
}

/**
 * Role-isolated projection:
 * - KP receives full live bridge state, raw blueprint ops, all regions/landmarks/bindings, kingdoms/cities,
 *   chronicle, checkpoints, protected slots, and screenshot metadata.
 * - Player / Spectator receives strictly Fog-filtered geography, revealed landmarks/bindings/chronicle,
 *   ZERO raw global screenshot, ZERO kp_only records, ZERO unrevealed regions, ZERO save slot internals.
 */
export function projectWorldBoxForRole(params: {
  state: WorldBoxPersistedState;
  live: WorldBoxLiveCache;
  blueprint: WorldBoxBlueprint | null;
  role: WorldBoxRole | string;
  viewerId?: string;
}): WorldBoxView {
  const { state, live, blueprint, role } = params;
  const viewerId = params.viewerId || (role === 'spectator' ? 'spectator' : 'human_pl');
  const regions = buildEffectiveRegions(state, blueprint);
  const landmarks = buildEffectiveLandmarks(state, blueprint);
  const tick = live.worldState?.tick ?? state.lastTick;
  const paused = live.uiState?.effectivePaused ?? live.worldState?.paused ?? true;
  const mapDimensions = live.worldState
    ? { width: live.worldState.width, height: live.worldState.height }
    : state.mapDimensions ?? (blueprint ? { width: blueprint.world.width, height: blueprint.world.height } : null);
  const title = state.blueprintMeta?.title ?? blueprint?.title ?? 'WorldBox 世界沙盘';
  const initialized = Boolean(blueprint || state.activeSlot || live.status === 'ready');
  const terrainRevision = blueprint
    ? `${state.blueprintMeta?.id ?? blueprint.id ?? 'bp'}:${state.blueprintMeta?.importedAt ?? ''}:${blueprint.terrainOps.length}`
    : null;

  if (isKpRole(role)) {
    const view: WorldBoxKpView = {
      perspective: 'kp',
      initialized,
      connectionStatus: live.status,
      readOnlyMode: live.readOnly,
      lastError: live.lastError,
      title,
      blueprintPath: state.blueprintPath,
      activeSlot: state.activeSlot,
      activeSavePath: state.activeSavePath,
      protectedSlots: [...state.protectedSlots],
      tick,
      paused,
      speedId: live.worldState?.speedId ?? null,
      mapDimensions,
      health: live.health,
      capabilities: live.capabilities,
      uiState: live.uiState,
      worldState: live.worldState,
      kingdoms: live.kingdoms,
      cities: live.cities,
      speeds: live.speeds,
      terrainOpCount: blueprint?.terrainOps.length ?? 0,
      terrainRevision,
      regions,
      landmarks,
      bindings: Object.values(state.bindings),
      overlayRules: state.overlayRules,
      chronicle: [...state.chronicle].slice(-200),
      checkpoints: Object.values(state.checkpoints),
      screenshotMeta: live.screenshot
        ? {
            available: true,
            mimeType: live.screenshot.mimeType,
            width: live.screenshot.width,
            height: live.screenshot.height,
            capturedAt: live.screenshot.capturedAt,
            tick: live.screenshot.tick,
          }
        : { available: false },
      buildProgress: { ...live.buildProgress },
      lastSyncedAt: state.lastSyncedAt,
    };
    return view;
  }

  // Player / Spectator strictly fail-closed Fog projection
  const visibleRegionIds = new Set<string>();
  const visibleRegions: WorldBoxFogRegionView[] = [];
  for (const r of regions) {
    if (r.visibility === 'kp_only') continue;
    const isVis =
      r.visibility === 'public' ||
      r.revealedTo.includes(viewerId) ||
      r.revealedTo.includes('*');
    if (!isVis) continue;
    visibleRegionIds.add(r.id);
    visibleRegions.push({
      id: r.id,
      name: r.name,
      kind: r.kind,
      rect: { ...r.rect },
      visibility: r.visibility === 'public' ? 'public' : 'discovered',
      overlayTags: [...(r.overlayTags ?? [])],
      description: r.description,
      sampledActors: r.sampledActors,
    });
  }

  const visibleLandmarks: WorldBoxFogLandmarkView[] = [];
  for (const lm of landmarks) {
    if (lm.visibility === 'kp_only') continue;
    const isVis =
      lm.visibility === 'public' ||
      lm.revealedTo.includes(viewerId) ||
      lm.revealedTo.includes('*') ||
      (lm.regionId !== '' && visibleRegionIds.has(lm.regionId));
    if (!isVis) continue;
    visibleLandmarks.push({
      id: lm.id,
      name: lm.name,
      regionId: lm.regionId,
      x: lm.x,
      y: lm.y,
      kind: lm.kind,
      description: lm.description,
    });
  }

  const visibleBindings: WorldBoxFogBindingView[] = [];
  for (const b of Object.values(state.bindings)) {
    if (b.visibility === 'kp_only') continue;
    const regionVis = b.regionId ? visibleRegionIds.has(b.regionId) : false;
    if (
      !isVisibleToViewer({
        visibility: b.visibility,
        revealedTo: b.revealedTo,
        viewerId,
        regionVisible: regionVis,
      })
    ) {
      continue;
    }
    visibleBindings.push({
      bindingId: b.bindingId,
      role: b.role,
      displayName: b.displayName,
      semanticFaction: b.semanticFaction,
      regionId: b.regionId,
      lastKnownCoord: b.lastKnownCoord ?? b.spawnCoord,
      status: b.status,
      overlayTags: [...b.overlayTags],
      spotlightLocked: b.spotlightLocked,
    });
  }

  const visibleChronicle: WorldBoxFogChronicleView[] = [];
  for (const entry of state.chronicle) {
    if (entry.visibility === 'kp_only') continue;
    const regionVis = entry.regionId ? visibleRegionIds.has(entry.regionId) : false;
    if (
      !isVisibleToViewer({
        visibility: entry.visibility,
        revealedTo: entry.revealedTo,
        viewerId,
        regionVisible: regionVis,
      })
    ) {
      continue;
    }
    visibleChronicle.push({
      id: entry.id,
      tick: entry.tick,
      timestamp: entry.timestamp,
      kind: entry.kind,
      title: entry.title,
      detail: entry.detail,
      regionId: entry.regionId,
    });
  }

  const fogView: WorldBoxFogView = {
    perspective: role === 'spectator' ? 'spectator' : 'player',
    viewerId,
    initialized,
    connected: live.status === 'ready',
    title,
    tick,
    paused,
    mapDimensions,
    calendar: state.overlayRules.calendar,
    eraTags: [...state.overlayRules.eraTags],
    activeConditions: [...state.overlayRules.activeConditions],
    terrainOpCount: blueprint?.terrainOps.length ?? 0,
    terrainRevision,
    visibleRegions,
    visibleLandmarks,
    visibleBindings,
    visibleChronicle: visibleChronicle.slice(-100),
    lastSyncedAt: state.lastSyncedAt,
  };
  return fogView;
}

/**
 * Serves role-filtered blueprint terrain discs on demand (kept out of frequent campaign_sync WS frames
 * because high-detail maps like Cangming contain ~5,000 terrain discs).
 */
export function projectTerrainOpsForRole(params: {
  state: WorldBoxPersistedState;
  blueprint: WorldBoxBlueprint | null;
  role: WorldBoxRole | string;
}): {
  revision: string | null;
  width: number;
  height: number;
  ops: WorldBoxTerrainOp[];
} {
  const { state, blueprint, role } = params;
  if (!blueprint) {
    return { revision: null, width: 0, height: 0, ops: [] };
  }
  const revision = `${state.blueprintMeta?.id ?? blueprint.id ?? 'bp'}:${state.blueprintMeta?.importedAt ?? ''}:${blueprint.terrainOps.length}`;
  if (isKpRole(role)) {
    return {
      revision,
      width: blueprint.world.width,
      height: blueprint.world.height,
      ops: blueprint.terrainOps,
    };
  }
  const regions = buildEffectiveRegions(state, blueprint);
  const kpOnlyRects = regions.filter((r) => r.visibility === 'kp_only').map((r) => r.rect);
  const ops = blueprint.terrainOps.filter((op) => {
    for (const secretRect of kpOnlyRects) {
      if (pointInHalfOpenRect(op.x, op.y, secretRect) && op.r < 24) {
        return false;
      }
    }
    return true;
  });
  return {
    revision,
    width: blueprint.world.width,
    height: blueprint.world.height,
    ops,
  };
}

/**
 * Compact Chinese context summary injected into KP / AI PL / Puppet prompts so LLM agents
 * genuinely perceive the live WorldBox world & fog-appropriate chronicle without leaking secrets.
 */
export function formatWorldBoxContextForAgent(view: WorldBoxView): string {
  if (!view.initialized) return '';

  if (view.perspective === 'kp') {
    const lines: string[] = [
      `## WorldBox 活世界沙盘（KP 全知视角）`,
      `- 世界：${view.title} · 连接=${view.connectionStatus}${view.readOnlyMode ? '(只读)' : ''} · Tick=${view.tick} · ${view.paused ? '已暂停' : `运行中(${view.speedId ?? 'x1'})`} · 隔离槽=${view.activeSlot ?? '未分配'}`,
    ];
    if (view.worldState) {
      lines.push(
        `- 实时生态：尺寸 ${view.worldState.width}×${view.worldState.height} · 存活人口 ${view.worldState.populationAlive} · 王国 ${view.worldState.kingdomsAlive} · 城池 ${view.worldState.citiesAlive}`,
      );
    }
    if (view.overlayRules.calendar || view.overlayRules.eraTags.length > 0 || view.overlayRules.activeConditions.length > 0) {
      lines.push(
        `- 叠加法则：纪年=${view.overlayRules.calendar || '未设'} · 时代=${view.overlayRules.eraTags.join('、') || '无'} · 当前状态=${view.overlayRules.activeConditions.join('、') || '无'}`,
      );
    }
    if (view.kingdoms.length > 0) {
      const topK = view.kingdoms
        .slice(0, 6)
        .map((k) => `${k.name}(${k.unitsCount}人/${k.citiesCount}城)`)
        .join('；');
      lines.push(`- 主要王国：${topK}`);
    }
    const spotlights = view.bindings.filter((b) => b.spotlightLocked);
    if (spotlights.length > 0) {
      lines.push(
        `- 聚光灯锁定人物：${spotlights.map((b) => `${b.displayName}[${b.regionId ?? '未知'}]`).join('、')}`,
      );
    }
    if (view.chronicle.length > 0) {
      lines.push(`- 近期涌现编年史（最新 ${Math.min(5, view.chronicle.length)} 条）：`);
      for (const ev of view.chronicle.slice(-5)) {
        lines.push(`  - [T=${ev.tick}][${ev.visibility}] ${ev.title}：${ev.detail}`);
      }
    }
    lines.push(`- 可通过 \`kp_worldbox\` 工具查询实机、同步差分、控暂停/倍速、揭雾或记录编年史。`);
    return lines.join('\n');
  }

  // Player / Spectator fog-filtered context
  const lines: string[] = [
    `## 世界见闻（战争迷雾视角 · 仅含你可见情报）`,
    `- 世界：${view.title} · 纪年：${view.calendar || '未知'} · Tick=${view.tick}`,
  ];
  if (view.eraTags.length > 0 || view.activeConditions.length > 0) {
    lines.push(
      `- 已知时局：${[...view.eraTags, ...view.activeConditions].join('、')}`,
    );
  }
  if (view.visibleRegions.length > 0) {
    lines.push(
      `- 已知地域：${view.visibleRegions.slice(0, 12).map((r) => `${r.name}(${r.kind})`).join('、')}`,
    );
  }
  if (view.visibleBindings.length > 0) {
    lines.push(
      `- 已知人物动向：${view.visibleBindings
        .slice(0, 8)
        .map((b) => `${b.displayName}${b.semanticFaction ? `·${b.semanticFaction}` : ''}(${b.regionId ?? '行踪不明'})`)
        .join('；')}`,
    );
  }
  if (view.visibleChronicle.length > 0) {
    lines.push(`- 近期传闻与见闻：`);
    for (const ev of view.visibleChronicle.slice(-5)) {
      lines.push(`  - [T=${ev.tick}] ${ev.title}：${ev.detail}`);
    }
  }
  return lines.join('\n');
}
