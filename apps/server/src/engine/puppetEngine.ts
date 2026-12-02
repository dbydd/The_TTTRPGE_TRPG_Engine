import type {
  LoreEntry,
  ModelRoutingConfig,
  PuppetCard,
  StageEntry,
} from '../types';
import { scanWorldInfo } from './sillytavern';

export interface CompiledPuppetPrompt {
  systemBlock: string;
  loreBlock: string;
  characterBlock: string;
  outfitBlock: string;
  stateProjectionBlock: string;
  ephemeralDirectionBlock: string;
  triggeredLore: LoreEntry[];
}

export function compileDynamicPuppetPrompt(params: {
  puppet: PuppetCard;
  allLore: LoreEntry[];
  recentStage: StageEntry[];
  ephemeralDirection?: string;
}): CompiledPuppetPrompt {
  const { puppet, allLore, recentStage, ephemeralDirection } = params;
  const activeOutfit =
    puppet.outfits.find((o) => o.id === puppet.activeOutfitId) ?? puppet.outfits[0];

  const scanText = [
    ...recentStage.slice(-5).map((e) => e.swipes[e.activeSwipe] || ''),
    ephemeralDirection || '',
    activeOutfit?.visualPromptNote || '',
    puppet.scenario,
  ].join('\n');

  const triggeredLore = scanWorldInfo({
    allLore,
    scanText,
    puppetId: puppet.id,
    includeKpSecret: false,
  });

  const systemBlock = [
    '[Stage Contract · Puppet Zone]',
    `你只负责在舞台上扮演角色「${puppet.name}」，绝不具备桌边玩家（OOC）视角。`,
    `表演契约：${puppet.actingContract}`,
    `认知红线：仅知晓 ${puppet.knowledgeScope.join('；')}。严禁出现骰子点数、血量数值或未解锁设定。`,
  ].join('\n');

  const loreBlock =
    triggeredLore.length > 0
      ? triggeredLore
          .map((l) => `• [${l.layer}] ${l.title} (depth=${l.insertionDepth})\n  ${l.content}`)
          .join('\n')
      : '（本轮未命中关键词世界书条目）';

  const characterBlock = [
    `姓名：${puppet.name}（${puppet.titleLine}）`,
    `人物描述：${puppet.description}`,
    `性格底色：${puppet.personality}`,
    `当前情境：${puppet.scenario}`,
  ].join('\n');

  const outfitBlock = activeOutfit
    ? `当前穿着造型：「${activeOutfit.name}」\n外貌描写锚点：${activeOutfit.visualPromptNote}`
    : '当前穿着造型：默认常服';

  const sp = puppet.stateProjection;
  const skillsLine =
    sp.skills && Object.keys(sp.skills).length > 0
      ? `技能熟练度：${Object.entries(sp.skills)
          .map(([k, v]) => `${k} ${v}`)
          .join('、')}`
      : '';
  const stateProjectionBlock = [
    `体力：${sp.hp}/${sp.hpMax} · 认知稳定度：${sp.cognition}/${sp.cognitionMax}`,
    `即时体感：${sp.condition}`,
    `随身物品：${sp.inventory.join('、')}`,
    skillsLine,
  ]
    .filter(Boolean)
    .join('\n');

  const ephemeralDirectionBlock = ephemeralDirection
    ? `[Ephemeral Acting Direction · 仅本轮生效，演完销毁不入历史]\n所属玩家（${puppet.ownerDisplayName}）指示：${ephemeralDirection}`
    : '（自由回应模式：无额外私有导演指令）';

  return {
    systemBlock,
    loreBlock,
    characterBlock,
    outfitBlock,
    stateProjectionBlock,
    ephemeralDirectionBlock,
    triggeredLore,
  };
}

/**
 * Pure offline/demo Puppet performance generator.
 * All live Puppet turns run through persistent Pi sessions in `PiPuppetHub`.
 */
export async function invokePuppetPerformance(params: {
  puppet: PuppetCard;
  direction: string;
  allLore: LoreEntry[];
  recentStage: StageEntry[];
  modelConfig: ModelRoutingConfig;
}): Promise<{ swipes: string[]; modelUsed: string; triggeredLoreIds: string[]; outfitName?: string }> {
  const { puppet, direction, allLore, recentStage } = params;
  const activeOutfit =
    puppet.outfits.find((o) => o.id === puppet.activeOutfitId) ?? puppet.outfits[0];
  const compiled = compileDynamicPuppetPrompt({
    puppet,
    allLore,
    recentStage,
    ephemeralDirection: direction,
  });
  const triggeredLoreIds = compiled.triggeredLore.map((l) => l.id);

  const d = direction.trim();
  const outfitCue = activeOutfit?.visualPromptNote
    ? `${activeOutfit.visualPromptNote.replace(/[。.]$/, '')}，`
    : '';

  return {
    modelUsed: `${puppet.modelLabel} (离线演示)`,
    triggeredLoreIds,
    outfitName: activeOutfit?.name,
    swipes: [
      `${outfitCue}${puppet.name}停下片刻，顺着当前场景的线索稳住神情，准备依照「${d || '观察周遭局势并回应同伴'}」展开下一步行动：“先确认眼前的细节，我们一步一步核实。”`,
    ],
  };
}
