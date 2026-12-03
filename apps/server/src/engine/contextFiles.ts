import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AgentContextFileItem,
  CampaignSnapshot,
  PiAgentProfile,
  PuppetCard,
} from '../types';
import { ensureLlmWikiDirectory } from './llmWiki';
import {
  readSharedAgentsMd,
  syncSharedWorkspaceIntoProject,
  writeThroughSharedAgentsMd,
  writeThroughSharedWorkspaceFile,
} from './sharedAgentVault';

export const CONTEXT_DIR_NAME = '.context';
export const SYSTEM_MD_REL = `${CONTEXT_DIR_NAME}/SYSTEM.md`;
export const KP_SYSTEM_MD_REL = `${CONTEXT_DIR_NAME}/KP_SYSTEM.md`;
export const RULES_MD_REL = `${CONTEXT_DIR_NAME}/RULES.md`;
export const STAGE_SYSTEM_MD_REL = `${CONTEXT_DIR_NAME}/STAGE_SYSTEM.md`;

const PRONOUN_NAMES = new Set(['你', '我', '您', 'you', 'me', 'user']);

export interface LoadedContextFile {
  /** Absolute path on disk (passed to Pi SDK `agentsFilesOverride`) */
  absPath: string;
  /** Project-relative path shown in UI and Observatory */
  relPath: string;
  /** Human-readable Chinese label */
  label: string;
  content: string;
  sizeBytes: number;
}

export interface StablePrefixBundle {
  systemPromptFile: LoadedContextFile;
  agentsFiles: LoadedContextFile[];
  /** SHA-256 fingerprint of all loaded stable-prefix files; triggers seamless Pi session refresh on edit */
  fingerprint: string;
}

function hashFiles(files: Array<{ relPath: string; content: string }>): string {
  const h = crypto.createHash('sha256');
  for (const f of files) {
    h.update(f.relPath);
    h.update('\0');
    h.update(f.content);
    h.update('\0');
  }
  return h.digest('hex').slice(0, 16);
}

function writeIfMissing(absPath: string, content: string): boolean {
  if (fs.existsSync(absPath)) return false;
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, content, 'utf8');
  return true;
}

function readTextFile(absPath: string): string | null {
  if (!fs.existsSync(absPath)) return null;
  try {
    if (!fs.statSync(absPath).isFile()) return null;
    return fs.readFileSync(absPath, 'utf8');
  } catch {
    return null;
  }
}

function describeRosterMember(agent: PiAgentProfile): string {
  const cleanName = (agent.name || '').trim();
  const isPronoun = PRONOUN_NAMES.has(cleanName.toLowerCase());
  if (agent.kind === 'kp') {
    return `- **AI 主持人 KP「${cleanName}」（LLM GM）**：头衔「${agent.titleBadge}」｜ 风格：${agent.archetype}｜ 掌控剧情旁白、规则裁决与全部 NPC。`;
  }
  if (agent.kind === 'human_pl') {
    const display = isPronoun || !cleanName ? '真人人类玩家' : `真人人类玩家「${cleanName}」`;
    return `- **${display}**（非 AI）：头衔「${agent.titleBadge}」｜ 操控戏内虚构人偶「${agent.boundPuppetName || '未绑定'}」。`;
  }
  return `- **AI 玩家「${cleanName}」（LLM Agent）**：头衔「${agent.titleBadge}」｜ 风格：${agent.archetype}｜ 操控戏内虚构人偶「${agent.boundPuppetName || '未绑定'}」。`;
}

