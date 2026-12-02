import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import { isAbortError } from "./client/timeout.js";
import type { HostPathsOptions } from "./config/paths.js";
import { registerCommands } from "./tui/commands.js";
import { createMemoryLifecycle } from "./lifecycle/memory-lifecycle.js";
import { createOperationCatalog } from "./operations/operation-catalog.js";
import { registerTools } from "./operations/tools.js";
import {
  createRuntimeDecisionHost,
  readDecisionTodoState,
  type DecisionHostContext,
} from "./decision/host.js";

export interface HindsightExtensionOptions {
  /** Explicit working directory for this agent instance (multi-agent headless hosts). */
  cwd?: string;
  /** Explicit per-agent config directory containing isolated `hindsight.json`. */
  agentDir?: string;
  /** When true, ignore `~/.pi/agent/hindsight.json` and `<cwd>/.pi/hindsight.json` so each agent stays strictly isolated. */
  ignoreHostGlobalConfig?: boolean;
}

function decisionHostContext(ctx: ExtensionContext): DecisionHostContext {
  return {
    ...(ctx.cwd ? { cwd: ctx.cwd } : {}),
    ...(ctx.model ? { model: ctx.model } : {}),
    ...(ctx.modelRegistry ? { modelRegistry: ctx.modelRegistry } : {}),
    ...(ctx.sessionManager ? { sessionManager: ctx.sessionManager } : {}),
  };
}

/**
 * Factory for embedding Pi Hindsight S1 Enhanced inside Pi SDK `AgentSession`s
 * (including multi-agent headless hosts with isolated per-agent memory banks).
 */
export function createHindsightExtension(
  options: HindsightExtensionOptions = {},
): ExtensionFactory {
  const pathOptions: HostPathsOptions | undefined =
    options.agentDir || options.ignoreHostGlobalConfig
      ? {
          ...(options.agentDir ? { agentDir: options.agentDir } : {}),
          ...(options.ignoreHostGlobalConfig ? { ignoreHostGlobalConfig: true } : {}),
        }
      : undefined;

  return function hindsightExtensionInstance(pi: ExtensionAPI) {
    let sessionId: string | undefined;
    let sessionCtx: ExtensionContext | undefined;
    const lifecycle = createMemoryLifecycle(
      options.cwd ?? process.cwd(),
      (event) => {
        pi.events.emit("hindsight:retrieval", { ...event, ...(sessionId ? { sessionId } : {}) });
      },
      {
        loadDecisionHost: () =>
          createRuntimeDecisionHost({
            ...(sessionCtx ? { ctx: decisionHostContext(sessionCtx) } : {}),
            ...(sessionId ? { sessionId } : {}),
            getSystemOne: () => lifecycle.getConfig().decision.systemOne,
          }),
        readTodo: () => readDecisionTodoState(() => sessionCtx?.sessionManager.getEntries() ?? []),
      },
      pathOptions,
    );
    const catalog = createOperationCatalog(lifecycle.deps);

    registerTools(pi, catalog);
    registerCommands(pi, catalog);

    pi.on("session_start", async (_event, ctx) => {
      try {
        sessionId = ctx.sessionManager.getSessionId();
      } catch {
        sessionId = undefined;
      }
      sessionCtx = ctx;
      await lifecycle.initialize(ctx);
    });

    pi.on("context", async (event, ctx) => {
      try {
        return await lifecycle.recall(event, ctx);
      } catch (error) {
        if (isAbortError(error) || ctx.signal?.aborted) return undefined;
        throw error;
      }
    });

    pi.on("agent_end", async (event, ctx) => {
      await lifecycle.retain(event, ctx);
    });

    pi.on("session_shutdown", async (_event, ctx) => {
      await lifecycle.shutdown(ctx);
    });
  };
}

/** Standard default export for `pi -e ./extensions/index.ts` or Pi package loading. */
export default function hindsightExtension(pi: ExtensionAPI) {
  return createHindsightExtension()(pi);
}
