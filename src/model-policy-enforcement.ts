import { assertPolicyDecision, decodeModelPolicySnapshot, evaluateModelPolicy } from "./model-policy.js";
import type { ModelPolicySnapshot, ModelPolicyRole, ModelCapabilitySnapshot, ObservedModelPolicyViolation } from "./model-policy-types.js";
import { modelCatalog } from "./model-catalog.js";
import { getHarness } from "./harnesses/registry.js";
import { validateResolvedSettings, type HarnessSettings, type HarnessCapabilities } from "./harnesses/types.js";
import type { ModelCatalog } from "./model-catalog.js";
import type { Plan } from "./plan.js";

export interface PolicySubject {
  settings: HarnessSettings;
  modelPolicy: ModelPolicySnapshot | null;
  role: ModelPolicyRole;
  taskType?: string;
  subject: "task" | "role";
}

export function assertSettingsPolicy(input: PolicySubject, capabilities?: ModelCapabilitySnapshot): void {
  validateResolvedSettings(input.settings);
  if (input.modelPolicy !== null && input.modelPolicy !== undefined) decodeModelPolicySnapshot(input.modelPolicy);
  const harness = input.settings.harness ?? "codex";
  if (harness !== "codex" && harness !== "claude" && harness !== "copilot") return;
  assertPolicyDecision(evaluateModelPolicy({ harness, subject: input.subject, role: input.role,
    taskType: input.taskType, choice: input.settings, policy: input.modelPolicy?.policy, capabilities }));
}

/** Artifact checks can expose unresolved session choices without calling a provider. */
export function evaluatePlanPolicy(plan: Plan, options: { inherited?: HarnessSettings; satisfied?: (task: string) => boolean } = {}) {
  if (plan.agent !== "codex" && plan.agent !== "claude" && plan.agent !== "copilot") return [];
  const harness = plan.agent, adapter = getHarness(harness), config = plan.config.agents[harness];
  return plan.tasks.filter(task => !task.completed && !options.satisfied?.(task.id)).map(task => {
    const assignment = plan.assignments[task.id];
    const concrete = options.inherited || assignment.model && assignment.model !== "session" || config?.defaultModel && config.defaultModel !== "session";
    const choice = concrete ? adapter.resolveSettings(assignment, options.inherited, config) : undefined;
    const decision = evaluateModelPolicy({ harness, subject: "task", role: "implementation", taskType: assignment.taskType, choice, policy: plan.modelPolicy?.policy });
    if (!decision.allowed) assertPolicyDecision(decision);
    return { task: task.id, ...decision };
  });
}

/** Probe in the execution scope before allocation; never changes a saved tuple. */
export async function preflightSettings(input: PolicySubject, cwd: string): Promise<HarnessCapabilities | undefined> {
  return createPolicyPreflight()(input, cwd);
}

/** Observations never replace requests; only known selector access violations block. */
export function assertObservedModelPolicy(input: { agent?: string; settings: HarnessSettings; modelPolicy: ModelPolicySnapshot | null; modelPolicyViolation?: ObservedModelPolicyViolation }): void {
  if (input.modelPolicyViolation)
    throw new Error(`Known observed model violates policy: ${input.modelPolicyViolation.code}: ${input.modelPolicyViolation.observedModel}; retain evidence and resources`);
  const harness = input.agent ?? input.settings.harness ?? "codex";
  const observed = input.settings.observedModel;
  if (!observed || (harness !== "codex" && harness !== "claude" && harness !== "copilot")) return;
  const access = input.modelPolicy?.policy.harnesses[harness]?.access;
  if (!access) return;
  if (access.deny.includes(observed)) throw new Error(`Known observed model violates policy: model-denied: ${observed}; retain evidence and resources`);
}

/** One operation-scoped snapshot per provider/scope; never shared with another launch. */
export function createPolicyPreflight() {
  const probes = new Map<string, Promise<{ capabilities: HarnessCapabilities; catalog: ModelCatalog }>>();
  return async (input: PolicySubject, cwd: string): Promise<HarnessCapabilities | undefined> => {
    assertSettingsPolicy(input);
    const adapter = getHarness(input.settings.harness ?? "codex");
    if (adapter.id !== "codex" && adapter.id !== "claude" && adapter.id !== "copilot") return;
    const key = JSON.stringify([adapter.id, cwd]);
    if (!probes.has(key)) probes.set(key, (async () => {
      const capabilities = await adapter.capabilities(cwd, input.settings);
      if (!capabilities.supported) throw new Error(`${adapter.displayName} is not ready: ${capabilities.reasons.join("; ")}`);
      // Reject deployment-level incompatibility before model discovery.
      adapter.validateModelSettings?.(input.settings, capabilities);
      return { capabilities, catalog: await modelCatalog(adapter.id, cwd, undefined, true) };
    })());
    const { capabilities, catalog } = await probes.get(key)!;
    adapter.validateModelSettings?.(input.settings, capabilities);
    const normalized: ModelCapabilitySnapshot = {
      status: catalog.status === "unavailable" ? "unavailable" : "available",
      exhaustive: catalog.exhaustive,
      contextOverrideSupported: capabilities.contextWindow?.status === "supported",
      contextTierOverrideSupported: capabilities.contextTier?.status === "supported" || capabilities.contextTier?.status === "conditional",
      models: catalog.entries.filter(entry => entry.provenance.includes("discovered")).map(entry => ({
        selector: entry.selector,
        ...(entry.effortSupport === "unsupported" ? { allowedEfforts: [] } : entry.efforts !== undefined ? { allowedEfforts: entry.efforts } : {}),
        ...(entry.contextTiers !== undefined ? { contextTiers: entry.contextTiers } : {}),
        ...(entry.discoveredContextWindowTokens !== undefined ? { maxContextWindowTokens: entry.discoveredContextWindowTokens } : {}),
      })),
    };
    assertSettingsPolicy(input, normalized);
    return capabilities;
  };
}