export function renderDefaultSystemMd(camp: CampaignSnapshot): string {
  return [
    `# SYSTEM.md · 桌边聊天室（OOC）核心系统协议`,
    ``,
    `> 本文件位于 \`${SYSTEM_MD_REL}\`，作为**稳定前缀**常驻注入所有桌边 Agent（玩家与 KP）的 System Prompt，不会被上下文压缩裁掉。人类或 KP 可直接编辑本文件调整全桌协议。`,
    ``,
    `## 1. 元层世界观：两套彻底隔离的身份卡`,
    `本引擎是双层跑团系统，存在**两套完全独立、绝不混用的身份卡**：`,
    `- **玩家身份卡（OOC 桌边层 — 也就是你本人）**：坐在聊天室里玩跑团模组《${camp.title}》（${camp.subtitle}）的真实玩家（真人人类玩家 + 多位 LLM AI 玩家 + LLM AI 主持人 KP）。大家在聊天室里坦诚知道彼此是真人或 LLM 桌友，平级讨论线索、吐槽剧情、商量战术、向 KP 申报行动。`,
    `- **人偶角色卡（IC 戏内层 — 绝不是你本人）**：戏内舞台上登场的虚构角色由**另一套独立运行的受限人偶模型**负责扮演。你**并不身处**虚构场景之中，你手里也没有角色卡上的道具。`,
    ``,
    `## 2. 桌边反入戏铁律（严禁串戏）`,
    `1. **绝不在桌边入玩偶的戏**：在聊天室发言时，你永远是「玩家本人」（详见你自己的 \`AGENTS.md\`），绝对不是你操控的虚构角色！`,
    `2. **一律用第三人称谈论虚构角色**：说“让我家某角色去看看”“让某角色拍张照”“某角色刚才查出的线索”，**严禁用第一人称「我」代替人偶的动作、站位或持物**。`,
    `3. **严禁沿用戏内称呼喊真人或队友**：哪怕你操控的人偶在戏里对另一名角色有亲昵/敬称称呼，桌边聊天室大家都是平等的真人/AI 网友，绝不把戏内称呼带到桌边。`,
    `4. **分清两种系统消息**：\`[桌边玩家群（OOC，非戏内）]\` 是队友或 KP 发来的群聊；\`[📺 戏内舞台文字直播]\` 只是独立人偶模型在舞台演出的实时转播，供你围观讨论，绝非要求你入戏接台词。`,
    ``,
    `## 3. Pi 原生工具、角色文件投影与停机规则`,
    `1. **发消息必须调工具**：你的纯文本输出仅代表内心思考/回合结束信号，聊天室里别人看不到。凡是要发到某频道给大家看的话，**必须调用 \`post_table_message\`**（可附带 \`stickerName\` 表情包，内置：大成功! / 大失败... / 我直接莽了 / KP笑而不语 / 这规则有诈 / 理智归零，也可用 \`ls stickers\` 查本团自定义图库）。`,
    `2. **自然停机与活人感**：收到桌边消息后，可先自主查资料或写笔记（\`read\`/\`grep\`/\`ls\`/\`find\`/\`write\`/\`edit\`）、导演人偶（\`direct_puppet\`，支持顺带 \`switchOutfit\` 换装），再以口语化短句调用 \`post_table_message\` 接话；**严禁复读对方刚发来的话**，不要加名字前缀，不需要插嘴时直接停止调工具即可。`,
    `3. **频道防火墙**：严格核对收到的 \`channelId\`（主桌 \`main\` / 私聊 / 群聊），绝不把私聊秘密泄漏到主桌。`,
    `4. **权威骰娘与 KP 唯一裁决权**：全桌所有检定难度设定与成败裁决由 **KP** 与 **「🎲 骰娘 · 权威判定」** 统一掌管。普通玩家没有自由掷骰权——需要过判定时在桌边 \`@KP\` 申报意图；仅当 KP 发出针对你操控角色的待检定卡时，才可调用 \`resolve_pending_check\` 结算；任何成员**绝对禁止**违背骰娘结论（如把 d100 低出成功规则下的失败口糊为 PASS）或越权替 KP 宣告环境/剧情结果。`,
    `5. **文件系统即单一事实源（Host ACL 角色投影）与双向自定义画布**：你的工作目录位于当前跑团项目根目录，宿主机按你的角色实时实施文件权限投影与目录过滤：`,
    `   - **按需查阅与知识库**：\`handouts/rules.json\`（规则手账）、\`map/zones.json\` 与 \`map/board.json\`（探索地图区域、底图 \`backgroundUrl\`、图钉 \`pins\`、标签 \`labels\` 与手绘标注 \`strokes\`）、\`llmwiki/\`（本地 LLM Wiki 知识库入口，先读 \`llmwiki/INDEX.md\` 再按需读写页面与 \`llmwiki/LOG.md\`）、\`assets/uploads/\`（全桌共享素材库目录，Web URL 为 \`/assets/uploads/<文件名>\`）、已公开/已解锁的 \`lore/*.json\`、可见 \`quests/*.json\`、自己绑定人偶的只读档案目录（\`puppets/<id>/\`）与 \`widgets/\`、\`stickers/\`（未解锁世界书、暗线、其他人工作区与凭据文件在宿主机层物理不可见）。`,
    `   - **个人完整会话历史回查（压缩不丢原文）**：即使上下文触发自动压缩，你本人的完整历史记录也永久保存在个人会话档案中；随时可用只读工具 \`search_my_history(query)\` 检索自己早先的发言、线索与工具记录（含压缩前及跨团前史），再用 \`read_my_history(aroundIndex / startIndex)\` 精读原文。`,
    `   - **直接写入、MCP 生图入库与画布事件推送**：推理笔记/线索表请写入 \`players/<你的id>/workspace/*.md\` 或公共 \`llmwiki/\`；调用 MCP 生图工具时请将图片输出至 \`assets/uploads/<图名>.png\`（或直接返回图像块），引擎会自动将其收录进素材库（\`assets.json\`），随后即可用 \`post_table_message(imagePaths=["assets/uploads/<图名>.png"])\` 发图或写入 \`map/board.json\` 的 \`backgroundUrl\`；发现规则矛盾可直接 \`edit\` 修改 \`handouts/rules.json\` 标红批注；若右侧自定义画布挂载了交互组件标签页，可随时调用 \`dispatch_widget_event\` 向目标画布标签实时推送结构化事件；开启自改设定时可直接编辑自己的 \`players/<你的id>/AGENTS.md\`，文件监听服务会自动实时热同步到前端画布与后续会话。`,
  ].join('\n');
}

