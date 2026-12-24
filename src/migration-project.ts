import { createHash } from "node:crypto";
import { posix as path } from "node:path";
import { isAlias, parseDocument, stringify, visit } from "yaml";
import { parseModelPolicy } from "./model-policy.js";
import { readTree } from "./migration-git.js";
import { safeContextPath } from "./openspec-context.js";
import { presetLinks } from "./openspec-presets.js";
import { assignmentsFrom, configFrom, executionAgentFrom, tasksFrom } from "./plan.js";
import { validatePlanningSupplementPath } from "./planning-supplement-path.js";
import { storeRunnerTemplate } from "./store-setup.js";
import type { Blob, Edit, Finding, Inventory, InventoryEntry, Projection, Scope, Snapshot } from "./migration-types.js";

const bytewise = (a: string, b: string) => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const root = "openspec";

function finding(code: string, severity: Finding["severity"], path: string | undefined, remediation: string, component?: string): Finding {
  return { code, severity, phase: "projection", scope: "source", ...(component ? { component } : {}), ...(path ? { path } : {}), remediation };
}

function ordered(findings: Finding[]): Finding[] {
  const values = new Map<string, Finding>();
  for (const item of findings) values.set(JSON.stringify([item.component ?? "", item.path ?? "", item.code]), item);
  return [...values.values()].sort((a, b) => bytewise(a.component ?? "", b.component ?? "") ||
    bytewise(a.path ?? "", b.path ?? "") || bytewise(a.code, b.code));
}

function blob(path: string, mode: string, bytes: Buffer): Blob {
  return { path, mode, bytes, digest: digest(bytes) };
}

function parseLiveYaml(source: Blob, label: string): unknown {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(source.bytes);
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length || document.warnings.length)
    throw new Error(`${label}: invalid or ambiguous YAML`);
  visit(document, { Node(_key, node) { if (isAlias(node)) throw new Error(`${label}: YAML aliases are unsupported in live settings`); } });
  return document.toJS();
}

function asMapping(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error(`${label} requires a mapping`);
  return value as Record<string, unknown>;
}

type EffectiveRunnerV2 = Omit<ReturnType<typeof configFrom>, "version" | "defaultModel"> & { version: 2 };

function effectiveV2(raw: unknown): EffectiveRunnerV2 {
  const config = configFrom(raw);
  if (config.version === 1) return {
    version: 2,
    defaultAgent: "codex",
    agents: { codex: { defaultModel: config.defaultModel } },
    maxParallel: config.maxParallel,
    worktrees: config.worktrees,
    terminal: config.terminal,
    cleanup: config.cleanup,
    setup: config.setup,
    verifyIntegration: config.verifyIntegration,
  };
  return {
    version: 2,
    defaultAgent: config.defaultAgent,
    agents: config.agents,
    maxParallel: config.maxParallel,
    worktrees: config.worktrees,
    terminal: config.terminal,
    cleanup: config.cleanup,
    setup: config.setup,
    verifyIntegration: config.verifyIntegration,
  };
}

function sameEffective(a: unknown, b: unknown): boolean {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.keys(value).sort(bytewise).map(key => [key, canonical((value as Record<string, unknown>)[key])]));
    }
    return value;
  };
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function settingError(findings: Finding[], code: string, sourcePath: string, error: unknown, component: string): void {
  void error;
  findings.push(finding(code, "blocker", sourcePath,
    "Repair the invalid or ambiguous live planning settings and recheck them before migration.", component));
}

function inventoryEntry(source: Blob | null, targetPath: string | null, target: Blob | null, disposition: InventoryEntry["disposition"], reason: string): InventoryEntry {
  return {
    sourcePath: source?.path ?? null,
    targetPath,
    sourceMode: source?.mode ?? null,
    targetMode: target?.mode ?? (targetPath ? "100644" : null),
    sourceBytes: source?.bytes.length ?? null,
    targetBytes: target?.bytes.length ?? null,
    sourceDigest: source?.digest ?? null,
    targetDigest: target?.digest ?? null,
    disposition,
    reason,
  };
}

