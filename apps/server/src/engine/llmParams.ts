import type { LLMProtocolKnobs, ModelApiProtocol } from '../types';
import { normalizeProviderBaseUrl } from './providerProtocol';
import {
  PROTOCOL_REQUIRED_MAX_TOKENS_FALLBACK,
  resolveUpstreamModelLimits,
} from './upstreamModelLimits';

function getExplicitMaxTokens(knobs: LLMProtocolKnobs | undefined): number | undefined {
  if (typeof knobs?.maxTokens === 'number' && Number.isFinite(knobs.maxTokens) && knobs.maxTokens > 0) {
    return Math.round(knobs.maxTokens);
  }
  return undefined;
}

/**
 * Applies per-model sampling, output token, and protocol-specific knobs
 * (reasoning_effort, verbosity, chat_template_kwargs.enable_thinking, extraBodyJson)
 * onto an OpenAI-compatible chat completion payload.
 *
 * By default (when `knobs.maxTokens` is unset or <= 0), omits `max_tokens` / `max_completion_tokens`
 * so the upstream provider & model use their own native defaults without arbitrary local caps.
 */
export function buildProtocolPayload(
  basePayload: Record<string, unknown>,
  knobs: LLMProtocolKnobs | undefined,
  defaultMaxTokens?: number,
  includeProtocolExtensions = false
): { payload: Record<string, unknown>; hasExtensions: boolean } {
  const payload: Record<string, unknown> = { ...basePayload };
  const explicitMaxTokens = getExplicitMaxTokens(knobs);
  if (explicitMaxTokens !== undefined) {
    payload.max_tokens = explicitMaxTokens;
  } else if (knobs?.maxTokens === 0) {
    delete payload.max_tokens;
    delete payload.max_completion_tokens;
  } else if (typeof defaultMaxTokens === 'number' && Number.isFinite(defaultMaxTokens) && defaultMaxTokens > 0) {
    payload.max_tokens = Math.round(defaultMaxTokens);
  } else {
    delete payload.max_tokens;
    delete payload.max_completion_tokens;
  }

  if (typeof knobs?.topP === 'number' && Number.isFinite(knobs.topP) && knobs.topP > 0 && knobs.topP <= 1) {
    payload.top_p = knobs.topP;
  }
  if (
    typeof knobs?.presencePenalty === 'number' &&
    Number.isFinite(knobs.presencePenalty) &&
    knobs.presencePenalty !== 0
  ) {
    payload.presence_penalty = Math.max(-2, Math.min(2, knobs.presencePenalty));
  }
  if (
    typeof knobs?.frequencyPenalty === 'number' &&
    Number.isFinite(knobs.frequencyPenalty) &&
    knobs.frequencyPenalty !== 0
  ) {
    payload.frequency_penalty = Math.max(-2, Math.min(2, knobs.frequencyPenalty));
  }

  let hasExtensions = false;
  if (includeProtocolExtensions && knobs) {
    if (knobs.reasoningEffort && knobs.reasoningEffort !== 'default') {
      payload.reasoning_effort = knobs.reasoningEffort;
      hasExtensions = true;
    }
    if (knobs.verbosity && knobs.verbosity !== 'default') {
      payload.verbosity = knobs.verbosity;
      hasExtensions = true;
    }
    if (knobs.enableThinking && knobs.enableThinking !== 'default') {
      payload.chat_template_kwargs = {
        ...((payload.chat_template_kwargs as Record<string, unknown> | undefined) || {}),
        enable_thinking: knobs.enableThinking === 'on',
      };
      hasExtensions = true;
    }
    if (knobs.extraBodyJson && knobs.extraBodyJson.trim()) {
      try {
        const parsed = JSON.parse(knobs.extraBodyJson.trim()) as Record<string, unknown>;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (k === 'messages' || k === 'model' || k === 'stream') continue;
            payload[k] = v;
          }
          hasExtensions = true;
        }
      } catch {
        // ignore invalid user JSON
      }
    }
  }

  return { payload, hasExtensions };
}