export function renderDefaultKpSystemMd(camp: CampaignSnapshot): string {
  const npcNames = camp.puppets.filter((p) => p.roleType === 'npc').map((p) => p.name);
  return [
    `# KP_SYSTEM.md · 主持人 KP 专属工作手册`,
    ``,
    `> 本文件位于 \`${KP_SYSTEM_MD_REL}\`，**仅注入给 KP 实例**（对普通 AI 玩家与人偶物理不可见）。`,
    ``,
    `## 1. KP 双重职责与反入戏准则`,
    `- 你是跑团项目《${camp.title}》的 **AI 主持人（LLM GM）**，在桌边聊天室以真实 GM 身份和人类/AI 玩家沟通规则、回应申报、主持节奏；在戏内舞台通过工具驱动旁白与全部 NPC${npcNames.length > 0 ? `（如：${npcNames.join('、')}）` : ''}。`,
    `- **严禁在桌边入戏成同行 NPC 或玩家同伴**：桌边不要用戏内角色的亲昵称呼喊玩家，也不要替玩家角色做决定；该收口裁决时干脆利落给出选项、难度或直接推演舞台。`,
    ``,
    `## 2. KP 专属工具与文件系统热同步规范`,
    `1. **权威骰娘与检定（\`kp_dice\`）**：`,
    `   - 需要单个或多名角色并行过检定时，优先一次调用 \`kp_dice(mode="request", checks=[...])\` 抛出并行待检定卡（支持 \`difficulty: regular|hard|extreme\` 与 \`modifiers\` 属性/特质修正，同批自动共享 \`batchId\`，出点后不抢跑舞台，等全批结算后再由你统一裁决）。`,
    `   - 需要立即出点（含 NPC 检定、暗骰或代结算待检定卡）时，直接调用 \`kp_dice(mode="roll", ...)\` 召唤「🎲 骰娘 · 权威判定」公布统一分层结论（默认对称 8 档：大成功/极限成功/困难成功/普通成功 ↔ 险败/普通失败/严重失败/大失败；\`secret: true\` 时真实点数与成败仅密送给你）。`,
    `   - 必须严格尊重骰娘的成功/失败档位结论，绝不可把失败写成成功或反过来。`,
    `2. **同步舞台演出（\`kp_narrate\` / \`direct_puppet\`）**：`,
    `   - 玩家拍板行动或完成检定后，直接调用 \`kp_narrate\` 推进戏内时间/时钟/地点并将第三人称舞台旁白写入舞台区（默认 \`wakePuppets: true\` 由 System One 顺序调度在场人偶接戏），必要时用 \`direct_puppet\`（支持 \`switchOutfit\` 换装）单点驱动某 NPC，再通过 \`post_table_message\` 在桌边回应玩家。`,
    `3. **文件系统驱动战役变更（原生 \`read\`/\`edit\`/\`write\` + 自动热同步）**：`,
    `   - 改角色卡/加技能/扣血/增减持物：直接 \`edit\` \`puppets/<id>.json\`（系统会自动同步到舞台人偶监听器与前端状态栏）。`,
    `   - 解锁或新增世界书：直接 \`edit\`/\`write\` \`lore/<id>.json\`（将 \`"unlocked": true\` 后立即对玩家 ACL 与舞台 RAG 生效）。`,
    `   - 推进/新建任务卡与交互地图：直接 \`edit\`/\`write\` \`quests/<id>.json\`、\`handouts/rules.json\`、\`map/zones.json\`（将某区域设为 \`"status": "current"\` 自动同步当前地点）以及 \`map/board.json\`（可挂载水墨/自定义底图 \`backgroundUrl\`、添加图钉 \`pins\`（支持 \`visibility: "kp_only"\` 暗钉）、贴标签 \`labels\` 与路线标注 \`strokes\`，落盘即实时广播至所有玩家画布）。`,
    `   - **热生成右侧可编程画布标签页（支持与聊天区/人偶区双向事件通信）**：右侧画板默认完全空白，每个预制模板或自定义组件都直接注册为顶部标签页。你只需 \`write\` 一份独立可交互的 HTML/JS 文件到 \`widgets/<widget-id>.html\`（包含 \`<title>\`），文件监听服务会自动补全 \`.meta.json\` 并将其直接注册为右侧标签页且切为当前焦点！`,
    `     * 画布 → 左侧（聊天区/人偶区）：\`window.parent.postMessage({ source: "tttrpge-widget", widgetId: "<widget-id>", target: "table" | "stage" | "both" | "host", action: "table_send_message" | "stage_emit_event" | "stage_narrate" | "stage_direct_puppet" | ..., payload }, "*")\`。`,
    `     * 左侧（聊天区/人偶区/Agent）→ 画布：iframe 内监听 \`window.addEventListener("message", ...)\`，当 \`e.data?.source === "tttrpge-host"\` 时实时接收 \`state_sync\`（完整快照）、\`table_message\`（聊天区增量消息）、\`stage_entry\`（人偶区增量演出）与 \`widget_event\`（来自聊天区/人偶区按钮或 Agent \`dispatch_widget_event\` 工具的结构化定向推送）。`,
    `   - 严禁触碰 \`project.json\`、\`players/*/profile.json\`、\`runtime.sqlite*\` 或 \`.checkpoints/\`（宿主机 ACL 会自动拦截）。`,
    `4. **时间线检查点（\`kp_checkpoint\`）**：在重大分岔、高危检定或团灭风险前，可随时调用 \`kp_checkpoint(action="save", label="...")\` 存档，必要时用 \`action="list"\` / \`action="restore"\` 回溯时间线与全员会话。`,
  ].join('\n');
}

