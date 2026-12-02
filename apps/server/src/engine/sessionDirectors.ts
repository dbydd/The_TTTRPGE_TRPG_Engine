import fs from 'node:fs';
import path from 'node:path';
import type { DirectorFrameSnapshot } from '../types';
import {
  type Director,
  type DirectorDecision,
  makeDirectorId,
} from './directorStack';

/**
 * Turn summary presented to Session-level Directors inside Pi's `agent_before_settle` hook.
 */
export interface SessionYieldTurn {
  agentId: string;
  agentKind: 'kp' | 'ai_pl' | 'human_pl';
  channelId: string;
  postedMessageIds: readonly string[];
  calledTools: readonly string[];
  mutatedRelPaths: readonly string[];
  lastAssistantText: string;
}

export interface SessionDirectorContext {
  projectId: string;
  projectDir: string;
}

export type AgentSessionDirector = Director<
  SessionDirectorContext,
  SessionYieldTurn,
  Record<string, unknown>
>;

/**
 * Generic Playbook `ForceTool` Director (soft mode — provider-agnostic & KV-cache safe):
 * Keeps control across candidate yields until `until(turn)` succeeds or retries exhaust.
 */
export function createForceToolDirector(options: {
  toolName: string;
  label?: string;
  channelId?: string;
  until: (turn: SessionYieldTurn) => boolean;
  reminder: string;
  maxRetries?: number;
}): AgentSessionDirector {
  const id = makeDirectorId('force_tool');
  const maxRetries = Math.max(1, options.maxRetries ?? 1);
  const createdAt = new Date().toISOString();
  let attempts = 0;

  return {
    id,
    kind: 'force_tool',
    label: options.label || `强制调用 ${options.toolName}`,
    scope: 'session',
    createdAt,
    onYield(turn): DirectorDecision<SessionDirectorContext, SessionYieldTurn> {
      if (options.until(turn)) {
        return { type: 'done', carryYield: true, reason: 'satisfied' };
      }
      if (attempts < maxRetries) {
        attempts++;
        return {
          type: 'continue',
          reminder: options.reminder,
          customType: 'director_force_tool',
          details: { toolName: options.toolName, attempt: attempts, maxRetries },
        };
      }
      return {
        type: 'fail',
        error: `ForceTool(${options.toolName}) retries exhausted (${maxRetries})`,
        carryYield: true,
      };
    },
    snapshot(): DirectorFrameSnapshot {
      return {
        id,
        kind: 'force_tool',
        label: options.label || `强制调用 ${options.toolName}`,
        scope: 'session',
        status: 'active',
        channelId: options.channelId,
        step: attempts,
        maxSteps: maxRetries,
        detail: `等待调用 ${options.toolName}`,
        createdAt,
      };
    },
  };
}

/**
 * KP Adjudication Director:
 * Pushed automatically when KP runs `kp_dice(mode="roll")` in a turn.
 * Ensures KP doesn't silently settle after rolling without publishing the ruling via
 * `post_table_message` (or syncing stage via `kp_narrate`).
 */
export function createKpAdjudicationDirector(options: {
  channelId: string;
  rollSummary?: string;
  maxRetries?: number;
}): AgentSessionDirector {
  const id = makeDirectorId('kp_adjudication');
  const maxRetries = Math.max(1, options.maxRetries ?? 1);
  const createdAt = new Date().toISOString();
  let attempts = 0;

  return {
    id,
    kind: 'kp_adjudication',
    label: 'KP 骰娘裁决收口',
    scope: 'session',
    createdAt,
    onYield(turn): DirectorDecision<SessionDirectorContext, SessionYieldTurn> {
      const hasRulingPosted = turn.postedMessageIds.length > 0;
      const hasNarrated = turn.calledTools.includes('kp_narrate');
      if (hasRulingPosted || hasNarrated) {
        return { type: 'done', carryYield: true, reason: 'adjudicated' };
      }
      if (attempts < maxRetries) {
        attempts++;
        return {
          type: 'continue',
          reminder: `【Director 裁决收口提醒】你刚才已召唤权威骰娘出点${
            options.rollSummary ? `（${options.rollSummary}）` : ''
          }，但尚未向桌边公布裁决或同步戏内舞台。请严格遵照骰娘结论，调用 \`post_table_message(channelId="${
            options.channelId
          }", ...)\` 公布裁决（必要时先调 \`kp_narrate\` 同步舞台演出）后再结束本轮。`,
          customType: 'director_kp_adjudication',
          details: { attempt: attempts, maxRetries },
        };
      }
      return { type: 'done', carryYield: true, reason: 'max_retries_reached' };
    },
    snapshot(): DirectorFrameSnapshot {
      return {
        id,
        kind: 'kp_adjudication',
        label: 'KP 骰娘裁决收口',
        scope: 'session',
        status: 'active',
        channelId: options.channelId,
        step: attempts,
        maxSteps: maxRetries,
        detail: options.rollSummary || '等待公布骰娘裁决',
        createdAt,
      };
    },
  };
}

/**
 * Widget Quality Self-Check Director:
 * Pushed automatically when KP writes/edits `widgets/<id>.html`.
 * Validates basic HTML structure, `<title>`/heading, and `tttrpge-widget` postMessage bridge
 * before allowing KP to yield, giving KP one clean self-repair turn if anything is missing.
 */