function targetName(component: string, sourcePath: string): string {
  const relative = sourcePath.slice(`${root}/`.length);
  return `components/${component}/openspec/${relative}`;
}

function isArchived(pathname: string): boolean {
  return /^openspec\/changes\/archive(?:\/|$)/.test(pathname);
}

function activeChange(pathname: string): string | undefined {
  const match = /^openspec\/changes\/([^/]+)(?:\/|$)/.exec(pathname);
  return match && match[1] !== "archive" ? match[1] : undefined;
}

function sensitivePath(pathname: string): boolean {
  return /(?:^|\/)(?:\.env(?:\.[^/]*)?|secrets?(?:\.[^/]*)?|credentials?(?:\.[^/]*)?|[^/]*(?:private[-_.]?key|access[-_.]?token)[^/]*)(?:\/|$)/i.test(pathname);
}

function likelySecret(bytes: Buffer): boolean {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return false; }
  return /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text) ||
    /(?:api[_-]?key|access[_-]?token|password|secret)\s*[:=]\s*["']?[^\s"']{10,}/i.test(text) ||
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|sk-[A-Za-z0-9_-]{32,})\b/.test(text);
}

function classifiedAsset(relative: string, configuredRoots: string[]): boolean {
  return relative === "README.md" || relative === "AGENTS.md" || relative === "CLAUDE.md" ||
    /^(?:schemas|templates|presets|planning-rules|supplements|assets|guidance|docs)\//.test(relative) ||
    configuredRoots.some(prefix => relative === prefix || relative.startsWith(`${prefix}/`));
}

function copyReason(sourcePath: string): string {
  if (isArchived(sourcePath)) return "Preserve archived planning evidence byte-for-byte; archived settings are opaque history.";
  return "Preserve the tracked portable planning artifact byte-for-byte.";
}