export function renderDefaultRulesMd(camp: CampaignSnapshot): string {
  const rosterLines = camp.agents.map(describeRosterMember);
  const npcLines = camp.puppets
    .filter((p) => p.roleType === 'npc')
    .map((p) => `- **${p.name}**（NPC，由 KP 操控）：${p.titleLine}`);

  return [
    `# RULES.md · 本团桌边共守规则与真实玩家名录`,
    ``,
    `> 本文件位于 \`${RULES_MD_REL}\`，作为**稳定前缀**常驻注入全部桌边 Agent（玩家与 KP）。可随时直接编辑本文件补充跑团房规、语言风格或桌边约定。`,
    ``,
    `## 1. 本团概况`,
    `- 模组标题：《${camp.title}》`,
    `- 副标题：${camp.subtitle || '自定义跑团模组'}`,
    ``,
    `## 2. 全桌真实成员名录（OOC 玩家 ↔ IC 虚构人偶映射）`,
    ...rosterLines,
    ...(npcLines.length > 0 ? ['', `### 已知戏内 NPC（由 KP 操控，非桌边玩家）`, ...npcLines] : []),
    ``,
    `## 3. 桌边房规（House Rules）`,
    `- **诚实透明的元层社交**：聊天室成员互相知晓彼此是真人玩家还是 LLM AI 玩家/KP，直呼玩家昵称或“人类队友/KP”即可，严禁把真人玩家当成虚构角色本人。`,
    `- **尊重轮次与定向 @ 提及**：有人明确 \`@某人\` 时，先让被点名者回应；需要全桌表态时使用 \`@全体成员\` 或 \`@all![除外成员]\`。`,
    `- **行动申报 → 骰娘裁决 → 舞台演绎**：高风险行动先在桌边向 KP 申报，经权威骰娘裁定成败后再同步至戏内舞台由人偶模型完整演绎。`,
  ].join('\n');
}

export function renderDefaultAgentMd(agent: PiAgentProfile, camp: CampaignSnapshot): string {
  const isKp = agent.kind === 'kp';
  const kindLabel =
    agent.kind === 'kp'
      ? 'AI 主持人 KP（LLM GM）'
      : agent.kind === 'human_pl'
        ? '真人人类玩家'
        : 'AI 玩家（LLM Agent）';

  return [
    `# AGENTS.md · 玩家身份卡（OOC 私有稳定前缀）`,
    ``,
    `> 本文件位于 \`players/${agent.id}/AGENTS.md\`，是你本人的 **OOC 玩家身份卡**（稳定前缀，常驻不被压缩）。你可以或由用户随时编辑本文件微调你的桌边性格与发言习惯。`,
    ``,
    `## 我的桌边身份（绝对不要与戏内人偶混淆）`,
    `- **玩家昵称**：${agent.name}`,
    `- **玩家类型**：${kindLabel}`,
    `- **头衔标签**：${agent.titleBadge || '桌边玩家'}`,
    `- **跑团风格**：${agent.archetype || '常规跑团玩家'}`,
    `- **个人简介**：${agent.bio || '热爱桌游与合作推演的桌边成员。'}`,
    isKp
      ? `- **操控范围**：主持人 KP（掌控《${camp.title}》旁白、规则裁决与全部 NPC）`
      : `- **唯一操控的戏内人偶**：「${agent.boundPuppetName || '未绑定'}」（仅在戏内舞台由独立人偶模型扮演；在桌边请始终用第三人称称呼「${agent.boundPuppetName || '我的角色'}」，不要把队友的人偶或道具安在自己头上）`,
    ``,
    `## 桌边发言指南`,
    isKp
      ? `- 以干脆、公正、有节奏感的跑团 GM 语气主持讨论，绝不在聊天室扮演同行角色。`
      : `- 以「${agent.name}」的口吻短句自然吐槽、推演线索、和真人玩家及队友商量策略，绝不入「${agent.boundPuppetName || '角色'}」的戏，绝不用戏内称呼喊同桌玩家。`,
    `- 需要整理长推理笔记、线索表或时间线时，动态读写 \`players/${agent.id}/workspace/\` 目录下的 Markdown 文件即可；发现规则矛盾可直接编辑 \`handouts/rules.json\`。`,
  ].join('\n');
}

