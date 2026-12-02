import { afterAll, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import {
  KP_SYSTEM_MD_REL,
  listPuppetContextFiles,
  RULES_MD_REL,
  saveAgentEditableFile,
  savePuppetEditableFile,
  STAGE_SYSTEM_MD_REL,
  SYSTEM_MD_REL,
} from '../../engine/contextFiles';
import {
  evaluateAndJudgeCheck,
  gradePercentileCheck,
  isOutcomePassed,
  resolveCheckModifiers,
} from '../../engine/dice';
import { handleTableRoutes } from '../../routes/tableRoutes';
import type { ServerContext } from '../context';
import { parseMentionDirectives } from '../../engine/mentions';
import { PiPuppetHub } from '../../engine/piPuppetHub';
import {
  formatAgentLabelForAi,
  formatMessageAuthorForAi,
  formatStageSpeakerForAi,
  PiSessionHub,
} from '../../engine/piSessionHub';
import { decideAgentsToWake } from '../../engine/systemOne';
import type { CampaignSnapshot, TableMessage } from '../../types';
import { DICE_MAIDEN_ID, DICE_MAIDEN_NAME, DiceMaidenService } from '../diceMaidenService';
import type { RealtimeHub } from '../realtimeHub';

const tempDirs: string[] = [];

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Authoritative Dice Judge (dice.ts)', () => {
  test('gradePercentileCheck grades critical / extreme / hard / success / fail / fumble accurately', () => {
    expect(gradePercentileCheck(1, 65)).toBe('critical');
    expect(gradePercentileCheck(5, 65)).toBe('critical');
    expect(gradePercentileCheck(10, 65)).toBe('extreme');
    expect(gradePercentileCheck(25, 65)).toBe('hard');
    expect(gradePercentileCheck(65, 65)).toBe('success');
    expect(gradePercentileCheck(85, 65)).toBe('fail');
    expect(gradePercentileCheck(98, 65)).toBe('fumble');
    expect(gradePercentileCheck(96, 40)).toBe('fumble');
    expect(gradePercentileCheck(96, 97)).toBe('success');
    expect(gradePercentileCheck(100, 99)).toBe('fumble');

    expect(isOutcomePassed('critical')).toBe(true);
    expect(isOutcomePassed('extreme')).toBe(true);
    expect(isOutcomePassed('hard')).toBe(true);
    expect(isOutcomePassed('success')).toBe(true);
    expect(isOutcomePassed('fail')).toBe(false);
    expect(isOutcomePassed('fumble')).toBe(false);
    expect(isOutcomePassed('raw')).toBe(null);
  });

  test('evaluateAndJudgeCheck auto-detects d100 roll-under, d20 roll-over, and raw targetless rolls', () => {
    const d100 = evaluateAndJudgeCheck({ expression: '1d100', target: 65 });
    expect(d100.ruleDirection).toBe('lte');
    expect(d100.target).toBe(65);
    expect(d100.passed).toBe(d100.evalResult.total <= 65 && d100.outcome !== 'fumble');
    expect(d100.comparisonText).toContain('低出成功，需 ≤ 65');
    if (d100.passed) {
      expect(d100.verdictBanner).toContain('✅ 判定通过');
    } else {
      expect(d100.verdictBanner).toContain('❌ 判定失败');
    }

    const d20 = evaluateAndJudgeCheck({ expression: '1d20+2', target: 15 });
    expect(d20.ruleDirection).toBe('gte');
    expect(d20.comparisonText).toContain('高出成功，需 ≥ 15');
    const nat = d20.evalResult.rolls[0];
    const expectedPass = nat === 20 ? true : nat === 1 ? false : d20.evalResult.total >= 15;
    expect(d20.passed).toBe(expectedPass);

    const raw = evaluateAndJudgeCheck({ expression: '2d6+3' });
    expect(raw.ruleDirection).toBe('raw');
    expect(raw.outcome).toBe('raw');
    expect(raw.passed).toBe(null);
    expect(raw.comparisonText).toContain('无阈值纯掷骰');
  });

  test('supports symmetric 8-tier grading, coc7_classic 6-tier, pf2e_4tier, and difficulty threshold enforcement', () => {
    // Symmetric 8-tier (graded_8tier) on target=65:
    // critical<=5, extreme<=13, hard<=32, success<=65, partial_fail<=75, fail<=85, severe_fail<=95, fumble>=96
    expect(gradePercentileCheck(1, 65, 'graded_8tier')).toBe('critical');
    expect(gradePercentileCheck(10, 65, 'graded_8tier')).toBe('extreme');
    expect(gradePercentileCheck(25, 65, 'graded_8tier')).toBe('hard');
    expect(gradePercentileCheck(50, 65, 'graded_8tier')).toBe('success');
    expect(gradePercentileCheck(70, 65, 'graded_8tier')).toBe('partial_fail');
    expect(gradePercentileCheck(82, 65, 'graded_8tier')).toBe('fail');
    expect(gradePercentileCheck(92, 65, 'graded_8tier')).toBe('severe_fail');
    expect(gradePercentileCheck(98, 65, 'graded_8tier')).toBe('fumble');

    expect(isOutcomePassed('partial_fail')).toBe(false);
    expect(isOutcomePassed('severe_fail')).toBe(false);

    // Classic CoC 7th collapses non-fumble failures into plain 'fail'
    expect(gradePercentileCheck(70, 65, 'coc7_classic')).toBe('fail');
    expect(gradePercentileCheck(92, 65, 'coc7_classic')).toBe('fail');
    expect(gradePercentileCheck(98, 65, 'coc7_classic')).toBe('fumble');

    // PF2e ±10 4-tier on target=60: <=50 critical, <=60 success, <=70 fail, >=71 fumble
    expect(gradePercentileCheck(48, 60, 'pf2e_4tier')).toBe('critical');
    expect(gradePercentileCheck(58, 60, 'pf2e_4tier')).toBe('success');
    expect(gradePercentileCheck(68, 60, 'pf2e_4tier')).toBe('fail');
    expect(gradePercentileCheck(80, 60, 'pf2e_4tier')).toBe('fumble');

    // Difficulty enforcement: hard requires <= floor(65/2) = 32; rolling 50 fails despite being <= 65!
    expect(gradePercentileCheck(50, 65, 'graded_8tier', 'hard')).toBe('fail');
    expect(gradePercentileCheck(36, 65, 'graded_8tier', 'hard')).toBe('partial_fail');
    expect(gradePercentileCheck(30, 65, 'graded_8tier', 'hard')).toBe('hard');
    // Extreme difficulty requires <= floor(65/5) = 13; rolling 25 fails!
    expect(gradePercentileCheck(25, 65, 'graded_8tier', 'extreme')).toBe('fail');
    expect(gradePercentileCheck(12, 65, 'graded_8tier', 'extreme')).toBe('extreme');

    // Threshold scale text is generated for non-raw checks
    const judged = evaluateAndJudgeCheck({
      expression: '1d100',
      target: 65,
      ruleset: 'graded_8tier',
      difficulty: 'hard',
    });
    expect(judged.ruleset).toBe('graded_8tier');
    expect(judged.difficulty).toBe('hard');
    expect(judged.thresholdScaleText).toContain('困难');
    expect(judged.thresholdScaleText).toContain('险败');
    expect(judged.thresholdScaleText).toContain('严重失败');
  });

  test('resolveCheckModifiers collects puppet skills, attributes, active traits, bonus/penalty dice, and advantage', () => {
    const mockPuppet = {
      id: 'p-mod-1',
      name: '调查员一号',
      roleType: 'pc' as const,
      ownerPlayerId: 'pl-human',
      ownerDisplayName: '你',
      modelLabel: 'demo',
      llmConfig: { liveEnabled: false, baseUrl: '', apiKey: '', model: 'demo', temperature: 0.7 },
      titleLine: '调查员',
      avatarUrl: '',
      activeOutfitId: 'o1',
      outfits: [],
      description: '',
      personality: '',
      scenario: '',
      actingContract: '',
      knowledgeScope: [],
      stateProjection: {
        hp: 10,
        hpMax: 12,
        cognition: 70,
        cognitionMax: 80,
        condition: '正常',
        inventory: [],
        attributes: { 敏捷: 75 },
        skills: { 侦查: 60 },
        traits: [
          {
            id: 't-keen',
            name: '鹰眼',
            active: true,
            modifiers: [
              { kind: 'target_delta' as const, source: 'trait:t-keen', label: '特质[鹰眼]', value: 10, appliesTo: ['侦查'] },
              { kind: 'bonus_die' as const, source: 'trait:t-keen', label: '特质[鹰眼]', value: 1, appliesTo: ['侦查'] },
            ],
          },
          {
            id: 't-sleepy',
            name: '失眠',
            active: false,
            modifiers: [{ kind: 'target_delta' as const, source: 'trait:t-sleepy', label: '特质[失眠]', value: -20 }],
          },
        ],
      },
    };

    // d100 auto-reads skills['侦查']=60, adds active trait +10 and bonus_die +1, skips inactive trait, adds KP -5
    const d100Mods = resolveCheckModifiers({
      puppet: mockPuppet,
      skill: '侦查',
      baseExpression: '1d100',
      ruleDirection: 'auto',
      extraModifiers: [{ kind: 'target_delta', source: 'kp_ruling', label: '昏暗雨夜', value: -5 }],
    });
    expect(d100Mods.baseTarget).toBe(60);
    expect(d100Mods.effectiveTarget).toBe(65);
    expect(d100Mods.effectiveExpression).toBe('1d100b1');
    expect(d100Mods.modifierBreakdown).toContain('特质[鹰眼]');
    expect(d100Mods.modifierBreakdown).toContain('昏暗雨夜 -5');
    expect(d100Mods.modifierBreakdown).not.toContain('失眠');

    // d20 advantage + roll_delta
    const d20Mods = resolveCheckModifiers({
      skill: '敏捷豁免',
      baseExpression: '1d20',
      baseTarget: 15,
      ruleDirection: 'gte',
      extraModifiers: [
        { kind: 'roll_delta', source: 'attribute:dex', label: '敏捷修正', value: 4 },
        { kind: 'advantage', source: 'environment', label: '高地优势', value: 1 },
      ],
    });
    expect(d20Mods.effectiveExpression).toBe('2d20kh1+4');
    expect(d20Mods.effectiveTarget).toBe(15);
    expect(d20Mods.modifierBreakdown).toContain('敏捷修正 +4');
    expect(d20Mods.modifierBreakdown).toContain('优势');
  });
});

