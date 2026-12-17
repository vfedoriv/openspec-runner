import type { PolicyHarness } from "./model-policy-types.js";
import type { Assignment } from "./plan.js";
import { getHarness } from "./harnesses/registry.js";
import type { AgentConfig, HarnessSettings } from "./harnesses/types.js";
import type { PolicyFieldSources } from "./model-policy-types.js";

/** Resolve future task tuples through the same adapter used for execution. */
export function resolvePlanningTaskChoice(input: {
  harness: PolicyHarness;
  assignment: Assignment;
  implementation?: HarnessSettings;
  implementationSource: string;
  defaultModel?: string;
  config?: AgentConfig;
}): { choice?: HarnessSettings; fieldSources: PolicyFieldSources; requestedSource: string } {
  const { harness, assignment, implementation, implementationSource, defaultModel } = input;
  const saved = implementation && (implementation.harness ?? harness) === harness && implementation.model && implementation.model !== "session" ? { ...implementation, harness } : undefined;
  const inherited = saved ?? (defaultModel && defaultModel !== "session" ? { harness, model: defaultModel } : undefined);
  const explicitModel = assignment.model && assignment.model !== "session";
  if (!explicitModel && !inherited) return { requestedSource: "unresolved", fieldSources: { contextTier: "unresolved", model: "unresolved", effort: "unresolved", contextWindowTokens: "unresolved" } };
  const choice = getHarness(harness).resolveSettings(assignment, inherited, input.config ?? (defaultModel ? { defaultModel } : undefined));
  const inheritedSource = saved ? implementationSource : "project-default";
  const requestedSource = explicitModel ? "task-setting" : inheritedSource;
  const fieldSource = (field: "effort" | "contextWindowTokens" | "contextTier") => choice[field] === undefined ? "harness-default"
    : assignment[field] != null ? "task-setting" : inheritedSource;
  return { choice, requestedSource, fieldSources: { contextTier: fieldSource("contextTier"), model: requestedSource, effort: fieldSource("effort"), contextWindowTokens: fieldSource("contextWindowTokens") } };
}
