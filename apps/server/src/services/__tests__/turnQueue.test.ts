import { afterEach, describe, expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initCampaignDirectory, ProjectManager } from '../../db/projectManager';
import type { PiPuppetHub } from '../../engine/piPuppetHub';
import type { PiSessionHub } from '../../engine/piSessionHub';
import { handleTableRoutes } from '../../routes/tableRoutes';
import type { CampaignDirectorService } from '../campaignDirectorService';
import type { ServerContext } from '../context';
import type { DiceMaidenService } from '../diceMaidenService';
import type { ModelCatalogService } from '../modelCatalogService';
import type { PiObservatoryService } from '../piObservatoryService';
import type { ProjectWatcherService } from '../projectWatcher';
import type { RealtimeHub } from '../realtimeHub';
import type { StageOrchestrator } from '../stageOrchestrator';
import type { StickerService } from '../stickerService';
import type { TableOrchestrator } from '../tableOrchestrator';
import { createTurnQueue } from '../turnQueue';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('createTurnQueue', () => {
  test('runs jobs for the same campaign strictly serially while running distinct campaigns concurrently', async () => {
    const queue = createTurnQueue(() => {});
    const events: string[] = [];
    let releaseA1!: () => void;
    const gateA1 = new Promise<void>((r) => {
      releaseA1 = r;
    });

    const pA1 = queue.enqueue('camp-a', 'a1', async () => {
      events.push('a1:start');
      await gateA1;
      events.push('a1:end');
    });
    const pA2 = queue.enqueue('camp-a', 'a2', async () => {
      events.push('a2:start');
      events.push('a2:end');
    });
    const pB1 = queue.enqueue('camp-b', 'b1', async () => {
      events.push('b1:start');
      events.push('b1:end');
    });

    expect(queue.pending('camp-a')).toBe(2);
    await pB1;
    // b1 finishes while a1 is blocked, and a2 must NOT have started yet
    expect(events).toEqual(['a1:start', 'b1:start', 'b1:end']);

    releaseA1();
    await Promise.all([pA1, pA2]);
    await queue.idle('camp-a');
    expect(events).toEqual(['a1:start', 'b1:start', 'b1:end', 'a1:end', 'a2:start', 'a2:end']);
    expect(queue.pending('camp-a')).toBe(0);
    expect(queue.pending('camp-b')).toBe(0);
  });

  test('isolates errors via onError and keeps subsequent queued jobs running', async () => {
    const reported: Array<{ id: string; label: string; msg: string }> = [];
    const queue = createTurnQueue((id, label, err) => {
      reported.push({ id, label, msg: (err as Error).message });
    });

    const ran: string[] = [];
    await queue.enqueue('camp-x', 'boom-job', async () => {
      ran.push('first');
      throw new Error('upstream 502');
    });
    await queue.enqueue('camp-x', 'next-job', async () => {
      ran.push('second');
    });
    await queue.idle('camp-x');

    expect(ran).toEqual(['first', 'second']);
    expect(reported).toEqual([{ id: 'camp-x', label: 'boom-job', msg: 'upstream 502' }]);
    expect(queue.pending('camp-x')).toBe(0);
  });
});

