/** Serializable observations. Targets must be resolved again before any operation. */
export type SettingsSelection = {
  storeRoot: string;
  componentId?: string;
  featureId?: string;
  change?: string;
  mapPath?: string;
  agent?: string;
};
export type PlanningProjectSelection = { kind: "local"; root: string } | { kind: "store"; storeRoot: string; componentId?: string };
export type SettingsKind = "runner" | "openspec" | "planning-rules" | "model-policy" | "execution" | "coordination" | "metadata" | "machine-map";
export type SettingsReference = { featureId: string; componentId?: string; change: string };
export type SettingsTarget<S = SettingsSelection> = {
  id: string; selection: S; kind: SettingsKind;
  path: string; editable: boolean; reason?: string;
  references?: SettingsReference[];
};
export type SettingsEdit = { path: string[] } & ({ value: unknown; remove?: never } | { value?: never; remove: true });
export type SettingsPatch = { changes: SettingsEdit[] };
export type SettingsImpact = {
  featureId: string; componentId?: string; change: string;
  requiresCommit: boolean; requiresReapproval: boolean; blockers: string[];
};
export type SettingsPreview<S = SettingsSelection> = {
  target: SettingsTarget<S>; token: string; diff: string;
  changes: SettingsEdit[]; impacts: SettingsImpact[];
  nextSteps: string[]; applied: boolean;
};
export type SettingsDocument<S = SettingsSelection> = {
  target: SettingsTarget<S>; explicit: unknown; effective: unknown;
  sourceDigest: string; errors: string[];
  connection?: { store: string; map: string };
  capabilities?: { version?: string; schemas: string[]; reasons: string[]; referenceHealth?: string[] };
};
export type BindingOperation =
  | { kind: "bind"; project: string; path: string }
  | { kind: "unbind"; project: string };
export type StoreConnectionOperation = RegistryOperation | BindingOperation;
export type RegistryOperation =
  | { kind: "register"; path: string; id?: string; createMetadata: boolean }
  | { kind: "setup"; id: string; path: string; remote?: string; initGit: boolean }
  | { kind: "unregister"; id: string }
  | { kind: "default-store"; id: string | null };
