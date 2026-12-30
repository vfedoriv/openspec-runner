import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { CoordinationStore } from "./coordination-state.js";
import { pending } from "./lifecycle-actions.js";
import { histories, localOwner, sharedOwner } from "./lifecycle-journal.js";
import { probeOpenSpec, supportsLifecycle, supportsPresetsAndDedicated, supportsOpenSpecFlags, verifiedOpenSpecVersion } from "./openspec-capabilities.js";
import type { OpenSpecExecutor } from "./openspec-context.js";
import { assertOpenSpecResponse, readOpenSpecJson } from "./openspec-instructions.js";
import { inspectPreset, presetLinks, presetProject, resolveInstructionSnapshot } from "./openspec-presets.js";
import { planDiffCommand } from "./plan-diff-cli.js";
import { samePath } from "./platform-paths.js";
import { inspectBinding } from "./store-bindings.js";
import { run, shellCommand } from "./system.js";

export type HealthStatus = "ok" | "warning" | "error" | "unknown";
export type HealthRow = { id: string; status: HealthStatus; summary: string; fix?: string };
export type OpenSpecHealth = { selection: string; generation: number; rows: HealthRow[]; files?: string[]; head?: string; asks?: boolean };
type Options = {
  execute?: OpenSpecExecutor;
  repositories?: Record<string, string>;
  store?: string;
  component?: string;
  assignment?: string;
  feature?: string;
  implementation?: string;
};

const nonempty = (value: unknown) => typeof value === "string" && !!value.trim();
function diagnostics(raw: Record<string, any>) {
  if (raw.status === undefined) return [];
  if (!Array.isArray(raw.status) || raw.status.some(s => !["info", "warning", "error"].includes(s?.severity))) throw Error("Invalid status");
  return raw.status;
}

function inspectUpdate(cwd: string, execute: OpenSpecExecutor, result: OpenSpecHealth) {
  const help = execute({ cwd, command: "openspec", args: ["update", "--help"] });
  if (!supportsOpenSpecFlags(help, ["--dry-run", "--json"])) {
    result.rows.push({ id: "update", status: "unknown", summary: "Update preview unavailable", fix: "Check openspec update --help" });
    return;
  }
  const raw = JSON.parse(execute({ cwd, command: "openspec", args: ["update", "--dry-run", "--json"] }));
  if (typeof raw.asks === "boolean") result.asks = raw.asks;
  else if (raw.asks !== undefined) throw Error("Invalid asks");
  assertOpenSpecResponse(raw);
  const status = diagnostics(raw);
  if (!Array.isArray(raw.changes) || raw.changes.some(c => !nonempty(c?.path) || !nonempty(c.tool) || !["add", "update", "delete"].includes(c.action)) ||
      !Array.isArray(raw.failures) || raw.failures.some(f => !nonempty(f?.tool) || !nonempty(f.error))) throw Error("Invalid update plan");
  result.rows.push({
    id: "update", status: raw.failures.length ? "error" : status.length || raw.changes.length ? "warning" : "ok",
    summary: `${raw.changes.length} changes, ${raw.failures.length} failures, prompts: ${result.asks ?? "unknown"}`,
    fix: "Review openspec update --dry-run --json before updating",
  });
}

