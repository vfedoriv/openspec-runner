import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { decodeManifest } from "./coordination-state.js";
import { safeContextPath } from "./openspec-context.js";
import { measureTree, observeCheckout, readTree, type TreeMeasure } from "./migration-git.js";
import { storeId, unredirectedStorePath } from "./planning-source.js";
import type { Blob, Checkout, Finding, InventoryCounts, Scope, Snapshot } from "./migration-types.js";

export interface InventoryLimits {
  maxBlobBytes: number;
  maxTotalBytes: number;
  maxEntries: number;
}

const defaultLimits: InventoryLimits = {
  maxBlobBytes: 16 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxEntries: 50_000,
};

function bytewise(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

function finding(code: string, path: string | undefined, remediation: string, scope = "source"): Finding {
  return { code, severity: "blocker", phase: "inventory", scope, ...(path ? { path } : {}), remediation };
}

function ordered(findings: Finding[]): Finding[] {
  const unique = new Map<string, Finding>();
  for (const item of findings) unique.set(JSON.stringify([item.code, item.component ?? "", item.path ?? ""]), item);
  return [...unique.values()].sort((a, b) => bytewise(a.component ?? "", b.component ?? "") ||
    bytewise(a.path ?? "", b.path ?? "") || bytewise(a.code, b.code));
}

function isPortableSegment(part: string): boolean {
  return !/[<>:"|?*]/.test(part) && !/[. ]$/.test(part) &&
    !/^(?:\.git|\.openspec-runner)$/i.test(part) &&
    !/^(?:aux|con|prn|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part);
}

function aliasFindings(paths: string[], scope: string): Finding[] {
  const seen = new Map<string, { spelling: string; directory: boolean }>();
  const findings: Finding[] = [];
  for (const path of paths) {
    const parts = path.split("/");
    let spelling = "";
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      spelling = spelling ? `${spelling}/${part}` : part;
      const directory = index < parts.length - 1;
      const key = spelling.normalize("NFC").toUpperCase();
      const prior = seen.get(key);
      if (prior && (prior.spelling !== spelling || prior.directory !== directory)) {
        findings.push(finding("path_alias", path, `Rename colliding portable path ${prior.spelling} or ${spelling} before migration.`, scope));
      } else seen.set(key, { spelling, directory });
      if (!isPortableSegment(part)) findings.push(finding("unsafe_portable_path", path, "Rename paths that are invalid or reserved on supported filesystems before migration.", scope));
    }
  }
  return findings;
}

interface TreeNode {
  files: Map<string, Blob>;
  directories: Map<string, TreeNode>;
}

function gitTreeId(blobs: Blob[], objectLength: number, prefix: string): string {
  const algorithm = objectLength === 64 ? "sha256" : "sha1";
  const objectHash = (kind: "blob" | "tree", bytes: Buffer) => createHash(algorithm)
    .update(`${kind} ${bytes.length}\0`, "ascii").update(bytes).digest();
  const blobIds = new Map<string, Buffer>();
  for (const blob of blobs) blobIds.set(blob.path, objectHash("blob", blob.bytes));
  const root: TreeNode = { files: new Map(), directories: new Map() };
  for (const blob of blobs) {
    const parts = blob.path.slice(prefix.length + 1).split("/");
    let node = root;
    for (const part of parts.slice(0, -1)) {
      if (!node.directories.has(part)) node.directories.set(part, { files: new Map(), directories: new Map() });
      node = node.directories.get(part)!;
    }
    node.files.set(parts.at(-1)!, blob);
  }
  const hashNode = (node: TreeNode): Buffer => {
    const entries: Array<{ name: string; sort: Buffer; mode: string; object: Buffer }> = [];
    for (const [name, child] of node.directories) entries.push({ name, sort: Buffer.from(`${name}/`, "utf8"), mode: "40000", object: hashNode(child) });
    for (const [name, blob] of node.files) entries.push({ name, sort: Buffer.from(name, "utf8"), mode: blob.mode, object: blobIds.get(blob.path)! });
    entries.sort((a, b) => Buffer.compare(a.sort, b.sort));
    const body = Buffer.concat(entries.flatMap(entry => [
      Buffer.from(`${entry.mode} ${entry.name}\0`, "utf8"), entry.object,
    ]));
    return objectHash("tree", body);
  };
  return hashNode(root).toString("hex");
}

function physicalFindings(repo: Checkout, trackedPaths: string[], scope: string): Finding[] {
  const findings: Finding[] = [];
  const expectedDirectories = new Set<string>();
  for (const path of trackedPaths) {
    const parts = path.split("/");
    for (let length = 1; length < parts.length; length++) expectedDirectories.add(parts.slice(0, length).join("/"));
  }

  let root: string;
  try { root = unredirectedStorePath(repo.root, scope); }
  catch {
    return [finding("unsafe_working_redirect", scope, "Replace redirected or non-directory ancestors before migration.", scope)];
  }
  const walk = (absolute: string, relative: string) => {
    let stat;
    try { stat = lstatSync(absolute); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") findings.push(finding("working_path_unavailable", relative, "Make the selected path locally readable before migration.", scope));
      return;
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      if (stat.isFile() && stat.nlink > 1) findings.push(finding("hard_link", relative, "Replace hard-linked project files with ordinary files before migration.", scope));
      return;
    }
    let names: Buffer[];
    try { names = readdirSync(absolute, { encoding: "buffer" }); }
    catch { findings.push(finding("working_path_unavailable", relative, "Make the selected directory locally readable before migration.", scope)); return; }
    names.sort(Buffer.compare);
    for (const bytes of names) {
      let name: string;
      try { name = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { findings.push(finding("unsupported_path_encoding", relative, "Rename paths with invalid UTF-8 before migration.", scope)); continue; }
      const path = `${relative}/${name}`;
      try { safeContextPath(path); }
      catch { findings.push(finding("unsafe_working_path", relative, "Rename unsafe working-tree paths before migration.", scope)); continue; }
      if (name === ".git") {
        findings.push(finding("nested_checkout", path, "Review and remove or relocate nested Git metadata before migration.", scope));
        continue;
      }
      const child = join(absolute, name);
      let childStat;
      try { childStat = lstatSync(child); }
      catch { findings.push(finding("working_path_unavailable", path, "Make the selected path locally readable before migration.", scope)); continue; }
      if (childStat.isSymbolicLink()) {
        findings.push(finding("unsafe_working_redirect", path, "Replace symlinks and junctions under the project before migration.", scope));
      } else if (childStat.isDirectory()) {
        if (!expectedDirectories.has(path)) findings.push(finding("untracked_directory", path, "Remove or commit the empty or untracked directory before migration.", scope));
        try { unredirectedStorePath(repo.root, path); walk(child, path); }
        catch { findings.push(finding("unsafe_working_redirect", path, "Replace redirected or non-directory ancestors before migration.", scope)); }
      } else if (childStat.isFile() && childStat.nlink > 1) {
        findings.push(finding("hard_link", path, "Replace hard-linked project files with ordinary files before migration.", scope));
      }
    }
  };
  walk(root, scope);
  return findings;
}

function validateLimits(limits: InventoryLimits): void {
  for (const name of Object.keys(defaultLimits) as (keyof InventoryLimits)[]) {
    const value = limits?.[name];
    const ceiling = defaultLimits[name];
    if (!Number.isSafeInteger(value) || value < 1 || value > ceiling)
      throw new Error(`Inventory ${name} must be between 1 and ${ceiling}`);
  }
}

function isReadLimit(error: unknown): boolean {
  const detail = error instanceof Error ? error.message : String(error);
  return /exceeds the \d+ entry read limit|exceeds the \d+ byte read limit|blob batch exceeds|blob batch payload length/i.test(detail);
}

/** Inventory a pinned source project while reusing the offline index and worktree guard. */
export function inventorySource(repo: Checkout, limits: InventoryLimits = defaultLimits): Snapshot {
  validateLimits(limits);
  const findings = observeCheckout(repo, ["openspec"]);
  let all: Blob[] = [];
  let tree = "";
  try {
    all = readTree(repo, repo.head, "openspec");
    if (all.length) tree = gitTreeId(all, repo.head.length, "openspec");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const code = /submodule/i.test(detail) ? "submodule" : isReadLimit(error) ? "inventory_limit" : "tree_unavailable";
    const remediation = code === "inventory_limit"
      ? `Inventory limits are ${defaultLimits.maxBlobBytes} bytes per file, ${defaultLimits.maxTotalBytes} bytes per project, and ${defaultLimits.maxEntries} files. Reduce oversized files or select a smaller explicit group. Detail: ${detail}`
      : `Restore a complete local project tree before migration: ${detail}`;
    findings.push(finding(code, undefined, remediation));
  }

  const trackedPaths = all.map(blob => blob.path);
  findings.push(...aliasFindings(trackedPaths, "source"));
  findings.push(...physicalFindings(repo, trackedPaths, "openspec"));
  for (const path of trackedPaths) {
    if (path === "openspec/.local/store-checkout.yaml")
      findings.push(finding("store_pointer", path, "Remove or separately reconcile the local Store pointer before migration."));
    if (/^openspec\/(?:\.local|\.openspec-runner|\.cache|cache)(?:\/|$)/.test(path))
      findings.push(finding("runtime_data", path, "Remove or separately recover tracked runtime, cache, or machine-local state before migration."));
  }
  let totalBytes = 0;
  for (const blob of all) {
    totalBytes += blob.bytes.length;
    if (blob.bytes.length > limits.maxBlobBytes)
      findings.push(finding("inventory_blob_limit", blob.path, `Reduce files to at most ${limits.maxBlobBytes} bytes each or select a smaller project.`));
    if (!(["100644", "100755"].includes(blob.mode)))
      findings.push(finding("unsupported_file_mode", blob.path, "Replace symlinks or other special Git entries with ordinary files before migration."));
  }
  if (all.length > limits.maxEntries)
    findings.push(finding("inventory_entry_limit", undefined, `Reduce the project below ${limits.maxEntries} files or select a smaller project.`));
  if (totalBytes > limits.maxTotalBytes)
    findings.push(finding("inventory_size_limit", undefined, `Reduce the selected project below ${limits.maxTotalBytes} bytes or select a smaller project.`));

  const blobs = all.filter(blob => ["100644", "100755"].includes(blob.mode));
  if (!blobs.length) findings.push(finding("empty_project", undefined, "Commit a nonempty openspec project with ordinary files before migration."));
  const active = new Set<string>(), archived = new Set<string>();
  let specs = 0;
  for (const blob of blobs) {
    if (/^openspec\/specs\//.test(blob.path)) specs++;
    const activeChange = /^openspec\/changes\/([^/]+)\//.exec(blob.path);
    if (activeChange && activeChange[1] !== "archive") active.add(activeChange[1]);
    const archive = /^openspec\/changes\/archive\/([^/]+)(?:\/|$)/.exec(blob.path);
    if (archive) archived.add(archive[1]);
  }
  const counts: InventoryCounts = { specs, active: active.size, archived: archived.size, trackedFiles: blobs.length };
  return { checkout: repo, tree, blobs, counts, findings: ordered(findings) };
}

function prefixMatches(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

interface RunningBudget { bytes: number; entries: number; exceeded: boolean }

function groupLimit(code: string, remediation: string, component?: string): Finding {
  return { ...finding(code, undefined, remediation, "group"), ...(component ? { component } : {}) };
}

function measureOverLimit(measure: TreeMeasure, budget: RunningBudget, limits: InventoryLimits): string[] {
  const codes: string[] = [];
  if (measure.maxBlobBytes > limits.maxBlobBytes) codes.push("inventory_group_blob_limit");
  if (budget.bytes + measure.bytes > limits.maxTotalBytes) codes.push("inventory_group_size_limit");
  if (budget.entries + measure.entries > limits.maxEntries) codes.push("inventory_group_entry_limit");
  return codes;
}

function storeReadWithBudget(
  store: Checkout,
  prefix: string,
  limits: InventoryLimits,
  budget: RunningBudget,
  aggregate: boolean,
  findings: Finding[],
): Blob[] {
  let measure: TreeMeasure;
  try { measure = measureTree(store, store.head, prefix); }
  catch (error) {
    if (isReadLimit(error)) {
      const detail = error instanceof Error ? error.message : String(error);
      const entryLimit = /entry read limit/i.test(detail);
      const code = aggregate ? (entryLimit ? "inventory_group_entry_limit" : "inventory_group_size_limit") : "store_inventory_limit";
      findings.push(finding(code, prefix,
        `Store inspection exceeds the bounded read limits. Use a smaller explicit selection. Detail: ${detail}`,
        aggregate ? "group" : "store"));
      budget.exceeded = true;
    } else findings.push(storeReadFinding("store_tree_unavailable", prefix, "Restore readable Store inputs", error));
    return [];
  }

  const limitCodes = measureOverLimit(measure, budget, limits);
  if (limitCodes.length) {
    budget.exceeded = true;
    for (const code of limitCodes) {
      const remediation = code === "inventory_group_blob_limit"
        ? `A Store file is ${measure.maxBlobBytes} bytes; the per-file limit is ${limits.maxBlobBytes}. Resolve it or select a smaller group.`
        : code === "inventory_group_size_limit"
          ? `The selected group would read ${budget.bytes + measure.bytes} bytes; the limit is ${limits.maxTotalBytes}. Reduce file sizes or select fewer components.`
          : `The selected group would read ${budget.entries + measure.entries} files; the limit is ${limits.maxEntries}. Select fewer components.`;
      findings.push(finding(aggregate ? code : code.replace("inventory_group_", "store_inventory_"), prefix, remediation,
        aggregate ? "group" : "store"));
    }
    return [];
  }

  try {
    const blobs = readTree(store, store.head, prefix);
    budget.bytes += measure.bytes;
    budget.entries += measure.entries;
    return blobs;
  } catch (error) {
    findings.push(storeReadFinding("store_tree_unavailable", prefix, "Restore readable Store inputs", error));
    return [];
  }
}

function validateStorePath(root: string, path: string, directory: boolean): void {
  safeContextPath(path);
  unredirectedStorePath(root, path);
  const parts = path.split("/");
  let current = resolve(root);
  for (let index = 0; index < parts.length; index++) {
    current = join(current, parts[index]);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) return;
    if (index < parts.length - 1 || directory) {
      if (!stat.isDirectory()) throw new Error(`Non-directory Store ancestor at ${parts.slice(0, index + 1).join("/")}`);
    } else if (stat.isDirectory()) {
      throw new Error(`Expected a Store file at ${path}`);
    }
  }
}

function storeReadFinding(code: string, path: string | undefined, label: string, error: unknown): Finding {
  const detail = error instanceof Error ? error.message : String(error);
  if (isReadLimit(error))
    return finding("store_inventory_limit", path,
      `Store inspection limits are ${defaultLimits.maxBlobBytes} bytes per file, ${defaultLimits.maxTotalBytes} bytes per batch, and ${defaultLimits.maxEntries} entries. Resolve destinations in smaller explicit selections. Detail: ${detail}`, "store");
  return finding(code, path, `${label}: ${detail}`, "store");
}

/** Check only the affected Store target, shared output, metadata, and manifests that can own it. */
function inspectDestinationWithBudget(scope: Scope, component: string, limits: InventoryLimits, budget: RunningBudget, aggregate = false): Finding[] {
  const findings: Finding[] = [];
  try { storeId(component); }
  catch { return [finding("invalid_component_id", undefined, "Choose a portable Store component ID.", "store")]; }
  const selected = scope.selection.components[component];
  if (!selected) return [finding("component_unselected", undefined, "Select this component before inspecting its Store destination.", "store")];
  const source = scope.components[component];
  if (!source || source.repository !== selected.repository || source.branch !== selected.branch)
    findings.push(finding("disconnected_ownership", undefined, "Resolve the selected component checkout and verify its repository and branch identity.", "store"));
  const store = scope.store;
  if (!store) return ordered([...findings, finding("checkout_unavailable", undefined, "Restore the selected Store checkout and branch before inspecting destinations.", "store")]);
  if (store.repository !== scope.selection.store.repository || store.branch !== scope.selection.store.branch)
    findings.push(finding("disconnected_ownership", undefined, "Resolve the selected Store checkout and verify its repository and branch identity.", "store"));

  const target = `components/${component}/openspec`;
  const checkedPaths = [target, "openspec/runner.yaml", ".openspec-store/store.yaml"];
  for (const [index, path] of checkedPaths.entries()) {
    try { validateStorePath(store.root, path, index === 0); }
    catch { findings.push(finding("unsafe_store_path", path, "Replace redirected or nonportable Store paths before migration.", "store")); }
  }

  let componentTree: Blob[] = [];
  let featureTree: Blob[] = [];
  let manifestTree: Blob[] = [];
  let sharedTree: Blob[] = [];
  let metadataTree: Blob[] = [];
  componentTree = storeReadWithBudget(store, "components", limits, budget, aggregate, findings);
  if (budget.exceeded) return ordered([...findings, finding("inventory_scope_unscanned", undefined,
    "Store destination checks stopped at the group read limit; rerun with fewer selected components.", aggregate ? "group" : "store")]);
  featureTree = storeReadWithBudget(store, "runner/features", limits, budget, aggregate, findings);
  if (budget.exceeded) return ordered([...findings, finding("inventory_scope_unscanned", undefined,
    "Store manifest checks stopped at the group read limit; rerun with fewer selected components.", aggregate ? "group" : "store")]);
  manifestTree = featureTree.filter(blob => /(?:^|\/)manifest\.yaml$/.test(blob.path));
  sharedTree = storeReadWithBudget(store, "openspec/runner.yaml", limits, budget, aggregate, findings);
  if (budget.exceeded) return ordered([...findings, finding("inventory_scope_unscanned", undefined,
    "Shared output checks stopped at the group read limit; rerun with fewer selected components.", aggregate ? "group" : "store")]);
  metadataTree = storeReadWithBudget(store, ".openspec-store/store.yaml", limits, budget, aggregate, findings);
  if (budget.exceeded) return ordered([...findings, finding("inventory_scope_unscanned", undefined,
    "Store metadata checks stopped at the group read limit; rerun with fewer selected components.", aggregate ? "group" : "store")]);

  findings.push(...aliasFindings([...componentTree, ...featureTree, ...sharedTree, ...metadataTree].map(blob => blob.path), "store"));
  const idKey = component.normalize("NFC").toUpperCase();
  for (const blob of componentTree) {
    const match = /^components\/([^/]+)(?:\/|$)/.exec(blob.path);
    if (match && match[1] !== component && match[1].normalize("NFC").toUpperCase() === idKey)
      findings.push(finding("component_path_alias", blob.path, `Choose a component ID that does not alias existing Store project ${match[1]}.`, "store"));
  }
  const existingTarget = componentTree.filter(blob => prefixMatches(blob.path, target));
  const targetAncestorFile = componentTree.find(blob => target.startsWith(`${blob.path}/`));
  if (targetAncestorFile)
    findings.push(finding("destination_occupied", targetAncestorFile.path, "Replace or reconcile the file blocking the Store project path before migration.", "store"));
  const runnerCandidate = existingTarget.length === 1 && existingTarget[0].path === `${target}/runner.yaml` &&
    ["100644", "100755"].includes(existingTarget[0].mode);
  if (existingTarget.length && !runnerCandidate)
    findings.push(finding("destination_occupied", target, "Reconcile the existing Store project manually; migration never overwrites populated targets.", "store"));

  const targetManifestPaths: string[] = [];
  for (const manifest of manifestTree) {
    try {
      const parsed = parse(new TextDecoder("utf-8", { fatal: true }).decode(manifest.bytes));
      const value = decodeManifest({ value: parsed });
      if (value.version !== 2) continue;
      for (const [id, entry] of Object.entries(value.components)) {
        if (id.normalize("NFC").toUpperCase() === idKey || entry.planning.openspecRoot.normalize("NFC").toUpperCase() === target.normalize("NFC").toUpperCase()) {
          targetManifestPaths.push(manifest.path);
          if (entry.repository !== selected.repository)
            findings.push(finding("disconnected_ownership", manifest.path, `Existing manifest ${value.featureId} assigns this Store target to ${entry.repository}; reconcile ownership before migration.`, "store"));
          else findings.push(finding("destination_owned", manifest.path, `Existing manifest ${value.featureId} already refers to this Store target.`, "store"));
        }
      }
    } catch (error) {
      findings.push(finding("store_manifest_invalid", manifest.path, `Resolve this Store manifest before ownership can be established: ${error instanceof Error ? error.message : String(error)}`, "store"));
    }
  }

  const observePaths = [...checkedPaths, ...targetManifestPaths];
  findings.push(...observeCheckout(store, observePaths).map(item => ({ ...item, scope: "store" })));
  findings.push(...physicalFindings(store, componentTree.map(blob => blob.path), target));

  const metadata = metadataTree.find(blob => blob.path === ".openspec-store/store.yaml");
  if (metadata) {
    try {
      const value = parse(new TextDecoder("utf-8", { fatal: true }).decode(metadata.bytes)) as { id?: unknown };
      if (value?.id !== scope.selection.store.id)
        findings.push(finding("store_metadata_mismatch", metadata.path, "Resolve Store metadata so its ID matches the selected Store.", "store"));
    } catch (error) {
      findings.push(finding("store_metadata_invalid", metadata.path, `Resolve Store metadata before migration: ${error instanceof Error ? error.message : String(error)}`, "store"));
    }
  }

  return ordered(findings);
}

/** Check one target with a fresh budget. Group callers should use inventorySelection. */
export function inspectDestination(scope: Scope, component: string): Finding[] {
  return inspectDestinationWithBudget(scope, component, defaultLimits, { bytes: 0, entries: 0, exceeded: false });
}

export interface UnscannedInventoryScope {
  component: string;
  scope: "source" | "destination";
}

export interface SelectionInventory {
  sources: Record<string, Snapshot>;
  destinations: Record<string, Finding[]>;
  unscannedScopes: UnscannedInventoryScope[];
  findings: Finding[];
}

/** Inventory all selected sources and destinations under cumulative selection limits. */
export function inventorySelection(scope: Scope, limits: InventoryLimits = defaultLimits): SelectionInventory {
  validateLimits(limits);
  const sourceIds = Object.keys(scope.selection.components).sort(bytewise);
  const sources: Record<string, Snapshot> = {};
  const destinations: Record<string, Finding[]> = {};
  const findings = [...scope.findings];
  const sourceBudget: RunningBudget = { bytes: 0, entries: 0, exceeded: false };
  const groupBudget: RunningBudget = { bytes: 0, entries: 0, exceeded: false };
  const unscannedScopes: UnscannedInventoryScope[] = [];
  const unscannedKeys = new Set<string>();
  const markUnscanned = (component: string, kind: "source" | "destination", reason: string) => {
    const key = `${component}\0${kind}`;
    if (unscannedKeys.has(key)) return;
    unscannedKeys.add(key);
    unscannedScopes.push({ component, scope: kind });
    const item = groupLimit("inventory_scope_unscanned", `${kind} scope for ${component} was not fully inspected. ${reason}`, component);
    findings.push(item);
    if (kind === "destination") destinations[component] = [...(destinations[component] ?? []), item];
  };
  const markRemainder = (start: number, reason: string) => {
    for (const component of sourceIds.slice(start)) {
      markUnscanned(component, "source", reason);
      markUnscanned(component, "destination", reason);
    }
  };

  for (let index = 0; index < sourceIds.length; index++) {
    const component = sourceIds[index];
    const checkout = scope.components[component];
    if (checkout) {
      let measured: TreeMeasure | undefined;
      try { measured = measureTree(checkout, checkout.head, "openspec"); }
      catch (error) {
        if (isReadLimit(error)) {
          const detail = error instanceof Error ? error.message : String(error);
          const entryLimit = /entry read limit/i.test(detail);
          findings.push(groupLimit(entryLimit ? "inventory_group_entry_limit" : "inventory_group_size_limit",
            `Cannot inspect the selected source within the bounded group limit. Reduce file sizes or select fewer components. Detail: ${detail}`, component));
          markRemainder(index, "The cumulative group limit was reached before this scope could be read.");
          break;
        }
      }

      if (measured) {
        const exceeded = measureOverLimit(measured, groupBudget, limits);
        if (exceeded.length) {
          for (const code of exceeded) findings.push(groupLimit(code,
            code === "inventory_group_blob_limit"
              ? `A source file is ${measured.maxBlobBytes} bytes; the per-file limit is ${limits.maxBlobBytes}. Reduce it or select a smaller group.`
              : code === "inventory_group_size_limit"
                ? `The next source would bring the selected group to ${groupBudget.bytes + measured.bytes} bytes; the limit is ${limits.maxTotalBytes}. Reduce files or select fewer components.`
                : `The next source would bring the selected group to ${groupBudget.entries + measured.entries} files; the limit is ${limits.maxEntries}. Select fewer components.`, component));
          markRemainder(index, "The cumulative group limit was reached before this scope could be read.");
          break;
        }
        sourceBudget.bytes += measured.bytes;
        sourceBudget.entries += measured.entries;
        groupBudget.bytes += measured.bytes;
        groupBudget.entries += measured.entries;
      }

      const snapshot = inventorySource(checkout, limits);
      sources[component] = snapshot;
      findings.push(...snapshot.findings.map(item => ({ ...item, component })));
    } else {
      markUnscanned(component, "source", "The selected checkout is unavailable; restore it before inventory.");
    }

    const componentFindings = inspectDestinationWithBudget(scope, component, limits, groupBudget, true)
      .map(item => item.scope === "group" ? item : ({ ...item, component }));
    destinations[component] = componentFindings;
    findings.push(...componentFindings);
    if (groupBudget.exceeded) {
      markUnscanned(component, "destination", "Store destination inspection stopped at the cumulative group limit.");
      markRemainder(index + 1, "The cumulative group limit was reached before this scope could be read.");
      break;
    }
  }

  if (sourceBudget.bytes > limits.maxTotalBytes)
    findings.push(groupLimit("inventory_group_size_limit", `The selected source group contains ${sourceBudget.bytes} bytes; the limit is ${limits.maxTotalBytes}. Reduce file sizes or select fewer components.`));
  if (sourceBudget.entries > limits.maxEntries)
    findings.push(groupLimit("inventory_group_entry_limit", `The selected source group contains ${sourceBudget.entries} files; the limit is ${limits.maxEntries}. Select fewer components or reduce the inventory.`));

  return {
    sources: Object.fromEntries(Object.entries(sources).sort(([a], [b]) => bytewise(a, b))),
    destinations: Object.fromEntries(Object.entries(destinations).sort(([a], [b]) => bytewise(a, b))),
    unscannedScopes: unscannedScopes.sort((a, b) => bytewise(a.component, b.component) || bytewise(a.scope, b.scope)),
    findings: ordered(findings),
  };
}
