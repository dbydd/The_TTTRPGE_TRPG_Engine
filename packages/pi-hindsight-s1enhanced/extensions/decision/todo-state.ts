import { isRecord } from "../config/is-record.js";
import type { TodoOpenItem, TodoState } from "./types.js";

/** pi todo plugin session-entry type holding the task snapshot. */
export const PI_TODO_STATE_CUSTOM_TYPE = "rpiv-todo-state";

export const UNKNOWN_TODO: TodoState = { kind: "unknown" };

/**
 * Replay pi's `rpiv-todo-state` entries, newest first. A record that cannot be
 * read is skipped for the next older one; when none can be read the answer is
 * `unknown`.
 */
export function readPiTodoState(entries: readonly unknown[]): TodoState {
  for (let index = entries.length - 1; index >= 0; index--) {
    const state = piTodoStateFromEntry(entries[index]);
    if (state) return state;
  }
  return UNKNOWN_TODO;
}

function piTodoStateFromEntry(entry: unknown): TodoState | undefined {
  if (
    !isRecord(entry) ||
    entry.type !== "custom" ||
    entry.customType !== PI_TODO_STATE_CUSTOM_TYPE
  ) {
    return undefined;
  }
  const data = entry.data;
  if (!isRecord(data)) return undefined;
  const tasks = data.tasks;
  if (!Array.isArray(tasks)) return undefined;
  const openItems = tasks.flatMap((task) => piOpenItem(task));
  if (tasks.length > 0 && openItems.length === 0) return undefined;
  return { kind: "ok", goal: null, openItems };
}

function piOpenItem(task: unknown): TodoOpenItem[] {
  if (!isRecord(task)) return [];
  if (task.status !== "pending" && task.status !== "in_progress") return [];
  const title = trimmed(task.subject);
  if (!title) return [];
  const description = trimmed(task.description);
  return [{ title, ...(description === undefined ? {} : { explanation: description }) }];
}

function trimmed(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
