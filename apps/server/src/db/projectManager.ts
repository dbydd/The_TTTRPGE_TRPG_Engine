import { Database } from 'bun:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import { ensureCampaignContextFiles, SYSTEM_MD_REL } from '../engine/contextFiles';
import { resolveLlmWikiDir } from '../engine/llmWiki';
import {
  resolveAgentPiSessionDir,
  resolveSharedAgentsVaultDir,
} from '../engine/sharedAgentVault';
import { buildDefaultAvatarSvg } from '../services/context';
import type {
  AssetItem,
  BridgeLogItem,
  CampaignSnapshot,
  ChatChannel,
  DirectorFrameSnapshot,
  LoreEntry,
  MapBoardData,
  MapPin,
  MapPinIcon,
  MapStroke,
  MapTextLabel,
  MapZone,
  ModelRoutingConfig,
  PiAgentProfile,
  PuppetCard,
  QuestCard,
  RuleClause,
  SandboxWidgetSpec,
  SceneBackdropConfig,
  StageEntry,
  TableMessage,
} from '../types';
export type CampaignTemplateKind = 'blank';

export interface CheckpointRecoveryScope {
  campaignState: boolean;
  managedFiles: boolean;
  piSessions: 'tree_branch' | 'snapshot' | 'none';
  deploymentConfig: 'preserved';
  hindsightMemory: 'not_rewound';
}

export interface CheckpointInfo {
  id: string;
  parentId?: string | null;
  label: string;
  createdAt: string;
  fileCount?: number;
  recoveryScope?: CheckpointRecoveryScope;
}

interface PiSessionCheckpointRef {
  scope: 'agent' | 'puppet';
  entityId: string;
  relSessionFile: string;
  leafId: string | null;
  blobHash: string;
  isSharedSession?: boolean;
}

interface CheckpointManifest {
  version: 2;
  files: Record<string, string>; // relPosix -> sha256 CAS blob hash
  piSessions: PiSessionCheckpointRef[];
}

export interface ProjectStoreSaveHooks {
  onBeforeSave?: (projectId: string) => void;
  onAfterSave?: (projectId: string, snapshot: CampaignSnapshot) => void;
}

export interface ProjectManagerOptions {
  /** Absolute or relative path to the single campaign directory owned by this process. */
  projectDir: string;
  /** Optional template used only when bootstrapping an uninitialized directory. */
  bootstrapTemplate?: CampaignTemplateKind;
}

export interface InitCampaignOptions {
  title: string;
  subtitle?: string;
  template: CampaignTemplateKind;
  location?: string;
  campaignId?: string;
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

function readJson<T>(filePath: string): T | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as T;
}

function readJsonDir<T>(dirPath: string): T[] {
  if (!fs.existsSync(dirPath)) return [];
  return fs
    .readdirSync(dirPath)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(fs.readFileSync(path.join(dirPath, f), 'utf8')) as T);
}

function sanitizeCampaignId(input: string): string {
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return ascii || `campaign-${Date.now().toString(36)}`;
}

