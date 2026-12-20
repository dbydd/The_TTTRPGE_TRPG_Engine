/**
 * Standalone mock WorldBox MCP 0.6.0 stdio server for automated testing & browser E2E.
 * Speaks real JSON-RPC 2.0 over stdin/stdout without ever touching a live WorldBox game.
 */
import fs from 'node:fs';
import path from 'node:path';

interface MockActor {
  name: string;
  asset_id: string;
  kingdom_id: number | null;
  x: number;
  y: number;
  alive: boolean;
}

interface MockCity {
  id: number;
  name: string;
  kingdom_id: number | null;
  kingdom_name: string | null;
  leader_name: string | null;
  building_count: number;
  unit_count: number;
}

interface MockKingdom {
  id: number;
  name: string;
  race: string;
  king_name: string | null;
  capital_city_id: number | null;
  cities_count: number;
  units_count: number;
}

interface MockWorldSnapshot {
  width: number;
  height: number;
  seed: string;
  tick: number;
  paused: boolean;
  speed_id: string;
  window_active: boolean;
  current_window: string | null;
  paintedCount: number;
  tiles: Record<string, { tile_id?: string; top_id?: string }>;
  kingdoms: MockKingdom[];
  cities: MockCity[];
  actors: MockActor[];
}

// 1x1 transparent PNG
const MOCK_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

const savesRoot = process.env.MOCK_WORLDBOX_SAVES_DIR || '/tmp/mock-worldbox-saves';
fs.mkdirSync(savesRoot, { recursive: true });

let worldLoadingPollsRemaining = 0;
let seedCounter = 100;

const state: MockWorldSnapshot = {
  width: 256,
  height: 256,
  seed: 'seed_initial_100',
  tick: 10,
  paused: true,
  speed_id: 'x1',
  window_active: false,
  current_window: null,
  paintedCount: 0,
  tiles: {},
  kingdoms: [
    {
      id: 1,
      name: '北原剑域',
      race: 'human',
      king_name: '宁玄霄',
      capital_city_id: 11,
      cities_count: 1,
      units_count: 42,
    },
  ],
  cities: [
    {
      id: 11,
      name: '北原城',
      kingdom_id: 1,
      kingdom_name: '北原剑域',
      leader_name: '宁玄霄',
      building_count: 12,
      unit_count: 42,
    },
  ],
  actors: [
    { name: '剑修甲', asset_id: 'human', kingdom_id: 1, x: 120, y: 200, alive: true },
    { name: '临渊巡卒', asset_id: 'human', kingdom_id: 1, x: 130, y: 150, alive: true },
  ],
};

const TOOLS = [
  'worldbox_health',
  'worldbox_capabilities',
  'worldbox_get_ui_state',
  'worldbox_dismiss_window',
  'worldbox_get_world_state',
  'worldbox_get_tile',
  'worldbox_list_tiles',
  'worldbox_list_actors',
  'worldbox_list_powers',
  'worldbox_list_speeds',
  'worldbox_list_kingdoms',
  'worldbox_list_cities',
  'worldbox_query_actors',
  'worldbox_screenshot',
  'worldbox_generate_world',
  'worldbox_paint_tile',
  'worldbox_spawn',
  'worldbox_invoke_power',
  'worldbox_pause',
  'worldbox_resume',
  'worldbox_set_speed',
  'worldbox_save_world',
  'worldbox_load_world',
];

function respond(id: number | string, result: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}

function respondError(id: number | string, code: number, message: string) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

