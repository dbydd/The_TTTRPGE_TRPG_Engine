import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import {
  type Director,
  DirectorStack,
  makeDirectorId,
} from '../../engine/directorStack';
import {
  createForceToolDirector,
  createKpAdjudicationDirector,
  createPuppetIcGuardDirector,
  createWidgetQualityDirector,
  type SessionDirectorContext,
  type SessionYieldTurn,
} from '../../engine/sessionDirectors';
import type { CampaignSnapshot, DirectorFrameSnapshot } from '../../types';
import { CampaignDirectorService } from '../campaignDirectorService';
import { DiceMaidenService } from '../diceMaidenService';
import type { PiSessionHub } from '../../engine/piSessionHub';
import type { RealtimeHub } from '../realtimeHub';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createTempProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tttrpge-director-'));
  tempDirs.push(root);
  const created = initCampaignDirectory(root, {
    title: 'Director Stack Test',
    template: 'blank',
    campaignId: 'dir-test-01',
  });
  const pm = new ProjectManager({ projectDir: root });
  const store = pm.getStore();
  return {
    pm,
    store,
    projectId: created.campaign.id,
    projectDir: store.projectDir,
  };
}

describe('Playbook Composable DirectorStack Kernel', () => {
  test('walks prepareInference outside->inside and resolveYield inside->outside with Pass/Push/Continue/Done/Fail/Unwind', async () => {
    const order: string[] = [];
    const aborted: string[] = [];
    const stack = new DirectorStack<Record<string, never>, { wrotePlan: boolean; asked: boolean }, { trace: string[] }>();

    const makeSnap = (id: string, kind: string): DirectorFrameSnapshot => ({
      id,
      kind,
      label: kind,
      scope: 'session',
      status: 'active',
      createdAt: new Date().toISOString(),
    });

    // Outer TodoReminder director (only reached if Plan passes/finishes)
    const todoId = makeDirectorId('todo');
    const todo: Director<Record<string, never>, { wrotePlan: boolean; asked: boolean }, { trace: string[] }> = {
      id: todoId,
      kind: 'todo',
      label: 'TodoReminder',
      scope: 'session',
      createdAt: new Date().toISOString(),
      prepareInference(req) {
        req.trace.push('todo');
      },
      onYield() {
        order.push('todo');
        return { type: 'yield', reason: 'todo_yield' };
      },
      onAbort(r) {
        aborted.push(`todo:${r}`);
      },
      snapshot: () => makeSnap(todoId, 'todo'),
    };

    // Inner Plan director pushes a child ForceWrite director until wrotePlan is true, then yields without passing to Todo!
    const planId = makeDirectorId('plan');
    const plan: Director<Record<string, never>, { wrotePlan: boolean; asked: boolean }, { trace: string[] }> = {
      id: planId,
      kind: 'plan',
      label: 'Plan',
      scope: 'session',
      createdAt: new Date().toISOString(),
      prepareInference(req) {
        req.trace.push('plan');
      },
      onYield(turn) {
        order.push('plan');
        if (!turn.wrotePlan) {
          const childId = makeDirectorId('force_write');
          let retries = 1;
          return {
            type: 'push',
            child: {
              id: childId,
              kind: 'force_write',
              label: 'ForceWrite',
              scope: 'session',
              createdAt: new Date().toISOString(),
              prepareInference(req) {
                req.trace.push('force_write');
              },
              onYield(t) {
                order.push('force_write');
                if (t.wrotePlan) return { type: 'done', carryYield: true };
                if (retries > 0) {
                  retries--;
                  return { type: 'continue', reminder: 'Write the plan file first.' };
                }
                return { type: 'fail', error: 'exhausted' };
              },
              onAbort(r) {
                aborted.push(`force_write:${r}`);
              },
              snapshot: () => makeSnap(childId, 'force_write'),
            },
          };
        }
        return { type: 'yield', reason: 'plan_complete' };
      },
      onAbort(r) {
        aborted.push(`plan:${r}`);
      },
      snapshot: () => makeSnap(planId, 'plan'),
    };

    stack.push(todo);
    stack.push(plan);

    // 1. First yield: Plan pushes ForceWrite -> ForceWrite immediately inspects & returns Continue!
    const r1 = await stack.resolveYield({ wrotePlan: false, asked: false }, {});
    expect(r1.action).toBe('continue');
    expect(r1.action === 'continue' && r1.reminder).toBe('Write the plan file first.');
    expect(stack.snapshots().map((s) => s.kind)).toEqual(['todo', 'plan', 'force_write']);

    // 2. prepareInference walks outside -> inside: todo -> plan -> force_write
    const req = stack.prepareInference({ trace: [] }, {});
    expect(req.trace).toEqual(['todo', 'plan', 'force_write']);

    // 3. Second yield with wrotePlan=true: ForceWrite returns Done (pop!) -> offers same yield back to Plan -> Plan yields (Todo never reached!)
    order.length = 0;
    const r2 = await stack.resolveYield({ wrotePlan: true, asked: true }, {});
    expect(order).toEqual(['force_write', 'plan']);
    expect(r2).toEqual({ action: 'yield', directorId: planId, directorKind: 'plan', reason: 'plan_complete' });
    expect(stack.snapshots().map((s) => s.kind)).toEqual(['todo', 'plan']);

    // 4. popById unwinds target + children top-down
    stack.popById(todoId, 'rewind');
    expect(aborted).toEqual(['plan:rewind', 'todo:rewind']);
    expect(stack.isEmpty()).toBe(true);
  });
});