describe('tableRoutes background turnQueue integration', () => {
  test('/api/table/message and /api/table/retry return immediately with queued:true while AI work runs in the serial queue', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'trpg-queue-route-'));
    tempDirs.push(tmpRoot);
    initCampaignDirectory(tmpRoot, { title: '队列测试团', template: 'blank' });
    const pm = new ProjectManager({ projectDir: tmpRoot });
    const store = pm.getStore();
    const camp = store.load();
    const kp = camp.agents.find((a) => a.kind === 'kp')!;
    kp.llmConfig.mode = 'openai_live';
    kp.llmConfig.model = 'test-model';
    camp.tableMessages.push({
      id: 'ooc-retry-target',
      channel: 'main',
      authorId: kp.id,
      authorName: kp.name,
      authorKind: 'kp',
      timestamp: '10:00',
      body: '旧的失败回复',
      failed: true,
      retryContext: { promptText: '继续调查房间', responderId: kp.id },
    });
    store.save(camp);

    const queueErrors: unknown[] = [];
    const turns = createTurnQueue((_id, _label, err) => queueErrors.push(err));
    const broadcasts: number[] = [];

    let releaseReaction!: () => void;
    const reactionStarted = new Promise<void>((r) => {
      // resolved below inside mock
      void r;
    });
    let markReactionStarted!: () => void;
    const waitReactionStart = new Promise<void>((r) => {
      markReactionStarted = r;
    });
    const reactionGate = new Promise<void>((r) => {
      releaseReaction = r;
    });
    void reactionStarted;

    let retryTurnCalls = 0;

    const ctx: ServerContext = {
      projects: pm,
      realtime: {
        broadcastCampaign: () => broadcasts.push(Date.now()),
        broadcastAgentActivity: () => {},
      } as unknown as RealtimeHub,
      projectWatcher: {} as ProjectWatcherService,
      campaignDirector: {} as CampaignDirectorService,
      stickers: {} as StickerService,
      diceMaiden: {} as DiceMaidenService,
      piPuppetHub: {} as PiPuppetHub,
      piHub: {
        injectTableMessageToPeers: async () => {},
        runAgentTurn: async () => {
          retryTurnCalls += 1;
          return { postedMessageIds: [], failed: false };
        },
      } as unknown as PiSessionHub,
      stage: {} as StageOrchestrator,
      table: {
        runTableMessageReactions: async () => {
          markReactionStarted();
          await reactionGate;
        },
      } as unknown as TableOrchestrator,
      modelCatalog: {} as ModelCatalogService,
      piObservatory: {} as PiObservatoryService,
      turns,
      paths: { repoRoot: tmpRoot, builtinStickersDir: tmpRoot, webDistDir: tmpRoot },
    };

    // 1. POST /api/table/message returns right away while reactionGate is still locked!
    const msgReq = new Request('http://127.0.0.1:3490/api/table/message?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '@KP 推开木门查看仓库内部',
        channel: 'main',
        asRole: 'human_pl',
      }),
    });
    const msgRes = await handleTableRoutes(msgReq, new URL(msgReq.url), ctx);
    expect(msgRes?.status).toBe(200);
    const msgJson = (await msgRes!.json()) as {
      queued?: boolean;
      campaign: { tableMessages: Array<{ body: string }> };
    };
    expect(msgJson.queued).toBe(true);
    expect(msgJson.campaign.tableMessages.some((m) => m.body === '@KP 推开木门查看仓库内部')).toBe(true);

    await waitReactionStart;
    expect(turns.pending(camp.id)).toBe(1);

    // 2. POST /api/table/retry while #1 is still in progress: removes failed card immediately and queues behind #1!
    const retryReq = new Request('http://127.0.0.1:3490/api/table/retry?role=human_pl', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messageId: 'ooc-retry-target' }),
    });
    const retryRes = await handleTableRoutes(retryReq, new URL(retryReq.url), ctx);
    expect(retryRes?.status).toBe(200);
    const retryJson = (await retryRes!.json()) as {
      queued?: boolean;
      campaign: { tableMessages: Array<{ id: string }> };
    };
    expect(retryJson.queued).toBe(true);
    expect(retryJson.campaign.tableMessages.some((m) => m.id === 'ooc-retry-target')).toBe(false);
    // Must not execute retry runAgentTurn before reactionGate finishes
    expect(retryTurnCalls).toBe(0);
    expect(turns.pending(camp.id)).toBe(2);

    // Unblock reaction -> queued retry runs cleanly afterwards
    releaseReaction();
    await turns.idle(camp.id);
    expect(retryTurnCalls).toBe(1);
    expect(queueErrors).toHaveLength(0);
    expect(turns.pending(camp.id)).toBe(0);
  });
});