function toolJson(data: Record<string, unknown>) {
  return {
    content: [{ type: 'text', text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

function handleToolCall(name: string, args: Record<string, unknown>) {
  switch (name) {
    case 'worldbox_health':
      return toolJson({
        ok: true,
        game_version: '0.51.2-mock',
        bridge_version: '0.6.0-mock',
        tick: state.tick,
      });

    case 'worldbox_capabilities':
      return toolJson({
        commands: TOOLS.map((t) => t.replace(/^worldbox_/, '')),
      });

    case 'worldbox_get_ui_state': {
      const loading = worldLoadingPollsRemaining > 0;
      if (worldLoadingPollsRemaining > 0) worldLoadingPollsRemaining--;
      // Tick advances even when paused (matches live 0.51.2 behavior!)
      state.tick += 1;
      return toolJson({
        window_active: state.window_active,
        current_window: state.current_window,
        config_paused: state.paused,
        effective_paused: state.paused || state.window_active,
        world_loading: loading,
      });
    }

    case 'worldbox_dismiss_window': {
      const prev = state.current_window;
      state.window_active = false;
      state.current_window = null;
      return toolJson({ dismissed: prev !== null, window: prev });
    }

    case 'worldbox_get_world_state':
      return toolJson({
        width: state.width,
        height: state.height,
        seed: state.seed,
        tick: state.tick,
        paused: state.paused,
        speed_id: state.speed_id,
        population_alive: state.actors.filter((a) => a.alive).length + state.kingdoms.reduce((acc, k) => acc + k.units_count, 0),
        kingdoms_alive: state.kingdoms.length,
        cities_alive: state.cities.length,
      });

    case 'worldbox_list_speeds':
      return toolJson({
        items: ['slow_mo', 'x1', 'x2', 'x3', 'x4', 'x5', 'x10', 'x15', 'x20', 'x40', 'x50'],
        current: state.speed_id,
      });

    case 'worldbox_list_tiles':
      return toolJson({
        items: ['deep_ocean', 'close_ocean', 'shallow_waters', 'sand', 'soil_low', 'soil_high', 'hills', 'mountains', 'summit', 'lava0'],
      });

    case 'worldbox_list_actors':
      return toolJson({
        items: ['human', 'civ_fox', 'fox', 'monkey', 'crocodile', 'snake', 'fire_elemental_snake', 'wolf', 'buffalo'],
      });

    case 'worldbox_list_powers':
      return toolJson({
        items: ['seeds_grass', 'seeds_swamp', 'seeds_desert', 'seeds_jungle', 'meteorite', 'rain'],
      });

    case 'worldbox_list_kingdoms':
      return toolJson({ items: state.kingdoms });

    case 'worldbox_list_cities': {
      const kid = typeof args.kingdom_id === 'number' ? args.kingdom_id : null;
      const items = kid === null ? state.cities : state.cities.filter((c) => c.kingdom_id === kid);
      return toolJson({ items });
    }

    case 'worldbox_query_actors': {
      // Strictly validates live 0.6.0 half-open { x, y, w, h } and returns NO actor id!
      const alive = args.alive !== false;
      const inRect = args.in_rect as { x?: number; y?: number; w?: number; h?: number } | undefined;
      if (inRect && (typeof inRect.w !== 'number' || typeof inRect.h !== 'number')) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'BAD_ARGS: in_rect must use {x, y, w, h}' }],
        };
      }
      const filtered = state.actors.filter((a) => {
        if (alive && !a.alive) return false;
        if (typeof args.race === 'string' && a.asset_id !== args.race) return false;
        if (typeof args.kingdom_id === 'number' && a.kingdom_id !== args.kingdom_id) return false;
        if (inRect && typeof inRect.x === 'number' && typeof inRect.y === 'number') {
          if (a.x < inRect.x || a.x >= inRect.x + inRect.w! || a.y < inRect.y || a.y >= inRect.y + inRect.h!) {
            return false;
          }
        }
        return true;
      });
      const offset = typeof args.offset === 'number' ? args.offset : 0;
      const limit = typeof args.limit === 'number' ? args.limit : 500;
      const page = filtered.slice(offset, offset + limit).map((a) => ({
        name: a.name,
        asset_id: a.asset_id,
        kingdom_id: a.kingdom_id,
        x: a.x,
        y: a.y,
      }));
      return toolJson({
        items: page,
        matched: filtered.length,
        returned: page.length,
        has_more: offset + page.length < filtered.length,
      });
    }

    case 'worldbox_get_tile': {
      const key = `${args.x},${args.y}`;
      const tile = state.tiles[key] ?? { tile_id: 'deep_ocean', top_id: null };
      return toolJson({ x: args.x, y: args.y, ...tile });
    }

    case 'worldbox_screenshot':
      return {
        content: [
          { type: 'image', data: MOCK_PNG_B64, mimeType: 'image/png' },
          {
            type: 'text',
            text: JSON.stringify({
              format: 'png',
              width: 1,
              height: 1,
              source_width: 1280,
              source_height: 720,
              bytes: 67,
            }),
          },
        ],
      };

    case 'worldbox_pause': {
      const prev = state.paused;
      state.paused = true;
      return toolJson({ previous: prev, paused: true });
    }

    case 'worldbox_resume': {
      const prev = state.paused;
      state.paused = false;
      // Simulate emergent growth on resume!
      state.tick += 20;
      if (!state.kingdoms.some((k) => k.id === 2)) {
        state.kingdoms.push({
          id: 2,
          name: '赤城炎阳盟',
          race: 'human',
          king_name: '炎阳长老',
          capital_city_id: 21,
          cities_count: 1,
          units_count: 68,
        });
        state.cities.push({
          id: 21,
          name: '赤城',
          kingdom_id: 2,
          kingdom_name: '赤城炎阳盟',
          leader_name: '炎阳长老',
          building_count: 18,
          unit_count: 68,
        });
      }
      return toolJson({ previous: prev, paused: false });
    }

    case 'worldbox_set_speed': {
      const prev = state.speed_id;
      state.speed_id = String(args.speed_id || 'x1');
      return toolJson({ speed_id: state.speed_id, previous: prev });
    }

    case 'worldbox_generate_world': {
      const zx = typeof args.zone_x === 'number' ? args.zone_x : 4;
      const zy = typeof args.zone_y === 'number' ? args.zone_y : 4;
      state.width = zx * 64;
      state.height = zy * 64;
      state.seed = `seed_gen_${++seedCounter}`;
      state.tick = 1;
      state.tiles = {};
      state.paintedCount = 0;
      state.actors = [];
      state.kingdoms = [];
      state.cities = [];
      worldLoadingPollsRemaining = 1;
      return toolJson({ status: 'scheduled', zone_x: zx, zone_y: zy });
    }

    case 'worldbox_paint_tile': {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const radius = Number(args.radius ?? 0);
      state.tiles[`${x},${y}`] = {
        tile_id: typeof args.tile_id === 'string' ? args.tile_id : undefined,
        top_id: typeof args.top_id === 'string' ? args.top_id : undefined,
      };
      state.paintedCount++;
      return toolJson({ painted: Math.max(1, radius * radius), skipped: 0 });
    }

    case 'worldbox_spawn': {
      const entityId = String(args.entity_id || 'human');
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const count = Number(args.count ?? 1);
      const names: string[] = [];
      for (let i = 0; i < count; i++) {
        const name = `${entityId}_${state.actors.length + 1}`;
        names.push(name);
        state.actors.push({ name, asset_id: entityId, kingdom_id: null, x, y, alive: true });
      }
      // Matches live 0.6.0 exact return shape: NO ids array!
      return toolJson({
        entity_id: entityId,
        x,
        y,
        requested: count,
        spawned: count,
        failed: 0,
        names,
      });
    }

    case 'worldbox_invoke_power':
      return toolJson({
        power_id: String(args.power_id || ''),
        x: Number(args.x ?? 0),
        y: Number(args.y ?? 0),
        accepted: true,
        via: 'mock',
      });

    case 'worldbox_save_world': {
      const rawFolder = String(args.folder || 'save4');
      const isWineZ = /^[Zz]:\\/.test(rawFolder);
      const hostPath = isWineZ
        ? rawFolder.slice(2).replace(/\\/g, '/')
        : path.isAbsolute(rawFolder)
          ? rawFolder
          : path.join(savesRoot, rawFolder);
      fs.mkdirSync(hostPath, { recursive: true });
      fs.writeFileSync(path.join(hostPath, 'map.wbox'), JSON.stringify(state), 'utf-8');
      // Mirror live Wine WorldBox behavior: return Wine Z:\... path when saved via Z:\...
      return toolJson({ path: isWineZ ? rawFolder : hostPath, folder: rawFolder });
    }

    case 'worldbox_load_world': {
      let loaded: Partial<MockWorldSnapshot> | null = null;
      if (typeof args.bytes_b64 === 'string') {
        const decoded = Buffer.from(args.bytes_b64, 'base64').toString('utf-8');
        try {
          loaded = JSON.parse(decoded) as Partial<MockWorldSnapshot>;
        } catch {
          // Binary .wbox payload in tests — simulate valid Cangming archive restore!
          loaded = {
            width: 256,
            height: 256,
            seed: `seed_wbox_${++seedCounter}`,
            tick: 5,
            cities: [
              {
                id: 101,
                name: '北原城',
                kingdom_id: 10,
                kingdom_name: '太玄青州',
                leader_name: '宁玄霄',
                building_count: 20,
                unit_count: 88,
              },
            ],
            kingdoms: [
              {
                id: 10,
                name: '太玄青州',
                race: 'human',
                king_name: '宁玄霄',
                capital_city_id: 101,
                cities_count: 1,
                units_count: 88,
              },
            ],
          };
        }
      } else if (typeof args.path === 'string') {
        // Mirror live Wine WorldBox contract: reject raw host/Wine directory paths so isolated restores MUST go via bytes_b64!
        if (/^[A-Za-z]:\\/.test(args.path) || path.isAbsolute(args.path)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: `BAD_ARGS: isolated campaign directory must be loaded via bytes_b64, not raw path (${args.path})`,
              },
            ],
          };
        }
        const candidate = path.join(savesRoot, args.path, 'map.wbox');
        if (!fs.existsSync(candidate)) {
          return {
            isError: true,
            content: [{ type: 'text', text: `BAD_ARGS: save not found at ${candidate}` }],
          };
        }
        loaded = JSON.parse(fs.readFileSync(candidate, 'utf-8')) as Partial<MockWorldSnapshot>;
      }

      if (loaded) {
        Object.assign(state, loaded);
        state.seed = loaded.seed ?? `seed_loaded_${++seedCounter}`;
      }
      worldLoadingPollsRemaining = 1;
      return toolJson({ status: 'scheduled' });
    }

    default:
      return {
        isError: true,
        content: [{ type: 'text', text: `Unknown mock tool: ${name}` }],
      };
  }
}

let buffer = '';
process.stdin.setEncoding('utf-8');
process.stdin.on('data', (chunk: string) => {
  buffer += chunk;
  while (true) {
    const nl = buffer.indexOf('\n');
    if (nl === -1) break;
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg: { id?: number | string; method?: string; params?: Record<string, unknown> };
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    if (msg.method === 'initialize' && msg.id !== undefined) {
      respond(msg.id, {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {} },
        serverInfo: { name: 'mock-worldbox-mcp', version: '0.6.0-mock' },
      });
    } else if (msg.method === 'notifications/initialized') {
      // no-op
    } else if (msg.method === 'tools/list' && msg.id !== undefined) {
      respond(msg.id, {
        tools: TOOLS.map((name) => ({ name, inputSchema: { type: 'object', properties: {} } })),
      });
    } else if (msg.method === 'tools/call' && msg.id !== undefined) {
      const toolName = String(msg.params?.name || '');
      const toolArgs = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      respond(msg.id, handleToolCall(toolName, toolArgs));
    } else if (msg.id !== undefined) {
      respondError(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  }
});