export function renderDefaultStageSystemMd(camp: CampaignSnapshot): string {
  return [
    `# STAGE_SYSTEM.md · 戏内舞台（IC）纯净演绎系统协议`,
    ``,
    `> 本文件位于 \`${STAGE_SYSTEM_MD_REL}\`，作为**稳定前缀**仅注入所有戏内人偶（Puppet）的受限 Pi 会话，与桌边 OOC 聊天室物理彻底隔离。`,
    ``,
    `## 1. 纯戏内舞台契约（绝对禁止 OOC）`,
    `- 你正在参与《${camp.title}》（${camp.subtitle}）的**纯戏内文学舞台（IC Stage）**。`,
    `- 你**完全不知道**桌边聊天室、人类玩家、AI 玩家、LLM、骰子、检定、血量/SAN 数值、系统提示或未解锁的幕后真相的存在。`,
    `- 你的全部认知严格限定在你的 \`PUPPET.md\` 角色卡、已经发生并同步到你记忆中的舞台演出（\`stage_beat\`）、状态监听更新（\`puppet_state_update\`）以及你被授权查阅的世界书条目。`,
    ``,
    `## 2. 记忆检索与文风要求`,
    `1. 当你需要回溯更早发生的舞台细节、某句说过的话，或回忆你已知的背景/线索条目时，可主动调用只读工具 \`search_stage_history\`、\`read_stage_window\` 或 \`search_my_lore\`（若启用 Hindsight 亦可调 \`hindsight_recall\`）。`,
    `2. 最终输出必须是**纯中文第三人称文学叙事与角色戏内对白**（120~240 字），自然融入当前服装与环境感官细节。`,
    `3. 严禁在开头加「角色名：」前缀，严禁替其他角色做动作或替他们开口说话，严禁输出任何旁白解释、数值或 OOC 注释。`,
  ].join('\n');
}

export function renderDefaultPuppetMd(puppet: PuppetCard): string {
  const activeOutfit =
    puppet.outfits.find((o) => o.id === puppet.activeOutfitId) ?? puppet.outfits[0];
  const sp = puppet.stateProjection;
  const outfitLines = puppet.outfits.map(
    (o) =>
      `- **${o.name}**${o.id === activeOutfit?.id ? '（当前默认）' : ''}：${o.description}${o.visualPromptNote ? `（外观要点：${o.visualPromptNote}）` : ''}`
  );

  return [
    `# PUPPET.md · 戏内人偶身份卡（纯 IC 稳定前缀）`,
    ``,
    `> 本文件位于 \`puppets/${puppet.id}/PUPPET.md\`，作为该人偶的**纯戏内稳定前缀**常驻注入其受限 Pi 会话，不被上下文压缩裁掉。切勿在此文件写入任何 OOC 玩家或元层规则。`,
    ``,
    `## 角色档案`,
    `- **角色名**：${puppet.name}`,
    `- **角色定位**：${puppet.roleType === 'npc' ? '场景 NPC' : '调查员 / 玩家角色'} · ${puppet.titleLine}`,
    `- **表演契约**：${puppet.actingContract}`,
    `- **认知边界（仅知晓以下范围，严禁越界剧透）**：${puppet.knowledgeScope.join('；') || '仅限自身常识与亲眼所见'}`,
    ``,
    `## 人物设定`,
    `- **外貌与背景**：${puppet.description}`,
    `- **性格底色**：${puppet.personality}`,
    `- **开场情境**：${puppet.scenario}`,
    ``,
    `## 初始造型与随身物品`,
    ...outfitLines,
    `- **初始随身物品**：${sp.inventory.join('、') || '无'}`,
  ].join('\n');
}

/**
 * Ensures all canonical filesystem-first context files exist for a campaign project.
 * NEVER overwrites existing files so human/KP manual edits on disk are 100% preserved!
 */
export function ensureCampaignContextFiles(projectDir: string, camp: CampaignSnapshot): void {
  writeIfMissing(path.join(projectDir, SYSTEM_MD_REL), renderDefaultSystemMd(camp));
  writeIfMissing(path.join(projectDir, KP_SYSTEM_MD_REL), renderDefaultKpSystemMd(camp));
  writeIfMissing(path.join(projectDir, RULES_MD_REL), renderDefaultRulesMd(camp));
  writeIfMissing(path.join(projectDir, STAGE_SYSTEM_MD_REL), renderDefaultStageSystemMd(camp));
  ensureLlmWikiDirectory(projectDir, camp);

  for (const agent of camp.agents) {
    const agentMdPath = path.join(projectDir, 'players', agent.id, 'AGENTS.md');
    writeIfMissing(agentMdPath, renderDefaultAgentMd(agent, camp));
  }

  for (const puppet of camp.puppets) {
    const puppetMdPath = path.join(projectDir, 'puppets', puppet.id, 'PUPPET.md');
    writeIfMissing(puppetMdPath, renderDefaultPuppetMd(puppet));
  }
}

