import { isRecord } from "../config/is-record.js";
import { createClassifierBackend, type ClassifierPort } from "./backends.js";
import { createHttpSystemOneBackend } from "./systemone.js";
import { createTextBridgeBackend, type TextCompletePort } from "./text-bridge.js";
import { readPiTodoState, UNKNOWN_TODO } from "./todo-state.js";
import type {
  DecisionBackend,
  DecisionHost,
  DecisionModelRef,
  HostKind,
  TodoState,
} from "./types.js";
import type { SystemOneConfig } from "../types.js";

/** Structural view of Pi 1.7.0's ModelRegistry surface. */
export interface HostRegistryLike {
  find?(provider: string, modelId: string): unknown;
  findOfType?(type: string, provider: string, modelId: string): unknown;
  getModelOfType?(type: string, provider: string, modelId: string): unknown;
  complete?(model: unknown, context: unknown, options?: unknown): Promise<unknown>;
  stream?(model: unknown, context: unknown, options?: unknown): unknown;
  streamSimple?(model: unknown, context: unknown, options?: unknown): unknown;
  classify?(model: unknown, context: unknown, options?: unknown): Promise<unknown>;
}

/** The Pi extension context fields the decision adapter reads. */
export interface DecisionHostContext {
  cwd?: string;
  sessionId?: string;
  model?: unknown;
  modelRegistry?: unknown;
  sessionManager?: unknown;
}

export function hostModelRef(model: unknown): DecisionModelRef | undefined {
  if (!isRecord(model)) return undefined;
  const provider = typeof model.provider === "string" ? model.provider : undefined;
  const modelId = typeof model.id === "string" ? model.id : undefined;
  return provider && modelId ? { provider, modelId } : undefined;
}

export function modelContextWindowOf(model: unknown): number | undefined {
  if (!isRecord(model)) return undefined;
  const reported = model.contextWindow;
  return typeof reported === "number" && Number.isFinite(reported) && reported > 0
    ? reported
    : undefined;
}

export function detectHostKind(ctx: DecisionHostContext | undefined): HostKind {
  return ctx?.modelRegistry ? "pi" : "unknown";
}

export interface RuntimeDecisionHostOptions {
  ctx?: DecisionHostContext;
  sessionId?: string;
  getSystemOne?: () => SystemOneConfig | undefined;
}

export function degradedDecisionHost(kind: HostKind = "unknown"): DecisionHost {
  return {
    kind,
    roles: false,
    resolveRole: () => undefined,
    sessionModel: () => undefined,
    modelContextWindow: () => undefined,
    backends: () => [],
  };
}

export function readDecisionTodoState(entries: () => readonly unknown[]): TodoState {
  try {
    return readPiTodoState(entries());
  } catch {
    return UNKNOWN_TODO;
  }
}

export async function createRuntimeDecisionHost(
  options: RuntimeDecisionHostOptions = {},
): Promise<DecisionHost> {
  const ctx = options.ctx;
  if (!ctx?.modelRegistry && !options.getSystemOne?.()?.enabled) {
    return degradedDecisionHost();
  }
  return createPiHost(ctx ?? {}, options.getSystemOne);
}

function createPiHost(
  ctx: DecisionHostContext,
  getSystemOne?: () => SystemOneConfig | undefined,
): DecisionHost {
  const registry = (ctx.modelRegistry ?? {}) as HostRegistryLike;
  return {
    kind: "pi",
    roles: false,
    resolveRole: () => undefined,
    sessionModel: () => hostModelRef(ctx.model),
    modelContextWindow: (ref) => modelContextWindowOf(findPiModel(registry, ref)),
    backends(ref) {
      const label = `${ref.provider}/${ref.modelId}`;
      const rungs: DecisionBackend[] = [];

      // 1. Native Pi 1.7.0 classifier model if registered in ModelRegistry
      const classifierModel = findPiClassifierModel(registry, ref);
      if (classifierModel && typeof registry.classify === "function") {
        rungs.push(
          createClassifierBackend({
            classify: piClassifierPort(registry, classifierModel),
            label: `classify/${label}`,
          }),
        );
      }

      // 2. Chat model text-bridge fallback via Pi 1.7.0 `registry.complete` / `streamSimple`
      const chatModel = findPiModel(registry, ref);
      if (chatModel) {
        const complete = piCompletePort(registry, chatModel);
        if (complete) rungs.push(createTextBridgeBackend(complete, { label: `bridge/${label}` }));
      }

      // 3. System One HTTP transport rung (placed ahead of text bridge; works even without a matching chat model)
      return withSystemOneRung(rungs, getSystemOne?.());
    },
  };
}