describe('DiceMaidenService (Authoritative Notice & Secret Firewall)', () => {
  function setupTempEnv() {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-dice-maiden-'));
    tempDirs.push(tmpRoot);
    const created = initCampaignDirectory(tmpRoot, {
      title: 'Dice Maiden Test Campaign',
      template: 'blank',
      campaignId: 'dice-test-01',
    });
    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const camp = store.load();
    // Ensure we have KP + AI PL + Human PL in main channel
    camp.agents.push({
      id: 'pl-ai-1',
      name: '阿哲',
      kind: 'ai_pl',
      avatarUrl: '',
      accentColor: '#7eb7ff',
      diceColor: '#7eb7ff',
      titleBadge: '战术派',
      archetype: '战术派',
      model: 'test-model',
      bio: '',
      status: '待命',
      boundPuppetId: camp.puppets[0]?.id || '',
      boundPuppetName: '测试角色A',
      sessionCheckpoint: '',
      allowSelfEdit: false,
      selfEditLogs: [],
      plugins: [],
      llmConfig: {
        mode: 'openai_live',
        baseUrl: 'http://127.0.0.1:9999',
        apiKey: '',
        model: 'test-model',
        temperature: 0.7,
      },
      workspaceFiles: [],
    });
    const mainCh = camp.channels.find((c) => c.kind === 'main')!;
    if (!mainCh.memberIds.includes('pl-ai-1')) mainCh.memberIds.push('pl-ai-1');
    store.save(camp);

    const broadcasted: CampaignSnapshot[] = [];
    const injections: Array<{
      projectId: string;
      msg: TableMessage;
      excludeAgentIds?: string[];
    }> = [];

    const mockRealtime = {
      broadcastCampaign: (c: CampaignSnapshot) => {
        broadcasted.push(c);
      },
    } as unknown as RealtimeHub;

    const mockPiHub = {
      injectTableMessageToPeers: async (
        projectId: string,
        msg: TableMessage,
        opts?: { excludeAgentIds?: string[] }
      ) => {
        injections.push({ projectId, msg, excludeAgentIds: opts?.excludeAgentIds });
      },
    } as unknown as PiSessionHub;

    const service = new DiceMaidenService({
      projects: pm,
      realtime: mockRealtime,
      getPiHub: () => mockPiHub,
    });

    return { store, service, projectId: created.campaign.id, broadcasted, injections };
  }

  test('publishes unified Dice Maiden notice card, resolves pending card in-place, and syncs verdict to all peers', async () => {
    const { store, service, projectId, broadcasted, injections } = setupTempEnv();
    const camp = store.load();
    const pendingId = 'ooc-check-pending-1';
    camp.tableMessages.push({
      id: pendingId,
      channel: 'main',
      authorId: 'kp-core',
      authorName: 'KP',
      authorKind: 'kp',
      timestamp: '12:00',
      body: '请过侦查检定',
      roll: {
        id: 'roll-kp-1',
        actorName: '测试角色A',
        skill: '侦查',
        expression: '1d100',
        target: 65,
        ruleDirection: 'lte',
        adjudicatedBy: 'dice_maiden',
        pending: true,
        reason: '检查门禁面板',
      },
    });
    store.save(camp);

    const res = await service.issueAuthoritativeRoll({
      projectId,
      channelId: 'main',
      actorName: '测试角色A',
      skill: '侦查',
      expression: '1d100',
      target: 65,
      ruleDirection: 'lte',
      requestedBy: '阿哲',
      pendingMessageId: pendingId,
      excludeInjectAgentId: 'pl-ai-1',
    });

    expect(res.noticeMessage.authorId).toBe(DICE_MAIDEN_ID);
    expect(res.noticeMessage.authorName).toBe(DICE_MAIDEN_NAME);
    expect(res.noticeMessage.roll?.adjudicatedBy).toBe('dice_maiden');
    expect(res.noticeMessage.roll?.pending).toBe(false);
    expect(res.llmVerdictPrompt).toContain('权威骰娘判定通知');
    expect(res.llmVerdictPrompt).toContain('不可违背铁律');

    const saved = store.load();
    const updatedPending = saved.tableMessages.find((m) => m.id === pendingId);
    expect(updatedPending?.roll?.pending).toBe(false);
    expect(updatedPending?.roll?.rolled).toBe(res.verdict.evalResult.total);
    expect(updatedPending?.roll?.outcome).toBe(res.verdict.outcome);

    expect(broadcasted.length).toBe(1);
    expect(injections.length).toBe(1);
    expect(injections[0].excludeAgentIds).toEqual(['pl-ai-1']);
    expect(injections[0].msg.body).toContain(res.verdict.verdictBanner);
  });

  test('secret roll firewall hides numbers publicly and delivers full verdict ONLY to KP', async () => {
    const { store, service, projectId, injections } = setupTempEnv();
    const res = await service.issueAuthoritativeRoll({
      projectId,
      channelId: 'main',
      actorName: '测试角色A',
      skill: '聆听',
      expression: '1d100',
      target: 50,
      secret: true,
      requestedBy: 'KP',
    });

    // Public persisted notice must NOT contain raw rolled numbers or outcome
    const saved = store.load();
    const pubNotice = saved.tableMessages.find((m) => m.id === res.noticeMessage.id)!;
    expect(pubNotice.roll?.secret).toBe(true);
    expect(pubNotice.roll?.rolled).toBeUndefined();
    expect(pubNotice.roll?.detailRolls).toBeUndefined();
    expect(pubNotice.roll?.outcome).toBeUndefined();
    expect(pubNotice.roll?.passed).toBeUndefined();
    expect(pubNotice.roll?.kpOnlyVerdict).toContain(res.verdict.verdictBanner);
    expect(pubNotice.body).not.toContain(String(res.verdict.verdictBanner));

    // Pi session injections: first ONLY to KP (excluding non-KP AI), second redacted ONLY to non-KP (excluding KP)
    expect(injections.length).toBe(2);
    const kpInj = injections[0];
    const peersInj = injections[1];

    expect(kpInj.excludeAgentIds).toContain('pl-ai-1');
    expect(kpInj.excludeAgentIds).not.toContain('kp-core');
    expect(kpInj.msg.body).toContain('骰娘暗骰密报 · 仅 KP 可见');
    expect(kpInj.msg.body).toContain(res.verdict.verdictBanner);

    expect(peersInj.excludeAgentIds).toContain('kp-core');
    expect(peersInj.msg.body).not.toContain(res.verdict.verdictBanner);
    expect(peersInj.msg.body).toContain('真实点数与成败结论已密送 **KP**');
  });

  test('PiSessionHub warm sessions enforce strict KP vs AI PL dice tool permissions', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-pihub-perm-'));
    tempDirs.push(tmpRoot);
    const created = initCampaignDirectory(tmpRoot, {
      title: 'Permission Test Campaign',
      template: 'blank',
      campaignId: 'perm-test-01',
    });
    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const camp = store.load();
    camp.modelConfig.agentBaseUrl = 'http://127.0.0.1:9999';
    camp.modelConfig.agentModel = 'test-model';
    const kp = camp.agents.find((a) => a.id === 'kp-core');
    if (kp) {
      kp.llmConfig.baseUrl = 'http://127.0.0.1:9999';
      kp.llmConfig.model = 'test-model';
    }
    camp.agents.push({
      id: 'pl-ai-1',
      name: '阿哲',
      kind: 'ai_pl',
      avatarUrl: '',
      accentColor: '#7eb7ff',
      diceColor: '#7eb7ff',
      titleBadge: '战术派',
      archetype: '战术派',
      model: 'test-model',
      bio: '',
      status: '待命',
      boundPuppetId: camp.puppets[0]?.id || '',
      boundPuppetName: '测试角色A',
      sessionCheckpoint: '',
      allowSelfEdit: false,
      selfEditLogs: [],
      plugins: [],
      llmConfig: {
        mode: 'openai_live',
        baseUrl: 'http://127.0.0.1:9999',
        apiKey: 'dummy',
        model: 'test-model',
        temperature: 0.7,
      },
      workspaceFiles: [],
    });
    store.save(camp);

    const mockRealtime = {
      broadcastCampaign: () => {},
      broadcastAgentActivity: () => {},
    } as unknown as RealtimeHub;

    let hub!: PiSessionHub;
    const dm = new DiceMaidenService({
      projects: pm,
      realtime: mockRealtime,
      getPiHub: () => hub,
    });
    hub = new PiSessionHub({
      getStore: (pid) => pm.getStore(pid),
      loadCampaign: (pid) => pm.getStore(pid).load(),
      saveCampaign: (pid, c) => pm.getStore(pid).save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      issueAuthoritativeRoll: (p) => dm.issueAuthoritativeRoll(p),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'test', triggeredLoreIds: [] }),
    });

    try {
      await hub.getOrCreateSession(created.campaign.id, 'kp-core');
      await hub.getOrCreateSession(created.campaign.id, 'pl-ai-1');

      const kpSnap = hub.getAgentRuntimeSnapshot(created.campaign.id, 'kp-core')!;
      const plSnap = hub.getAgentRuntimeSnapshot(created.campaign.id, 'pl-ai-1')!;

      expect(kpSnap.sessionActive).toBe(true);
      expect(kpSnap.capabilities.activeTools).toContain('kp_dice');
      expect(kpSnap.capabilities.activeTools).toContain('kp_checkpoint');
      expect(kpSnap.capabilities.activeTools).toContain('kp_narrate');
      expect(kpSnap.capabilities.activeTools).not.toContain('roll_dice');
      expect(kpSnap.capabilities.activeTools).not.toContain('resolve_pending_check');
      expect(kpSnap.capabilities.activeTools).not.toContain('kp_spawn_widget');
      expect(kpSnap.capabilities.activeTools).not.toContain('kp_edit_puppet');
      expect(kpSnap.capabilities.activeTools).not.toContain('kp_unlock_lore');
      expect(kpSnap.capabilities.activeTools).not.toContain('flag_rule');

      expect(plSnap.sessionActive).toBe(true);
      expect(plSnap.capabilities.activeTools).toContain('resolve_pending_check');
      expect(plSnap.capabilities.activeTools).toContain('post_table_message');
      expect(plSnap.capabilities.activeTools).toContain('direct_puppet');
      expect(plSnap.capabilities.activeTools).toContain('create_channel');
      expect(plSnap.capabilities.activeTools).not.toContain('roll_dice');
      expect(plSnap.capabilities.activeTools).not.toContain('kp_dice');
      expect(plSnap.capabilities.activeTools).not.toContain('kp_checkpoint');
      expect(plSnap.capabilities.activeTools).not.toContain('change_outfit');
      expect(plSnap.capabilities.activeTools).not.toContain('list_stickers');
      expect(plSnap.capabilities.activeTools).not.toContain('read_stage_recent');
    } finally {
      hub.disposeProject(created.campaign.id);
    }
  });

  test('Pronoun-safe two-card OOC framing eliminates "你" collision, enforces anti-IC rules, and directs @mentions cleanly', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-identity-'));
    tempDirs.push(tmpRoot);
    const created = initCampaignDirectory(tmpRoot, {
      title: 'Identity Framing Test',
      template: 'blank',
      campaignId: 'id-test-01',
    });
    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const camp = store.load();
    // Add a second AI PL + an NPC puppet so multi-peer wake and NPC speaker formatting are fully verified
    camp.agents.push({
      ...camp.agents.find((a) => a.id === 'pl-ai-1')!,
      id: 'pl-ai-2',
      name: '队友乙',
      boundPuppetId: 'puppet-pc-3',
      boundPuppetName: '角色丙',
    });
    camp.channels.find((c) => c.id === 'main')!.memberIds.push('pl-ai-2');
    camp.puppets.push({
      ...camp.puppets[0],
      id: 'puppet-npc-1',
      name: '守门人',
      roleType: 'npc',
      ownerPlayerId: 'kp-core',
      ownerDisplayName: 'KP',
    });
    store.save(camp);

    const human = camp.agents.find((a) => a.kind === 'human_pl')!;
    const ai1 = camp.agents.find((a) => a.id === 'pl-ai-1')!;
    const mainCh = camp.channels.find((c) => c.id === 'main')!;

    expect(human.name).toBe('你');
    expect(formatAgentLabelForAi(human, ai1.id)).toBe('真人人类玩家（操控戏内人偶「调查员一号」）');
    expect(formatAgentLabelForAi(ai1, ai1.id)).toBe(
      '你本人·AI 玩家「AI 队友」（操控戏内人偶「同伴角色」）'
    );

    const humanMsg: TableMessage = {
      id: 'm1',
      channel: 'main',
      authorId: human.id,
      authorName: '你',
      authorKind: 'human_pl',
      roleHint: '控 调查员一号',
      timestamp: '13:26',
      body: '既来之则安之，进去看看。@队友乙 你呢？',
    };
    expect(formatMessageAuthorForAi(camp, humanMsg, ai1.id)).toBe(
      '真人人类玩家（操控戏内人偶「调查员一号」）'
    );

    const mockRealtime = {
      broadcastCampaign: () => {},
      broadcastAgentActivity: () => {},
    } as unknown as RealtimeHub;
    let hub!: PiSessionHub;
    const dm = new DiceMaidenService({ projects: pm, realtime: mockRealtime, getPiHub: () => hub });
    hub = new PiSessionHub({
      getStore: (pid) => pm.getStore(pid),
      loadCampaign: (pid) => pm.getStore(pid).load(),
      saveCampaign: (pid, c) => pm.getStore(pid).save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      issueAuthoritativeRoll: (p) => dm.issueAuthoritativeRoll(p),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'test', triggeredLoreIds: [] }),
    });

    const sysPrompt = hub.buildAgentSystemPrompt(ai1, camp);
    expect(sysPrompt).toContain('两套完全独立、绝不混用的身份卡');
    expect(sysPrompt).toContain('唯一操控的戏内人偶');
    expect(sysPrompt).toContain('同伴角色');
    expect(sysPrompt).toContain('真人人类玩家');
    expect(sysPrompt).toContain('绝不在桌边入玩偶的戏');
    expect(sysPrompt).toContain(ai1.bio);
    expect(sysPrompt).not.toContain('你（控');
    expect(sysPrompt).not.toContain('左侧人偶舞台区');

    const payload = hub.buildTableCustomMessageContent(camp, store, mainCh, humanMsg, {
      viewerAgentId: ai1.id,
      wakeToRespond: true,
    });
    expect(typeof payload).toBe('string');
    const text = payload as string;
    expect(text).toContain('桌边玩家群（OOC，非戏内）');
    expect(text).toContain('发言玩家：真人人类玩家（操控戏内人偶「调查员一号」）');
    expect(text).toContain('你本人·AI 玩家「AI 队友」（操控戏内人偶「同伴角色」）');
    expect(text).toContain('[OOC 唤醒提示]');
    expect(text).toContain('切勿入「同伴角色」的戏');
    expect(text).not.toContain('你（控 调查员一号）');

    // Directed individual @队友乙 must wake ONLY pl-ai-2 (no dogpiling KP / pl-ai-1 in Wave 1!)
    const wake = await decideAgentsToWake({
      campaign: camp,
      channel: mainCh,
      latestMsg: humanMsg,
    });
    expect(wake.toWake.map((d) => d.agent.id)).toEqual(['pl-ai-2']);
    expect(wake.engineUsed).toBe('direct_mention');

    expect(
      formatStageSpeakerForAi(
        camp,
        { speakerId: 'puppet-pc-1', speakerName: '调查员一号', speakerKind: 'pc' },
        ai1
      )
    ).toBe('调查员一号（人类玩家操控的角色）');
    expect(
      formatStageSpeakerForAi(
        camp,
        { speakerId: 'puppet-pc-2', speakerName: '同伴角色', speakerKind: 'pc' },
        ai1
      )
    ).toBe('同伴角色（你操控的角色）');
    expect(
      formatStageSpeakerForAi(
        camp,
        { speakerId: 'puppet-npc-1', speakerName: '守门人', speakerKind: 'npc' },
        ai1
      )
    ).toBe('守门人（KP 操控的 NPC）');

    // Mid-sentence Chinese @all / @全体成员 / @KP parsing without leading spaces
    const aiPeers = camp.agents.filter((a) => a.kind !== 'human_pl');
    const midAll = parseMentionDirectives('我觉得应该让@全体成员讨论下', aiPeers);
    expect(midAll.hasBroadcast).toBe(true);
    expect(midAll.targetIds.size).toBe(aiPeers.length);

    const midAllAscii = parseMentionDirectives('这件事问问@all怎么看', aiPeers);
    expect(midAllAscii.hasBroadcast).toBe(true);

    const midSingle = parseMentionDirectives('我觉得这里应该让@KP过个判定', aiPeers);
    expect(midSingle.targetIds.has('kp-core')).toBe(true);

    const emailOnly = parseMentionDirectives('发邮件给 test@all.com 吧', aiPeers);
    expect(emailOnly.hasBroadcast).toBe(false);
  });

  test('Filesystem-first Context Files mount via Pi agentsFilesOverride with strict OOC/IC isolation and hot-edit reload', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-ctx-fs-'));
    tempDirs.push(tmpRoot);
    const created = initCampaignDirectory(tmpRoot, {
      title: 'Context FS Test',
      template: 'blank',
      campaignId: 'ctx-fs-01',
    });
    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const projectDir = store.getProjectDir();
    const camp = store.load();

    // Configure dummy live endpoint so warm Pi sessions can instantiate cleanly
    camp.modelConfig.agentBaseUrl = 'http://127.0.0.1:9999';
    camp.modelConfig.agentModel = 'test-model';
    camp.modelConfig.puppetBaseUrl = 'http://127.0.0.1:9999';
    camp.modelConfig.puppetModel = 'test-model';
    for (const a of camp.agents) {
      if (a.kind !== 'human_pl') {
        a.llmConfig.mode = 'openai_live';
        a.llmConfig.baseUrl = 'http://127.0.0.1:9999';
        a.llmConfig.model = 'test-model';
      }
    }
    for (const p of camp.puppets) {
      p.llmConfig.liveEnabled = true;
      p.llmConfig.baseUrl = 'http://127.0.0.1:9999';
      p.llmConfig.model = 'test-model';
    }
    store.save(camp);

    // 1. All canonical Markdown context files materialized on disk
    expect(fs.existsSync(path.join(projectDir, SYSTEM_MD_REL))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, KP_SYSTEM_MD_REL))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, RULES_MD_REL))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, STAGE_SYSTEM_MD_REL))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, 'players/kp-core/AGENTS.md'))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, 'players/pl-ai-1/AGENTS.md'))).toBe(true);
    expect(fs.existsSync(path.join(projectDir, 'puppets/puppet-pc-1/PUPPET.md'))).toBe(true);

    // 2. Role firewall: AI PL cannot edit KP_SYSTEM.md or traverse outside project
    const ai1 = camp.agents.find((a) => a.id === 'pl-ai-1')!;
    const kp = camp.agents.find((a) => a.id === 'kp-core')!;
    const blocked = saveAgentEditableFile({
      projectDir,
      camp,
      agent: ai1,
      relPath: KP_SYSTEM_MD_REL,
      content: 'hack',
    });
    expect(blocked.ok).toBe(false);

    const traversal = saveAgentEditableFile({
      projectDir,
      camp,
      agent: ai1,
      relPath: '../escape.md',
      content: 'hack',
    });
    expect(traversal.ok).toBe(false);

    // 3. Hot-edit players/pl-ai-1/AGENTS.md & verify store.save() preserves custom edits
    const customTag = 'CUSTOM_OOC_PERSONA_MARKER_999';
    const edited = saveAgentEditableFile({
      projectDir,
      camp,
      agent: ai1,
      relPath: 'players/pl-ai-1/AGENTS.md',
      content: `# AGENTS.md\n${customTag}\n我是 AI 队友，纯 OOC 玩家。`,
    });
    expect(edited.ok).toBe(true);
    store.save(camp);
    expect(fs.readFileSync(path.join(projectDir, 'players/pl-ai-1/AGENTS.md'), 'utf8')).toContain(
      customTag
    );

    // 4. Warm PiSessionHub & PiPuppetHub mount exact isolated stable prefixes via native agentsFilesOverride
    const mockRealtime = {
      broadcastCampaign: () => {},
      broadcastAgentActivity: () => {},
    } as unknown as RealtimeHub;
    let hub!: PiSessionHub;
    const dm = new DiceMaidenService({ projects: pm, realtime: mockRealtime, getPiHub: () => hub });
    hub = new PiSessionHub({
      getStore: (pid) => pm.getStore(pid),
      loadCampaign: (pid) => pm.getStore(pid).load(),
      saveCampaign: (pid, c) => pm.getStore(pid).save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      issueAuthoritativeRoll: (p) => dm.issueAuthoritativeRoll(p),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'test', triggeredLoreIds: [] }),
    });
    const puppetHub = new PiPuppetHub({
      getStore: (pid) => pm.getStore(pid),
      loadCampaign: (pid) => pm.getStore(pid).load(),
    });

    try {
      await hub.getOrCreateSession(created.campaign.id, kp.id);
      await hub.getOrCreateSession(created.campaign.id, ai1.id);

      const kpSnap = hub.getAgentRuntimeSnapshot(created.campaign.id, kp.id)!;
      const ai1Snap = hub.getAgentRuntimeSnapshot(created.campaign.id, ai1.id)!;

      // KP gets SYSTEM.md + RULES.md + KP_SYSTEM.md + kp-core/AGENTS.md (and ZERO PUPPET.md / STAGE_SYSTEM.md)
      expect(kpSnap.compiledSystemPrompt).toContain('SYSTEM.md');
      expect(kpSnap.compiledSystemPrompt).toContain('RULES.md');
      expect(kpSnap.compiledSystemPrompt).toContain('KP_SYSTEM.md');
      expect(kpSnap.compiledSystemPrompt).not.toContain('STAGE_SYSTEM.md');
      expect(kpSnap.compiledSystemPrompt).not.toContain('PUPPET.md');

      // AI PL gets SYSTEM.md + RULES.md + custom edited AGENTS.md (and ZERO KP_SYSTEM.md / PUPPET.md)
      expect(ai1Snap.compiledSystemPrompt).toContain(customTag);
      expect(ai1Snap.compiledSystemPrompt).toContain('RULES.md');
      expect(ai1Snap.compiledSystemPrompt).not.toContain('KP_SYSTEM.md');
      expect(ai1Snap.compiledSystemPrompt).not.toContain('PUPPET.md');

      // Puppet context files edit + pure-IC isolation
      const pc1 = camp.puppets.find((p) => p.id === 'puppet-pc-1')!;
      const puppetTag = 'PURE_IC_PUPPET_MARKER_777';
      const pSaved = savePuppetEditableFile({
        projectDir,
        camp,
        puppet: pc1,
        relPath: 'puppets/puppet-pc-1/PUPPET.md',
        content: `# PUPPET.md\n${puppetTag}\n调查员一号是一名冷静沉着的学者。`,
      });
      expect(pSaved.ok).toBe(true);

      const puppetFiles = listPuppetContextFiles(projectDir, pc1, camp);
      const compiledPuppet = puppetFiles.find((f) => f.category === 'system_prompt')!.content;
      expect(compiledPuppet).toContain('STAGE_SYSTEM.md');
      expect(compiledPuppet).toContain(puppetTag);
      expect(compiledPuppet).not.toContain('KP_SYSTEM.md');
      expect(compiledPuppet).not.toContain('AGENTS.md');
      expect(compiledPuppet).not.toContain(customTag);

      // Modifying AGENTS.md again changes fingerprint & hot-reloads warm session automatically
      const v2Tag = 'HOT_RELOADED_AGENTS_V2';
      saveAgentEditableFile({
        projectDir,
        camp,
        agent: ai1,
        relPath: 'players/pl-ai-1/AGENTS.md',
        content: `# AGENTS.md\n${v2Tag}`,
      });
      await hub.getOrCreateSession(created.campaign.id, ai1.id);
      const ai1SnapV2 = hub.getAgentRuntimeSnapshot(created.campaign.id, ai1.id)!;
      expect(ai1SnapV2.compiledSystemPrompt).toContain(v2Tag);
      expect(ai1SnapV2.compiledSystemPrompt).not.toContain(customTag);
    } finally {
      hub.disposeProject(created.campaign.id);
      puppetHub.disposeProject(created.campaign.id);
    }
  });
});

