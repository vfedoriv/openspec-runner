export type ModelPolicyRole = "implementation" | "review" | "repair" | "planning";
export interface PolicyModel {
  selector: string;
  label?: string;
  declaredContextWindowTokens?: number;
  allowedEfforts?: string[];
  allowDefaultEffort: boolean;
}
export interface ModelProfile { id: string; label?: string; model: string; effort?: string; contextWindowTokens?: number }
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
export interface ModelPolicy { version: 1; harnesses: Partial<Record<"codex" | "claude", HarnessModelPolicy>> }
export interface ModelPolicySnapshot { version: 1; policy: ModelPolicy; digest: string }
export type ModelPolicySource = { status: "absent"; path: string; policy?: never; digest?: never } | { status: "present"; path: string; policy: ModelPolicy; digest: string };
