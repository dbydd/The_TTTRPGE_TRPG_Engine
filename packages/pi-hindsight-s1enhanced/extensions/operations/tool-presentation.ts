/**
 * Pi tool exposure marks (`direct` vs `deferred`).
 *
 * - `direct`: active immediately on top-level tool surface
 * - `deferred`: cold-path admin tools, reachable via `tool_search` or `codemode`
 */

export type ToolTier = "resident" | "cold-path";

export interface ToolPresentation {
  exposure: "direct" | "deferred";
}

export const RESIDENT_TOOL_NAMES: readonly string[] = [
  "hindsight_recall",
  "hindsight_retain",
  "hindsight_reflect",
  "hindsight_status",
];

export function presentationForTier(tier: ToolTier): ToolPresentation {
  return tier === "resident" ? { exposure: "direct" } : { exposure: "deferred" };
}

export function toolPresentation(name: string): ToolPresentation {
  return presentationForTier(RESIDENT_TOOL_NAMES.includes(name) ? "resident" : "cold-path");
}