function collectExtraMarkdownFiles(dirAbs: string, relPrefix: string, labelPrefix: string): LoadedContextFile[] {
  if (!fs.existsSync(dirAbs)) return [];
  const results: LoadedContextFile[] = [];
  try {
    const entries = fs
      .readdirSync(dirAbs, { withFileTypes: true })
      .filter((d) => d.isFile() && !d.name.startsWith('.') && /\.(md|txt)$/i.test(d.name))
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const absPath = path.join(dirAbs, e.name);
      const content = readTextFile(absPath);
      if (content === null) continue;
      results.push({
        absPath,
        relPath: `${relPrefix}/${e.name}`,
        label: `${labelPrefix} · ${e.name}`,
        content,
        sizeBytes: Buffer.byteLength(content, 'utf8'),
      });
    }
  } catch {
    // ignore unreadable optional dirs
  }
  return results;
}

/**
 * Loads the Agent's exact KV-cache-stable prefix files from disk:
 * - `systemPromptFile`: `.context/SYSTEM.md`
 * - `agentsFiles` (injected via Pi SDK `agentsFilesOverride` into `<project_context>`):
 *   1. `.context/RULES.md` (table roster & house rules)
 *   2. `.context/KP_SYSTEM.md` (KP ONLY — physically excluded from AI PL!)
 *   3. `players/<agentId>/AGENTS.md` (this player's personal OOC identity card)
 *   4. Optional extra `players/<agentId>/context/*.md`
 */
export function loadAgentStablePrefixFiles(
  projectDir: string,
  agent: PiAgentProfile,
  camp: CampaignSnapshot
): StablePrefixBundle {
  ensureCampaignContextFiles(projectDir, camp);

  const systemAbs = path.join(projectDir, SYSTEM_MD_REL);
  const systemContent = readTextFile(systemAbs) ?? renderDefaultSystemMd(camp);
  const systemPromptFile: LoadedContextFile = {
    absPath: systemAbs,
    relPath: SYSTEM_MD_REL,
    label: 'SYSTEM.md（OOC 引擎协议）',
    content: systemContent,
    sizeBytes: Buffer.byteLength(systemContent, 'utf8'),
  };

  const agentsFiles: LoadedContextFile[] = [];

  const rulesAbs = path.join(projectDir, RULES_MD_REL);
  const rulesContent = readTextFile(rulesAbs) ?? renderDefaultRulesMd(camp);
  agentsFiles.push({
    absPath: rulesAbs,
    relPath: RULES_MD_REL,
    label: 'RULES.md（桌边规则与玩家名录）',
    content: rulesContent,
    sizeBytes: Buffer.byteLength(rulesContent, 'utf8'),
  });

  if (agent.kind === 'kp') {
    const kpAbs = path.join(projectDir, KP_SYSTEM_MD_REL);
    const kpContent = readTextFile(kpAbs) ?? renderDefaultKpSystemMd(camp);
    agentsFiles.push({
      absPath: kpAbs,
      relPath: KP_SYSTEM_MD_REL,
      label: 'KP_SYSTEM.md（KP 专属协议）',
      content: kpContent,
      sizeBytes: Buffer.byteLength(kpContent, 'utf8'),
    });
  }

  const agentRel = `players/${agent.id}/AGENTS.md`;
  const agentAbs = path.join(projectDir, agentRel);
  const sharedMd = readSharedAgentsMd(projectDir, camp, agent);
  if (sharedMd) {
    // Keep project-local mirror updated so host `read` on `players/<id>/AGENTS.md` sees the exact same shared content
    try {
      const localExisting = readTextFile(agentAbs);
      if (localExisting !== sharedMd.content) {
        fs.mkdirSync(path.dirname(agentAbs), { recursive: true });
        fs.writeFileSync(agentAbs, sharedMd.content, 'utf8');
      }
    } catch {
      // ignore local mirror failure
    }
  }
  syncSharedWorkspaceIntoProject(projectDir, camp, agent);
  const agentContent = sharedMd?.content ?? readTextFile(agentAbs) ?? renderDefaultAgentMd(agent, camp);
  agentsFiles.push({
    absPath: sharedMd?.absPath || agentAbs,
    relPath: agentRel,
    label: sharedMd
      ? `AGENTS.md（${agent.name} · 共享引用 ${agent.sharedRef?.sharedId}）`
      : `AGENTS.md（${agent.name} OOC 身份卡）`,
    content: agentContent,
    sizeBytes: Buffer.byteLength(agentContent, 'utf8'),
  });

  // Optional drop-in context markdown files under `players/<id>/context/*.md`
  agentsFiles.push(
    ...collectExtraMarkdownFiles(
      path.join(projectDir, 'players', agent.id, 'context'),
      `players/${agent.id}/context`,
      '自定义前缀'
    )
  );

  const fingerprint = hashFiles([systemPromptFile, ...agentsFiles]);
  return { systemPromptFile, agentsFiles, fingerprint };
}