describe('Phase A — Session-Level Pi Directors (ForceTool, KpAdjudication, WidgetQuality, PuppetIcGuard)', () => {
  test('ForceToolDirector & KpAdjudicationDirector compose cleanly on the same stack', async () => {
    const stack = new DirectorStack<SessionDirectorContext, SessionYieldTurn, Record<string, unknown>>();
    const ctx: SessionDirectorContext = { projectId: 'p1', projectDir: '/tmp' };

    stack.push(
      createForceToolDirector({
        toolName: 'post_table_message',
        channelId: 'main',
        until: (t) => t.postedMessageIds.length > 0,
        reminder: 'Call post_table_message now.',
        maxRetries: 1,
      })
    );
    stack.push(
      createKpAdjudicationDirector({
        channelId: 'main',
        rollSummary: '调查员一号 · 侦查',
        maxRetries: 1,
      })
    );

    const silentTurn: SessionYieldTurn = {
      agentId: 'kp-core',
      agentKind: 'kp',
      channelId: 'main',
      postedMessageIds: [],
      calledTools: ['kp_dice'],
      mutatedRelPaths: [],
      lastAssistantText: '默默思考中',
    };

    // Topmost KpAdjudication catches silent yield first
    const y1 = await stack.resolveYield(silentTurn, ctx);
    expect(y1.action).toBe('continue');
    expect(y1.action === 'continue' && y1.directorKind).toBe('kp_adjudication');

    // Once KP posts the ruling, BOTH KpAdjudication AND ForceTool pop via Done and yield cleanly!
    const postedTurn: SessionYieldTurn = {
      ...silentTurn,
      postedMessageIds: ['ooc-1'],
    };
    const y2 = await stack.resolveYield(postedTurn, ctx);
    expect(y2.action).toBe('yield');
    expect(stack.isEmpty()).toBe(true);
  });

  test('WidgetQualityDirector rejects missing title / missing postMessage bridge and passes once fixed', async () => {
    const { projectDir, projectId } = createTempProject();
    const stack = new DirectorStack<SessionDirectorContext, SessionYieldTurn, Record<string, unknown>>();
    const relPath = 'widgets/test-panel.html';
    const absPath = path.join(projectDir, relPath);

    // Write defective widget (interactive button, no <title>, no postMessage)
    fs.writeFileSync(absPath, '<div><button id="go">Scan</button></div>', 'utf8');

    stack.push(createWidgetQualityDirector({ widgetRelPath: relPath, maxRetries: 1 }));
    const turn: SessionYieldTurn = {
      agentId: 'kp-core',
      agentKind: 'kp',
      channelId: 'main',
      postedMessageIds: ['m1'],
      calledTools: ['write'],
      mutatedRelPaths: [relPath],
      lastAssistantText: '',
    };

    const first = await stack.resolveYield(turn, { projectId, projectDir });
    expect(first.action).toBe('continue');
    expect(first.action === 'continue' && first.reminder).toContain('postMessage');
    expect(first.action === 'continue' && first.reminder).toContain('<title>');

    // Repair widget on disk -> next candidate yield passes & pops!
    fs.writeFileSync(
      absPath,
      '<!doctype html><html><head><title>频谱扫描仪</title></head><body><button onclick="window.parent.postMessage({source:\'tttrpge-widget\',widgetId:\'test-panel\',action:\'scan\',payload:{}},\'*\')">Scan</button></body></html>',
      'utf8'
    );
    const second = await stack.resolveYield(turn, { projectId, projectDir });
    expect(second.action).toBe('yield');
    expect(stack.isEmpty()).toBe(true);
  });

  test('PuppetIcGuardDirector intercepts OOC draft, marks rewritten, and yields on clean second draft', async () => {
    let rewritten = false;
    const stack = new DirectorStack<{ projectId: string }, { puppetId: string; puppetName: string; draftText: string; markGuardrailRewritten: () => void }, Record<string, unknown>>();
    stack.push(
      createPuppetIcGuardDirector({
        puppetName: '调查员一号',
        auditDraft: async (text) =>
          text.includes('d100')
            ? { pass: false, reason: '包含 OOC 骰子术语', engineUsed: 'test' }
            : { pass: true, engineUsed: 'test' },
        maxRetries: 1,
      })
    );

    const r1 = await stack.resolveYield(
      {
        puppetId: 'puppet-pc-1',
        puppetName: '调查员一号',
        draftText: '调查员一号觉得自己刚才 d100 检定失败了。',
        markGuardrailRewritten: () => {
          rewritten = true;
        },
      },
      { projectId: 'p1' }
    );
    expect(r1.action).toBe('continue');
    expect(rewritten).toBe(true);

    const r2 = await stack.resolveYield(
      {
        puppetId: 'puppet-pc-1',
        puppetName: '调查员一号',
        draftText: '调查员一号皱紧眉头，雨滴顺着帽檐滑落，他没有看清铭牌上的字迹。',
        markGuardrailRewritten: () => {},
      },
      { projectId: 'p1' }
    );
    expect(r2.action).toBe('yield');
    expect(stack.isEmpty()).toBe(true);
  });
});