/**
 * Shared Pi `before_provider_request` payload patcher reused by both
 * PiSessionHub (OOC Agents) and PiPuppetHub (IC Puppets).
 *
 * When the user has NOT explicitly configured a positive `knobs.maxTokens`, strips
 * Pi-synthesized `max_tokens` / `max_completion_tokens` / `max_output_tokens` on OpenAI-family
 * protocols so upstream models use their native default limits instead of local hardcoded caps.
 * (Anthropic `/v1/messages` requires `max_tokens` by protocol, so Pi's resolved upstream value is kept.)
 */
export function applyProviderRequestKnobs(
  payload: Record<string, unknown>,
  knobs: LLMProtocolKnobs | undefined,
  activeApi?: string
): void {
  const explicitMaxTokens = getExplicitMaxTokens(knobs);
  if (activeApi !== 'anthropic-messages') {
    if (explicitMaxTokens === undefined) {
      delete payload.max_tokens;
      delete payload.max_completion_tokens;
      delete payload.max_output_tokens;
    }
    if (!knobs) return;
    if (typeof knobs.presencePenalty === 'number' && knobs.presencePenalty !== 0) {
      payload.presence_penalty = knobs.presencePenalty;
    }
    if (typeof knobs.frequencyPenalty === 'number' && knobs.frequencyPenalty !== 0) {
      payload.frequency_penalty = knobs.frequencyPenalty;
    }
    if (knobs.verbosity && knobs.verbosity !== 'default') {
      payload.verbosity = knobs.verbosity;
    }
    if (knobs.enableThinking && knobs.enableThinking !== 'default') {
      payload.chat_template_kwargs = {
        ...((payload.chat_template_kwargs as Record<string, unknown> | undefined) || {}),
        enable_thinking: knobs.enableThinking === 'on',
      };
    }
  } else if (!knobs) {
    return;
  }
  if (knobs.extraBodyJson?.trim()) {
    try {
      const extra = JSON.parse(knobs.extraBodyJson.trim()) as Record<string, unknown>;
      if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
        for (const [k, v] of Object.entries(extra)) {
          if (k === 'messages' || k === 'model' || k === 'stream') continue;
          payload[k] = v;
        }
      }
    } catch {
      // ignore invalid extraBodyJson
    }
  }
}

function stripThinkBlocks(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/gi, '')
    .trim();
}

/**
 * Multi-protocol single-turn completion helper supporting:
 * - `openai-completions` (`POST {base}/chat/completions`)
 * - `openai-responses` (`POST {base}/responses`)
 * - `anthropic-messages` (`POST {base}/v1/messages`)
 */