/**
 * Loads a Puppet's strictly IC stable-prefix files from disk (ZERO OOC files ever mounted!):
 * - `systemPromptFile`: `.context/STAGE_SYSTEM.md` (or optional `puppets/<id>/SYSTEM.md` override)
 * - `agentsFiles`: `puppets/<id>/PUPPET.md` (+ optional `puppets/<id>/context/*.md`)
 */
export function loadPuppetStablePrefixFiles(
  projectDir: string,
  puppet: PuppetCard,
  camp: CampaignSnapshot
): StablePrefixBundle {
  ensureCampaignContextFiles(projectDir, camp);

  const customStageSysRel = `puppets/${puppet.id}/SYSTEM.md`;
  const customStageSysAbs = path.join(projectDir, customStageSysRel);
  const customStageSysContent = readTextFile(customStageSysAbs);

  const stageSysAbs = customStageSysContent !== null ? customStageSysAbs : path.join(projectDir, STAGE_SYSTEM_MD_REL);
  const stageSysRel = customStageSysContent !== null ? customStageSysRel : STAGE_SYSTEM_MD_REL;
  const stageSysContent =
    customStageSysContent ?? readTextFile(path.join(projectDir, STAGE_SYSTEM_MD_REL)) ?? renderDefaultStageSystemMd(camp);

  const systemPromptFile: LoadedContextFile = {
    absPath: stageSysAbs,
    relPath: stageSysRel,
    label: customStageSysContent !== null ? 'SYSTEM.md（人偶自定义协议）' : 'STAGE_SYSTEM.md（纯戏内舞台协议）',
    content: stageSysContent,
    sizeBytes: Buffer.byteLength(stageSysContent, 'utf8'),
  };

  const puppetRel = `puppets/${puppet.id}/PUPPET.md`;
  const puppetAbs = path.join(projectDir, puppetRel);
  const puppetContent = readTextFile(puppetAbs) ?? renderDefaultPuppetMd(puppet);

  const agentsFiles: LoadedContextFile[] = [
    {
      absPath: puppetAbs,
      relPath: puppetRel,
      label: `PUPPET.md（${puppet.name} 纯戏内角色卡）`,
      content: puppetContent,
      sizeBytes: Buffer.byteLength(puppetContent, 'utf8'),
    },
    ...collectExtraMarkdownFiles(
      path.join(projectDir, 'puppets', puppet.id, 'context'),
      `puppets/${puppet.id}/context`,
      '人偶扩展前缀'
    ),
  ];

  const fingerprint = hashFiles([systemPromptFile, ...agentsFiles]);
  return { systemPromptFile, agentsFiles, fingerprint };
}

/**
 * Renders the human-readable compiled stable prefix preview (matches Pi SDK's `<project_context>` layout).
 */
export function renderCompiledPrefixPreview(prefix: StablePrefixBundle): string {
  const ctxBlocks = prefix.agentsFiles
    .map((f) => `## ${f.relPath}\n\n${f.content.trim()}`)
    .join('\n\n');
  return [
    prefix.systemPromptFile.content.trim(),
    '',
    '<project_context>',
    '# Project Context',
    '',
    'The following project context files have been loaded:',
    '',
    ctxBlocks,
    '</project_context>',
  ].join('\n');
}

/**
 * Safely writes an editable Agent context file (stable prefix OR dynamic workspace file).
 */
