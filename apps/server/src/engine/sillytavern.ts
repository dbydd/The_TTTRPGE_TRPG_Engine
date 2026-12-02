import type { LoreEntry, PuppetCard } from '../types';

/**
 * Pure TypeScript PNG tEXt chunk parser compatible with SillyTavern Character Card V2 (chara)
 * and V3 (ccv3, taking precedence), modeled after SillyTavern's character-card-parser.js.
 */
export function parseSillyTavernPngCard(buffer: Uint8Array): Record<string, unknown> {
  // Verify PNG signature
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  for (let i = 0; i < sig.length; i++) {
    if (buffer[i] !== sig[i]) {
      throw new Error('文件不是有效的 PNG 图像');
    }
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let offset = 8;
  let v3Raw: string | null = null;
  let v2Raw: string | null = null;
  const decoder = new TextDecoder('utf-8');

  while (offset + 8 <= buffer.length) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      buffer[offset + 4],
      buffer[offset + 5],
      buffer[offset + 6],
      buffer[offset + 7]
    );
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd > buffer.length) break;

    if (type === 'tEXt') {
      const chunkBytes = buffer.subarray(dataStart, dataEnd);
      const nullIdx = chunkBytes.indexOf(0);
      if (nullIdx > 0) {
        const keyword = decoder.decode(chunkBytes.subarray(0, nullIdx)).toLowerCase();
        const textVal = decoder.decode(chunkBytes.subarray(nullIdx + 1));
        if (keyword === 'ccv3') v3Raw = textVal;
        if (keyword === 'chara') v2Raw = textVal;
      }
    }

    offset = dataEnd + 4; // skip 4-byte CRC
    if (type === 'IEND') break;
  }

  const encoded = v3Raw || v2Raw;
  if (!encoded) {
    throw new Error('PNG 中未找到 SillyTavern chara / ccv3 元数据块');
  }

  const jsonStr = Buffer.from(encoded, 'base64').toString('utf8');
  return JSON.parse(jsonStr) as Record<string, unknown>;
}

/**
 * Converts parsed SillyTavern V2/V3 JSON (or raw character JSON) into a TTTRPGE PuppetCard.
 */
export function mapSillyTavernToPuppet(
  raw: Record<string, unknown>,
  avatarUrl: string,
  ownerPlayerId = 'kp-core',
  ownerDisplayName = 'KP (导入人偶)'
): { puppet: PuppetCard; embeddedLore: LoreEntry[] } {
  const data = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as Record<
    string,
    unknown
  >;
  const name = String(data.name || '未命名人偶');
  const id = `puppet-st-${Date.now().toString(36)}`;
  const defaultOutfitId = `outfit-${id}-default`;

  const puppet: PuppetCard = {
    id,
    name,
    roleType: 'npc',
    ownerPlayerId,
    ownerDisplayName,
    modelLabel: '未配置模型',
    llmConfig: {
      liveEnabled: false,
      baseUrl: '',
      apiKey: '',
      model: '',
      temperature: 0.8,
    },
    titleLine: String(data.creator_notes || '自 SillyTavern 角色卡导入').slice(0, 48),
    avatarUrl,
    activeOutfitId: defaultOutfitId,
    outfits: [
      {
        id: defaultOutfitId,
        name: '默认造型',
        description: '从 SillyTavern 角色卡导入的初始立绘与设定造型',
        avatarUrl,
        visualPromptNote: '保持角色卡原始外貌与服饰描写',
        unlocked: true,
      },
    ],
    description: String(data.description || ''),
    personality: String(data.personality || ''),
    scenario: String(data.scenario || ''),
    actingContract: String(
      data.system_prompt ||
        '第三人称限知视角，严格遵守角色卡设定，不泄露任何桌边 OOC 讨论。'
    ),
    knowledgeScope: ['角色卡原始世界观与个人背景'],
    stateProjection: {
      hp: 10,
      hpMax: 10,
      cognition: 75,
      cognitionMax: 100,
      condition: '状态平稳',
      inventory: ['随身物品'],
    },
  };

  const embeddedLore: LoreEntry[] = [];
  const book = data.character_book as
    | { entries?: Array<Record<string, unknown>> }
    | undefined;
  if (book && Array.isArray(book.entries)) {
    book.entries.forEach((entry, idx) => {
      const keys = Array.isArray(entry.keys) ? entry.keys.map(String) : [];
      if (!entry.content) return;
      embeddedLore.push({
        id: `lore-st-${id}-${idx}`,
        title: String(entry.comment || `${name} 世界书条目 ${idx + 1}`),
        layer: 'L3_puppet',
        keys,
        secondaryKeys: Array.isArray(entry.secondary_keys)
          ? entry.secondary_keys.map(String)
          : undefined,
        constant: Boolean(entry.constant),
        enabled: entry.enabled !== false,
        unlocked: true,
        ownerPuppetId: id,
        insertionDepth: Number(entry.depth ?? 3),
        content: String(entry.content),
      });
    });
  }

  return { puppet, embeddedLore };
}