describe('Human KP Check Requests, Parallel Batch Rolling & Decoupled Adjudication', () => {
  test('enforces human_kp permission on /api/table/request-check, rolls parallel batches with ZERO premature Stage jump, and supports manual KP adjudication', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-parallel-dice-'));
    tempDirs.push(tmpRoot);
    initCampaignDirectory(tmpRoot, {
      title: 'Parallel Batch Test',
      template: 'blank',
      campaignId: 'parallel-batch-01',
    });

    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const camp = store.load();
    // Offline demo mode + clear any template seed pending cards + add trait on puppet[0] to verify auto-resolution
    for (const ag of camp.agents) {
      ag.llmConfig.mode = 'demo';
      ag.llmConfig.baseUrl = '';
    }
    for (const m of camp.tableMessages) {
      if (m.roll?.pending) m.roll.pending = false;
    }
    camp.puppets[0].stateProjection.traits = [
      {
        id: 't-focus',
        name: '冷静专注',
        active: true,
        modifiers: [{ kind: 'target_delta', source: 'trait:t-focus', label: '特质[冷静专注]', value: 10, appliesTo: ['侦查'] }],
      },
    ];
    store.save(camp);

    const mockRealtime = {
      broadcastCampaign: () => {},
      broadcastAgentActivity: () => {},
    } as unknown as RealtimeHub;
    const mockPiHub = {
      injectTableMessageToPeers: async () => {},
      injectStageEventToAll: async () => {},
      injectStageRevisionToAll: async () => {},
      runAgentTurn: async () => ({ postedMessageIds: [], failed: false }),
      abortChannelRuns: async () => {},
    } as unknown as PiSessionHub;
    const diceMaiden = new DiceMaidenService({
      projects: pm,
      realtime: mockRealtime,
      getPiHub: () => mockPiHub,
    });
    const ctx = {
      projects: pm,
      realtime: mockRealtime,
      piHub: mockPiHub,
      piPuppetHub: {} as unknown as PiPuppetHub,
      diceMaiden,
      stage: {
        publishStageEntry: () => {
          throw new Error('Stage narration must NOT be auto-triggered by /api/table/roll or /api/table/roll-batch!');
        },
      },
      table: {
        runTableMessageReactions: async () => {},
        executeSingleAgentTurn: async () => ({ message: {} as never }),
        requestStopFreeChat: () => {},
        runFreeChatLoop: async () => 0,
      },
      stickers: {
        listProjectStickers: () => [],
        resolveStickerVision: () => undefined,
      },
    } as unknown as ServerContext;

    const initialStageCount = store.load().stageEntries.length;

    // 1. human_pl is forbidden (403) from issuing pending check cards
    const plReq = new Request('http://127.0.0.1:3490/api/table/request-check?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'main',
        checks: [{ actorName: camp.puppets[0].name, skill: '侦查', target: 60 }],
      }),
    });
    const plRes = await handleTableRoutes(plReq, new URL(plReq.url), ctx);
    expect(plRes?.status).toBe(403);

    // 2. human_kp emits 3 parallel pending check cards in one request
    const kpReq = new Request('http://127.0.0.1:3490/api/table/request-check?role=human_kp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channel: 'main',
        checks: [
          {
            actorName: camp.puppets[0].name,
            skill: '侦查',
            expression: '1d100',
            target: 60,
            difficulty: 'hard',
            reason: '检查大厅铭牌',
          },
          {
            actorName: camp.puppets[1]?.name || '同伴角色',
            skill: '潜行',
            expression: '1d100',
            target: 55,
            reason: '贴墙潜入',
          },
          {
            actorName: camp.puppets[2]?.name || '角色丙',
            skill: '聆听',
            expression: '1d100',
            target: 50,
            reason: '监听对讲机杂音',
          },
        ],
      }),
    });
    const kpRes = await handleTableRoutes(kpReq, new URL(kpReq.url), ctx);
    expect(kpRes?.status).toBe(200);
    const kpJson = (await kpRes!.json()) as {
      batchId: string;
      messageIds: string[];
      campaign: CampaignSnapshot;
    };
    expect(kpJson.messageIds.length).toBe(3);
    const firstCard = kpJson.campaign.tableMessages.find((m) => m.id === kpJson.messageIds[0])!;
    // Auto-applied active trait +10 -> effectiveTarget = 70!
    expect(firstCard.roll?.effectiveTarget).toBe(70);
    expect(firstCard.roll?.difficulty).toBe('hard');
    expect(firstCard.roll?.modifierBreakdown).toContain('特质[冷静专注]');
    expect(firstCard.roll?.batchId).toBe(kpJson.batchId);

    // 3. Rolling ONLY card #1 settles it cleanly with ZERO Stage narration and leaves 2 pending
    const rollOneReq = new Request('http://127.0.0.1:3490/api/table/roll?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: kpJson.messageIds[0] }),
    });
    const rollOneRes = await handleTableRoutes(rollOneReq, new URL(rollOneReq.url), ctx);
    expect(rollOneRes?.status).toBe(200);
    const rollOneJson = (await rollOneRes!.json()) as {
      remainingPendingCount: number;
      batchId: string;
    };
    expect(rollOneJson.remainingPendingCount).toBe(2);
    expect(rollOneJson.batchId).toBe(kpJson.batchId);
    expect(store.load().stageEntries.length).toBe(initialStageCount);

    // 4. Parallel batch roll settles remaining 2 cards in one shot, STILL zero Stage jump!
    const batchReq = new Request('http://127.0.0.1:3490/api/table/roll-batch?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'main', batchId: kpJson.batchId }),
    });
    const batchRes = await handleTableRoutes(batchReq, new URL(batchReq.url), ctx);
    expect(batchRes?.status).toBe(200);
    const batchJson = (await batchRes!.json()) as {
      resolvedMessageIds: string[];
      remainingPendingCount: number;
    };
    expect(batchJson.resolvedMessageIds.length).toBe(2);
    expect(batchJson.remainingPendingCount).toBe(0);
    expect(store.load().stageEntries.length).toBe(initialStageCount);

    // Verify all 3 settled cards have 8-tier grading metadata & threshold scale
    const afterBatch = store.load();
    for (const id of kpJson.messageIds) {
      const m = afterBatch.tableMessages.find((x) => x.id === id)!;
      expect(m.roll?.pending).toBe(false);
      expect(m.roll?.ruleset).toBe('graded_8tier');
      expect(m.roll?.thresholdScaleText).toBeTruthy();
      expect(typeof m.roll?.margin).toBe('number');
    }

    // 5. Explicit manual KP adjudication posts a unified summary for all 3 rolls
    const adjReq = new Request('http://127.0.0.1:3490/api/table/adjudicate-rolls?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'main', batchId: kpJson.batchId }),
    });
    const adjRes = await handleTableRoutes(adjReq, new URL(adjReq.url), ctx);
    expect(adjRes?.status).toBe(200);
    const adjJson = (await adjRes!.json()) as { adjudicatedCount: number };
    expect(adjJson.adjudicatedCount).toBe(3);
    const finalCamp = store.load();
    const lastMsg = finalCamp.tableMessages[finalCamp.tableMessages.length - 1];
    expect(lastMsg.authorKind).toBe('kp');
    expect(lastMsg.body).toContain('3 项权威判定结果');
    expect(finalCamp.stageEntries.length).toBe(initialStageCount);
  });

  test('Chat image upload persists to assets/uploads + SQLite and injects multimodal ImageContent into AI Pi sessions', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-chat-img-'));
    tempDirs.push(tmpRoot);
    initCampaignDirectory(tmpRoot, {
      title: 'Chat Image Multimodal Test',
      template: 'blank',
      campaignId: 'chat-img-01',
    });
    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const camp = store.load();
    const ai1 = camp.agents.find((a) => a.kind === 'ai_pl')!;
    const mainCh = camp.channels.find((c) => c.id === 'main')!;

    const mockRealtime = {
      broadcastCampaign: () => {},
      broadcastAgentActivity: () => {},
    } as unknown as RealtimeHub;
    let hub!: PiSessionHub;
    const dm = new DiceMaidenService({ projects: pm, realtime: mockRealtime, getPiHub: () => hub });
    hub = new PiSessionHub({
      getStore: (pid) => pm.getStore(pid),
      loadCampaign: (pid) => pm.getStore(pid).load(),
      saveCampaign: (pid, c) => pm.getStore(pid).save(c),
      broadcastCampaign: () => {},
      broadcastActivity: () => {},
      listStickers: () => [],
      resolveStickerImage: () => undefined,
      issueAuthoritativeRoll: (p) => dm.issueAuthoritativeRoll(p),
      triggerStageReactions: async () => [],
      performPuppet: async () => ({ swipes: [''], modelUsed: 'test', triggeredLoreIds: [] }),
    });
    const ctx = {
      projects: pm,
      realtime: mockRealtime,
      diceMaiden: dm,
      piHub: hub,
      table: {
        runTableMessageReactions: async () => {},
      },
    } as unknown as ServerContext;

    // 1x1 transparent PNG bytes
    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    );

    // 1. Spectator must be blocked from uploading chat images
    const specForm = new FormData();
    specForm.append('files', new File([pngBytes], 'forbidden.png', { type: 'image/png' }));
    const specReq = new Request('http://127.0.0.1:3490/api/table/upload-image?role=spectator', {
      method: 'POST',
      body: specForm,
    });
    const specRes = await handleTableRoutes(specReq, new URL(specReq.url), ctx);
    expect(specRes?.status).toBe(403);

    // 2. Human PL uploads a PNG image -> saved in <projectDir>/assets/uploads/
    const form = new FormData();
    form.append('files', new File([pngBytes], 'lava-cliff.png', { type: 'image/png' }));
    const upReq = new Request('http://127.0.0.1:3490/api/table/upload-image?role=human_pl', {
      method: 'POST',
      body: form,
    });
    const upRes = await handleTableRoutes(upReq, new URL(upReq.url), ctx);
    expect(upRes?.status).toBe(200);
    const upJson = (await upRes!.json()) as {
      images: Array<{ url: string; name: string; mimeType?: string }>;
    };
    expect(upJson.images.length).toBe(1);
    expect(upJson.images[0].url).toMatch(/^\/assets\/uploads\/chat-\d+-0\.png$/);
    expect(upJson.images[0].name).toBe('lava-cliff.png');
    const savedAbs = path.join(
      store.getProjectDir(),
      'assets',
      upJson.images[0].url.replace(/^\/assets\//, '')
    );
    expect(fs.existsSync(savedAbs)).toBe(true);

    // 3. Send image-only message (empty text) -> persisted in SQLite across fresh reload
    const msgReq = new Request('http://127.0.0.1:3490/api/table/message?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '',
        channel: 'main',
        asRole: 'human_pl',
        aiPaused: true,
        images: upJson.images,
      }),
    });
    const msgRes = await handleTableRoutes(msgReq, new URL(msgReq.url), ctx);
    expect(msgRes?.status).toBe(200);

    const freshStore = new ProjectManager({ projectDir: tmpRoot }).getStore();
    const reloaded = freshStore.load();
    const imgMsg = reloaded.tableMessages.at(-1)!;
    expect(imgMsg.body).toBe('');
    expect(imgMsg.images?.length).toBe(1);
    expect(imgMsg.images?.[0].url).toBe(upJson.images[0].url);

    // 4. PiSessionHub builds native multimodal [TextContent, ImageContent] for AI vision models
    const customContent = hub.buildTableCustomMessageContent(reloaded, freshStore, mainCh, imgMsg, {
      viewerAgentId: ai1.id,
      wakeToRespond: true,
    });
    expect(Array.isArray(customContent)).toBe(true);
    const blocks = customContent as Array<{
      type: string;
      text?: string;
      data?: string;
      mimeType?: string;
    }>;
    expect(blocks.length).toBe(2);
    expect(blocks[0].type).toBe('text');
    expect(blocks[0].text).toContain('lava-cliff.png');
    expect(blocks[0].text).toContain('assets/uploads/chat-');
    expect(blocks[1].type).toBe('image');
    expect(blocks[1].mimeType).toBe('image/png');
    expect(blocks[1].data).toBe(pngBytes.toString('base64'));
  });
});