export function createWidgetQualityDirector(options: {
  widgetRelPath: string;
  channelId?: string;
  maxRetries?: number;
}): AgentSessionDirector {
  const id = makeDirectorId('widget_quality');
  const maxRetries = Math.max(1, options.maxRetries ?? 1);
  const createdAt = new Date().toISOString();
  let attempts = 0;

  return {
    id,
    kind: 'widget_quality',
    label: `沙箱组件自检 · ${path.basename(options.widgetRelPath)}`,
    scope: 'session',
    createdAt,
    onYield(_turn, ctx): DirectorDecision<SessionDirectorContext, SessionYieldTurn> {
      const absPath = path.join(ctx.projectDir, options.widgetRelPath);
      if (!fs.existsSync(absPath)) {
        return { type: 'done', carryYield: true, reason: 'file_removed' };
      }

      const html = fs.readFileSync(absPath, 'utf8');
      const issues: string[] = [];
      if (html.trim().length < 30 || !/<(?:html|body|div|main|section|canvas|svg|style)/i.test(html)) {
        issues.push('缺少完整的 HTML 页面结构');
      }
      if (!/<title[^>]*>[\s\S]+?<\/title>/i.test(html) && !/<h[1-3][^>]*>[\s\S]+?<\/h[1-3]>/i.test(html)) {
        issues.push('缺少 <title> 或标题标签（热挂载画布将无法显示清晰标题）');
      }
      const hasInteractiveControls = /<(?:button|input|select|form)\b/i.test(html);
      if (hasInteractiveControls && !/postMessage/i.test(html)) {
        issues.push(
          '包含交互按钮/表单但未接入 window.parent.postMessage({ source: "tttrpge-widget", widgetId, action, payload }, "*") 宿主桥接'
        );
      }

      if (issues.length === 0) {
        return { type: 'done', carryYield: true, reason: 'widget_valid' };
      }

      if (attempts < maxRetries) {
        attempts++;
        return {
          type: 'continue',
          reminder: `【Director 沙箱组件自检未通过】你刚写入的 \`${options.widgetRelPath}\` 存在以下问题：\n- ${issues.join(
            '\n- '
          )}\n请用 \`edit\` 工具就地补齐上述内容（文件监听会自动热更新右侧画布），完成后再结束本轮。`,
          customType: 'director_widget_quality',
          details: { widgetRelPath: options.widgetRelPath, issues, attempt: attempts },
        };
      }
      return { type: 'done', carryYield: true, reason: 'widget_check_exhausted' };
    },
    snapshot(): DirectorFrameSnapshot {
      return {
        id,
        kind: 'widget_quality',
        label: `组件自检 · ${path.basename(options.widgetRelPath)}`,
        scope: 'session',
        status: 'active',
        channelId: options.channelId,
        step: attempts,
        maxSteps: maxRetries,
        detail: options.widgetRelPath,
        createdAt,
      };
    },
  };
}

/**
 * Puppet IC Guardrail Director (mounted on Puppet AgentSession `agent_before_settle`):
 * Intercepts OOC / L4 secret leaks BEFORE the puppet settles, natively continuing the Pi turn
 * with a clean IC rewrite instruction instead of post-hoc ad-hoc loops.
 */
export interface PuppetYieldTurn {
  puppetId: string;
  puppetName: string;
  draftText: string;
  markGuardrailRewritten: () => void;
}

export interface PuppetDirectorContext {
  projectId: string;
}

export type PuppetSessionDirector = Director<
  PuppetDirectorContext,
  PuppetYieldTurn,
  Record<string, unknown>
>;

export function createPuppetIcGuardDirector(options: {
  puppetName: string;
  auditDraft: (draftText: string) => Promise<{ pass: boolean; reason?: string; engineUsed: string }>;
  maxRetries?: number;
}): PuppetSessionDirector {
  const id = makeDirectorId('puppet_ic_guard');
  const maxRetries = Math.max(1, options.maxRetries ?? 1);
  const createdAt = new Date().toISOString();
  let attempts = 0;

  return {
    id,
    kind: 'puppet_ic_guard',
    label: `戏内一致性守卫 · ${options.puppetName}`,
    scope: 'session',
    createdAt,
    async onYield(turn): Promise<DirectorDecision<PuppetDirectorContext, PuppetYieldTurn>> {
      if (!turn.draftText.trim()) {
        return { type: 'done', carryYield: true, reason: 'empty_draft' };
      }
      const audit: { pass: boolean; reason?: string; engineUsed: string } = await options
        .auditDraft(turn.draftText)
        .catch(() => ({ pass: true, engineUsed: 'off' }));
      if (audit.pass) {
        return { type: 'done', carryYield: true, reason: 'ic_clean' };
      }
      if (attempts < maxRetries) {
        attempts++;
        turn.markGuardrailRewritten();
        return {
          type: 'continue',
          reminder: `[戏内一致性修正] 你上一条演出草稿触发了出戏检查（${
            audit.reason || '包含 OOC 或超游内容'
          }）。请立刻重写本幕，保持完全纯粹的第三人称文学描写与戏内台词，绝对不要提及任何骰子、数值、玩家、系统规则或角色不该知道的秘密。`,
          customType: 'ic_guardrail_rewrite',
          details: { reason: audit.reason, engineUsed: audit.engineUsed, attempt: attempts },
        };
      }
      return { type: 'done', carryYield: true, reason: 'ic_guard_exhausted' };
    },
    snapshot(): DirectorFrameSnapshot {
      return {
        id,
        kind: 'puppet_ic_guard',
        label: `戏内守卫 · ${options.puppetName}`,
        scope: 'session',
        status: 'active',
        step: attempts,
        maxSteps: maxRetries,
        detail: `审查「${options.puppetName}」纯戏内演出`,
        createdAt,
      };
    },
  };
}