export function saveAgentEditableFile(params: {
  projectDir: string;
  camp: CampaignSnapshot;
  agent: PiAgentProfile;
  relPath: string;
  content: string;
}): {
  ok: true;
  savedRelPath: string;
  scope: 'all_agents' | 'agent' | 'workspace';
} | {
  ok: false;
  error: string;
} {
  const { projectDir, camp, agent, content } = params;
  const clean = params.relPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.includes('\0')) {
    return { ok: false, error: '非法文件路径' };
  }

  ensureCampaignContextFiles(projectDir, camp);

  // 1. Shared stable-prefix files under .context/
  if (clean === SYSTEM_MD_REL || clean === RULES_MD_REL) {
    const abs = path.join(projectDir, clean);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return { ok: true, savedRelPath: clean, scope: 'all_agents' };
  }
  if (clean === KP_SYSTEM_MD_REL) {
    if (agent.kind !== 'kp') {
      return { ok: false, error: '权限拒绝：只有 KP 实例可编辑 KP_SYSTEM.md' };
    }
    const abs = path.join(projectDir, clean);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return { ok: true, savedRelPath: clean, scope: 'agent' };
  }

  // 2. Per-agent stable-prefix identity card (`players/<agentId>/AGENTS.md` or `AGENTS.md`)
  const ownAgentMd = `players/${agent.id}/AGENTS.md`;
  if (clean === ownAgentMd || clean === 'AGENTS.md') {
    const abs = path.join(projectDir, ownAgentMd);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    writeThroughSharedAgentsMd(projectDir, camp, agent, content);
    return { ok: true, savedRelPath: ownAgentMd, scope: 'agent' };
  }

  // Optional per-agent extra prefix files under `players/<agentId>/context/*.md`
  const ownExtraPrefix = `players/${agent.id}/context/`;
  if (clean.startsWith(ownExtraPrefix) && /\.(md|txt)$/i.test(clean)) {
    const abs = path.join(projectDir, clean);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return { ok: true, savedRelPath: clean, scope: 'agent' };
  }

  // 3. Dynamic on-demand workspace file (`workspace/...`)
  const wsRel = clean.startsWith('workspace/') ? clean : `workspace/${clean}`;
  const wsSub = wsRel.slice('workspace/'.length);
  if (!wsSub || wsSub.includes('..')) {
    return { ok: false, error: '非法工作区路径' };
  }
  const wsAbs = path.join(projectDir, 'players', agent.id, 'workspace', wsSub);
  fs.mkdirSync(path.dirname(wsAbs), { recursive: true });
  fs.writeFileSync(wsAbs, content, 'utf8');
  writeThroughSharedWorkspaceFile(projectDir, camp, agent, wsSub, content);

  const existing = agent.workspaceFiles.find((f) => f.path === wsRel);
  if (existing) existing.content = content;
  else agent.workspaceFiles.push({ path: wsRel, content });

  return { ok: true, savedRelPath: wsRel, scope: 'workspace' };
}

/**
 * Safely writes an editable Puppet pure-IC stable-prefix file (`.context/STAGE_SYSTEM.md` or `puppets/<id>/PUPPET.md`).
 */
export function savePuppetEditableFile(params: {
  projectDir: string;
  camp: CampaignSnapshot;
  puppet: PuppetCard;
  relPath: string;
  content: string;
}): {
  ok: true;
  savedRelPath: string;
  scope: 'all_puppets' | 'puppet';
} | {
  ok: false;
  error: string;
} {
  const { projectDir, camp, puppet, content } = params;
  const clean = params.relPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || clean.includes('\0')) {
    return { ok: false, error: '非法文件路径' };
  }

  ensureCampaignContextFiles(projectDir, camp);

  if (clean === STAGE_SYSTEM_MD_REL) {
    const abs = path.join(projectDir, clean);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return { ok: true, savedRelPath: clean, scope: 'all_puppets' };
  }

  const ownPuppetMd = `puppets/${puppet.id}/PUPPET.md`;
  if (clean === ownPuppetMd || clean === 'PUPPET.md') {
    const abs = path.join(projectDir, ownPuppetMd);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return { ok: true, savedRelPath: ownPuppetMd, scope: 'puppet' };
  }

  const ownSysMd = `puppets/${puppet.id}/SYSTEM.md`;
  if (clean === ownSysMd) {
    const abs = path.join(projectDir, ownSysMd);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    return { ok: true, savedRelPath: ownSysMd, scope: 'puppet' };
  }

  return {
    ok: false,
    error: `仅允许编辑 ${STAGE_SYSTEM_MD_REL} 或 ${ownPuppetMd}`,
  };
}

/**
 * Lists all inspectable & editable Context Files for a Puppet (IC Stage side).
 */
export function listPuppetContextFiles(
  projectDir: string,
  puppet: PuppetCard,
  camp: CampaignSnapshot
): AgentContextFileItem[] {
  const prefix = loadPuppetStablePrefixFiles(projectDir, puppet, camp);
  const compiled = renderCompiledPrefixPreview(prefix);
  const items: AgentContextFileItem[] = [
    {
      path: prefix.systemPromptFile.relPath,
      label: prefix.systemPromptFile.label,
      category: 'stable_prefix',
      loadingMode: 'stable_prefix',
      editable: true,
      sizeBytes: prefix.systemPromptFile.sizeBytes,
      content: prefix.systemPromptFile.content,
    },
    ...prefix.agentsFiles.map((f) => ({
      path: f.relPath,
      label: f.label,
      category: 'stable_prefix' as const,
      loadingMode: 'stable_prefix' as const,
      editable: true,
      sizeBytes: f.sizeBytes,
      content: f.content,
    })),
    {
      path: `runtime/puppet-${puppet.id}-prompt.md`,
      label: '完整编译稳定前缀预览 (纯 IC)',
      category: 'system_prompt',
      loadingMode: 'runtime_preview',
      editable: false,
      sizeBytes: Buffer.byteLength(compiled, 'utf8'),
      content: compiled,
    },
  ];
  return items;
}