function addBlockingAssetFindings(source: Snapshot, component: string, findings: Finding[]): void {
  const paths = new Set(source.blobs.map(item => item.path));
  const configuredRoots: string[] = [];
  const configCandidate = source.blobs.find(item => item.path === "openspec/config.yaml") ?? source.blobs.find(item => item.path === "openspec/config.yml");
  if (configCandidate) {
    try {
      const config = asMapping(parseLiveYaml(configCandidate, configCandidate.path), configCandidate.path);
      for (const link of presetLinks(config.presets)) if (link.path && !path.isAbsolute(link.path) &&
          !/^[a-zA-Z]:[\\/]|^\\\\|^~/.test(link.path)) {
        const resolved = path.normalize(path.join("openspec", link.path));
        if (resolved !== "openspec" && !resolved.startsWith("../") && !path.isAbsolute(resolved))
          configuredRoots.push(resolved.slice("openspec/".length));
      }
    } catch { /* The configuration diagnostic below reports malformed settings. */ }
  }
  for (const item of source.blobs) {
    const relative = item.path.slice(`${root}/`.length);
    if (sensitivePath(item.path) || likelySecret(item.bytes)) {
      findings.push(finding("sensitive_file", "blocker", item.path, "Remove secrets and machine credentials from the planning project before migration.", component));
      continue;
    }
    if (/^(?:openspec\/)?(?:\.local|\.openspec-runner|\.cache|cache)(?:\/|$)/i.test(item.path)) {
      findings.push(finding("runtime_data", "blocker", item.path, "Remove or separately recover runtime and machine-local data before migration.", component));
      continue;
    }
    if (/\.(?:yaml|yml)$/i.test(relative) && !isArchived(item.path)) {
      try { parseLiveYaml(item, item.path); }
      catch (error) { settingError(findings, "live_yaml_invalid", item.path, error, component); }
    }
    if (!classifiedAsset(relative, configuredRoots) && !/^changes\/|^specs\//.test(relative) &&
        !["config.yaml", "config.yml", "runner.yaml", "model-policy.yaml", "execution-profiles.yaml"].includes(relative)) {
      findings.push(finding("unclassified_file", "blocker", item.path, "Classify this tracked file as a portable planning asset or remove it from the project before migration.", component));
    }
    if (item.mode !== "100644" && item.mode !== "100755") {
      findings.push(finding("unsupported_file_mode", "blocker", item.path, "Replace non-regular planning artifacts before migration.", component));
    }
  }

  for (const item of source.blobs) {
    if (item.path !== "openspec/runner.yaml") continue;
    let raw: Record<string, unknown>;
    let config: ReturnType<typeof configFrom>;
    try {
      raw = asMapping(parseLiveYaml(item, item.path), item.path);
      config = configFrom(raw);
    } catch (error) {
      settingError(findings, "runner_settings_invalid", item.path, error, component);
      continue;
    }
    for (const [agent, settings] of Object.entries(config.agents)) {
      const supplement = settings.planningRules;
      if (!supplement) continue;
      try {
        validatePlanningSupplementPath(supplement);
        const target = `openspec/${supplement}`;
        if (!paths.has(target)) throw new Error(`Required supplement ${supplement} is not tracked in the selected project`);
      } catch (error) {
        findings.push(finding("unresolved_dependency", "blocker", item.path,
          `Resolve planning guidance for ${agent} within the selected project: ${error instanceof Error ? error.message : String(error)}`, component));
      }
    }
  }

  const configPath = source.blobs.find(item => item.path === "openspec/config.yaml") ?? source.blobs.find(item => item.path === "openspec/config.yml");
  if (source.blobs.some(item => item.path === "openspec/config.yaml") && source.blobs.some(item => item.path === "openspec/config.yml")) {
    findings.push(finding("config_ambiguous", "blocker", "openspec/config.yml", "Keep one reviewed OpenSpec config file and remove the competing extension.", component));
  }
  if (configPath) {
    try {
      const raw = asMapping(parseLiveYaml(configPath, configPath.path), configPath.path);
      const links = presetLinks(raw.presets);
      for (const link of links) {
        if (link.repo) {
          findings.push(finding("pinned_external_reference", "warning", configPath.path,
            `Review the pinned preset repository ${link.repo} and commit ${link.sha} separately; migration will not fetch external content.`, component));
          continue;
        }
        const linkPath = link.path!;
        const resolved = path.normalize(path.join("openspec", linkPath));
        if (path.isAbsolute(linkPath) || /^[a-zA-Z]:[\\/]|^\\\\|^~/.test(linkPath) ||
            resolved === "openspec" || resolved.startsWith("../") || path.isAbsolute(resolved)) {
          findings.push(finding("external_folder_dependency", "blocker", configPath.path,
            `Move preset folder ${link.path} inside openspec and commit its files before migration.`, component));
          continue;
        }
        const prefix = `${resolved.replace(/\/$/, "")}/`;
        if (!source.blobs.some(item => item.path.startsWith(prefix))) {
          findings.push(finding("unresolved_dependency", "blocker", configPath.path,
            `Commit the contained preset collection ${link.path} under openspec before migration.`, component));
        }
      }
      for (const item of source.blobs.filter(candidate => /^openspec\/changes\/[^/]+\/\.openspec\.ya?ml$/.test(candidate.path) && !isArchived(candidate.path))) {
        const metadata = asMapping(parseLiveYaml(item, item.path), item.path);
        if (metadata.preset !== undefined && (typeof metadata.preset !== "string" || !links.some(link => link.use.includes(metadata.preset as string)))) {
          findings.push(finding("unresolved_dependency", "blocker", item.path,
            "Link the selected active preset in config.yaml and include its contained files before migration.", component));
        }
      }
    } catch (error) {
      settingError(findings, "project_config_invalid", configPath.path, error, component);
    }
  } else {
    findings.push(finding("project_config_missing", "warning", "openspec/config.yaml",
      "Add and review the OpenSpec project configuration before relying on schema or preset selection.", component));
  }

  const modelPolicy = source.blobs.find(item => item.path === "openspec/model-policy.yaml");
  if (modelPolicy) {
    try { parseModelPolicy(new TextDecoder("utf-8", { fatal: true }).decode(modelPolicy.bytes)); }
    catch (error) { settingError(findings, "model_policy_invalid", modelPolicy.path, error, component); }
  }

  const changes = new Set(source.blobs.map(item => activeChange(item.path)).filter((value): value is string => !!value));
  for (const change of changes) {
    const prefix = `openspec/changes/${change}/`;
    const hasProposal = paths.has(`${prefix}proposal.md`);
    const tasksFile = source.blobs.find(item => item.path === `${prefix}tasks.md`);
    const executionFile = source.blobs.find(item => item.path === `${prefix}execution.yaml`);
    if (!hasProposal || !tasksFile) {
      findings.push(finding("draft_incomplete", "warning", prefix.slice(0, -1),
        `Add the missing ${[!hasProposal ? "proposal.md" : "", !tasksFile ? "tasks.md" : ""].filter(Boolean).join(" and ")} before planning work from this draft.`, component));
    }
    if (tasksFile && executionFile) {
      try {
        const tasks = tasksFrom(new TextDecoder("utf-8", { fatal: true }).decode(tasksFile.bytes));
        const execution = asMapping(parseLiveYaml(executionFile, executionFile.path), executionFile.path);
        executionAgentFrom(execution);
        assignmentsFrom(execution, tasks);
      } catch (error) {
        settingError(findings, "execution_invalid", executionFile.path, error, component);
      }
    } else if (executionFile && !tasksFile) {
      findings.push(finding("execution_invalid", "blocker", executionFile.path,
        "Commit a valid numbered tasks.md file or remove active execution settings after review.", component));
    }
  }
}

