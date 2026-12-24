import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parse, parseDocument } from "yaml";
import { storeCheckout, storeId, unredirectedStorePath } from "./planning-source.js";
import { machineMapSource, parseMachineMap, resolveMachineMap } from "./repository-map.js";
import { samePath } from "./platform-paths.js";
import { git, repository } from "./system.js";
import type { Checkout, Finding, Location, PlanInput, Scope, Selection } from "./migration-types.js";

const selectionLimit = 1024 * 1024;
const object = (value: unknown, label: string): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype)
    throw new Error(`Invalid migration ${label}`);
  return value as Record<string, unknown>;
};

function closed(value: Record<string, unknown>, fields: string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key) || ["__proto__", "constructor", "prototype"].includes(key))
      throw new Error(`Unknown or unsafe migration ${label} field: ${key}`);
  }
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim() || value !== value.trim() || /[\x00-\x1f\x7f]/.test(value))
    throw new Error(`Migration ${label} must be nonempty plain text`);
  return value;
}

function repositoryIdentity(value: unknown, label: string): string {
  const identity = text(value, label);
  if (isAbsolute(identity) || identity.startsWith("file:") || identity.startsWith(".") || identity.startsWith("~") ||
      identity.startsWith("\\") || /^[a-zA-Z]:[\\/]/.test(identity))
    throw new Error(`Migration ${label} requires a portable repository identity, not a checkout path`);
  if (identity.includes("://")) {
    let url: URL;
    try { url = new URL(identity); }
    catch { throw new Error(`Migration ${label} has an invalid repository identity`); }
    if (url.username || url.password) throw new Error(`Migration ${label} must not contain repository credentials`);
  }
  return identity;
}

function branchName(value: unknown, label: string): string {
  const branch = text(value, label);
  if (branch.startsWith("refs/") || branch.startsWith("-") || branch.startsWith("/") || branch.endsWith("/") ||
      branch.endsWith(".") || branch.includes("..") || branch.includes("@{") || branch === "@" ||
      /[\s~^:?*\[\\\x00-\x1f\x7f]/.test(branch) ||
      branch.split("/").some(part => !part || part.startsWith(".") || part.endsWith(".lock")))
    throw new Error(`Migration ${label} is not a literal local branch ref`);
  return branch;
}

function portableId(value: unknown, label: string): string {
  const id = text(value, label);
  storeId(id);
  return id;
}

function aliasKey(value: string): string {
  return value.normalize("NFC").toLowerCase();
}

function bytewise(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

function parseSelectionText(text: string): unknown {
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw new Error(`Duplicate or invalid migration selection keys: ${document.errors[0].message}`);
  try { return JSON.parse(text) as unknown; }
  catch (error) { throw new Error(`Invalid migration selection JSON: ${error instanceof Error ? error.message : String(error)}`); }
}

export function decodeSelection(bytes: Buffer): Selection {
  if (!Buffer.isBuffer(bytes) || bytes.length > selectionLimit) throw new Error("Migration selection must be a Buffer at most 1 MiB");
  let source: string;
  try { source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new Error("Migration selection must be valid UTF-8 JSON"); }
  const root = object(parseSelectionText(source), "selection");
  closed(root, ["version", "id", "store", "components"], "selection");
  if (root.version !== 1) throw new Error("Unsupported migration selection version");
  const id = portableId(root.id, "ID");

  const rawStore = object(root.store, "Store selection");
  closed(rawStore, ["id", "repository", "branch"], "Store selection");
  const store = {
    id: portableId(rawStore.id, "Store ID"),
    repository: repositoryIdentity(rawStore.repository, "Store repository"),
    branch: branchName(rawStore.branch, "Store branch"),
  };

  const rawComponents = object(root.components, "components");
  const keys = Object.keys(rawComponents);
  if (!keys.length) throw new Error("Migration selection requires at least one component");
  const aliases = new Map<string, string>();
  const components: Selection["components"] = {};
  for (const component of keys.sort(bytewise)) {
    portableId(component, "component ID");
    const alias = aliasKey(component), previousAlias = aliases.get(alias);
    if (previousAlias !== undefined) throw new Error(`Component IDs have a case or Unicode alias: ${previousAlias} and ${component}`);
    aliases.set(alias, component);
    const entry = object(rawComponents[component], `component ${component}`);
    closed(entry, ["repository", "branch"], `component ${component}`);
    components[component] = {
      repository: repositoryIdentity(entry.repository, `component ${component} repository`),
      branch: branchName(entry.branch, `component ${component} branch`),
    };
  }

  const sourceAliases = new Map<string, string>();
  for (const [component, entry] of [["@store", store], ...Object.entries(components)] as const) {
    const alias = aliasKey(entry.repository), previous = sourceAliases.get(alias);
    if (previous !== undefined) throw new Error(`Duplicate source repository alias for ${previous} and ${component}`);
    sourceAliases.set(alias, component);
  }

  return { version: 1, id, store, components };
}

function unavailable(component: string | undefined, scope: "store" | "component", detail: string): Finding {
  return {
    code: "checkout_unavailable",
    severity: "blocker",
    phase: "selection",
    scope,
    ...(component ? { component } : {}),
    remediation: detail,
  };
}

function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => bytewise(a.component ?? "", b.component ?? "") ||
    bytewise(a.path ?? "", b.path ?? "") || bytewise(a.code, b.code));
}

