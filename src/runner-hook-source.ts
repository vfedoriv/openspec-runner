import { supportsLifecycle, supportsPresetsAndDedicated } from "./openspec-capabilities.js";
import { isAbsolute } from "node:path";
import type { OpenSpecExecutor } from "./openspec-context.js";
import { decodeInstructions, readOpenSpecJson, type Action } from "./openspec-instructions.js";
import { samePath } from "./platform-paths.js";
import { run } from "./system.js";

export const runnerHooks = [
  "custom.runner.plan.approved", "custom.runner.task.failed", "custom.runner.integration.completed",
  "custom.runner.review.completed", "custom.runner.repair.exhausted", "custom.runner.delivery.completed",
] as const;
export type RunnerHook = typeof runnerHooks[number];
export type RunnerActions = Partial<Record<RunnerHook, Action[]>>;

export function readRunnerHook(cwd: string, hook: RunnerHook,
  execute: OpenSpecExecutor = request => run(request.command, request.args, request.cwd), preset?: string): Action[] {
  if (!runnerHooks.includes(hook)) throw new Error("Unknown runner hook");
  const version = execute({ command: "openspec", args: ["--version"], cwd }).trim();
  if (preset ? !supportsPresetsAndDedicated(version) : !supportsLifecycle(version)) throw new Error("Unsupported OpenSpec lifecycle version");
  const raw = readOpenSpecJson(cwd, ["lifecycle", "actions", "--at", hook, "--json"], execute);
  if (typeof raw.root?.path !== "string" || !isAbsolute(raw.root.path) || !samePath(raw.root.path, cwd))
    throw new Error("Wrong lifecycle root");
  if (raw.hook !== hook || !Array.isArray(raw.actions) || raw.presets !== undefined && !Array.isArray(raw.presets))
    throw new Error("Invalid lifecycle hook listing");
  const actions = [];
  const names = new Set<string>();
  for (const item of raw.presets ?? []) {
    if (typeof item?.name !== "string" || !item.name.trim() || names.has(item.name)) throw new Error("Invalid lifecycle preset name");
    names.add(item.name);
    if (item.error !== undefined) {
      if (item.name === preset) throw new Error("Selected preset lifecycle error: " + item.name);
      console.error("Ignoring lifecycle error in unselected preset " + item.name);
    } else {
      if (!Array.isArray(item.actions)) throw new Error("Invalid preset actions");
      if (item.name === preset) actions.push(...item.actions);
    }
  }
  actions.push(...raw.actions);
  const result = decodeInstructions({ lifecycle: { handling: hook, before: actions } }).before;
  if (new Set(result.map(a => a.id)).size !== result.length) throw new Error("Duplicate runner hook action");
  return result;
}

export function resolveRunnerHooks(cwd: string, project: Record<string, any>, inherited: Record<string, any>,
  preset?: string, execute?: OpenSpecExecutor): RunnerActions | undefined {
  const configured = new Map<RunnerHook, [string, Action["mode"]][]>();
  for (const source of [inherited, project]) {
    const triggers = source.lifecycle?.triggers;
    if (triggers === undefined) continue;
    if (!Array.isArray(triggers)) throw new Error("Invalid lifecycle triggers");
    for (const { on, action, mode } of triggers) {
      if (typeof on !== "string" || !on.startsWith("custom.runner.")) continue;
      const hook = runnerHooks.find(name => name === on);
      if (!hook) throw new Error("Unknown runner hook " + on);
      const entries = configured.get(hook) ?? [];
      entries.push([action, mode]);
      configured.set(hook, entries);
    }
  }
  if (!configured.size) return;
  const result: RunnerActions = {};
  for (const [hook, triggers] of configured) {
    const actions = readRunnerHook(cwd, hook, execute, preset);
    if (actions.length !== triggers.length || actions.some((a, i) => a.id !== triggers[i][0] || a.mode !== triggers[i][1]))
      throw new Error("Runner hook differs from configured trigger order or mode");
    result[hook] = actions;
  }
  return result;
}