export function extractWidgetMetadataFromHtml(
  id: string,
  html: string
): { id: string; title: string; author: string; description: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const h1Match = !titleMatch ? html.match(/<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i) : null;
  const rawTitle = (titleMatch?.[1] || h1Match?.[1] || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const descMatch = html.match(
    /<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["'][^>]*>/i
  );
  const description =
    descMatch?.[1]?.trim() ||
    '由文件系统热挂载的隔离 iframe 沙箱组件（支持通过 postMessage 回传交互动作）。';
  return {
    id,
    title: rawTitle || id,
    author: 'KP / 文件系统热挂载',
    description,
  };
}

export function createDefaultMapBoard(zones: MapZone[], title?: string): MapBoardData {
  const maxX = zones.length > 0 ? Math.max(...zones.map((z) => z.x + z.w + 80)) : 0;
  const maxY = zones.length > 0 ? Math.max(...zones.map((z) => z.y + z.h + 80)) : 0;
  return {
    title: title ? `${title} · 交互舆图` : '交互探索地图',
    backgroundUrl: '',
    backgroundOpacity: 0.92,
    width: Math.max(1200, Math.ceil(maxX)),
    height: Math.max(780, Math.ceil(maxY)),
    showGrid: true,
    showZones: true,
    pins: [],
    strokes: [],
    labels: [],
  };
}

const VALID_PIN_ICONS = new Set<MapPinIcon>([
  'pin',
  'flag',
  'skull',
  'star',
  'eye',
  'camp',
  'quest',
  'note',
]);

export function normalizeMapBoard(
  raw: Partial<MapBoardData> | null | undefined,
  zones: MapZone[],
  title?: string
): MapBoardData {
  const base = createDefaultMapBoard(zones, title);
  if (!raw || typeof raw !== 'object') return base;
  const nowIso = new Date().toISOString();

  const pins: MapPin[] = Array.isArray(raw.pins)
    ? (raw.pins as unknown[])
        .filter((p): p is Partial<MapPin> => Boolean(p && typeof p === 'object'))
        .map((p, idx): MapPin => ({
          id: typeof p.id === 'string' && p.id.trim() ? p.id.trim() : `pin-auto-${idx + 1}`,
          x: typeof p.x === 'number' && Number.isFinite(p.x) ? Math.round(p.x) : 120,
          y: typeof p.y === 'number' && Number.isFinite(p.y) ? Math.round(p.y) : 120,
          label: typeof p.label === 'string' && p.label.trim() ? p.label.trim() : `图钉 #${idx + 1}`,
          note: typeof p.note === 'string' && p.note.trim() ? p.note : undefined,
          tags: Array.isArray(p.tags)
            ? p.tags.map((t) => String(t ?? '').trim()).filter(Boolean)
            : [],
          color: typeof p.color === 'string' && p.color.trim() ? p.color.trim() : '#dfa12b',
          icon:
            typeof p.icon === 'string' && VALID_PIN_ICONS.has(p.icon as MapPinIcon)
              ? (p.icon as MapPinIcon)
              : 'pin',
          authorId: typeof p.authorId === 'string' && p.authorId.trim() ? p.authorId : 'kp-core',
          authorName: typeof p.authorName === 'string' && p.authorName.trim() ? p.authorName : 'KP',
          authorRole:
            p.authorRole === 'kp' || p.authorRole === 'pl' || p.authorRole === 'ai'
              ? p.authorRole
              : 'kp',
          visibility: p.visibility === 'kp_only' ? 'kp_only' : 'all',
          linkedZoneId: typeof p.linkedZoneId === 'string' ? p.linkedZoneId : undefined,
          createdAt: typeof p.createdAt === 'string' && p.createdAt ? p.createdAt : nowIso,
          updatedAt: typeof p.updatedAt === 'string' && p.updatedAt ? p.updatedAt : nowIso,
        }))
    : [];

  const strokes: MapStroke[] = Array.isArray(raw.strokes)
    ? (raw.strokes as unknown[])
        .filter((s): s is Partial<MapStroke> => Boolean(s && typeof s === 'object'))
        .map((s, idx): MapStroke => ({
          id: typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `stroke-auto-${idx + 1}`,
          points: Array.isArray(s.points)
            ? s.points
                .filter(
                  (pt): pt is { x: number; y: number } =>
                    Boolean(pt && typeof pt === 'object') &&
                    typeof pt.x === 'number' &&
                    Number.isFinite(pt.x) &&
                    typeof pt.y === 'number' &&
                    Number.isFinite(pt.y)
                )
                .map((pt) => ({ x: Math.round(pt.x), y: Math.round(pt.y) }))
            : [],
          color: typeof s.color === 'string' && s.color.trim() ? s.color.trim() : '#dfa12b',
          width:
            typeof s.width === 'number' && Number.isFinite(s.width)
              ? Math.max(1, Math.min(20, s.width))
              : 3,
          dashed: Boolean(s.dashed),
          label: typeof s.label === 'string' && s.label.trim() ? s.label : undefined,
          authorId: typeof s.authorId === 'string' && s.authorId.trim() ? s.authorId : 'kp-core',
          authorName: typeof s.authorName === 'string' && s.authorName.trim() ? s.authorName : 'KP',
          visibility: s.visibility === 'kp_only' ? 'kp_only' : 'all',
          createdAt: typeof s.createdAt === 'string' && s.createdAt ? s.createdAt : nowIso,
        }))
        .filter((s) => s.points.length >= 2)
    : [];

  const labels: MapTextLabel[] = Array.isArray(raw.labels)
    ? (raw.labels as unknown[])
        .filter((l): l is Partial<MapTextLabel> => Boolean(l && typeof l === 'object'))
        .map((l, idx): MapTextLabel => ({
          id: typeof l.id === 'string' && l.id.trim() ? l.id.trim() : `label-auto-${idx + 1}`,
          x: typeof l.x === 'number' && Number.isFinite(l.x) ? Math.round(l.x) : 120,
          y: typeof l.y === 'number' && Number.isFinite(l.y) ? Math.round(l.y) : 120,
          text: typeof l.text === 'string' && l.text.trim() ? l.text.trim() : '标注',
          color: typeof l.color === 'string' && l.color.trim() ? l.color.trim() : '#dfa12b',
          fontSize:
            typeof l.fontSize === 'number' && Number.isFinite(l.fontSize)
              ? Math.max(10, Math.min(48, Math.round(l.fontSize)))
              : 14,
          badge: typeof l.badge === 'boolean' ? l.badge : true,
          authorId: typeof l.authorId === 'string' && l.authorId.trim() ? l.authorId : 'kp-core',
          authorName: typeof l.authorName === 'string' && l.authorName.trim() ? l.authorName : 'KP',
          visibility: l.visibility === 'kp_only' ? 'kp_only' : 'all',
          createdAt: typeof l.createdAt === 'string' && l.createdAt ? l.createdAt : nowIso,
        }))
    : [];

  return {
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : base.title,
    backgroundUrl: typeof raw.backgroundUrl === 'string' ? raw.backgroundUrl.trim() : '',
    backgroundOpacity:
      typeof raw.backgroundOpacity === 'number' && Number.isFinite(raw.backgroundOpacity)
        ? Math.max(0.1, Math.min(1, raw.backgroundOpacity))
        : base.backgroundOpacity,
    width:
      typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width >= 300
        ? Math.round(raw.width)
        : base.width,
    height:
      typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height >= 240
        ? Math.round(raw.height)
        : base.height,
    showGrid: typeof raw.showGrid === 'boolean' ? raw.showGrid : base.showGrid,
    showZones: typeof raw.showZones === 'boolean' ? raw.showZones : base.showZones,
    pins,
    strokes,
    labels,
  };
}

export function buildTemplateCampaign(options: InitCampaignOptions): CampaignSnapshot {
  const id = options.campaignId?.trim() || sanitizeCampaignId(options.title);

  // Blank generic TRPG campaign template (zero scenario or vendor hardcoding)
  const now = new Date().toISOString();
  const defaultApiKey = process.env.TTTRPGE_LLM_API_KEY || '';
  const defaultBaseUrl = process.env.TTTRPGE_LLM_BASE_URL || '';
  const defaultModel = process.env.TTTRPGE_LLM_MODEL || '';
  const hasLiveDefault = Boolean(defaultBaseUrl && defaultModel);
  const defaultPuppetLabel = hasLiveDefault ? `Live · ${defaultModel}` : '未配置模型';
  const defaultAgentModelLabel = hasLiveDefault ? `openai_live · ${defaultModel}` : 'demo';
  const defaultAgentLlmMode: 'demo' | 'openai_live' = hasLiveDefault ? 'openai_live' : 'demo';
  const loc = options.location?.trim() || '起始集会地';

  const pc1Avatar = buildDefaultAvatarSvg('PC', '#44b5ad');
  const pc2Avatar = buildDefaultAvatarSvg('AI', '#57bc85');
  const kpAvatar = buildDefaultAvatarSvg('KP', '#dfa12b');

  return {
    id,
    title: options.title.trim() || '新建跑团战役',
    subtitle: options.subtitle?.trim() || '自由原创模组',
    currentLocation: loc,
    currentTime: '20:00',
    clockProgress: 1,
    phase: 'ooc_discuss',
    channels: [
      {
        id: 'main',
        name: '主桌',
        kind: 'main',
        memberIds: ['kp-core', 'pl-human', 'pl-ai-1'],
        createdBy: 'kp-core',
        description: '全员公开桌边频道',
        createdAt: now,
      },
      {
        id: 'dm-kp-human',
        name: '私聊 · KP',
        kind: 'dm',
        memberIds: ['kp-core', 'pl-human'],
        createdBy: 'kp-core',
        description: 'KP 与你的一对一密聊',
        createdAt: now,
      },
    ],
    puppets: [
      {
        id: 'puppet-pc-1',
        name: '调查员一号',
        roleType: 'pc',
        ownerPlayerId: 'pl-human',
        ownerDisplayName: '你 (人类 PL)',
        modelLabel: defaultPuppetLabel,
        llmConfig: {
          liveEnabled: hasLiveDefault,
          baseUrl: defaultBaseUrl,
          apiKey: defaultApiKey,
          model: defaultModel,
          temperature: 0.8,
        },
        titleLine: '自定义主角人偶',
        avatarUrl: pc1Avatar,
        activeOutfitId: 'outfit-pc-1-default',
        outfits: [
          {
            id: 'outfit-pc-1-default',
            name: '常服造型',
            description: '角色默认服装，可在素材库与换装间自由替换。',
            avatarUrl: pc1Avatar,
            visualPromptNote: '身着日常便装，神态沉着。',
            unlocked: true,
          },
        ],
        description: '由你在「人设与数值数据」面板自由定制的主角人偶。',
        personality: '冷静、敏锐。',
        scenario: `故事在「${loc}」拉开帷幕。`,
        actingContract: '第三人称限知视角，纯文学描写，严禁 OOC 与超游。',
        knowledgeScope: ['仅知晓开场背景与自身经历'],
        stateProjection: {
          hp: 10,
          hpMax: 10,
          cognition: 80,
          cognitionMax: 100,
          condition: '状态良好',
          inventory: ['随身笔记本'],
        },
      },
      {
        id: 'puppet-pc-2',
        name: '同伴角色',
        roleType: 'pc',
        ownerPlayerId: 'pl-ai-1',
        ownerDisplayName: 'AI 队友',
        modelLabel: defaultPuppetLabel,
        llmConfig: {
          liveEnabled: hasLiveDefault,
          baseUrl: defaultBaseUrl,
          apiKey: defaultApiKey,
          model: defaultModel,
          temperature: 0.8,
        },
        titleLine: 'AI 玩家操控的队友',
        avatarUrl: pc2Avatar,
        activeOutfitId: 'outfit-pc-2-default',
        outfits: [
          {
            id: 'outfit-pc-2-default',
            name: '默认造型',
            description: '初始服装。',
            avatarUrl: pc2Avatar,
            visualPromptNote: '默认日常装扮。',
            unlocked: true,
          },
        ],
        description: '与主角同行的可靠伙伴。',
        personality: '细心、善于察觉环境细节。',
        scenario: `与主角一同抵达「${loc}」。`,
        actingContract: '第三人称限知视角，自然接戏。',
        knowledgeScope: ['开场公开情报'],
        stateProjection: {
          hp: 10,
          hpMax: 10,
          cognition: 80,
          cognitionMax: 100,
          condition: '状态良好',
          inventory: ['手电筒'],
        },
      },
    ],
    agents: [
      {
        id: 'kp-core',
        name: 'KP',
        kind: 'kp',
        avatarUrl: kpAvatar,
        bio: '掌控世界观与节奏的主持人桥梁。',
        titleBadge: '主持人',
        accentColor: '#dfa12b',
        diceColor: '琥珀金',
        boundPuppetId: '',
        boundPuppetName: '旁白 / NPC池',
        archetype: '主持人与双区桥梁',
        model: defaultAgentModelLabel,
        llmConfig: {
          mode: defaultAgentLlmMode,
          baseUrl: defaultBaseUrl,
          apiKey: defaultApiKey,
          model: defaultModel,
          temperature: 0.7,
        },
        allowSelfEdit: true,
        selfEditLogs: [],
        status: '待命中',
        sessionCheckpoint: 'init',
        plugins: ['pi-durable-sqlite', 'tttrpge-bridge-mcp'],
        workspaceFiles: [
          {
            path: 'workspace/module_notes.md',
            content: `# ${options.title}\n\n在这里编写 KP 私有模组大纲与秘密真相。`,
          },
        ],
      },
      {
        id: 'pl-human',
        name: '你',
        kind: 'human_pl',
        avatarUrl: pc1Avatar,
        bio: '人类玩家。',
        titleBadge: '玩家',
        accentColor: '#44b5ad',
        diceColor: '海洋青',
        boundPuppetId: 'puppet-pc-1',
        boundPuppetName: '调查员一号',
        archetype: '人类玩家',
        model: '人类直控',
        llmConfig: {
          mode: 'demo',
          baseUrl: defaultBaseUrl,
          apiKey: '',
          model: 'human',
          temperature: 0.7,
        },
        allowSelfEdit: true,
        selfEditLogs: [],
        status: '在线',
        sessionCheckpoint: 'local',
        plugins: ['director-composer'],
        workspaceFiles: [{ path: 'workspace/memo.md', content: '# 我的跑团笔记\n' }],
      },
      {
        id: 'pl-ai-1',
        name: 'AI 队友',
        kind: 'ai_pl',
        avatarUrl: pc2Avatar,
        bio: '随时准备和你一起跑团推理的自主 Agent 队友。',
        titleBadge: '桌边队友',
        accentColor: '#57bc85',
        diceColor: '松针绿',
        boundPuppetId: 'puppet-pc-2',
        boundPuppetName: '同伴角色',
        archetype: '协作推理型玩家',
        model: defaultAgentModelLabel,
        llmConfig: {
          mode: defaultAgentLlmMode,
          baseUrl: defaultBaseUrl,
          apiKey: defaultApiKey,
          model: defaultModel,
          temperature: 0.78,
        },
        allowSelfEdit: true,
        selfEditLogs: [],
        status: '待命中',
        sessionCheckpoint: 'init',
        plugins: ['pi-durable-sqlite', 'workspace-fs'],
        workspaceFiles: [
          { path: 'workspace/notes.md', content: '# 队友线索本\n- 等待开场情报。' },
        ],
      },
    ],
    lore: [
      {
        id: 'lore-world-1',
        title: '世界观基础设定',
        layer: 'L1_public',
        keys: [loc, '开场', '背景'],
        enabled: true,
        unlocked: true,
        insertionDepth: 4,
        content: `本战役《${options.title}》起始于「${loc}」。可在素材库导入 SillyTavern 世界书扩展设定。`,
      },
    ],
    stageEntries: [
      {
        id: 'stage-init-1',
        speakerId: 'kp-core',
        speakerName: '旁白 · KP',
        speakerKind: 'narrator',
        timestamp: '20:00',
        location: loc,
        modelUsed: 'KP Bridge (role: user)',
        triggeredLoreIds: ['lore-world-1'],
        activeSwipe: 0,
        swipes: [
          `夜色微凉，故事在「${loc}」正式开启。你可以先在玩家聊天室与队友或 KP 交流，或者直接在下方给你的角色下达第一条导演指令。`,
        ],
      },
    ],
    tableMessages: [
      {
        id: 'ooc-init-1',
        channel: 'main',
        authorId: 'kp-core',
        authorName: 'KP',
        authorAvatarUrl: kpAvatar,
        authorKind: 'kp',
        roleHint: '开团就绪',
        timestamp: '20:00',
        body: `欢迎来到新战役《${options.title}》！所有角色卡、上下文设定、玩家工作区、世界书和动态组件均映射在当前战役目录内。你可以点顶栏「成员与模型」自由增添或配置玩家和角色。`,
      },
    ],
    rules: [
      {
        id: 'r-init-1',
        clauseNo: '开团须知',
        text: '可直接编辑战役目录下的 handouts/rules.json 或由 KP/玩家动态更新本场模组的守则与讲义。',
        flagged: false,
      },
    ],
    zones: [
      {
        id: 'zone-start',
        name: loc,
        x: 150,
        y: 96,
        w: 132,
        h: 76,
        status: 'current',
        summary: `「${loc}」是本次冒险的起点。`,
        rulesHint: '可在战役目录 map/zones.json 中继续扩展场景节点，或在 map/board.json 挂载底图与图钉。',
      },
    ],
    mapBoard: createDefaultMapBoard(
      [
        {
          id: 'zone-start',
          name: loc,
          x: 150,
          y: 96,
          w: 132,
          h: 76,
          status: 'current',
          summary: '',
          rulesHint: '',
        },
      ],
      options.title.trim() || '新建跑团战役'
    ),
    quests: [
      {
        id: 'quest-init-1',
        title: '开启第一幕调查',
        kind: 'main',
        status: 'active',
        summary: '与桌边队友确认开局计划，并让角色在舞台区迈出第一步。',
        visibleTo: 'all',
        objectives: [
          { id: 'obj-init-1', text: '在玩家聊天室或私聊中确认行动计划', done: false },
          { id: 'obj-init-2', text: '在人偶舞台区完成首轮角色演出', done: false },
        ],
      },
    ],
    assets: [
      {
        id: 'asset-default-1',
        name: '默认主角肖像',
        category: 'puppet_avatar',
        url: pc1Avatar,
        tags: ['默认'],
        createdAt: now,
      },
      {
        id: 'asset-default-2',
        name: '默认队友肖像',
        category: 'puppet_avatar',
        url: pc2Avatar,
        tags: ['默认'],
        createdAt: now,
      },
    ],
    widgets: [],
    activeWidgetId: '',
    bridgeLogs: [],
    directorStack: [],
    modelConfig: {
      puppetLiveEnabled: hasLiveDefault,
      puppetBaseUrl: defaultBaseUrl,
      puppetApiKey: defaultApiKey,
      puppetModel: defaultModel,
      agentMode: hasLiveDefault ? 'magpie_live' : 'demo',
      agentBaseUrl: defaultBaseUrl,
      agentApiKey: defaultApiKey,
      agentModel: defaultModel,
    },
  };
}

/**
 * Single-Campaign Hybrid Store:
 * Strictly bound to the CLI `--project-dir` path (decoupled from `project.json#id`).
 *
 *   <campaign-dir>/
 *     ├── project.json          (campaign id, template, headCheckpointId, deployment modelConfig)
 *     ├── runtime.sqlite        (channels, stage_entries, table_messages, bridge_logs, self_edit_logs, checkpoints, director_frames)
 *     ├── .context/*.md         (SYSTEM, KP_SYSTEM, RULES, STAGE_SYSTEM)
 *     ├── .checkpoints/blobs/   (content-addressed text blobs for versioned branching rollback)
 *     ├── puppets/*.json + puppets/<id>/PUPPET.md
 *     ├── players/<id>/profile.json + AGENTS.md + workspace/*
 *     ├── lore/*.json
 *     ├── quests/*.json
 *     ├── handouts/rules.json
 *     ├── map/zones.json
 *     ├── widgets/*.html + *.meta.json
 *     └── assets.json
 */
export class ProjectStore {
  readonly projectDir: string;
  private db: Database;
  private saveHooks?: ProjectStoreSaveHooks;
  private cachedProjectId: string;
  private cachedTemplate: CampaignTemplateKind = 'blank';
  private headCheckpointId: string | null = null;

  constructor(projectDir: string, saveHooks?: ProjectStoreSaveHooks) {
    this.projectDir = path.resolve(projectDir);
    this.saveHooks = saveHooks;
    fs.mkdirSync(this.projectDir, { recursive: true });
    fs.mkdirSync(path.join(this.projectDir, 'assets', 'uploads'), { recursive: true });
    fs.mkdirSync(path.join(this.projectDir, 'stickers'), { recursive: true });

    const existingMeta = readJson<{
      id?: string;
      template?: CampaignTemplateKind;
      headCheckpointId?: string | null;
    }>(path.join(this.projectDir, 'project.json'));
    this.cachedProjectId = existingMeta?.id?.trim() || path.basename(this.projectDir);
    this.cachedTemplate = 'blank';
    this.headCheckpointId = existingMeta?.headCheckpointId ?? null;

    const sqlitePath = path.join(this.projectDir, 'runtime.sqlite');
    this.db = new Database(sqlitePath, { create: true });
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.initSchema();
  }

  get projectId(): string {
    return this.cachedProjectId;
  }

  get template(): CampaignTemplateKind {
    return this.cachedTemplate;
  }

  setTemplate(template: CampaignTemplateKind): void {
    this.cachedTemplate = template;
  }

  getHeadCheckpointId(): string | null {
    return this.headCheckpointId;
  }

  getUploadsDir(): string {
    const dir = path.join(this.projectDir, 'assets', 'uploads');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  getStickersDir(): string {
    const dir = path.join(this.projectDir, 'stickers');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS channels (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        member_ids TEXT NOT NULL,
        created_by TEXT NOT NULL,
        description TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stage_entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        speaker_id TEXT NOT NULL,
        speaker_name TEXT NOT NULL,
        speaker_kind TEXT NOT NULL,
        speaker_avatar_url TEXT,
        outfit_name TEXT,
        owner_note TEXT,
        timestamp TEXT NOT NULL,
        swipes_json TEXT NOT NULL,
        active_swipe INTEGER NOT NULL,
        ephemeral_direction TEXT,
        triggered_lore_json TEXT NOT NULL,
        model_used TEXT NOT NULL,
        location TEXT NOT NULL,
        present_puppet_ids_json TEXT
      );

      CREATE TABLE IF NOT EXISTS table_messages (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        channel_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        author_name TEXT NOT NULL,
        author_avatar_url TEXT,
        author_kind TEXT NOT NULL,
        role_hint TEXT,
        timestamp TEXT NOT NULL,
        body TEXT NOT NULL,
        sticker_json TEXT,
        images_json TEXT,
        tool_trace_json TEXT,
        roll_json TEXT,
        stage_jump_id TEXT,
        is_whisper INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS bridge_logs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        time TEXT NOT NULL,
        direction TEXT NOT NULL,
        summary TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS self_edit_logs (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        agent_id TEXT NOT NULL,
        time TEXT NOT NULL,
        summary TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS checkpoints (
        id TEXT PRIMARY KEY,
        parent_id TEXT,
        label TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        manifest_json TEXT,
        recovery_scope_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS director_frames (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT UNIQUE NOT NULL,
        frame_json TEXT NOT NULL
      );
    `);
    for (const stmt of [
      'ALTER TABLE stage_entries ADD COLUMN present_puppet_ids_json TEXT;',
      'ALTER TABLE table_messages ADD COLUMN sticker_json TEXT;',
      'ALTER TABLE table_messages ADD COLUMN images_json TEXT;',
      'ALTER TABLE table_messages ADD COLUMN failed INTEGER DEFAULT 0;',
      'ALTER TABLE table_messages ADD COLUMN retry_context_json TEXT;',
      'ALTER TABLE checkpoints ADD COLUMN parent_id TEXT;',
      'ALTER TABLE checkpoints ADD COLUMN manifest_json TEXT;',
      'ALTER TABLE checkpoints ADD COLUMN recovery_scope_json TEXT;',
    ]) {
      try {
        this.db.exec(stmt);
      } catch {
        // column already exists
      }
    }
  }

  getProjectDir(): string {
    return this.projectDir;
  }

  listProjectRelativeFiles(maxFiles = 60): string[] {
    const out: string[] = [];
    const walk = (dir: string, prefix: string) => {
      if (out.length >= maxFiles || !fs.existsSync(dir)) return;
      for (const entry of fs
        .readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))) {
        if (
          entry.name.startsWith('.') ||
          entry.name.endsWith('.sqlite') ||
          entry.name.endsWith('.sqlite-wal') ||
          entry.name.endsWith('.sqlite-shm')
        ) {
          continue;
        }
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          if (entry.name === 'uploads') continue;
          walk(path.join(dir, entry.name), rel);
        } else {
          out.push(rel);
          if (out.length >= maxFiles) return;
        }
      }
    };
    walk(this.projectDir, '');
    return out;
  }

  exists(): boolean {
    return fs.existsSync(path.join(this.projectDir, 'project.json'));
  }

  getAgentWorkspaceDir(agentId: string): string {
    const dir = path.join(this.projectDir, 'players', agentId, 'workspace');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private readWorkspaceFiles(agentId: string): Array<{ path: string; content: string }> {
    const wsDir = this.getAgentWorkspaceDir(agentId);
    const out: Array<{ path: string; content: string }> = [];
    const walk = (curr: string, relPrefix: string) => {
      if (!fs.existsSync(curr)) return;
      for (const entry of fs.readdirSync(curr, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue;
        const full = path.join(curr, entry.name);
        const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(full, rel);
        else if (entry.isFile()) {
          out.push({ path: `workspace/${rel}`, content: fs.readFileSync(full, 'utf8') });
        }
      }
    };
    walk(wsDir, '');
    return out.sort((a, b) => a.path.localeCompare(b.path));
  }

  private writeWorkspaceFiles(agentId: string, files: Array<{ path: string; content: string }>): void {
    const wsDir = this.getAgentWorkspaceDir(agentId);
    for (const f of files) {
      const cleanRel = f.path
        .replace(/^\/+/, '')
        .replace(/\.\./g, '')
        .replace(/^notes\//, '')
        .replace(/^workspace\//, '');
      if (!cleanRel) continue;
      const target = path.join(wsDir, cleanRel);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content, 'utf8');
    }
  }

  private readWidgets(widgetOrder?: string[]): SandboxWidgetSpec[] {
    const dir = path.join(this.projectDir, 'widgets');
    if (!fs.existsSync(dir)) return [];
    const entries = fs.readdirSync(dir).sort();
    const byId = new Map<string, SandboxWidgetSpec>();

    for (const mf of entries.filter((f) => f.endsWith('.meta.json'))) {
      const meta = readJson<{
        id: string;
        title: string;
        author: string;
        description: string;
        templateId?: string;
      }>(path.join(dir, mf));
      if (!meta || !meta.id) continue;
      const htmlPath = path.join(dir, `${meta.id}.html`);
      if (!fs.existsSync(htmlPath)) continue;
      const html = fs.readFileSync(htmlPath, 'utf8');
      byId.set(meta.id, { ...meta, html });
    }

    for (const hf of entries.filter((f) => f.endsWith('.html'))) {
      const id = hf.slice(0, -5);
      if (!id || byId.has(id)) continue;
      const html = fs.readFileSync(path.join(dir, hf), 'utf8');
      const inferred = extractWidgetMetadataFromHtml(id, html);
      byId.set(id, { ...inferred, html });
    }

    const list = [...byId.values()];
    if (widgetOrder?.length) {
      const order = new Map(widgetOrder.map((id, i) => [id, i]));
      list.sort((a, b) => {
        const oa = order.get(a.id) ?? 999;
        const ob = order.get(b.id) ?? 999;
        if (oa !== ob) return oa - ob;
        return a.id.localeCompare(b.id);
      });
    } else {
      list.sort((a, b) => a.id.localeCompare(b.id));
    }
    return list;
  }

  private writeWidgets(widgets: SandboxWidgetSpec[]): void {
    const dir = path.join(this.projectDir, 'widgets');
    fs.mkdirSync(dir, { recursive: true });
    for (const w of widgets) {
      writeJson(path.join(dir, `${w.id}.meta.json`), {
        id: w.id,
        title: w.title,
        author: w.author,
        description: w.description,
        ...(w.templateId ? { templateId: w.templateId } : {}),
      });
      fs.writeFileSync(path.join(dir, `${w.id}.html`), w.html, 'utf8');
    }
  }

  deleteWidgetFiles(widgetId: string): void {
    const safe = widgetId.replace(/[/\\]/g, '').trim();
    if (!safe) return;
    const dir = path.join(this.projectDir, 'widgets');
    for (const ext of ['.html', '.meta.json']) {
      const filePath = path.join(dir, `${safe}${ext}`);
      if (fs.existsSync(filePath)) {
        try {
          fs.unlinkSync(filePath);
        } catch {
          // ignore
        }
      }
    }
  }

  load(): CampaignSnapshot {
    const meta = readJson<{
      id: string;
      template?: CampaignTemplateKind;
      headCheckpointId?: string | null;
      title: string;
      subtitle: string;
      currentLocation: string;
      currentTime: string;
      clockProgress: number;
      phase: CampaignSnapshot['phase'];
      activeWidgetId: string;
      modelConfig: ModelRoutingConfig;
      maxAutonomousTurns?: number;
      humanControlMode?: CampaignSnapshot['humanControlMode'];
      diceRuleset?: CampaignSnapshot['diceRuleset'];
      sceneBackdrop?: SceneBackdropConfig | null;
      presentPuppetIds?: string[] | null;
      puppetOrder?: string[];
      agentOrder?: string[];
      widgetOrder?: string[];
    }>(path.join(this.projectDir, 'project.json'));

    if (!meta) {
      throw new Error(`跑团战役目录缺少 project.json: ${this.projectDir}`);
    }

    this.cachedProjectId = meta.id?.trim() || this.cachedProjectId;
    if (meta.template === 'blank') {
      this.cachedTemplate = meta.template;
    }
    if (meta.headCheckpointId !== undefined) {
      this.headCheckpointId = meta.headCheckpointId;
    }

    const puppets = readJsonDir<PuppetCard>(path.join(this.projectDir, 'puppets'));
    if (meta.puppetOrder?.length) {
      const order = new Map(meta.puppetOrder.map((id, i) => [id, i]));
      puppets.sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
    }

    const playersRoot = path.join(this.projectDir, 'players');
    const agentDirs = fs.existsSync(playersRoot)
      ? fs
          .readdirSync(playersRoot, { withFileTypes: true })
          .filter((d) => d.isDirectory())
          .map((d) => d.name)
      : [];

    const editLogRows = this.db
      .query('SELECT id, agent_id, time, summary FROM self_edit_logs ORDER BY seq DESC')
      .all() as Array<{ id: string; agent_id: string; time: string; summary: string }>;

    const agents: PiAgentProfile[] = [];
    for (const dirName of agentDirs) {
      const profile = readJson<Omit<PiAgentProfile, 'workspaceFiles' | 'selfEditLogs'>>(
        path.join(playersRoot, dirName, 'profile.json')
      );
      if (!profile) continue;
      agents.push({
        ...profile,
        workspaceFiles: this.readWorkspaceFiles(profile.id),
        selfEditLogs: editLogRows
          .filter((r) => r.agent_id === profile.id)
          .map((r) => ({ id: r.id, time: r.time, summary: r.summary })),
      });
    }
    if (meta.agentOrder?.length) {
      const order = new Map(meta.agentOrder.map((id, i) => [id, i]));
      agents.sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
    }

    const lore = readJsonDir<LoreEntry>(path.join(this.projectDir, 'lore'));
    const quests = readJsonDir<QuestCard>(path.join(this.projectDir, 'quests'));
    const rules =
      readJson<RuleClause[]>(path.join(this.projectDir, 'handouts', 'rules.json')) || [];
    const zones = readJson<MapZone[]>(path.join(this.projectDir, 'map', 'zones.json')) || [];
    const rawMapBoard = readJson<Partial<MapBoardData>>(
      path.join(this.projectDir, 'map', 'board.json')
    );
    const mapBoard = normalizeMapBoard(rawMapBoard, zones, meta.title);
    const assets = readJson<AssetItem[]>(path.join(this.projectDir, 'assets.json')) || [];
    const widgets = this.readWidgets(meta.widgetOrder);

    const channels = (
      this.db
        .query(
          'SELECT id, name, kind, member_ids, created_by, description, created_at FROM channels ORDER BY seq ASC'
        )
        .all() as Array<{
        id: string;
        name: string;
        kind: ChatChannel['kind'];
        member_ids: string;
        created_by: string;
        description: string | null;
        created_at: string;
      }>
    ).map((r) => ({
      id: r.id,
      name: r.name,
      kind: r.kind,
      memberIds: JSON.parse(r.member_ids) as string[],
      createdBy: r.created_by,
      description: r.description ?? undefined,
      createdAt: r.created_at,
    }));

    const stageEntries = (
      this.db.query('SELECT * FROM stage_entries ORDER BY seq ASC').all() as Array<
        Record<string, unknown>
      >
    ).map((r) => ({
      id: String(r.id),
      speakerId: String(r.speaker_id),
      speakerName: String(r.speaker_name),
      speakerKind: r.speaker_kind as StageEntry['speakerKind'],
      speakerAvatarUrl: r.speaker_avatar_url ? String(r.speaker_avatar_url) : undefined,
      outfitName: r.outfit_name ? String(r.outfit_name) : undefined,
      ownerNote: r.owner_note ? String(r.owner_note) : undefined,
      timestamp: String(r.timestamp),
      swipes: JSON.parse(String(r.swipes_json)) as string[],
      activeSwipe: Number(r.active_swipe),
      ephemeralDirection: r.ephemeral_direction ? String(r.ephemeral_direction) : undefined,
      triggeredLoreIds: JSON.parse(String(r.triggered_lore_json)) as string[],
      modelUsed: String(r.model_used),
      location: String(r.location),
      ...(r.present_puppet_ids_json
        ? { presentPuppetIds: JSON.parse(String(r.present_puppet_ids_json)) as string[] }
        : {}),
    }));

    const tableMessages = (
      this.db.query('SELECT * FROM table_messages ORDER BY seq ASC').all() as Array<
        Record<string, unknown>
      >
    ).map((r) => ({
      id: String(r.id),
      channel: String(r.channel_id),
      authorId: String(r.author_id),
      authorName: String(r.author_name),
      authorAvatarUrl: r.author_avatar_url ? String(r.author_avatar_url) : undefined,
      authorKind: r.author_kind as TableMessage['authorKind'],
      roleHint: r.role_hint ? String(r.role_hint) : undefined,
      timestamp: String(r.timestamp),
      body: String(r.body),
      sticker: r.sticker_json ? JSON.parse(String(r.sticker_json)) : undefined,
      images: r.images_json ? JSON.parse(String(r.images_json)) : undefined,
      toolTrace: r.tool_trace_json ? JSON.parse(String(r.tool_trace_json)) : undefined,
      roll: r.roll_json ? JSON.parse(String(r.roll_json)) : undefined,
      stageJumpId: r.stage_jump_id ? String(r.stage_jump_id) : undefined,
      isWhisper: Boolean(r.is_whisper),
      failed: Boolean(r.failed),
      retryContext: r.retry_context_json ? JSON.parse(String(r.retry_context_json)) : undefined,
    }));

    const bridgeLogs = (
      this.db
        .query('SELECT id, time, direction, summary FROM bridge_logs ORDER BY seq DESC LIMIT 40')
        .all() as Array<{
        id: string;
        time: string;
        direction: BridgeLogItem['direction'];
        summary: string;
      }>
    ).map((r) => ({ ...r }));

    const directorStack = (
      this.db
        .query('SELECT frame_json FROM director_frames ORDER BY seq ASC')
        .all() as Array<{ frame_json: string }>
    )
      .map((r) => {
        try {
          return JSON.parse(String(r.frame_json)) as DirectorFrameSnapshot;
        } catch {
          return null;
        }
      })
      .filter((x): x is DirectorFrameSnapshot => Boolean(x));

    const loaded: CampaignSnapshot = {
      id: meta.id,
      title: meta.title,
      subtitle: meta.subtitle,
      currentLocation: meta.currentLocation,
      currentTime: meta.currentTime,
      clockProgress: meta.clockProgress,
      phase: meta.phase,
      channels,
      puppets,
      agents,
      lore,
      stageEntries,
      tableMessages,
      rules,
      zones,
      mapBoard,
      quests,
      assets,
      widgets,
      activeWidgetId:
        meta.activeWidgetId && widgets.some((w) => w.id === meta.activeWidgetId)
          ? meta.activeWidgetId
          : widgets[0]?.id || '',
      bridgeLogs,
      directorStack,
      modelConfig: meta.modelConfig,
      maxAutonomousTurns:
        typeof meta.maxAutonomousTurns === 'number' && meta.maxAutonomousTurns >= 1
          ? Math.min(8, Math.round(meta.maxAutonomousTurns))
          : 3,
      humanControlMode:
        meta.humanControlMode === 'manual' || meta.humanControlMode === 'auto'
          ? meta.humanControlMode
          : 'director',
      diceRuleset:
        meta.diceRuleset === 'coc7_classic' ||
        meta.diceRuleset === 'pf2e_4tier' ||
        meta.diceRuleset === 'graded_8tier'
          ? meta.diceRuleset
          : 'graded_8tier',
      ...(meta.sceneBackdrop ? { sceneBackdrop: meta.sceneBackdrop } : {}),
      ...(Array.isArray(meta.presentPuppetIds) && meta.presentPuppetIds.length > 0
        ? { presentPuppetIds: meta.presentPuppetIds.filter((x): x is string => typeof x === 'string' && x.length > 0) }
        : {}),
    };
    if (!fs.existsSync(path.join(this.projectDir, SYSTEM_MD_REL))) {
      ensureCampaignContextFiles(this.projectDir, loaded);
    }
    return loaded;
  }

  save(snapshot: CampaignSnapshot): void {
    this.cachedProjectId = snapshot.id || this.cachedProjectId;
    this.saveHooks?.onBeforeSave?.(this.projectId);
    try {
      this.saveInternal(snapshot);
    } finally {
      this.saveHooks?.onAfterSave?.(this.projectId, snapshot);
    }
  }

  private saveInternal(snapshot: CampaignSnapshot): void {
    writeJson(path.join(this.projectDir, 'project.json'), {
      id: snapshot.id,
      template: this.cachedTemplate,
      headCheckpointId: this.headCheckpointId,
      title: snapshot.title,
      subtitle: snapshot.subtitle,
      currentLocation: snapshot.currentLocation,
      currentTime: snapshot.currentTime,
      clockProgress: snapshot.clockProgress,
      phase: snapshot.phase,
      activeWidgetId: snapshot.activeWidgetId,
      modelConfig: snapshot.modelConfig,
      maxAutonomousTurns: snapshot.maxAutonomousTurns ?? 3,
      humanControlMode: snapshot.humanControlMode ?? 'director',
      diceRuleset: snapshot.diceRuleset ?? 'graded_8tier',
      sceneBackdrop: snapshot.sceneBackdrop ?? null,
      presentPuppetIds:
        Array.isArray(snapshot.presentPuppetIds) && snapshot.presentPuppetIds.length > 0
          ? snapshot.presentPuppetIds
          : null,
      puppetOrder: snapshot.puppets.map((p) => p.id),
      agentOrder: snapshot.agents.map((a) => a.id),
      widgetOrder: snapshot.widgets.map((w) => w.id),
      updatedAt: new Date().toISOString(),
    });

    for (const puppet of snapshot.puppets) {
      writeJson(path.join(this.projectDir, 'puppets', `${puppet.id}.json`), puppet);
    }

    for (const agent of snapshot.agents) {
      const {
        workspaceFiles,
        selfEditLogs: _logs,
        activityState: _as,
        activityChannelId: _ac,
        activitySteps: _ast,
        activityStartedAt: _asa,
        telemetry: _telemetry,
        ...profileOnly
      } = agent;
      writeJson(path.join(this.projectDir, 'players', agent.id, 'profile.json'), profileOnly);
      this.writeWorkspaceFiles(agent.id, workspaceFiles);
    }

    for (const entry of snapshot.lore) {
      writeJson(path.join(this.projectDir, 'lore', `${entry.id}.json`), entry);
    }

    for (const q of snapshot.quests) {
      writeJson(path.join(this.projectDir, 'quests', `${q.id}.json`), q);
    }

    writeJson(path.join(this.projectDir, 'handouts', 'rules.json'), snapshot.rules);
    writeJson(path.join(this.projectDir, 'map', 'zones.json'), snapshot.zones);
    writeJson(
      path.join(this.projectDir, 'map', 'board.json'),
      normalizeMapBoard(snapshot.mapBoard, snapshot.zones, snapshot.title)
    );
    writeJson(path.join(this.projectDir, 'assets.json'), snapshot.assets);
    this.writeWidgets(snapshot.widgets);

    const tx = this.db.transaction(() => {
      this.db.exec('DELETE FROM channels;');
      const insCh = this.db.query(
        'INSERT INTO channels (id, name, kind, member_ids, created_by, description, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      for (const ch of snapshot.channels) {
        insCh.run(
          ch.id,
          ch.name,
          ch.kind,
          JSON.stringify(ch.memberIds),
          ch.createdBy,
          ch.description ?? null,
          ch.createdAt
        );
      }

      this.db.exec('DELETE FROM stage_entries;');
      const insStage = this.db.query(
        `INSERT INTO stage_entries
         (id, speaker_id, speaker_name, speaker_kind, speaker_avatar_url, outfit_name, owner_note, timestamp, swipes_json, active_swipe, ephemeral_direction, triggered_lore_json, model_used, location, present_puppet_ids_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const e of snapshot.stageEntries) {
        insStage.run(
          e.id,
          e.speakerId,
          e.speakerName,
          e.speakerKind,
          e.speakerAvatarUrl ?? null,
          e.outfitName ?? null,
          e.ownerNote ?? null,
          e.timestamp,
          JSON.stringify(e.swipes),
          e.activeSwipe,
          e.ephemeralDirection ?? null,
          JSON.stringify(e.triggeredLoreIds),
          e.modelUsed,
          e.location,
          e.presentPuppetIds && e.presentPuppetIds.length > 0
            ? JSON.stringify(e.presentPuppetIds)
            : null
        );
      }

      this.db.exec('DELETE FROM table_messages;');
      const insMsg = this.db.query(
        `INSERT INTO table_messages
         (id, channel_id, author_id, author_name, author_avatar_url, author_kind, role_hint, timestamp, body, sticker_json, images_json, tool_trace_json, roll_json, stage_jump_id, is_whisper, failed, retry_context_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const m of snapshot.tableMessages) {
        insMsg.run(
          m.id,
          m.channel,
          m.authorId,
          m.authorName,
          m.authorAvatarUrl ?? null,
          m.authorKind,
          m.roleHint ?? null,
          m.timestamp,
          m.body,
          m.sticker ? JSON.stringify(m.sticker) : null,
          m.images && m.images.length > 0 ? JSON.stringify(m.images) : null,
          m.toolTrace ? JSON.stringify(m.toolTrace) : null,
          m.roll ? JSON.stringify(m.roll) : null,
          m.stageJumpId ?? null,
          m.isWhisper ? 1 : 0,
          m.failed ? 1 : 0,
          m.retryContext ? JSON.stringify(m.retryContext) : null
        );
      }

      this.db.exec('DELETE FROM bridge_logs;');
      const insLog = this.db.query(
        'INSERT INTO bridge_logs (id, time, direction, summary) VALUES (?, ?, ?, ?)'
      );
      for (const item of [...snapshot.bridgeLogs].reverse()) {
        insLog.run(item.id, item.time, item.direction, item.summary);
      }

      this.db.exec('DELETE FROM self_edit_logs;');
      const insSelf = this.db.query(
        'INSERT INTO self_edit_logs (id, agent_id, time, summary) VALUES (?, ?, ?, ?)'
      );
      for (const ag of snapshot.agents) {
        for (const item of [...(ag.selfEditLogs || [])].reverse()) {
          insSelf.run(item.id, ag.id, item.time, item.summary);
        }
      }

      if (Array.isArray(snapshot.directorStack)) {
        this.db.exec('DELETE FROM director_frames;');
        const insDir = this.db.query(
          'INSERT INTO director_frames (id, frame_json) VALUES (?, ?)'
        );
        for (const frame of snapshot.directorStack) {
          insDir.run(frame.id, JSON.stringify(frame));
        }
      }
    });
    tx();
    ensureCampaignContextFiles(this.projectDir, snapshot);
  }

  /* ============================================================================
     Content-Addressed Versioned Checkpoints + Pi Native Session Tree Branching
     ============================================================================ */

  private writeCasBlob(buf: Buffer): string {
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const blobsDir = path.join(this.projectDir, '.checkpoints', 'blobs');
    const blobPath = path.join(blobsDir, hash);
    if (!fs.existsSync(blobPath)) {
      fs.mkdirSync(blobsDir, { recursive: true });
      fs.writeFileSync(blobPath, buf);
    }
    return hash;
  }

  private readCasBlob(hash: string): Buffer | null {
    const blobPath = path.join(this.projectDir, '.checkpoints', 'blobs', hash);
    if (!fs.existsSync(blobPath)) return null;
    return fs.readFileSync(blobPath);
  }

  /**
   * Collects ALL campaign-versioned managed files (text/JSON/MD/HTML), deliberately excluding
   * deployment-owned configs (`project.json`, `players/<id>/profile.json`), binary uploads/stickers,
   * SQLite DB, `.checkpoints/`, `.pi/`, and `.pi-sessions/` (handled via Pi tree branching).
   */
  private collectManagedFileRelPaths(): string[] {
    const out: string[] = [];
    const addFileIfExists = (rel: string) => {
      const full = path.join(this.projectDir, rel);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) out.push(rel);
    };
    const walkDir = (
      relDir: string,
      opts?: { skipHidden?: boolean; filter?: (relPosix: string) => boolean }
    ) => {
      const absDir = path.join(this.projectDir, relDir);
      if (!fs.existsSync(absDir)) return;
      const walk = (curr: string, prefix: string) => {
        for (const entry of fs
          .readdirSync(curr, { withFileTypes: true })
          .sort((a, b) => a.name.localeCompare(b.name))) {
          if (
            entry.name === '.pi-sessions' ||
            entry.name === '.pi-agent' ||
            entry.name === '.acp-sessions' ||
            entry.name === '.acp-session.json' ||
            entry.name === '.DS_Store'
          ) {
            continue;
          }
          if (opts?.skipHidden && entry.name.startsWith('.')) continue;
          const rel = `${prefix}/${entry.name}`;
          const full = path.join(curr, entry.name);
          if (entry.isDirectory()) walk(full, rel);
          else if (entry.isFile()) {
            if (!opts?.filter || opts.filter(rel)) out.push(rel);
          }
        }
      };
      walk(absDir, relDir);
    };

    walkDir('.context');
    walkDir('puppets', { skipHidden: true });
    walkDir('lore', { skipHidden: true });
    walkDir('quests', { skipHidden: true });
    walkDir('handouts', { skipHidden: true });
    walkDir('map', { skipHidden: true });
    walkDir('widgets', { skipHidden: true });
    walkDir('worldbox', { skipHidden: true });
    walkDir('players', {
      skipHidden: true,
      filter: (rel) => {
        // Exclude deployment-owned `players/<id>/profile.json` (contains API keys & model endpoints)
        return !/^players\/[^/]+\/profile\.json$/.test(rel);
      },
    });
    addFileIfExists('assets.json');

    return [...new Set(out)].sort();
  }

  private findNewestJsonl(dirPath: string): string | null {
    if (!fs.existsSync(dirPath)) return null;
    const files = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.endsWith('.jsonl'))
      .map((d) => {
        const full = path.join(dirPath, d.name);
        return { full, mtimeMs: fs.statSync(full).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    return files[0]?.full ?? null;
  }

  private capturePiSessionRefs(snapshot: CampaignSnapshot): PiSessionCheckpointRef[] {
    const refs: PiSessionCheckpointRef[] = [];

    const captureDir = (
      scope: 'agent' | 'puppet',
      entityId: string,
      sessDir: string,
      isSharedSession = false
    ) => {
      const newest = this.findNewestJsonl(sessDir);
      if (!newest) return;
      try {
        const sm = SessionManager.open(newest, sessDir);
        const leafId = sm.getLeafId();
        // Shared cross-campaign sessions can be tens of MB and are restored via non-destructive Pi tree branching
        const blobHash = isSharedSession ? '' : this.writeCasBlob(fs.readFileSync(newest));
        const relSessionFile = isSharedSession
          ? newest
          : path.relative(this.projectDir, newest).split(path.sep).join('/');
        refs.push({
          scope,
          entityId,
          relSessionFile,
          leafId,
          blobHash,
          ...(isSharedSession ? { isSharedSession: true } : {}),
        });
      } catch {
        // Fallback if file is unreadable
      }
    };

    const capturedAgentIds = new Set<string>();
    for (const agent of snapshot.agents) {
      capturedAgentIds.add(agent.id);
      const resolved = resolveAgentPiSessionDir(this.projectDir, snapshot, agent);
      captureDir('agent', agent.id, resolved.sessionDir, resolved.isShared);
    }

    const playersDir = path.join(this.projectDir, 'players');
    if (fs.existsSync(playersDir)) {
      for (const entry of fs.readdirSync(playersDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || capturedAgentIds.has(entry.name)) continue;
        captureDir('agent', entry.name, path.join(playersDir, entry.name, '.pi-sessions'), false);
      }
    }

    const puppetsSessRoot = path.join(this.projectDir, 'puppets', '.pi-sessions');
    if (fs.existsSync(puppetsSessRoot)) {
      for (const entry of fs.readdirSync(puppetsSessRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        captureDir('puppet', entry.name, path.join(puppetsSessRoot, entry.name), false);
      }
    }

    return refs;
  }

  private rewindSinglePiSession(
    ref: PiSessionCheckpointRef | undefined,
    sessDir: string,
    ckptId: string,
    label: string,
    isSharedSession = false
  ): void {
    const shared = isSharedSession || Boolean(ref?.isSharedSession);
    if (!ref) {
      // Never delete a device-level shared `.pi-sessions` folder when rewinding one campaign
      if (shared) return;
      // No session existed at checkpoint time -> wipe post-checkpoint .pi-sessions cleanly
      fs.rmSync(sessDir, { recursive: true, force: true });
      return;
    }

    const absTarget = path.isAbsolute(ref.relSessionFile)
      ? ref.relSessionFile
      : path.join(this.projectDir, ref.relSessionFile);
    if (fs.existsSync(absTarget)) {
      try {
        const sm = SessionManager.open(absTarget, sessDir);
        if (ref.leafId === null) {
          sm.resetLeaf();
          sm.appendCustomEntry('checkpoint_branch_restore', {
            checkpointId: ckptId,
            label,
            restoredLeafId: null,
          });
          return;
        }
        if (sm.getEntry(ref.leafId)) {
          // True non-destructive Pi SDK tree branch! Abandoned branch stays in tree; new tail leaf starts cleanly at `ref.leafId`
          sm.branch(ref.leafId);
          sm.appendCustomEntry('checkpoint_branch_restore', {
            checkpointId: ckptId,
            label,
            restoredLeafId: ref.leafId,
          });
          return;
        }
      } catch {
        // Fall through to CAS blob restore
      }
    }

    // Never wipe a shared session directory on fallback
    if (shared || !ref.blobHash) return;

    // Fallback: restore exact .jsonl file from CAS blob
    const blob = this.readCasBlob(ref.blobHash);
    fs.rmSync(sessDir, { recursive: true, force: true });
    if (blob) {
      fs.mkdirSync(path.dirname(absTarget), { recursive: true });
      fs.writeFileSync(absTarget, blob);
    }
  }

  private restorePiSessionsFromManifest(
    manifest: CheckpointManifest,
    ckptId: string,
    label: string,
    skipAgentIds: Set<string>,
    snapshot?: CampaignSnapshot
  ): void {
    const agentRefs = new Map<string, PiSessionCheckpointRef>();
    const puppetRefs = new Map<string, PiSessionCheckpointRef>();
    for (const ref of manifest.piSessions) {
      if (ref.scope === 'agent') agentRefs.set(ref.entityId, ref);
      else puppetRefs.set(ref.entityId, ref);
    }

    const agentById = new Map<string, PiAgentProfile>();
    for (const a of snapshot?.agents || []) {
      agentById.set(a.id, a);
    }

    // Collect all agent IDs (both on disk now and in checkpoint)
    const allAgentIds = new Set<string>([...agentRefs.keys(), ...agentById.keys()]);
    const playersDir = path.join(this.projectDir, 'players');
    if (fs.existsSync(playersDir)) {
      for (const entry of fs.readdirSync(playersDir, { withFileTypes: true })) {
        if (entry.isDirectory()) allAgentIds.add(entry.name);
      }
    }
    for (const agentId of allAgentIds) {
      if (skipAgentIds.has(agentId)) continue;
      const agent = agentById.get(agentId);
      const resolved = agent
        ? resolveAgentPiSessionDir(this.projectDir, snapshot, agent)
        : {
            sessionDir: path.join(this.projectDir, 'players', agentId, '.pi-sessions'),
            isShared: Boolean(agentRefs.get(agentId)?.isSharedSession),
          };
      this.rewindSinglePiSession(
        agentRefs.get(agentId),
        resolved.sessionDir,
        ckptId,
        label,
        resolved.isShared
      );
    }

    // Collect all puppet IDs
    const allPuppetIds = new Set<string>(puppetRefs.keys());
    const puppetsSessRoot = path.join(this.projectDir, 'puppets', '.pi-sessions');
    if (fs.existsSync(puppetsSessRoot)) {
      for (const entry of fs.readdirSync(puppetsSessRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) allPuppetIds.add(entry.name);
      }
    }
    for (const puppetId of allPuppetIds) {
      const sessDir = path.join(puppetsSessRoot, puppetId);
      this.rewindSinglePiSession(puppetRefs.get(puppetId), sessDir, ckptId, label, false);
    }
  }

  /**
   * Re-applies only a single agent's Pi session branch/snapshot from a checkpoint.
   * Used when KP triggers `kp_checkpoint(action="restore")` mid-turn so KP settles cleanly first.
   */
  restoreAgentPiSession(ckptId: string, agentId: string): boolean {
    const row = this.db
      .query('SELECT label, manifest_json FROM checkpoints WHERE id = ?')
      .get(ckptId) as { label: string; manifest_json: string | null } | null;
    if (!row) return false;
    let sessDir = path.join(this.projectDir, 'players', agentId, '.pi-sessions');
    let isShared = false;
    try {
      const currentCamp = this.load();
      const agent = currentCamp.agents.find((a) => a.id === agentId);
      if (agent) {
        const resolved = resolveAgentPiSessionDir(this.projectDir, currentCamp, agent);
        sessDir = resolved.sessionDir;
        isShared = resolved.isShared;
      }
    } catch {
      // keep local fallback
    }
    if (row.manifest_json) {
      try {
        const manifest = JSON.parse(row.manifest_json) as CheckpointManifest;
        const ref = manifest.piSessions.find((r) => r.scope === 'agent' && r.entityId === agentId);
        this.rewindSinglePiSession(ref, sessDir, ckptId, row.label, isShared);
        return true;
      } catch {
        return false;
      }
    }
    // Legacy checkpoint folder fallback
    if (isShared) return true;
    const ckptRoot = path.join(this.projectDir, '.checkpoints', ckptId);
    if (!fs.existsSync(ckptRoot)) return false;
    fs.rmSync(sessDir, { recursive: true, force: true });
    const srcSess = path.join(ckptRoot, 'players', agentId, '.pi-sessions');
    if (fs.existsSync(srcSess)) {
      fs.cpSync(srcSess, sessDir, { recursive: true });
    }
    return true;
  }

  saveCheckpoint(snapshot: CampaignSnapshot, label: string): CheckpointInfo {
    const ckptId = `ckpt-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`;
    const createdAt = new Date().toISOString();
    const parentId = this.headCheckpointId;

    // Ensure canonical context files exist before taking the version manifest
    ensureCampaignContextFiles(this.projectDir, snapshot);

    const managedPaths = this.collectManagedFileRelPaths();
    const files: Record<string, string> = {};
    for (const rel of managedPaths) {
      const full = path.join(this.projectDir, rel);
      try {
        files[rel] = this.writeCasBlob(fs.readFileSync(full));
      } catch {
        // skip transient unreadable file
      }
    }

    const piSessions = this.capturePiSessionRefs(snapshot);
    const manifest: CheckpointManifest = {
      version: 2,
      files,
      piSessions,
    };
    const recoveryScope: CheckpointRecoveryScope = {
      campaignState: true,
      managedFiles: true,
      piSessions: 'tree_branch',
      deploymentConfig: 'preserved',
      hindsightMemory: 'not_rewound',
    };

    this.db
      .query(
        'INSERT INTO checkpoints (id, parent_id, label, snapshot_json, manifest_json, recovery_scope_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      )
      .run(
        ckptId,
        parentId,
        label,
        JSON.stringify(snapshot),
        JSON.stringify(manifest),
        JSON.stringify(recoveryScope),
        createdAt
      );

    this.headCheckpointId = ckptId;
    // Persist updated headCheckpointId in project.json quietly
    const projPath = path.join(this.projectDir, 'project.json');
    const existingMeta = readJson<Record<string, unknown>>(projPath);
    if (existingMeta) {
      this.saveHooks?.onBeforeSave?.(this.projectId);
      try {
        writeJson(projPath, { ...existingMeta, headCheckpointId: ckptId });
      } finally {
        this.saveHooks?.onAfterSave?.(this.projectId, snapshot);
      }
    }

    return {
      id: ckptId,
      parentId,
      label,
      createdAt,
      fileCount: Object.keys(files).length,
      recoveryScope,
    };
  }

  listCheckpoints(): CheckpointInfo[] {
    const rows = this.db
      .query(
        'SELECT id, parent_id, label, manifest_json, recovery_scope_json, created_at FROM checkpoints ORDER BY created_at DESC LIMIT 30'
      )
      .all() as Array<{
      id: string;
      parent_id: string | null;
      label: string;
      manifest_json: string | null;
      recovery_scope_json: string | null;
      created_at: string;
    }>;

    return rows.map((r) => {
      let fileCount: number | undefined;
      let recoveryScope: CheckpointRecoveryScope | undefined;
      if (r.manifest_json) {
        try {
          const m = JSON.parse(r.manifest_json) as CheckpointManifest;
          fileCount = Object.keys(m.files || {}).length;
        } catch {
          // ignore
        }
      }
      if (r.recovery_scope_json) {
        try {
          recoveryScope = JSON.parse(r.recovery_scope_json) as CheckpointRecoveryScope;
        } catch {
          // ignore
        }
      }
      if (!recoveryScope) {
        recoveryScope = {
          campaignState: true,
          managedFiles: false,
          piSessions: 'snapshot',
          deploymentConfig: 'preserved',
          hindsightMemory: 'not_rewound',
        };
      }
      return {
        id: r.id,
        parentId: r.parent_id,
        label: r.label,
        createdAt: r.created_at,
        fileCount,
        recoveryScope,
      };
    });
  }

  getCheckpointMeta(ckptId: string): CheckpointInfo | null {
    const list = this.listCheckpoints();
    return list.find((c) => c.id === ckptId) ?? null;
  }

  private captureDeploymentConfig(): {
    modelConfig?: ModelRoutingConfig;
    maxAutonomousTurns?: number;
    humanControlMode?: CampaignSnapshot['humanControlMode'];
    diceRuleset?: CampaignSnapshot['diceRuleset'];
    agents: Map<
      string,
      Pick<
        PiAgentProfile,
        'llmConfig' | 'model' | 'mcpServers' | 'codemodeEnabled' | 'bashEnabled' | 'sharedRef'
      >
    >;
    puppets: Map<string, Pick<PuppetCard, 'llmConfig' | 'modelLabel'>>;
  } {
    const agents = new Map<
      string,
      Pick<
        PiAgentProfile,
        'llmConfig' | 'model' | 'mcpServers' | 'codemodeEnabled' | 'bashEnabled' | 'sharedRef'
      >
    >();
    const puppets = new Map<string, Pick<PuppetCard, 'llmConfig' | 'modelLabel'>>();
    try {
      const current = this.load();
      for (const ag of current.agents) {
        agents.set(ag.id, {
          llmConfig: structuredClone(ag.llmConfig),
          model: ag.model,
          mcpServers: ag.mcpServers ? structuredClone(ag.mcpServers) : undefined,
          codemodeEnabled: ag.codemodeEnabled,
          bashEnabled: ag.bashEnabled,
          sharedRef: ag.sharedRef ? structuredClone(ag.sharedRef) : undefined,
        });
      }
      for (const p of current.puppets) {
        puppets.set(p.id, {
          llmConfig: structuredClone(p.llmConfig),
          modelLabel: p.modelLabel,
        });
      }
      return {
        modelConfig: structuredClone(current.modelConfig),
        maxAutonomousTurns: current.maxAutonomousTurns,
        humanControlMode: current.humanControlMode,
        diceRuleset: current.diceRuleset,
        agents,
        puppets,
      };
    } catch {
      return { agents, puppets };
    }
  }

  private overlayDeploymentConfig(
    target: CampaignSnapshot,
    deployment: ReturnType<ProjectStore['captureDeploymentConfig']>
  ): void {
    if (deployment.modelConfig) {
      target.modelConfig = structuredClone(deployment.modelConfig);
    }
    if (typeof deployment.maxAutonomousTurns === 'number') {
      target.maxAutonomousTurns = deployment.maxAutonomousTurns;
    }
    if (deployment.humanControlMode) {
      target.humanControlMode = deployment.humanControlMode;
    }
    if (deployment.diceRuleset) {
      target.diceRuleset = deployment.diceRuleset;
    }
    for (const ag of target.agents) {
      const saved = deployment.agents.get(ag.id);
      if (saved) {
        ag.llmConfig = structuredClone(saved.llmConfig);
        ag.model = saved.model;
        if (saved.mcpServers) ag.mcpServers = structuredClone(saved.mcpServers);
        if (typeof saved.codemodeEnabled === 'boolean') ag.codemodeEnabled = saved.codemodeEnabled;
        if (typeof saved.bashEnabled === 'boolean') ag.bashEnabled = saved.bashEnabled;
        if (saved.sharedRef) ag.sharedRef = structuredClone(saved.sharedRef);
      }
    }
    for (const pup of target.puppets) {
      const saved = deployment.puppets.get(pup.id);
      if (saved) {
        pup.llmConfig = structuredClone(saved.llmConfig);
        pup.modelLabel = saved.modelLabel;
      }
    }
  }

  restoreCheckpoint(
    ckptId: string,
    options?: { skipAgentSessionIds?: string[] }
  ): CampaignSnapshot | null {
    const row = this.db
      .query('SELECT label, snapshot_json, manifest_json FROM checkpoints WHERE id = ?')
      .get(ckptId) as {
      label: string;
      snapshot_json: string;
      manifest_json: string | null;
    } | null;
    if (!row) return null;

    const deployment = this.captureDeploymentConfig();
    const snap = JSON.parse(row.snapshot_json) as CampaignSnapshot;
    this.overlayDeploymentConfig(snap, deployment);
    this.headCheckpointId = ckptId;

    const manifest = row.manifest_json
      ? (JSON.parse(row.manifest_json) as CheckpointManifest)
      : null;

    this.saveHooks?.onBeforeSave?.(this.projectId);
    try {
      // 1. Rebuild SQLite business tables + project.json + players/*/profile.json
      this.saveInternal(snap);

      // 2. Reconcile ALL managed files strictly against the versioned checkpoint manifest
      if (manifest) {
        const expectedFiles = new Set(Object.keys(manifest.files));
        const currentManaged = this.collectManagedFileRelPaths();
        for (const rel of currentManaged) {
          if (!expectedFiles.has(rel)) {
            fs.rmSync(path.join(this.projectDir, rel), { force: true });
          }
        }

        // Prune post-checkpoint orphan entity directories (puppets/<orphan> & players/<orphan>)
        const validPuppetIds = new Set(snap.puppets.map((p) => p.id));
        const puppetsDir = path.join(this.projectDir, 'puppets');
        if (fs.existsSync(puppetsDir)) {
          for (const d of fs.readdirSync(puppetsDir, { withFileTypes: true })) {
            if (d.isDirectory() && !d.name.startsWith('.') && !validPuppetIds.has(d.name)) {
              fs.rmSync(path.join(puppetsDir, d.name), { recursive: true, force: true });
            }
          }
        }
        const validAgentIds = new Set(snap.agents.map((a) => a.id));
        const playersDir = path.join(this.projectDir, 'players');
        if (fs.existsSync(playersDir)) {
          for (const d of fs.readdirSync(playersDir, { withFileTypes: true })) {
            if (d.isDirectory() && !d.name.startsWith('.') && !validAgentIds.has(d.name)) {
              fs.rmSync(path.join(playersDir, d.name), { recursive: true, force: true });
            }
          }
        }

        // Restore every managed file's exact bytes from CAS blobs
        for (const [rel, hash] of Object.entries(manifest.files)) {
          const blob = this.readCasBlob(hash);
          if (!blob) continue;
          const absPath = path.join(this.projectDir, rel);
          fs.mkdirSync(path.dirname(absPath), { recursive: true });
          if (/^puppets\/[^/]+\.json$/.test(rel)) {
            // Preserve current deployment llmConfig on restored puppet JSONs
            try {
              const restoredPuppet = JSON.parse(blob.toString('utf8')) as PuppetCard;
              const savedRouting = deployment.puppets.get(restoredPuppet.id);
              if (savedRouting) {
                restoredPuppet.llmConfig = structuredClone(savedRouting.llmConfig);
                restoredPuppet.modelLabel = savedRouting.modelLabel;
              }
              fs.writeFileSync(absPath, JSON.stringify(restoredPuppet, null, 2), 'utf8');
              continue;
            } catch {
              // fallback raw bytes
            }
          }
          fs.writeFileSync(absPath, blob);
        }

        // 3. Rewind Pi sessions via native tree branching (+ CAS blob fallback)
        this.restorePiSessionsFromManifest(
          manifest,
          ckptId,
          row.label,
          new Set(options?.skipAgentSessionIds || []),
          snap
        );
      } else {
        // Legacy checkpoints predate worldbox overlay state.
        fs.rmSync(path.join(this.projectDir, 'worldbox', 'state.json'), { force: true });
        const ckptRoot = path.join(this.projectDir, '.checkpoints', ckptId);
        if (fs.existsSync(ckptRoot)) {
          const playersDir = path.join(this.projectDir, 'players');
          if (fs.existsSync(playersDir)) {
            for (const entry of fs.readdirSync(playersDir, { withFileTypes: true })) {
              if (!entry.isDirectory()) continue;
              if (options?.skipAgentSessionIds?.includes(entry.name)) continue;
              const dstSess = path.join(playersDir, entry.name, '.pi-sessions');
              fs.rmSync(dstSess, { recursive: true, force: true });
              const srcSess = path.join(ckptRoot, 'players', entry.name, '.pi-sessions');
              if (fs.existsSync(srcSess)) fs.cpSync(srcSess, dstSess, { recursive: true });
            }
          }
          const dstPuppetSess = path.join(this.projectDir, 'puppets', '.pi-sessions');
          fs.rmSync(dstPuppetSess, { recursive: true, force: true });
          const srcPuppetSess = path.join(ckptRoot, 'puppets', '.pi-sessions');
          if (fs.existsSync(srcPuppetSess)) fs.cpSync(srcPuppetSess, dstPuppetSess, { recursive: true });
        }
      }

      const reloaded = this.load();
      this.saveHooks?.onAfterSave?.(this.projectId, reloaded);
      return reloaded;
    } catch (err) {
      this.saveHooks?.onAfterSave?.(this.projectId, snap);
      throw err;
    }
  }

  clearCheckpoints(): void {
    this.db.exec('DELETE FROM checkpoints;');
    this.headCheckpointId = null;
    fs.rmSync(path.join(this.projectDir, '.checkpoints'), { recursive: true, force: true });
  }

  /**
   * In-place campaign reset strictly inside `this.projectDir`:
   * Preserves current deployment routing (modelConfig, per-agent/puppet llmConfigs, title/subtitle, template),
   * wipes all post-init story state, managed files, Pi sessions, checkpoints & local hindsight cursors,
   * and rebuilds the clean opening state without ever creating sibling/suffixed directories!
   */
  resetInPlace(): CampaignSnapshot {
    const deployment = this.captureDeploymentConfig();
    let prevTitle = '';
    let prevSubtitle = '';
    let prevId = this.cachedProjectId;
    try {
      const prev = this.load();
      prevTitle = prev.title;
      prevSubtitle = prev.subtitle;
      prevId = prev.id;
    } catch {
      // ignore
    }

    for (const sub of [
      '.context',
      'puppets',
      'players',
      'lore',
      'quests',
      'handouts',
      'map',
      'widgets',
      'worldbox',
      '.checkpoints',
      path.join('.pi', 'hindsight'),
    ]) {
      fs.rmSync(path.join(this.projectDir, sub), { recursive: true, force: true });
    }
    this.clearCheckpoints();

    const fresh = buildTemplateCampaign({
      campaignId: prevId,
      title: prevTitle || prevId,
      subtitle: prevSubtitle || undefined,
      template: this.cachedTemplate,
    });
    this.overlayDeploymentConfig(fresh, deployment);
    this.save(fresh);
    return fresh;
  }

  /**
   * Scans `assets/uploads/` and automatically registers any unregistered image file
   * (e.g. generated by an Agent or external MCP image tool) into `camp.assets` (`assets.json`).
   * Returns the newly registered `AssetItem[]`.
   */
  syncUploadedImagesToAssets(
    camp: CampaignSnapshot,
    options?: {
      onlyFilenames?: string[];
      sourceLabel?: string;
      extraTags?: string[];
      category?: AssetItem['category'];
    }
  ): AssetItem[] {
    const uploadsDir = this.getUploadsDir();
    if (!fs.existsSync(uploadsDir)) return [];
    const allowedExts = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg']);
    const existingUrls = new Set(camp.assets.map((a) => a.url));
    const candidates = options?.onlyFilenames?.length
      ? options.onlyFilenames
      : fs.readdirSync(uploadsDir);
    const added: AssetItem[] = [];
    const nowIso = new Date().toISOString();

    for (const name of candidates) {
      if (!name || name.startsWith('.') || name.includes('/') || name.includes('\\')) continue;
      const ext = path.extname(name).toLowerCase();
      if (!allowedExts.has(ext)) continue;
      const abs = path.join(uploadsDir, name);
      if (!fs.existsSync(abs)) continue;
      try {
        if (!fs.statSync(abs).isFile()) continue;
      } catch {
        continue;
      }
      const url = `/assets/uploads/${name}`;
      if (existingUrls.has(url)) continue;
      existingUrls.add(url);

      const lower = name.toLowerCase();
      const inferredCategory: AssetItem['category'] =
        options?.category ||
        (lower.includes('avatar')
          ? 'puppet_avatar'
          : lower.includes('turnaround') || lower.includes('三视图')
            ? 'turnaround'
            : lower.includes('outfit') || lower.includes('立绘')
              ? 'outfit'
              : lower.includes('clue') || lower.includes('handout') || lower.includes('quest')
                ? 'quest_art'
                : 'scene_bg');

      const stem = path.basename(name, ext).replace(/[_-]+/g, ' ').trim() || name;
      const tags = Array.from(
        new Set(['自动收录', ...(options?.extraTags || [])].filter((t) => t.trim().length > 0))
      );
      const item: AssetItem = {
        id: `asset-auto-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        name: stem.slice(0, 64),
        category: inferredCategory,
        url,
        tags,
        description: options?.sourceLabel
          ? `由 ${options.sourceLabel} 生成并自动收录至素材库（${name}）`
          : `在 assets/uploads/ 中检测到并自动收录的图像素材（${name}）`,
        createdAt: nowIso,
      };
      camp.assets.unshift(item);
      added.push(item);
    }

    return added;
  }

  getStorageSummary() {
    let loadedModelConfig: ModelRoutingConfig | undefined;
    try {
      const meta = readJson<{ modelConfig?: ModelRoutingConfig }>(
        path.join(this.projectDir, 'project.json')
      );
      loadedModelConfig = meta?.modelConfig;
    } catch {
      loadedModelConfig = undefined;
    }
    const wikiLoc = resolveLlmWikiDir(
      this.projectDir,
      loadedModelConfig ? { modelConfig: loadedModelConfig } : null
    );
    const sharedDir = resolveSharedAgentsVaultDir(
      loadedModelConfig ? { modelConfig: loadedModelConfig } : null,
      undefined,
      this.projectDir
    );
    return {
      campaignDir: this.projectDir,
      sqlitePath: path.join(this.projectDir, 'runtime.sqlite'),
      assetsUploadsDir: this.getUploadsDir(),
      llmwikiDir: wikiLoc.wikiDir,
      sharedAgentsDir: sharedDir,
      fileMappedDirs: [
        'project.json',
        '.context/{SYSTEM,KP_SYSTEM,RULES,STAGE_SYSTEM}.md',
        'llmwiki/{INDEX,LOG}.md + llmwiki/**/*.md',
        'assets/uploads/* + assets.json',
        '.checkpoints/blobs/* (CAS versioned manifests)',
        'puppets/*.json + puppets/<id>/PUPPET.md',
        'players/<id>/profile.json + players/<id>/AGENTS.md',
        'players/<id>/workspace/*',
        'lore/*.json',
        'quests/*.json',
        'handouts/rules.json',
        'map/zones.json + map/board.json',
        'widgets/*.html + *.meta.json',
        'worldbox/state.json + worldbox/*.json',
      ],
      sqliteTables: [
        'channels',
        'stage_entries',
        'table_messages',
        'bridge_logs',
        'self_edit_logs',
        'checkpoints',
        'director_frames',
      ],
    };
  }
}

/**
 * Direct CLI / test campaign initializer: creates a fresh campaign strictly inside `targetDir`
 * (zero parent-directory scanning, zero sibling demo creation, zero suffix hacks).
 */
export function initCampaignDirectory(
  targetDir: string,
  options: InitCampaignOptions
): { store: ProjectStore; campaign: CampaignSnapshot } {
  const resolved = path.resolve(targetDir);
  const store = new ProjectStore(resolved);
  store.setTemplate(options.template);
  const campaign = buildTemplateCampaign({
    ...options,
    campaignId: options.campaignId?.trim() || path.basename(resolved),
  });
  store.save(campaign);
  return { store, campaign };
}

/**
 * Single-Instance, Single-Campaign Manager:
 * Strictly bound to the CLI `--project-dir` path. `getStore()` ALWAYS returns this single
 * canonical `ProjectStore` regardless of whether the folder was renamed relative to `project.json#id`.
 */
export class ProjectManager {
  readonly projectDir: string;
  readonly store: ProjectStore;
  private saveListeners = new Set<ProjectStoreSaveHooks>();

  constructor(options: ProjectManagerOptions) {
    this.projectDir = path.resolve(options.projectDir);
    fs.mkdirSync(this.projectDir, { recursive: true });
    this.store = new ProjectStore(this.projectDir, {
      onBeforeSave: (pid) => {
        for (const listener of this.saveListeners) listener.onBeforeSave?.(pid);
      },
      onAfterSave: (pid, snap) => {
        for (const listener of this.saveListeners) listener.onAfterSave?.(pid, snap);
      },
    });

    if (!this.store.exists()) {
      const tmpl = options.bootstrapTemplate ?? 'blank';
      this.store.setTemplate(tmpl);
      const seed = buildTemplateCampaign({
        campaignId: path.basename(this.projectDir),
        title: path.basename(this.projectDir),
        template: tmpl,
      });
      this.store.save(seed);
    }
  }

  registerSaveHooks(hooks: ProjectStoreSaveHooks): () => void {
    this.saveListeners.add(hooks);
    return () => {
      this.saveListeners.delete(hooks);
    };
  }

  getActiveProjectId(): string {
    return this.store.projectId;
  }

  /**
   * Always returns the single canonical ProjectStore bound to `--project-dir`
   * (decouples physical directory path from `project.json#id`).
   */
  getStore(_ignoredProjectId?: string): ProjectStore {
    return this.store;
  }

  resetProject(): CampaignSnapshot {
    return this.store.resetInPlace();
  }
}
