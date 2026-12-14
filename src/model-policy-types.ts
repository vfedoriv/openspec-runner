import type { CopilotContextTier } from "./harnesses/types.js";
export type PolicyHarness = "codex" | "claude" | "copilot";
export type ModelPolicyRole = "implementation" | "review" | "repair" | "planning";
export interface PolicyModel {
  selector: string;
  label?: string;
  declaredContextWindowTokens?: number;
  allowedEfforts?: string[];
  allowDefaultEffort: boolean;
}
export interface ModelProfile { id: string; label?: string; model: string; effort?: string; contextWindowTokens?: number; contextTier?: CopilotContextTier }
export interface ModelTaskType { id: string; label?: string }
export interface ModelPolicyRule { id: string; role: ModelPolicyRole; taskType?: string; allowedProfiles: string[]; recommendedProfile?: string; reason?: string }
export interface HarnessModelPolicy {
  access: { mode: "open" | "allowlist"; allow: string[]; deny: string[] };
  models: PolicyModel[];
  profiles: ModelProfile[];
  taskTypes: ModelTaskType[];
  defaults: Partial<Record<ModelPolicyRole, string>>;
  rules: ModelPolicyRule[];
}
export interface ModelPolicy { version: 1; harnesses: Partial<Record<PolicyHarness, HarnessModelPolicy>> }
export interface ModelPolicySnapshot { version: 1; policy: ModelPolicy; digest: string }
export interface ObservedModelPolicyViolation { code: "model-denied"; observedModel: string; harness: string; policyDigest: string | null }
export type ModelPolicySource = { status: "absent"; path: string; policy?: never; digest?: never } | { status: "present"; path: string; policy: ModelPolicy; digest: string };

/** Complete resolved request; omission deliberately selects the harness default. */
export interface ModelChoice { model: string; effort?: string; contextWindowTokens?: number; contextTier?: CopilotContextTier }
/** Adapter-normalized discovery, scoped to the selected harness/deployment. Unknown fields stay absent. */
export interface ModelCapability {
  selector: string;
  allowedEfforts?: string[];
  allowDefaultEffort?: boolean;
  maxContextWindowTokens?: number;
  contextTiers?: CopilotContextTier[];
}
export interface ModelCapabilitySnapshot {
  status: "available" | "unavailable";
  exhaustive: boolean;
  models: ModelCapability[];
  contextOverrideSupported?: boolean;
  contextTierOverrideSupported?: boolean;
  /** False marks stale observations: they cannot establish support or incompatibility. */
  fresh?: boolean;
}
export interface PolicyEvaluationInput {
  subject: "task" | "role" | "planning";
  harness: PolicyHarness;
  role: ModelPolicyRole;
  taskType?: string;
  choice?: ModelChoice;
  policy?: ModelPolicy;
  capabilities?: ModelCapabilitySnapshot;
}
export type PolicyDiagnosticCode = "invalid-policy" | "missing-task-type" | "unknown-task-type" | "model-denied" | "model-not-allowed" | "effort-not-allowed" | "default-effort-not-allowed" | "invalid-choice" | "context-exceeds-capacity" | "unsupported-context-override" | "unsupported-model" | "unsupported-effort" | "unsupported-default-effort" | "profile-mismatch" | "blocked-recommendation";
/** Omitted severity means error; warnings never block a concrete valid choice. */
export interface PolicyDiagnostic { severity?: "error" | "warning"; code: PolicyDiagnosticCode; message: string; field?: keyof ModelChoice; profileId?: string }
export type PolicyVerification = "verified" | "unverified" | "unsupported";
export type PolicyFieldSources = Record<keyof ModelChoice, string>;
export interface PolicyProfileDecision {
  id: string;
  choice: ModelChoice;
  verification: PolicyVerification;
  fieldSources: PolicyFieldSources;
}
export interface PolicyDecision {
  allowed: boolean;
  /** Policy eligibility only: requires a concrete caller choice; adapter launch verification is separate. */
  readyForLaunch: boolean;
  resolution: "resolved" | "unresolved";
  requested?: ModelChoice;
  effective?: ModelChoice;
  fieldSources: PolicyFieldSources;
  matchingRuleIds: string[];
  admissibleProfiles: PolicyProfileDecision[];
  recommendation?: { profileId: string; choice: ModelChoice; allowed: boolean; source: string; verification: PolicyVerification; diagnostics: PolicyDiagnostic[]; fieldSources: PolicyFieldSources };
  verification: PolicyVerification;
  diagnostics: PolicyDiagnostic[];
  controlsCurrentSession: false;
}
