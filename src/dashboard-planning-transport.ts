import type { PolicyHarness } from "./model-policy-types.js";
import type { PlanningProjectSelection, SettingsPatch } from "./settings-types.js";
import type { DashboardSnapshot } from "./dashboard-types.js";
export type PlanningScope = { selection: PlanningProjectSelection; label: string; pinned?: { feature: string; component: string; assignment: string; change: string } };
export type PlanningRequest = {
  head?: string; updatePreview?: boolean;
  map?: string; componentId?: string; profile?: string; settings?: Partial<import("./feature.js").FeatureSettings>;
  resource: "template" | "project" | "conflicts" | "health" | "history" | "policy" | "guidance" | "supplement" | "catalog" | "recommendations" | "execution" | "coordination" | "assignments";
  operation?: "read" | "preview" | "apply"; patch?: SettingsPatch; token?: string;
  create?: string; pointer?: string | null; change?: string; featureId?: string;
};
export function planningScopes(snapshot: DashboardSnapshot): PlanningScope[] {
  const scopes: PlanningScope[] = [{ selection: { kind: "local", root: snapshot.repository.root }, label: "Local project" }];
  for (const selection of snapshot.planningProjects ?? []) if (selection.kind === "store" && !scopes.some(s => JSON.stringify(s.selection) === JSON.stringify(selection))) scopes.push({ selection, label: selection.componentId ? `Component ${selection.componentId}` : "Shared Store" });
  for (const target of snapshot.settings?.targets ?? []) {
    const selection: PlanningProjectSelection = { kind: "store", storeRoot: target.selection.storeRoot, ...(target.selection.componentId ? { componentId: target.selection.componentId } : {}) };
    if (!scopes.some(s => JSON.stringify(s.selection) === JSON.stringify(selection))) scopes.push({ selection, label: selection.componentId ? `Component ${selection.componentId}` : "Shared Store" });
  }
  if (snapshot.executionSelection) {
    const p = snapshot.executionSelection;
    scopes.push({ selection: { kind: "store", storeRoot: p.store, componentId: p.component }, label: `Approved snapshot · ${p.feature}/${p.component}`, pinned: p });
  }
  return scopes;
}
export function planningCommand(scope: PlanningScope, harness: PolicyHarness, request: PlanningRequest): { argv: string[]; stdin?: Buffer; mutation: boolean; cwd: string } {
  const { selection } = scope, operation = request.operation ?? "read";
  if (scope.pinned && operation !== "read") throw new Error("Approved snapshot is inspect-only; edit the canonical current planning project");
  if (operation === "apply" && !request.token || operation !== "apply" && request.token) throw new Error("Save requires the exact reviewed preview token");
  const scopeArgs = selection.kind === "store" ? ["--store", selection.storeRoot, ...(selection.componentId ? ["--component", selection.componentId] : [])] : [];
  const pinned = scope.pinned ? ["--feature", scope.pinned.feature, "--assignment", scope.pinned.assignment, "--change", scope.pinned.change] : [];
  const shared = selection.kind === "store" && !selection.componentId && !scope.pinned && request.featureId
    ? ["--feature", request.featureId] : [];
  let argv: string[];
  switch (request.resource) {
    case "template": {
      if (scope.pinned || operation !== "read" || !request.profile || !request.change ||
          selection.kind === "store" && (!selection.componentId || !request.featureId)) throw Error("Choose a current change and template");
      const source = selection.kind === "store" ? ["--store", selection.storeRoot,
        "--component", request.componentId ?? selection.componentId!, "--feature", request.featureId!] : [];
      return { argv: ["execution-profile", "preview", request.change, "--profile", request.profile, ...source, "--file", "-", "--dry-run", "--json"],
        stdin: Buffer.from(JSON.stringify(request.settings ?? {})), mutation: false, cwd: selection.kind === "local" ? selection.root : selection.storeRoot };
    }
    case "project":
      argv = selection.kind === "local" ? ["runner-settings"] : ["store-settings", ...scopeArgs, "--kind", "runner"];
      break;
    case "conflicts":
      if (operation !== "read" || scope.pinned) throw Error("Choose a current read-only planning scope");
      if (selection.kind === "local" && request.change && !request.featureId && !request.map)
        argv = ["conflicts", request.change];
      else if (selection.kind === "store" && !selection.componentId && request.featureId && request.map && !request.change)
        argv = ["conflicts", ...shared, ...scopeArgs, "--map", request.map];
      else throw Error("Choose a local change or mapped shared feature");
      break;
    case "health":
      if (operation !== "read") throw Error("Health is read-only");
      argv = ["doctor", "--openspec", ...scopeArgs, ...shared, ...pinned, ...(!scope.pinned && request.change ? ["--change", request.change] : []),
        ...(request.updatePreview ? ["--update-preview"] : [])];
      break;
    case "history":
      if (operation !== "read" || !request.change || selection.kind === "store" && (!request.head || (scope.pinned ? scope.pinned.change !== request.change : !shared.length)))
        throw Error("Choose a change and verified lifecycle scope");
      argv = ["lifecycle", "history", request.change, ...scopeArgs, ...shared, ...pinned.slice(0, -2), ...(selection.kind === "store" ? ["--expected-head", request.head!] : [])];
      break;
    case "assignments": throw new Error("Assignments use the read-only module transport");
    case "policy": argv = ["model-policy", ...scopeArgs, ...pinned]; break;
    case "guidance": argv = ["planning-rules", "--agent", harness, ...scopeArgs, ...pinned]; break;
    case "catalog": argv = ["models", "--agent", harness, "--catalog", ...scopeArgs, ...pinned, ...(!scope.pinned && request.change ? ["--change", request.change] : [])]; break;
    case "supplement":
      if (scope.pinned) throw new Error("Inspect pinned guidance in Rules; supplement publication uses current scope only");
      argv = ["planning-supplement", "--agent", harness, ...scopeArgs];
      if (request.create !== undefined) argv.push("--create");
      if (request.pointer !== undefined) argv.push(...(request.pointer === null ? ["--remove-pointer"] : ["--pointer", request.pointer]));
      break;
    case "recommendations":
      if (!request.change) throw new Error("Choose a change first");
      argv = ["recommend-models", request.change, ...scopeArgs, ...pinned.filter((_, i) => i < pinned.length - 2)]; break;
    case "execution":
      if (!request.change) throw new Error("Choose a change first");
      argv = ["execution-settings", request.change, ...scopeArgs]; break;
    case "coordination":
      if (selection.kind !== "store" || !request.featureId) throw new Error("Choose a canonical Feature role source");
      argv = ["store-settings", "--store", selection.storeRoot, "--kind", "coordination", "--feature", request.featureId]; break;
  }
  let stdin: Buffer | undefined;
  if (operation !== "read") {
    if (["guidance", "catalog", "recommendations"].includes(request.resource)) throw new Error("Inspection cannot publish settings");
    if (request.pointer === undefined) {
      if (!request.patch && request.create === undefined) throw new Error("Typed settings patch required");
      argv.push("--file", "-"); stdin = Buffer.from(JSON.stringify(request.create !== undefined ? { content: request.create } : request.patch));
    }
    argv.push(...(operation === "apply" ? ["--confirm", request.token!] : ["--dry-run"]));
  }
  argv.push("--json");
  return { argv, stdin, mutation: operation === "apply", cwd: selection.kind === "local" ? selection.root : selection.storeRoot };
}