export function inspectOpenSpecHealth(cwd: string, change?: string, updatePreview = false, options: Options = {}): OpenSpecHealth {
  if (change !== undefined && !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(change)) throw Error("Invalid change ID");
  const execute: OpenSpecExecutor = options.execute ?? (r => run(r.command, r.args, r.cwd, 10000));
  const rows: HealthRow[] = [];
  const result: OpenSpecHealth = { selection: change ? `${cwd} · ${change}` : cwd, generation: Date.now(), rows };
  const add = (id: string, status: HealthStatus, summary: string, fix?: string) => rows.push({ id, status, summary, fix });
  // Never forward arbitrary stderr, configured suggestions or action evidence.
  const check = (id: string, fix: string, inspect: () => void) => {
    try { inspect(); } catch { add(id, "error", "Inspection failed or returned invalid data", fix); }
  };
  let version = "";
  check("version", "Install OpenSpec and check openspec --version", () => {
    version = execute({ command: "openspec", args: ["--version"], cwd }).trim();
    if (!verifiedOpenSpecVersion(version) && !/^\d+\.\d+\.\d+$/.test(version)) throw Error();
    add("version", verifiedOpenSpecVersion(version) ? "ok" : "unknown", version);
  });
  let lifecycle = false, presets = false;
  check("features", "Check installed OpenSpec command help and upgrade if necessary", () => {
    if (!verifiedOpenSpecVersion(version)) {
      add("features", "unknown", "Unverified release");
      return;
    }
    const checkPresetsAndDedicated = supportsPresetsAndDedicated(version);
    const features = probeOpenSpec(cwd, checkPresetsAndDedicated ? ["dedicated"] : [], request =>
      request.args[0] === "--version" ? version : execute(request)).features;
    const help = (...args: string[]) => execute({ command: "openspec", args: [...args, "--help"], cwd });
    lifecycle = supportsLifecycle(version) && supportsOpenSpecFlags(help("lifecycle", "actions"), ["--at", "--json"]);
    presets = checkPresetsAndDedicated && /^Usage: openspec preset add /m.test(help("preset", "add"));
    const dedicated = !!features.dedicated?.available;
    const incomplete = supportsLifecycle(version) && !lifecycle || checkPresetsAndDedicated && !(presets && dedicated);
    add("features", incomplete ? "warning" : "ok", `Lifecycle: ${lifecycle}, presets: ${presets}, dedicated: ${dedicated}`,
      incomplete ? "Verify installed OpenSpec command help" : undefined);
  });
  let root: string | undefined;
  let binding: ReturnType<typeof inspectBinding> | undefined;
  check("binding", "Verify Store registration and preview the project binding again", () => {
    binding = inspectBinding(cwd, execute);
    add("binding", binding.code ? "error" : "ok", [binding.mode, binding.id, binding.code].filter(Boolean).join(" "), binding.code ? "Review openspec context --json and repair the binding" : undefined);
  });
  check("root", "Check openspec context --json and repair stale references or bindings", () => {
    if (!binding) throw Error();
    const context = readOpenSpecJson(cwd, ["context", "--json"], execute);
    const path = context.root?.path;
    if (binding.code || typeof path !== "string" || !isAbsolute(path) || !samePath(path, binding.path ?? cwd)) throw Error();
    const status = diagnostics(context);
    root = path;
    add("root", "ok", path);
    add("references", status.length ? "warning" : context.status ? "ok" : "unknown", `${status.length} context diagnostics`, status.length ? "Inspect openspec context --json and repair stale references" : undefined);
  });
  const missing = ["propose", "apply-change", "archive-change"].filter(skill =>
    ![cwd, homedir()].some(base => [".agents", ".claude", ".codex"].some(dir => existsSync(join(base, dir, "skills", "openspec-" + skill, "SKILL.md")))));
  add("skills", missing.length ? "warning" : "ok", missing.length ? "Missing: " + missing.join(", ") : "Core workflow skills found",
    missing.length ? "Review openspec init --help to install workflow skills for your agent" : undefined);
  if (root) check("settings", "Upgrade OpenSpec for unsupported settings. Verify schema, lifecycle and preset links with openspec status and --preset-map for Git sources", () => {
    const project = presetProject(root!, change);
    const local = project.config;
    result.files = [project.path];
    const changes = join(root!, "openspec", "changes");
    if (existsSync(changes)) {
      for (const entry of readdirSync(changes, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === "archive" || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(entry.name)) continue;
        const directory = join(changes, entry.name);
        const metadata = [".openspec.yaml", ".openspec.yml"].map(name => join(directory, name)).find(existsSync);
        result.files.push(metadata ?? directory);
        if (result.files.length >= 100) { add("files", "warning", "Active change inventory truncated"); break; }
      }
    }
    add("explicit", "ok", `Current project schema: ${local.schema ?? "unset"}, rule groups: ${Object.keys(local.rules ?? {}).length}`);
    if (local.lifecycle !== undefined && !lifecycle || presetLinks(local.presets).length && !presets)
      throw Error("Unsupported declarations");
    if (!change) {
      add("schema", "unknown", "Effective schema and preset need --change ID");
      return;
    }
    const snapshot = resolveInstructionSnapshot(root!, change, execute, options.repositories);
    const selected = snapshot ?? inspectPreset(root!, change, execute, options.repositories);
    add("schema", "ok", `Current effective schema: ${selected.schema}, rule groups: ${Object.keys(snapshot?.rules ?? local.rules ?? {}).length}`);
    const preset = snapshot?.preset;
    add("preset", "ok", preset ? `${preset.name} @ ${preset.sha ?? preset.contentDigest}` : "No selected preset");
  });
  const { store, feature, component, assignment } = options;
  const scope = store && feature && component ? ["--store", store, "--feature", feature, "--component", component, ...(assignment ? ["--assignment", assignment] : [])] : [];
  if (!change || !root || store && !scope.length) add("drift", "unknown", "Select a change and, for imported plans, a feature and component");
  else check("drift", "Inspect plan diff and renew affected approvals", () => {
    const diff = planDiffCommand(["diff", change, ...scope], store ? options.implementation ?? cwd : root!);
    if (diff.errors?.length) add("plan", "error", diff.errors.join(" ").slice(0, 500));
    add("drift", diff.errors?.length ? "error" : diff.baseline !== "verified" ? "unknown" : diff.entries.length ? "warning" : "ok",
      `${scope.length ? "Assignment" : "Local"} · ${diff.baseline} baseline, ${diff.entries.length} differences, external: ${diff.external}, next: ${diff.next}`,
      shellCommand(["openspec-runner", "plan", "diff", change, ...scope, "--json"]));
  });
  if (!change || store && (!feature || !!component !== !!assignment)) add("actions", "unknown", "Select a change and matching lifecycle owner");
  else check("actions", "Check lifecycle owner and assignment history", () => {
    let args: string[] = [];
    const owner = (() => {
      if (!store) return localOwner(cwd, change);
      const coordinator = new CoordinationStore({ root: store, featureId: feature! });
      const { head, manifest } = coordinator.readSnapshot();
      if (change !== (component ? manifest.components[component].change : manifest.sharedChange)) throw Error();
      result.head = head;
      args = ["--store", store, "--feature", feature!, "--expected-head", head, ...(component ? ["--component", component, "--assignment", assignment!] : [])];
      return sharedOwner(coordinator, head, component, assignment);
    })();
    const queues = histories(owner);
    const states = queues.flatMap(({ queue }) => pending(queue)?.state ?? []);
    add("actions", states.length ? "warning" : "ok", `${states.length} pending in ${queues.length} operations: ${states.slice(0, 10).join(", ")}`,
      shellCommand(["openspec-runner", "lifecycle", "history", change, ...args, "--json"]));
  });
  if (updatePreview) {
    if (root) check("update", "Inspect openspec update --dry-run --json", () => inspectUpdate(cwd, execute, result));
    else add("update", "unknown", "Verify project root before preview");
  }
  return result;
}