describe('Phase B — CampaignDirectorService (Macro-Loop Composition, PendingCheck Pause & Checkpoint Rewind)', () => {
  test('PendingCheck pauses FreeChat, stays alive after FreeChat finishes, auto-pops on DiceMaiden resolve, and survives checkpoint rewind', async () => {
    const { pm, store, projectId } = createTempProject();
    const broadcasts: CampaignSnapshot[] = [];
    const abortedChannels: string[] = [];

    const mockRealtime = {
      broadcastCampaign: (camp: CampaignSnapshot) => broadcasts.push(structuredClone(camp)),
      broadcastAgentActivity: () => {},
    } as unknown as RealtimeHub;

    const campaignDirector = new CampaignDirectorService({
      projects: pm,
      realtime: mockRealtime,
      onAbortChannel: (_pid, chId) => {
        abortedChannels.push(chId);
      },
    });

    const mockPiHub = {
      injectTableMessageToPeers: async () => {},
    } as unknown as PiSessionHub;

    const diceMaiden = new DiceMaidenService({
      projects: pm,
      realtime: mockRealtime,
      getPiHub: () => mockPiHub,
      onPendingCheckResolved: (pid, msgId) => {
        campaignDirector.resolvePendingCheck(pid, msgId);
      },
    });

    // 1. Start FreeChat Director on stack
    const freeFrame = campaignDirector.pushFreeChat(projectId, {
      channelId: 'main',
      maxSteps: 3,
    });
    expect(campaignDirector.getStackSnapshots(projectId).map((f) => f.kind)).toEqual(['free_chat']);

    // While no blocking frame is above it and step < maxSteps, FreeChat may continue
    const gateBefore = await campaignDirector.shouldYieldFrame(projectId, freeFrame.id, {
      step: 1,
      maxSteps: 3,
    });
    expect(gateBefore.shouldYield).toBe(false);

    // 2. KP issues a pending check mid-FreeChat -> pushes PendingCheck on top!
    const camp = store.load();
    const pendingMsgId = 'ooc-pending-check-1';
    camp.tableMessages.push({
      id: pendingMsgId,
      channel: 'main',
      authorId: 'kp-core',
      authorName: 'KP',
      authorKind: 'kp',
      timestamp: '16:45',
      body: '请同伴角色过侦查检定',
      roll: {
        id: 'roll-1',
        actorName: '同伴角色',
        skill: '侦查',
        expression: '1d100',
        target: 65,
        ruleDirection: 'lte',
        pending: true,
        reason: '观察门缝',
      },
    });
    store.save(camp);

    campaignDirector.pushPendingCheck(projectId, {
      messageId: pendingMsgId,
      channelId: 'main',
      actorName: '同伴角色',
      skill: '侦查',
    });
    expect(campaignDirector.getStackSnapshots(projectId).map((f) => f.kind)).toEqual([
      'free_chat',
      'pending_check',
    ]);

    // 3. FreeChat checks gate -> IMMEDIATELY yields because `pending_check` is stacked above it!
    const gateBlocked = await campaignDirector.shouldYieldFrame(projectId, freeFrame.id, {
      step: 1,
      maxSteps: 3,
    });
    expect(gateBlocked.shouldYield).toBe(true);
    expect(gateBlocked.reason).toBe('blocked_by_pending_check');

    // 4. FreeChat calls finishFrame -> removes ONLY `free_chat`, leaving `pending_check` alive!
    campaignDirector.finishFrame(projectId, freeFrame.id);
    expect(campaignDirector.getStackSnapshots(projectId).map((f) => f.kind)).toEqual(['pending_check']);
    expect(store.load().directorStack?.map((f) => f.kind)).toEqual(['pending_check']);

    // 5. Save a checkpoint while `pending_check` is active on the stack
    const ckpt = store.saveCheckpoint(store.load(), '检定前存档');

    // 6. DiceMaiden resolves the pending check -> automatically pops `pending_check`!
    await diceMaiden.issueAuthoritativeRoll({
      projectId,
      channelId: 'main',
      actorName: '同伴角色',
      skill: '侦查',
      expression: '1d100',
      target: 65,
      requestedBy: 'AI 队友',
      pendingMessageId: pendingMsgId,
    });
    expect(campaignDirector.getStackSnapshots(projectId)).toEqual([]);
    expect(store.load().directorStack).toEqual([]);

    // 7. Rewind to checkpoint + rehydrate -> `pending_check` Director is cleanly restored!
    const restored = store.restoreCheckpoint(ckpt.id)!;
    const rehydrated = campaignDirector.rehydrateProject(projectId, restored);
    const restoredPending = rehydrated.find(
      (f) => f.kind === 'pending_check' && f.meta?.messageId === pendingMsgId
    );
    expect(restoredPending).toBeDefined();
    const baselineCount = rehydrated.length;

    // 8. Push stage_beat + free_chat, then popFrame unwinds target + aborts channel cleanly
    const f2 = campaignDirector.pushFreeChat(projectId, { channelId: 'main', maxSteps: 3 });
    campaignDirector.pushStageBeat(projectId, { channelId: 'main', maxSteps: 2 });
    const unwound = await campaignDirector.popFrame(projectId, f2.id, 'user_stop');
    expect(unwound.popped.map((f) => f.kind)).toEqual(['free_chat', 'stage_beat']);
    expect(abortedChannels).toContain('main');
    expect(campaignDirector.isFrameAborted(f2.id)).toBe(true);
    expect(unwound.remaining.length).toBe(baselineCount);
    expect(unwound.remaining.some((f) => f.meta?.messageId === pendingMsgId)).toBe(true);
  });
});