function withSystemOneRung(
  rungs: DecisionBackend[],
  systemOne: SystemOneConfig | undefined,
): DecisionBackend[] {
  if (!systemOne?.enabled) return rungs;
  const apiKey =
    systemOne.apiKey ||
    (systemOne.apiKeyEnvVar ? process.env[systemOne.apiKeyEnvVar] : undefined);
  const rung = createHttpSystemOneBackend(
    {
      baseUrl: systemOne.baseUrl,
      ...(systemOne.model ? { model: systemOne.model } : {}),
      ...(apiKey ? { apiKey } : {}),
    },
    `systemone/${systemOne.model || "default"}`,
  );
  const bridgeIndex = rungs.findIndex((existing) => existing.kind === "text");
  if (bridgeIndex < 0) {
    rungs.push(rung);
    return rungs;
  }
  return [...rungs.slice(0, bridgeIndex), rung, ...rungs.slice(bridgeIndex)];
}

function findPiModel(registry: HostRegistryLike, ref: DecisionModelRef): unknown {
  try {
    return registry.find?.(ref.provider, ref.modelId);
  } catch {
    return undefined;
  }
}

function findPiClassifierModel(registry: HostRegistryLike, ref: DecisionModelRef): unknown {
  try {
    return (
      registry.findOfType?.("classifier", ref.provider, ref.modelId) ??
      registry.getModelOfType?.("classifier", ref.provider, ref.modelId)
    );
  } catch {
    return undefined;
  }
}

function piCompletePort(registry: HostRegistryLike, model: unknown): TextCompletePort | undefined {
  if (typeof registry.complete === "function") {
    return async (input) => {
      const message = await registry.complete!(
        model,
        {
          systemPrompt: input.system,
          messages: [{ role: "user", content: input.user, timestamp: Date.now() }],
        },
        {
          ...(input.maxTokens && input.maxTokens > 0 ? { maxTokens: input.maxTokens } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        },
      );
      return assistantText(message) ?? "";
    };
  }
  const streamFn =
    typeof registry.streamSimple === "function"
      ? registry.streamSimple.bind(registry)
      : typeof registry.stream === "function"
        ? registry.stream.bind(registry)
        : undefined;
  if (streamFn) {
    return async (input) => {
      const stream = streamFn(
        model,
        {
          systemPrompt: input.system,
          messages: [{ role: "user", content: input.user, timestamp: Date.now() }],
        },
        {
          ...(input.maxTokens && input.maxTokens > 0 ? { maxTokens: input.maxTokens } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        },
      );
      if (!isRecord(stream)) return "";
      const result = stream.result;
      const message =
        typeof result === "function" ? await (result.call(stream) as Promise<unknown>) : stream;
      return assistantText(message) ?? "";
    };
  }
  return undefined;
}

function piClassifierPort(registry: HostRegistryLike, model: unknown): ClassifierPort {
  return (input) =>
    registry.classify!(
      model,
      {
        state: input.state,
        questions: Object.fromEntries(
          input.questions.map((question) => [
            question.id,
            { type: "bool", instructions: question.instructions },
          ]),
        ),
      },
      {
        ...(input.maxTokens && input.maxTokens > 0 ? { maxTokens: input.maxTokens } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
      },
    );
}

function assistantText(message: unknown): string | undefined {
  if (!isRecord(message)) return undefined;
  const content = message.content;
  if (typeof content === "string") return content.trim() || undefined;
  if (!Array.isArray(content)) return undefined;
  const parts = content.flatMap((block) =>
    isRecord(block) && typeof block.text === "string" && block.text.trim()
      ? [block.text.trim()]
      : [],
  );
  return parts.length > 0 ? parts.join("\n") : undefined;
}