function sourceInventoryEntry(source: Blob | null, targetPath: string, targetBytes: Buffer, disposition: InventoryEntry["disposition"], reason: string): InventoryEntry {
  const target = blob(targetPath, source?.mode ?? "100644", targetBytes);
  return inventoryEntry(source, targetPath, target, disposition, reason);
}

function parseRunner(item: Blob, label: string): { raw: Record<string, unknown>; effective: EffectiveRunnerV2 } {
  const raw = asMapping(parseLiveYaml(item, label), label);
  return { raw, effective: effectiveV2(raw) };
}

function defaults() {
  return storeRunnerTemplate([{ harness: "codex", model: "session" }]);
}

/** Project pinned source blobs into one isolated Store component root. */
export function projectComponent(scope: Scope, id: string, source: Snapshot): Projection {
  const findings: Finding[] = [
    ...scope.findings.filter(item => !item.component || item.component === id),
    ...source.findings.map(item => ({ ...item, component: id })),
  ];
  if (!Object.hasOwn(scope.selection.components, id)) {
    findings.push(finding("component_unselected", "blocker", undefined, "Select this component before projecting its planning project.", id));
  }
  const selected = scope.selection.components[id];
  const pinnedCheckout = scope.components[id];
  if (!selected || !pinnedCheckout || source.checkout.repository !== selected.repository ||
      source.checkout.branch !== selected.branch || source.checkout.repository !== pinnedCheckout.repository ||
      source.checkout.branch !== pinnedCheckout.branch || source.checkout.head !== pinnedCheckout.head) {
    findings.push(finding("source_mismatch", "blocker", undefined, "Rebuild the source inventory from the selected repository, branch, and pinned commit.", id));
  }

  const entries = new Map(source.blobs.map(item => [item.path, item]));
  if (!entries.has("openspec/runner.yaml")) {
    findings.push(finding("runner_missing", "info", "openspec/runner.yaml", "Generate the standard Codex/session runner defaults for this component.", id));
  }
  addBlockingAssetFindings(source, id, findings);

  const destinationRoot = `components/${id}/openspec`;
  const targetBlobs = scope.store ? readTree(scope.store, scope.store.head, destinationRoot) : [];
  const occupied = targetBlobs.filter(item => item.path !== `${destinationRoot}/runner.yaml`);
  if (occupied.length) {
    findings.push(finding("destination_occupied", "blocker", occupied[0].path,
      "Reconcile the populated Store component manually; migration will not overwrite existing project files.", id));
  }
  const destinationRunner = targetBlobs.find(item => item.path === `${destinationRoot}/runner.yaml`);

  const edits: Edit[] = [];
  const inventoryEntries: InventoryEntry[] = [];
  const runnerSource = entries.get("openspec/runner.yaml");
  let expectedRunner: EffectiveRunnerV2 | undefined;
  let runnerAfter: Blob | undefined;
  let runnerDisposition: InventoryEntry["disposition"] = "generate";
  let runnerReason = "Generate Codex/session defaults using the same template as Store setup.";
  let runnerInventoryWritten = false;
  try {
    if (runnerSource) {
      const parsed = parseRunner(runnerSource, runnerSource.path);
      expectedRunner = parsed.effective;
      if (parsed.raw.version === 1) {
        configFrom(parsed.effective);
        const bytes = Buffer.from(stringify(parsed.effective));
        runnerAfter = blob(`${destinationRoot}/runner.yaml`, runnerSource.mode, bytes);
        runnerDisposition = "convert";
        runnerReason = "Convert version 1 effective settings to version 2: map defaultModel to agents.codex.defaultModel, set defaultAgent to codex, and retain concurrency, worktree, terminal, cleanup, setup, and verification settings. YAML comments are lost.";
        findings.push(finding("runner_v1_conversion", "warning", runnerSource.path,
          "Review the exact version 1 to version 2 conversion; effective settings are retained and comments are not.", id));
      } else {
        const bytes = Buffer.from(runnerSource.bytes);
        runnerAfter = blob(`${destinationRoot}/runner.yaml`, runnerSource.mode, bytes);
        runnerDisposition = "copy";
        runnerReason = "Preserve valid version 2 runner settings byte-for-byte.";
      }
    } else {
      expectedRunner = effectiveV2(defaults());
      configFrom(expectedRunner);
      runnerAfter = blob(`${destinationRoot}/runner.yaml`, "100644", Buffer.from(stringify(defaults())));
    }
  } catch (error) {
    settingError(findings, "runner_settings_invalid", runnerSource?.path ?? "openspec/runner.yaml", error, id);
    if (runnerSource) {
      inventoryEntries.push(inventoryEntry(runnerSource, null, null, "copy",
        "Blocked because the source runner settings could not be safely validated."));
      runnerInventoryWritten = true;
    }
  }

  if (destinationRunner) {
    try {
      const parsedExisting = parseRunner(destinationRunner, destinationRunner.path);
      if (parsedExisting.raw.version !== 2) {
        findings.push(finding("incompatible_runner_target", "blocker", destinationRunner.path,
          "The preinitialized Store target must already contain valid version 2 runner settings; reconcile it in a reviewed Store change.", id));
        inventoryEntries.push(inventoryEntry(runnerSource ?? null, null, null, runnerDisposition,
          "Blocked because the preinitialized Store runner is not version 2."));
        runnerInventoryWritten = true;
        runnerAfter = undefined;
      } else if (expectedRunner && sameEffective(parsedExisting.effective, expectedRunner)) {
        const original = runnerSource ?? null;
        inventoryEntries.push(inventoryEntry(original, destinationRunner.path, destinationRunner, "reuse",
          "Reuse the preinitialized runner because its validated effective version 2 settings match; preserve its exact Store bytes."));
        runnerInventoryWritten = true;
        edits.push({ path: destinationRunner.path, before: destinationRunner, after: destinationRunner,
          reason: "Reuse matching preinitialized runner bytes without rewriting the Store file." });
        runnerAfter = undefined;
      } else {
        findings.push(finding("incompatible_runner_target", "blocker", destinationRunner.path,
          "Reconcile the existing runner settings in a reviewed Store change; migration never overwrites different settings.", id));
        inventoryEntries.push(inventoryEntry(runnerSource ?? null, null, null, runnerDisposition,
          "Blocked because the preinitialized Store runner has different effective settings."));
        runnerInventoryWritten = true;
        runnerAfter = undefined;
      }
    } catch (error) {
      settingError(findings, "incompatible_runner_target", destinationRunner.path, error, id);
      inventoryEntries.push(inventoryEntry(runnerSource ?? null, null, null, runnerDisposition,
        "Blocked because the preinitialized Store runner is invalid or ambiguous."));
      runnerInventoryWritten = true;
      runnerAfter = undefined;
    }
  } else if (runnerAfter) {
    inventoryEntries.push(sourceInventoryEntry(runnerSource ?? null, runnerAfter.path, runnerAfter.bytes, runnerDisposition, runnerReason));
    runnerInventoryWritten = true;
    edits.push({ path: runnerAfter.path, before: null, after: runnerAfter, reason: runnerReason });
  }
  if (runnerSource && !runnerInventoryWritten) {
    inventoryEntries.push(inventoryEntry(runnerSource, null, null, "copy", "Blocked because no safe runner projection could be determined."));
  }

  const configYml = entries.get("openspec/config.yml");
  const configYaml = entries.get("openspec/config.yaml");
  const ambiguousConfig = !!configYml && !!configYaml;
  for (const item of source.blobs) {
    if (item.path === "openspec/runner.yaml" || ambiguousConfig && (item === configYml || item === configYaml)) continue;
    const isConfigYml = item.path === "openspec/config.yml" && !configYaml;
    const destination = isConfigYml ? `${destinationRoot}/config.yaml` : targetName(id, item.path);
    const reason = isConfigYml ? "Rename the sole config.yml to config.yaml without changing its raw bytes." : copyReason(item.path);
    const disposition: InventoryEntry["disposition"] = isConfigYml ? "rename" : "copy";
    const after = blob(destination, item.mode, Buffer.from(item.bytes));
    edits.push({ path: destination, before: null, after, reason });
    inventoryEntries.push(inventoryEntry(item, destination, after, disposition, reason));
  }
  if (ambiguousConfig) {
    for (const item of [configYaml!, configYml!]) {
      inventoryEntries.push(inventoryEntry(item, null, null, item === configYml ? "rename" : "copy",
        "Blocked because config.yaml and config.yml are both present."));
    }
  }

  inventoryEntries.sort((a, b) => bytewise(a.targetPath ?? a.sourcePath ?? "", b.targetPath ?? b.sourcePath ?? "") ||
    bytewise(a.sourcePath ?? "", b.sourcePath ?? ""));
  edits.sort((a, b) => bytewise(a.path, b.path));
  const projectionFindings = ordered(findings);
  const inventory: Inventory = {
    schemaVersion: 1,
    projectionVersion: 1,
    componentId: id,
    sourceRepository: source.checkout.repository,
    sourceBranch: source.checkout.branch,
    sourceCommit: source.checkout.head,
    sourceTree: source.tree,
    destinationRoot,
    counts: source.counts,
    entries: inventoryEntries,
    conversionRuleIds: inventoryEntries.filter(item => item.disposition === "convert" || item.disposition === "rename")
      .map(item => item.disposition === "convert" ? "runner-v1-to-v2" : "config-yml-to-yaml").sort(bytewise),
  };
  return { componentId: id, inventory, edits, findings: projectionFindings };
}

/** Ensure shared Store runner settings exist while leaving valid existing bytes untouched. */
export function sharedSettings(scope: Scope): Edit[] {
  if (!scope.store) return [];
  const path = "openspec/runner.yaml";
  const existing = readTree(scope.store, scope.store.head, path).find(item => item.path === path);
  if (existing) {
    const config = configFrom(parseLiveYaml(existing, path));
    if (config.version !== 1 && config.version !== 2) throw new Error("Unsupported shared Store runner version");
    return [];
  }
  const bytes = Buffer.from(stringify(defaults()));
  return [{ path, before: null, after: blob(path, "100644", bytes),
    reason: "Generate shared Codex/session runner defaults once using the Store setup template." }];
}