/**
 * Parses a SillyTavern World Info JSON file into TTTRPGE LoreEntry items.
 */
export function parseSillyTavernWorldInfo(
  json: Record<string, unknown>,
  defaultLayer: LoreEntry['layer'] = 'L1_public'
): LoreEntry[] {
  const entriesObj = (json.entries && typeof json.entries === 'object'
    ? json.entries
    : {}) as Record<string, Record<string, unknown>>;
  const list = Array.isArray(entriesObj) ? entriesObj : Object.values(entriesObj);
  const logicMap: Record<number, LoreEntry['logic']> = {
    0: 'AND_ANY',
    1: 'NOT_ALL',
    2: 'NOT_ANY',
    3: 'AND_ALL',
  };

  return list
    .filter((item) => item && typeof item.content === 'string' && item.content.trim())
    .map((item, idx) => {
      const rawKeys = item.key ?? item.keys;
      const rawSec = item.keysecondary ?? item.secondary_keys;
      return {
        id: `lore-wi-${Date.now().toString(36)}-${idx}`,
        title: String(item.comment || `导入世界书条目 #${idx + 1}`),
        layer: defaultLayer,
        keys: Array.isArray(rawKeys) ? rawKeys.map(String).filter(Boolean) : [],
        secondaryKeys: Array.isArray(rawSec) ? rawSec.map(String).filter(Boolean) : undefined,
        logic: logicMap[Number(item.selectiveLogic ?? 0)] ?? 'AND_ANY',
        constant: Boolean(item.constant),
        enabled: item.disable ? false : item.enabled !== false,
        unlocked: defaultLayer !== 'L2_discovered' && defaultLayer !== 'L4_kp_secret',
        insertionDepth: Number(item.depth ?? 3),
        content: String(item.content),
      };
    });
}

function matchesKey(haystack: string, key: string): boolean {
  const k = key.trim();
  if (!k) return false;
  if (k.startsWith('/') && k.lastIndexOf('/') > 0) {
    const lastSlash = k.lastIndexOf('/');
    const pattern = k.slice(1, lastSlash);
    const flags = k.slice(lastSlash + 1) || 'i';
    try {
      return new RegExp(pattern, flags).test(haystack);
    } catch {
      return haystack.toLowerCase().includes(k.toLowerCase());
    }
  }
  return haystack.toLowerCase().includes(k.toLowerCase());
}

/**
 * 4-Layer World Info Scanner with SillyTavern secondary-key logic + recursion + visibility firewall.
 */
export function scanWorldInfo(params: {
  allLore: LoreEntry[];
  scanText: string;
  puppetId?: string;
  includeKpSecret?: boolean;
  maxRecursion?: number;
}): LoreEntry[] {
  const { allLore, puppetId, includeKpSecret = false, maxRecursion = 2 } = params;
  const eligible = allLore.filter((entry) => {
    if (entry.enabled === false) return false;
    if (entry.layer === 'L4_kp_secret' && !includeKpSecret) return false;
    if (entry.layer === 'L2_discovered' && !entry.unlocked && !includeKpSecret) return false;
    if (entry.layer === 'L3_puppet' && entry.ownerPuppetId && entry.ownerPuppetId !== puppetId && !includeKpSecret) {
      return false;
    }
    return true;
  });

  const activated = new Map<string, LoreEntry>();
  let corpus = params.scanText;

  for (let step = 0; step <= maxRecursion; step++) {
    let addedAny = false;
    for (const entry of eligible) {
      if (activated.has(entry.id)) continue;
      const isHit =
        Boolean(entry.constant) ||
        (entry.keys.length > 0 && entry.keys.some((k) => matchesKey(corpus, k)));
      if (!isHit) continue;

      if (entry.secondaryKeys && entry.secondaryKeys.length > 0) {
        const matches = entry.secondaryKeys.map((k) => matchesKey(corpus, k));
        const logic = entry.logic ?? 'AND_ANY';
        const secPass =
          logic === 'AND_ANY'
            ? matches.some(Boolean)
            : logic === 'AND_ALL'
              ? matches.every(Boolean)
              : logic === 'NOT_ANY'
                ? !matches.some(Boolean)
                : !matches.every(Boolean);
        if (!secPass) continue;
      }

      activated.set(entry.id, entry);
      corpus += '\n' + entry.content;
      addedAny = true;
    }
    if (!addedAny) break;
  }

  return Array.from(activated.values()).sort((a, b) => a.insertionDepth - b.insertionDepth);
}