function selectedHead(root: string, branch: string): string | undefined {
  try {
    git(root, "check-ref-format", `refs/heads/${branch}`);
    const head = git(root, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`);
    return /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(head) ? head : undefined;
  } catch { return undefined; }
}

function checkoutAt(root: string, identity: string, branch: string): Checkout | undefined {
  const repo = repository(root), head = selectedHead(repo.root, branch);
  if (!head) return undefined;
  return { root: repo.root, common: repo.common, repository: identity, branch, head };
}

function rootKey(path: string): string {
  return resolve(path).normalize("NFC").toLowerCase();
}

function rootsOverlap(a: string, b: string): boolean {
  const aKey = rootKey(a), bKey = rootKey(b);
  if (aKey === bKey) return true;
  const parentOf = (parent: string, child: string) => {
    const parentKey = rootKey(parent).replace(/[\\/]+$/g, "").replaceAll("\\", "/");
    const childKey = rootKey(child).replace(/[\\/]+$/g, "").replaceAll("\\", "/");
    return childKey.startsWith(`${parentKey}/`);
  };
  return parentOf(a, b) || parentOf(b, a);
}

function validateStoreMetadata(store: Checkout, expectedId: string): void {
  const path = unredirectedStorePath(store.root, ".openspec-store", "store.yaml");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isFile() || stat.nlink > 1 || stat.size > selectionLimit) throw new Error("Store metadata must be a regular file at most 1 MiB");
  const metadata = object(parse(readFileSync(path, "utf8")), "metadata");
  const actualId = portableId(metadata.id, "Store metadata ID");
  if (actualId !== expectedId) throw new Error(`Store metadata ID ${actualId} differs from selected Store ID ${expectedId}`);
}

/** Resolve a receipt's explicit selection against only the identities required by this action. */
export function resolveSelectionScope(location: Location, selection: Selection, componentIds?: string[]): Scope {
  if (!location || typeof location !== "object" || typeof location.store !== "string" || !location.store.trim() ||
      typeof location.map !== "string" || !location.map.trim())
    throw new Error("Migration scope requires Store and map paths");
  selection = decodeSelection(Buffer.from(JSON.stringify(selection)));
  const mapSource = machineMapSource(location.map);
  if (!mapSource.bytes) throw new Error(`Machine map is missing: ${location.map}`);
  const machineMap = parseMachineMap(mapSource.bytes);
  const required = componentIds ?? Object.keys(selection.components);
  const seenRequested = new Set<string>();
  for (const id of required) {
    if (!Object.hasOwn(selection.components, id)) throw new Error(`Migration selection has no component ${id}`);
    if (seenRequested.has(id)) throw new Error(`Duplicate required component ${id}`);
    seenRequested.add(id);
  }

  const findings: Finding[] = [];
  const componentCheckouts: Record<string, Checkout> = {};
  const resolveIdentity = (identity: string, component?: string): string | undefined => {
    if (!Object.hasOwn(machineMap, identity)) {
      findings.push(unavailable(component, component ? "component" : "store", `Add an explicit machine map entry for repository ${identity}.`));
      return undefined;
    }
    try {
      // resolveMachineMap verifies identity and Git root. Calling it per requested identity keeps unselected paths offline.
      const resolved = resolveMachineMap({ [identity]: machineMap[identity] }, location.map)[identity];
      return resolved;
    } catch (error) {
      findings.push(unavailable(component, component ? "component" : "store", `Restore the mapped checkout for ${identity}: ${error instanceof Error ? error.message : String(error)}`));
      return undefined;
    }
  };

  const storeMappedRoot = resolveIdentity(selection.store.repository);
  let store: Checkout | undefined;
  if (storeMappedRoot) {
    try {
      const selectedStore = storeCheckout(location.store, selection.store.repository);
      if (!samePath(selectedStore.root, storeMappedRoot)) throw new Error("--store does not match its selected machine map entry");
      store = checkoutAt(selectedStore.root, selection.store.repository, selection.store.branch);
      if (!store) findings.push(unavailable(undefined, "store", `Create or restore the selected local Store branch ${selection.store.branch} with an initial commit.`));
      else validateStoreMetadata(store, selection.store.id);
    } catch (error) {
      findings.push(unavailable(undefined, "store", `Make the selected Store checkout and branch available: ${error instanceof Error ? error.message : String(error)}`));
      store = undefined;
    }
  }

  for (const component of [...required].sort(bytewise)) {
    const selected = selection.components[component];
    const root = resolveIdentity(selected.repository, component);
    if (!root) continue;
    try {
      const checkout = checkoutAt(root, selected.repository, selected.branch);
      if (!checkout) {
        findings.push(unavailable(component, "component", `Restore the selected local branch ${selected.branch} with an initial commit.`));
        continue;
      }
      componentCheckouts[component] = checkout;
    } catch (error) {
      findings.push(unavailable(component, "component", `Restore the selected checkout: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  const checkouts = [ ...(store ? [store] : []), ...Object.values(componentCheckouts) ];
  for (let i = 0; i < checkouts.length; i++) {
    for (let j = i + 1; j < checkouts.length; j++) {
      const a = checkouts[i], b = checkouts[j];
      if (rootsOverlap(a.root, b.root)) throw new Error(`Selected checkout roots overlap or alias: ${a.root} and ${b.root}`);
      if (rootKey(a.common) === rootKey(b.common)) throw new Error(`Selected checkouts share a Git common directory: ${a.root} and ${b.root}`);
    }
  }

  return {
    selection,
    ...(store ? { store } : {}),
    components: Object.fromEntries(Object.entries(componentCheckouts).sort(([a], [b]) => bytewise(a, b))),
    mapPath: resolve(location.map),
    mapIdentity: mapSource.identity,
    findings: sortFindings(findings),
  };
}

export function resolveScope(input: PlanInput): Scope {
  if (!input || typeof input !== "object" || typeof input.store !== "string" || !input.store.trim() ||
      typeof input.map !== "string" || !input.map.trim() || typeof input.file !== "string" || !input.file.trim())
    throw new Error("Migration plan requires Store, map, and selection file paths");
  const file = resolve(input.file);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat || !stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1 || stat.size > selectionLimit)
    throw new Error("Migration selection requires an existing regular file at most 1 MiB");
  let selection: Selection;
  try { selection = decodeSelection(readFileSync(file)); }
  catch (error) { throw new Error(`Invalid migration selection in ${file}: ${error instanceof Error ? error.message : String(error)}`); }
  return {
    ...resolveSelectionScope(input, selection),
    input: { store: resolve(input.store), map: resolve(input.map), file },
  };
}