export async function callSingleTurnCompletion(params: {
  api: ModelApiProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  temperature?: number;
  knobs?: LLMProtocolKnobs;
  defaultMaxTokens?: number;
  timeoutMs?: number;
}): Promise<{ ok: boolean; text: string; modelUsed: string; error?: string }> {
  const {
    api,
    baseUrl,
    apiKey,
    model,
    systemPrompt,
    userPrompt,
    temperature = 0.8,
    knobs,
    defaultMaxTokens,
    timeoutMs = 90000,
  } = params;

  const normalizedBase = normalizeProviderBaseUrl(baseUrl, api);
  if (!normalizedBase || !model) {
    return { ok: false, text: '', modelUsed: model, error: 'missing baseUrl or model' };
  }

  const explicitMaxTokens = getExplicitMaxTokens(knobs);

  try {
    if (api === 'anthropic-messages') {
      const endpoint = `${normalizedBase}/v1/messages`;
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
      };
      if (apiKey) headers['x-api-key'] = apiKey;
      const resolvedLimits =
        explicitMaxTokens === undefined
          ? await resolveUpstreamModelLimits({
              modelId: model,
              baseUrl,
              apiKey,
              api,
              knobs,
            })
          : undefined;
      const maxTokens =
        explicitMaxTokens ??
        (typeof defaultMaxTokens === 'number' && defaultMaxTokens > 0
          ? Math.round(defaultMaxTokens)
          : undefined) ??
        resolvedLimits?.upstreamMaxOutputTokens ??
        PROTOCOL_REQUIRED_MAX_TOKENS_FALLBACK;
      const payload: Record<string, unknown> = {
        model,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
        max_tokens: maxTokens,
        temperature,
      };
      if (typeof knobs?.topP === 'number' && Number.isFinite(knobs.topP) && knobs.topP > 0 && knobs.topP <= 1) {
        payload.top_p = knobs.topP;
      }
      applyProviderRequestKnobs(payload, knobs, api);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        return { ok: false, text: '', modelUsed: model, error: `HTTP ${res.status}` };
      }
      const data = (await res.json()) as {
        model?: string;
        content?: Array<{ type?: string; text?: string }>;
      };
      const raw = (data.content || [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text || '')
        .join('\n');
      const text = stripThinkBlocks(raw);
      return { ok: Boolean(text), text, modelUsed: data.model || model };
    }

    if (api === 'openai-responses') {
      const endpoint = `${normalizedBase}/responses`;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const payload: Record<string, unknown> = {
        model,
        instructions: systemPrompt,
        input: userPrompt,
        temperature,
      };
      if (explicitMaxTokens !== undefined) {
        payload.max_output_tokens = explicitMaxTokens;
      } else if (
        knobs?.maxTokens !== 0 &&
        typeof defaultMaxTokens === 'number' &&
        Number.isFinite(defaultMaxTokens) &&
        defaultMaxTokens > 0
      ) {
        payload.max_output_tokens = Math.round(defaultMaxTokens);
      }
      if (typeof knobs?.topP === 'number' && Number.isFinite(knobs.topP) && knobs.topP > 0 && knobs.topP <= 1) {
        payload.top_p = knobs.topP;
      }
      if (knobs?.reasoningEffort && knobs.reasoningEffort !== 'default') {
        payload.reasoning = { effort: knobs.reasoningEffort };
      }
      if (knobs?.extraBodyJson?.trim()) {
        try {
          const extra = JSON.parse(knobs.extraBodyJson.trim()) as Record<string, unknown>;
          if (extra && typeof extra === 'object' && !Array.isArray(extra)) {
            for (const [k, v] of Object.entries(extra)) {
              if (k === 'input' || k === 'model' || k === 'stream') continue;
              payload[k] = v;
            }
          }
        } catch {
          // ignore
        }
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        return { ok: false, text: '', modelUsed: model, error: `HTTP ${res.status}` };
      }
      const data = (await res.json()) as {
        model?: string;
        output_text?: string;
        output?: Array<{
          type?: string;
          content?: Array<{ type?: string; text?: string }>;
        }>;
      };
      const raw =
        typeof data.output_text === 'string' && data.output_text.trim()
          ? data.output_text
          : (data.output || [])
              .flatMap((item) => item.content || [])
              .filter((c) => typeof c.text === 'string')
              .map((c) => c.text || '')
              .join('\n');
      const text = stripThinkBlocks(raw);
      return { ok: Boolean(text), text, modelUsed: data.model || model };
    }

    // Default: openai-completions
    const endpoint = `${normalizedBase}/chat/completions`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
    const { payload } = buildProtocolPayload(
      {
        model,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature,
      },
      knobs,
      defaultMaxTokens,
      false
    );
    const res = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ok: false, text: '', modelUsed: model, error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = stripThinkBlocks(data.choices?.[0]?.message?.content || '');
    return { ok: Boolean(text), text, modelUsed: data.model || model };
  } catch (err) {
    return { ok: false, text: '', modelUsed: model, error: String(err) };
  }
}

/**
 * Trims a context text block cleanly to fit within the configured character budget.
 */
export function clampTextBudget(text: string, maxChars?: number): string {
  if (!maxChars || !Number.isFinite(maxChars) || maxChars < 500) return text;
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n...[已按该模型上下文上限 ${maxChars} 字自动裁剪]`;
}
