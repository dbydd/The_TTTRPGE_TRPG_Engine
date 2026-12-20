import type {
  WorldBoxChronicleEntry,
  WorldBoxCity,
  WorldBoxDiffSnapshot,
  WorldBoxKingdom,
  WorldBoxWorldState,
} from './types';

export function buildDiffSnapshot(params: {
  worldState: WorldBoxWorldState;
  kingdoms: readonly WorldBoxKingdom[];
  cities: readonly WorldBoxCity[];
  regionSamples?: Record<string, { matched: number; sampleNames: string[] }>;
  capturedAt?: string;
}): WorldBoxDiffSnapshot {
  const kingdoms: WorldBoxDiffSnapshot['kingdoms'] = {};
  for (const k of params.kingdoms) {
    kingdoms[String(k.id)] = {
      id: k.id,
      name: k.name,
      race: k.race,
      citiesCount: k.citiesCount,
      unitsCount: k.unitsCount,
    };
  }

  const cities: WorldBoxDiffSnapshot['cities'] = {};
  for (const c of params.cities) {
    cities[String(c.id)] = {
      id: c.id,
      name: c.name,
      kingdomId: c.kingdomId,
      kingdomName: c.kingdomName,
      unitCount: c.unitCount,
    };
  }

  return {
    tick: params.worldState.tick,
    capturedAt: params.capturedAt ?? new Date().toISOString(),
    populationAlive: params.worldState.populationAlive,
    kingdoms,
    cities,
    regionSamples: params.regionSamples,
  };
}

/**
 * Pure deterministic diff between two WorldBox snapshots.
 * Generates genuine emergent chronicle events from real simulation transitions (zero pre-scripted plots).
 */
export function diffWorldBoxSnapshots(
  prev: WorldBoxDiffSnapshot | null,
  curr: WorldBoxDiffSnapshot,
): WorldBoxChronicleEntry[] {
  if (!prev || curr.tick < prev.tick) {
    return [];
  }
  const entries: WorldBoxChronicleEntry[] = [];
  const ts = curr.capturedAt;
  const tick = curr.tick;
  let seq = 0;
  const nextId = (tag: string) => `wb_ev_${tick}_${tag}_${++seq}`;

  // 1. Kingdom founded / collapsed
  for (const [kId, k] of Object.entries(curr.kingdoms)) {
    if (!Object.hasOwn(prev.kingdoms, kId)) {
      entries.push({
        id: nextId('kf'),
        tick,
        timestamp: ts,
        kind: 'kingdom_founded',
        title: `新势力崛起：${k.name}`,
        detail: `王国「${k.name}」(#${k.id}${k.race ? ` · ${k.race}` : ''}) 在沙盘中建立，现有 ${k.citiesCount} 座城池、${k.unitsCount} 名人口。`,
        visibility: 'public',
        revealedTo: [],
        metadata: { kingdomId: k.id, name: k.name, race: k.race },
      });
    }
  }
  for (const [kId, oldK] of Object.entries(prev.kingdoms)) {
    if (!Object.hasOwn(curr.kingdoms, kId)) {
      entries.push({
        id: nextId('kd'),
        tick,
        timestamp: ts,
        kind: 'kingdom_fell',
        title: `势力覆灭：${oldK.name}`,
        detail: `王国「${oldK.name}」(#${oldK.id}) 已从世界上消亡（此前拥兵民 ${oldK.unitsCount}、城池 ${oldK.citiesCount}）。`,
        visibility: 'public',
        revealedTo: [],
        metadata: { kingdomId: oldK.id, name: oldK.name },
      });
    }
  }

  // 2. City founded / destroyed / changed kingdom
  for (const [cId, c] of Object.entries(curr.cities)) {
    const oldC = prev.cities[cId];
    if (!oldC) {
      entries.push({
        id: nextId('cf'),
        tick,
        timestamp: ts,
        kind: 'city_founded',
        title: `新建聚落：${c.name}`,
        detail: `聚落「${c.name}」(#${c.id}) 建立${c.kingdomName ? `，归属「${c.kingdomName}」` : ''}，人口 ${c.unitCount}。`,
        visibility: 'public',
        revealedTo: [],
        metadata: { cityId: c.id, kingdomId: c.kingdomId },
      });
    } else if (oldC.kingdomId !== c.kingdomId) {
      entries.push({
        id: nextId('cc'),
        tick,
        timestamp: ts,
        kind: 'city_changed_kingdom',
        title: `城池易主：${c.name}`,
        detail: `「${c.name}」从「${oldC.kingdomName ?? `#${oldC.kingdomId ?? '无'}`}」易主归入「${c.kingdomName ?? `#${c.kingdomId ?? '无'}`}」。`,
        visibility: 'public',
        revealedTo: [],
        metadata: { cityId: c.id, fromKingdomId: oldC.kingdomId, toKingdomId: c.kingdomId },
      });
    }
  }
  for (const [cId, oldC] of Object.entries(prev.cities)) {
    if (!Object.hasOwn(curr.cities, cId)) {
      entries.push({
        id: nextId('cd'),
        tick,
        timestamp: ts,
        kind: 'city_fell',
        title: `聚落毁灭：${oldC.name}`,
        detail: `聚落「${oldC.name}」(#${oldC.id}${oldC.kingdomName ? `，原属「${oldC.kingdomName}」` : ''}) 已覆灭。`,
        visibility: 'public',
        revealedTo: [],
        metadata: { cityId: oldC.id, kingdomId: oldC.kingdomId },
      });
    }
  }

  // 3. Significant population shock (>= 25% or >= 30 absolute change)
  const popDelta = curr.populationAlive - prev.populationAlive;
  const basePop = Math.max(1, prev.populationAlive);
  if (Math.abs(popDelta) >= 30 || (Math.abs(popDelta) >= 10 && Math.abs(popDelta) / basePop >= 0.25)) {
    entries.push({
      id: nextId('pop'),
      tick,
      timestamp: ts,
      kind: 'population_shift',
      title: popDelta > 0 ? `生灵繁盛 (+${popDelta})` : `大劫减员 (${popDelta})`,
      detail: `全界在世人口由 ${prev.populationAlive} 变为 ${curr.populationAlive}（${popDelta > 0 ? `+${popDelta}` : popDelta}）。`,
      visibility: 'public',
      revealedTo: [],
      metadata: { before: prev.populationAlive, after: curr.populationAlive, delta: popDelta },
    });
  }

  // 4. Region population shock (for tracked regions with significant surge/drop)
  if (prev.regionSamples && curr.regionSamples) {
    for (const [regionId, curSample] of Object.entries(curr.regionSamples)) {
      const oldSample = prev.regionSamples[regionId];
      if (!oldSample) continue;
      const d = curSample.matched - oldSample.matched;
      if (Math.abs(d) >= 15) {
        entries.push({
          id: nextId(`reg_${regionId}`),
          tick,
          timestamp: ts,
          kind: 'population_shift',
          title: d > 0 ? `区域聚众 (${regionId} +${d})` : `区域骤减 (${regionId} ${d})`,
          detail: `区域「${regionId}」内观测到的活动个体由 ${oldSample.matched} 变为 ${curSample.matched}。`,
          regionId,
          visibility: 'discovered',
          revealedTo: [],
          metadata: { regionId, before: oldSample.matched, after: curSample.matched },
        });
      }
    }
  }

  return entries;
}
