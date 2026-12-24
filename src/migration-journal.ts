import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { parseDocument } from "yaml";
import { stableDigest } from "./coordination-state.js";
import { publishExclusive, replaceJson } from "./platform-files.js";
import { unredirectedPath } from "./platform-paths.js";
import { migrationDigest } from "./migration-evidence.js";
import { decodeSelection } from "./migration-selection.js";
import { gitRaw, repository, locked } from "./system.js";
import type { Candidate, Checkout, Edit, PlanInput, Selection } from "./migration-types.js";

export interface CommitIdentity {
  name: string;
  email: string;
  timestamp: string;
}

/** Exact author and committer data used by plumbing when rebuilding the same commit. */
export interface CommitMetadata {
  author: CommitIdentity;
  committer: CommitIdentity;
  message: string;
}

export type JournalStage = "intent" | "built" | "publishing" | "published" | "completed" | "rejected" | "abandoned";

export interface JournalObservation {
  at: string;
  stage: "published" | "rejected" | "abandoned";
  outcome: "published" | "rejected" | "not_attempted";
  ref: string | null;
  commit: string | null;
  detail: string;
}

/** Private local restart evidence. File content is represented only by path, mode, size and digest. */
export interface Journal {
  version: 1;
  generation: number;
  action: Candidate["action"];
  id: string;
  component?: string;
  operationId: string;
  predecessor: string | null;
  selection: Selection;
  input: PlanInput;
  mapIdentity: unknown;
  checkouts: { store: Checkout; components: Record<string, Checkout | null> };
  target: Checkout;
  parent: string;
  expectedAbsentRef: string;
  receiptDigest: string;
  ruleVersions: { journal: 1; projection: 1; evidence: 1 };
  metadata: CommitMetadata;
  edits: Array<{
    path: string;
    before: { path: string; mode: string; bytes: number; digest: string } | null;
    after: { path: string; mode: string; bytes: number; digest: string } | null;
    reason: string;
  }>;
  stage: JournalStage;
  tree?: string;
  commit?: string;
  observations: JournalObservation[];
  repairHints: string[];
  digest: string;
}

const terminal = new Set<JournalStage>(["completed", "rejected", "abandoned"]);
const digestPattern = /^[a-f0-9]{64}$/;
const objectIdPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const segmentPattern = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const bytewise = (left: string, right: string) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
const validSegment = (value: string) => segmentPattern.test(value) &&
  !/^(?:aux|con|prn|nul|com[0-9]|lpt[0-9])$/i.test(value) && !["__proto__", "constructor", "prototype"].includes(value);

function journalPath(common: string, id: string, operationId: string): string {
  if (!validSegment(id) || !digestPattern.test(operationId)) throw new Error("Migration journal identity is invalid");
  return resolve(common, "openspec-runner", "migrations", id, `${operationId}.json`);
}

function ensureUnredirected(path: string, label: string): void {
  if (!unredirectedPath(path)) throw new Error(`Redirected migration journal ${label}`);
}

function checkoutEqual(left: Checkout, right: Checkout): boolean {
  return stableDigest({ value: left }) === stableDigest({ value: right });
}

function validateMetadata(value: CommitMetadata): void {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !["author", "committer", "message"].includes(key)))
    throw new Error("Migration commit metadata has unknown or missing fields");
  for (const [label, identity] of [["author", value.author], ["committer", value.committer]] as const) {
    if (!identity || typeof identity !== "object" || Array.isArray(identity) ||
        Object.keys(identity).some(key => !["name", "email", "timestamp"].includes(key)) ||
        Object.keys(identity).length !== 3 ||
        [identity.name, identity.email, identity.timestamp].some(text => typeof text !== "string" || !text || /[\x00-\x1f\x7f]/.test(text)) ||
        !(Number.isFinite(Date.parse(identity.timestamp)) || /^\d{1,12} [+-]\d{4}$/.test(identity.timestamp)))
      throw new Error(`Migration ${label} identity or timestamp is invalid`);
  }
  if (typeof value.message !== "string" || !value.message.trim() || value.message.includes("\0"))
    throw new Error("Migration commit message is invalid");
}

function localIdentity(root: string, variable: "GIT_AUTHOR_IDENT" | "GIT_COMMITTER_IDENT"): CommitIdentity {
  const raw = gitRaw(root, "var", variable).trim();
  const match = /^(.*) <([^<>]+)> (\d{1,12}) ([+-]\d{4})$/.exec(raw);
  if (!match || !match[1].trim() || !match[2].trim()) throw new Error(`Git returned an invalid ${variable} identity`);
  return { name: match[1], email: match[2], timestamp: `${match[3]} ${match[4]}` };
}

/** Freeze verified local Git author/committer identities and their timestamps for a journaled commit. */
export function verifiedCommitMetadata(store: Checkout, message: string): CommitMetadata {
  const checked = ensureStore(store);
  const metadata = {
    author: localIdentity(checked.root, "GIT_AUTHOR_IDENT"),
    committer: localIdentity(checked.root, "GIT_COMMITTER_IDENT"),
    message,
  };
  validateMetadata(metadata);
  return metadata;
}

function editRecord(edit: Edit) {
  const side = (blob: Edit["before"]) => blob ? {
    path: blob.path,
    mode: blob.mode,
    bytes: blob.bytes.length,
    digest: blob.digest,
  } : null;
  return { path: edit.path, before: side(edit.before), after: side(edit.after), reason: edit.reason };
}

function snapshotEdit(edit: Edit): unknown {
  const side = (blob: Edit["before"]) => blob ? {
    path: blob.path,
    mode: blob.mode,
    bytes: blob.bytes.toString("base64"),
    digest: blob.digest,
  } : null;
  return { path: edit.path, before: side(edit.before), after: side(edit.after), reason: edit.reason };
}

function operationFor(candidate: Candidate, scope: NonNullable<Candidate["guardScope"]>): string {
  if (candidate.action !== "import") return candidate.operationId;
  const parents = {
    store: scope.store?.head ?? null,
    components: Object.fromEntries(Object.keys(scope.selection.components).sort(bytewise).map(id => [id, scope.components[id]?.head ?? null])),
  };
  return migrationDigest("operation", {
    action: candidate.action,
    selection: scope.selection,
    component: candidate.component ?? null,
    parents,
    projectedEdits: candidate.edits.map(snapshotEdit),
    predecessor: candidate.predecessor,
  });
}

function journalBody(journal: Omit<Journal, "digest"> | Journal): Omit<Journal, "digest"> {
  const { digest: _digest, ...body } = journal as Journal;
  return body;
}

function seal(body: Omit<Journal, "digest">): Journal {
  return { ...body, digest: stableDigest({ value: body }) };
}

function assertClosedObject(value: unknown, keys: string[], label: string): asserts value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype ||
      Object.keys(value).some(key => !keys.includes(key) || ["__proto__", "constructor", "prototype"].includes(key)))
    throw new Error(`Migration journal ${label} is malformed or contains unknown fields`);
}

function assertText(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !value || /[\x00-\x1f\x7f]/.test(value)) throw new Error(`Migration journal ${label} is invalid`);
}

function assertCheckout(value: unknown, label: string): asserts value is Checkout {
  assertClosedObject(value, ["root", "common", "repository", "branch", "head"], label);
  for (const field of ["root", "common", "repository", "branch", "head"] as const) assertText(value[field], `${label}.${field}`);
  if (!objectIdPattern.test(value.head as string)) throw new Error(`Migration journal ${label} head is invalid`);
}

function assertJsonValue(value: unknown, label: string): void {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number" && Number.isFinite(value)) return;
  if (Array.isArray(value)) { for (const child of value) assertJsonValue(child, label); return; }
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    for (const [key, child] of Object.entries(value)) {
      if (["__proto__", "constructor", "prototype"].includes(key)) throw new Error(`Migration journal ${label} has an unsafe key`);
      assertJsonValue(child, label);
    }
    return;
  }
  throw new Error(`Migration journal ${label} is not JSON data`);
}

function assertObservation(value: unknown): asserts value is JournalObservation {
  assertClosedObject(value, ["at", "stage", "outcome", "ref", "commit", "detail"], "observation");
  assertText(value.at, "observation timestamp");
  if (!Number.isFinite(Date.parse(value.at)) || !["published", "rejected", "abandoned"].includes(String(value.stage)) ||
      !["published", "rejected", "not_attempted"].includes(String(value.outcome)) ||
      value.ref !== null && typeof value.ref !== "string" || value.commit !== null && typeof value.commit !== "string" ||
      value.commit !== null && !objectIdPattern.test(value.commit as string) || typeof value.detail !== "string")
    throw new Error("Migration journal observation is invalid");
  const expectedOutcome: Record<string, string> = { published: "published", rejected: "rejected", abandoned: "not_attempted" };
  if (expectedOutcome[value.stage as string] !== value.outcome) throw new Error("Migration journal observation stage and outcome disagree");
}

function validateNestedJournal(journal: Journal): void {
  const selection = decodeSelection(Buffer.from(JSON.stringify(journal.selection), "utf8"));
  if (stableDigest({ value: selection }) !== stableDigest({ value: journal.selection })) throw new Error("Migration journal selection is not canonical");
  assertClosedObject(journal.input, ["store", "map", "file"], "input");
  assertText(journal.input.store, "input Store");
  assertText(journal.input.map, "input map");
  if (journal.action === "import") assertText(journal.input.file, "input selection file");
  assertJsonValue(journal.mapIdentity, "map identity");
  assertClosedObject(journal.checkouts, ["store", "components"], "checkouts");
  assertCheckout(journal.checkouts.store, "Store checkout");
  assertCheckout(journal.target, "target checkout");
  if (journal.action === "import") {
    if (!checkoutEqual(journal.target, journal.checkouts.store) || journal.target.common !== journal.checkouts.store.common ||
        journal.target.repository !== journal.selection.store.repository || journal.target.branch !== journal.selection.store.branch)
      throw new Error("Migration journal target differs from its selected Store checkout");
  } else {
    const selectedTarget = Object.entries(journal.checkouts.components).some(([id, checkout]) => checkout &&
      checkoutEqual(checkout, journal.target) && checkout.repository === journal.selection.components[id].repository &&
      checkout.branch === journal.selection.components[id].branch);
    if (!selectedTarget) throw new Error("Migration journal target differs from its selected component checkouts");
  }
  assertClosedObject(journal.checkouts.components, Object.keys(journal.selection.components), "component checkouts");
  if (Object.keys(journal.checkouts.components).length !== Object.keys(journal.selection.components).length)
    throw new Error("Migration journal does not retain the complete selected component scope");
  for (const id of Object.keys(journal.selection.components)) {
    const checkout = journal.checkouts.components[id];
    if (checkout !== null) {
      assertCheckout(checkout, `component ${id} checkout`);
      if (checkout.repository !== journal.selection.components[id].repository || checkout.branch !== journal.selection.components[id].branch)
        throw new Error(`Migration journal component ${id} checkout differs from its selected identity`);
    }
  }
  assertClosedObject(journal.ruleVersions, ["journal", "projection", "evidence"], "rule versions");
  if (Object.keys(journal.ruleVersions).length !== 3) throw new Error("Migration journal rule versions are incomplete");
  for (const [index, edit] of journal.edits.entries()) {
    assertClosedObject(edit, ["path", "before", "after", "reason"], `edit ${index}`);
    assertText(edit.path, `edit ${index} path`);
    assertText(edit.reason, `edit ${index} reason`);
    for (const side of ["before", "after"] as const) {
      const blob = edit[side];
      if (blob === null) continue;
      assertClosedObject(blob, ["path", "mode", "bytes", "digest"], `edit ${index} ${side}`);
      if (blob.path !== edit.path || typeof blob.mode !== "string" || !Number.isSafeInteger(blob.bytes) || (blob.bytes as number) < 0 ||
          typeof blob.digest !== "string" || !digestPattern.test(blob.digest))
        throw new Error(`Migration journal edit ${index} content summary is invalid`);
    }
    if (index > 0 && bytewise(journal.edits[index - 1].path, edit.path) >= 0)
      throw new Error("Migration journal edits must have unique bytewise-sorted paths");
  }
  for (const observation of journal.observations) assertObservation(observation);
  if (journal.repairHints.some(hint => typeof hint !== "string" || !hint.trim())) throw new Error("Migration journal repair hints are invalid");
}

function validateJournal(value: unknown, expected?: { common: string; id?: string; operationId?: string }): Journal {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Migration journal must be an object");
  const record = value as Record<string, unknown>;
  const allowed = ["version", "generation", "action", "id", "component", "operationId", "predecessor", "selection", "input",
    "mapIdentity", "checkouts", "target", "parent", "expectedAbsentRef", "receiptDigest", "ruleVersions", "metadata", "edits",
    "stage", "tree", "commit", "observations", "repairHints", "digest"];
  if (Object.keys(record).some(key => !allowed.includes(key)) ||
      record.version !== 1 || !Number.isSafeInteger(record.generation) || (record.generation as number) < 1 ||
      !["import", "finalize"].includes(String(record.action)) ||
      typeof record.id !== "string" || !validSegment(record.id) ||
      record.component !== undefined && (typeof record.component !== "string" || !validSegment(record.component)) ||
      typeof record.operationId !== "string" || !digestPattern.test(record.operationId) ||
      typeof record.parent !== "string" || !objectIdPattern.test(record.parent) ||
      typeof record.expectedAbsentRef !== "string" || !record.expectedAbsentRef.startsWith("refs/heads/") ||
      typeof record.receiptDigest !== "string" || !digestPattern.test(record.receiptDigest) ||
      !["intent", "built", "publishing", "published", "completed", "rejected", "abandoned"].includes(String(record.stage)) ||
      typeof record.digest !== "string" || !digestPattern.test(record.digest) ||
      !Array.isArray(record.edits) || !Array.isArray(record.observations) || !Array.isArray(record.repairHints))
    throw new Error("Migration journal has an unsupported or malformed field");
  if (expected && (record.id !== expected.id || record.operationId !== expected.operationId))
    throw new Error("Migration journal path identity does not match its record");
  const journal = record as unknown as Journal;
  if (!journal.target || !journal.checkouts?.store || !journal.selection || !journal.input || !journal.ruleVersions ||
      !journal.metadata || journal.ruleVersions.journal !== 1 || journal.ruleVersions.projection !== 1 || journal.ruleVersions.evidence !== 1)
    throw new Error("Migration journal is missing required restart fields");
  if (expected && journal.checkouts.store.common !== expected.common)
    throw new Error("Migration journal belongs to another Git common directory");
  validateNestedJournal(journal);
  validateMetadata(journal.metadata);
  if (["built", "publishing", "published", "completed", "rejected"].includes(journal.stage)) {
    if (!journal.tree || !objectIdPattern.test(journal.tree) || !journal.commit || !objectIdPattern.test(journal.commit))
      throw new Error("Built migration journal lacks its exact tree and commit");
  }
  if (journal.stage === "published" || journal.stage === "completed") {
    const observation = journal.observations.at(-1);
    if (!observation || observation.stage !== "published" || observation.outcome !== "published" ||
        observation.ref !== journal.expectedAbsentRef || observation.commit !== journal.commit)
      throw new Error("Published migration journal lacks matching ref evidence");
  }
  if (journal.stage === "rejected") {
    const observation = journal.observations.at(-1);
    if (!observation || observation.stage !== "rejected" || observation.outcome !== "rejected" ||
        observation.ref !== null || observation.commit !== null)
      throw new Error("Rejected migration journal lacks definitive negative publication evidence");
  }
  const expectedDigest = stableDigest({ value: journalBody(journal) });
  if (expectedDigest !== journal.digest) throw new Error("Migration journal digest does not match its contents");
  return journal;
}

function readJournal(path: string, expected: { common: string; id: string; operationId: string }): Journal {
  ensureUnredirected(dirname(path), "directory");
  ensureUnredirected(path, "file");
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) throw new Error("Migration journal is missing");
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error("Redirected migration journal file");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(readFileSync(path)); }
  catch { throw new Error("Migration journal is not valid UTF-8 JSON"); }
  const document = parseDocument(text, { uniqueKeys: true });
  if (document.errors.length) throw new Error("Migration journal has truncated, duplicate or invalid JSON");
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new Error("Migration journal has truncated or invalid JSON"); }
  return validateJournal(parsed, expected);
}

function ensureStore(store: Checkout): Checkout {
  const current = repository(store.root);
  if (current.root !== store.root || current.common !== store.common || !unredirectedPath(store.root) || !unredirectedPath(store.common))
    throw new Error("Migration journal Store checkout identity changed or is redirected");
  return { ...store, root: current.root, common: current.common };
}

function scopeFor(candidate: Candidate, store: Checkout) {
  const scope = candidate.guardScope;
  const knownTargets = [scope?.store, ...Object.values(scope?.components ?? {})].filter((value): value is Checkout => !!value);
  if (!["import", "finalize"].includes(candidate.action) || !digestPattern.test(candidate.receiptDigest) ||
      !objectIdPattern.test(candidate.parent) || candidate.action === "import" && candidate.component !== undefined ||
      !scope?.input || !scope.store || !checkoutEqual(scope.store, store) || candidate.id !== scope.selection.id ||
      !knownTargets.some(target => checkoutEqual(target, candidate.target)) || candidate.parent !== candidate.target.head ||
      candidate.expectedAbsentRef !== `refs/heads/migration/${candidate.id}/import` && candidate.action === "import" ||
      operationFor(candidate, scope) !== candidate.operationId)
    throw new Error("Migration candidate scope or operation identity does not match the Store checkout");
  if (candidate.findings.some(item => item.severity === "blocker")) throw new Error("Blocked migration candidates cannot be journaled");
  return scope;
}

function createBody(store: Checkout, candidate: Candidate, metadata: CommitMetadata): Omit<Journal, "digest"> {
  validateMetadata(metadata);
  const scope = scopeFor(candidate, store);
  return {
    version: 1,
    generation: 1,
    action: candidate.action,
    id: candidate.id,
    ...(candidate.component ? { component: candidate.component } : {}),
    operationId: candidate.operationId,
    predecessor: candidate.predecessor,
    selection: scope.selection,
    input: scope.input!,
    mapIdentity: scope.mapIdentity,
    checkouts: {
      store,
      components: Object.fromEntries(Object.keys(scope.selection.components).sort(bytewise).map(id => [id, scope.components[id] ?? null])),
    },
    target: candidate.target,
    parent: candidate.parent,
    expectedAbsentRef: candidate.expectedAbsentRef,
    receiptDigest: candidate.receiptDigest,
    ruleVersions: { journal: 1, projection: 1, evidence: 1 },
    metadata,
    edits: candidate.edits.map(editRecord),
    stage: "intent",
    observations: [],
    repairHints: ["No publication has been attempted; rebuild the candidate from these pinned inputs before resuming."],
  };
}

/** Persist the exact private import intent before any candidate object or ref is written. */
export function openIntent(store: Checkout, candidate: Candidate, metadata: CommitMetadata): Journal {
  const checked = ensureStore(store);
  const path = journalPath(checked.common, candidate.id, candidate.operationId);
  ensureUnredirected(resolve(checked.common, "openspec-runner"), "state path");
  ensureUnredirected(resolve(checked.common, "openspec-runner", "migrations"), "root path");
  ensureUnredirected(dirname(path), "migration path");
  const body = createBody(checked, candidate, metadata);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const journal = seal(body);
  publishExclusive(path, Buffer.from(`${JSON.stringify(journal, null, 2)}\n`, "utf8"));
  const stored = readJournal(path, { common: checked.common, id: candidate.id, operationId: candidate.operationId });
  if (stored.digest !== journal.digest) throw new Error("Persisted migration intent differs from the opened journal");
  return stored;
}

function sameIntent(previous: Journal, next: Journal): boolean {
  const identity = (value: Journal) => ({
    version: value.version, action: value.action, id: value.id, ...(value.component ? { component: value.component } : {}),
    operationId: value.operationId, predecessor: value.predecessor, selection: value.selection, input: value.input,
    mapIdentity: value.mapIdentity, checkouts: value.checkouts, target: value.target, parent: value.parent,
    expectedAbsentRef: value.expectedAbsentRef, receiptDigest: value.receiptDigest, ruleVersions: value.ruleVersions,
    metadata: value.metadata, edits: value.edits,
  });
  return stableDigest({ value: identity(previous) }) === stableDigest({ value: identity(next) });
}

function validateAdvance(previous: Journal, next: Journal): void {
  if (next.version !== 1 || next.id !== previous.id || next.operationId !== previous.operationId ||
      next.generation !== previous.generation + 1 || !sameIntent(previous, next))
    throw new Error("Stale migration journal generation or changed intent identity");
  if (previous.tree !== undefined && (next.tree !== previous.tree || next.commit !== previous.commit))
    throw new Error("Migration journal cannot replace a built tree or commit");
  if (next.observations.length < previous.observations.length ||
      previous.observations.some((observation, index) => stableDigest({ value: observation }) !== stableDigest({ value: next.observations[index] })) ||
      next.repairHints.length < previous.repairHints.length ||
      previous.repairHints.some((hint, index) => hint !== next.repairHints[index]))
    throw new Error("Migration observations and repair hints are append-only");
  const allowed: Record<JournalStage, JournalStage[]> = {
    intent: ["built", "abandoned"],
    built: ["publishing", "abandoned"],
    publishing: ["published", "rejected"],
    published: ["completed"],
    completed: [], rejected: ["publishing", "abandoned"], abandoned: [],
  };
  if (!allowed[previous.stage].includes(next.stage)) throw new Error(`Invalid migration journal transition: ${previous.stage} → ${next.stage}`);
  if (!Array.isArray(next.observations) || !Array.isArray(next.repairHints) || next.repairHints.some(value => typeof value !== "string"))
    throw new Error("Migration journal observations or repair hints are invalid");
  if (next.stage === "built" || next.stage === "publishing" || next.stage === "published" || next.stage === "completed") {
    if (!next.tree || !objectIdPattern.test(next.tree) || !next.commit || !objectIdPattern.test(next.commit))
      throw new Error("Built migration stage requires the exact candidate tree and commit");
  }
  if (next.stage === "published") {
    const observation = next.observations.at(-1);
    if (next.observations.length !== previous.observations.length + 1 || !observation || observation.stage !== "published" ||
        observation.outcome !== "published" || observation.ref !== previous.expectedAbsentRef || observation.commit !== next.commit)
      throw new Error("Published transition requires an exact observed ref and commit");
  } else if (next.stage === "rejected") {
    const observation = next.observations.at(-1);
    if (next.observations.length !== previous.observations.length + 1 || !observation || observation.stage !== "rejected" ||
        observation.outcome !== "rejected" || observation.ref !== null || observation.commit !== null)
      throw new Error("Rejected transition requires a definitively failed transaction with no published ref");
  } else if (next.stage === "abandoned") {
    const observation = next.observations.at(-1);
    if (next.observations.length !== previous.observations.length + 1 || !observation || observation.stage !== "abandoned" ||
        observation.outcome !== "not_attempted" || observation.ref !== null || !observation.detail.trim())
      throw new Error("Abandonment requires proof that publication was never attempted and a reason");
  } else if (next.observations.length !== previous.observations.length) {
    throw new Error("Nonterminal migration stages cannot claim publication outcomes");
  }
}

/** Compare the stored digest and atomically replace the journal under its operation lock. */
export function advanceJournal(previous: Journal, next: Journal): Journal {
  const checkedStore = ensureStore(previous.checkouts.store);
  const currentTarget = repository(previous.target.root);
  if (currentTarget.root !== previous.target.root || currentTarget.common !== previous.target.common)
    throw new Error("Migration journal target checkout identity changed or is redirected");
  const path = journalPath(checkedStore.common, previous.id, previous.operationId);
  const lockPath = `${path}.lock`;
  ensureUnredirected(dirname(path), "migration path");
  return locked(lockPath, () => {
    const current = readJournal(path, { common: checkedStore.common, id: previous.id, operationId: previous.operationId });
    if (current.digest !== previous.digest) throw new Error("Stale migration journal digest; reload the current generation");
    validateAdvance(current, next);
    const updated = validateJournal(seal(journalBody(next)), {
      common: checkedStore.common, id: previous.id, operationId: previous.operationId,
    });
    replaceJson(path, updated);
    return updated;
  });
}

/** Read every validated local journal for one migration, including terminal records. */
export function migrationJournals(store: Checkout, id: string): Journal[] {
  const checked = ensureStore(store);
  if (!validSegment(id)) throw new Error("Migration journal ID is invalid");
  const directory = resolve(checked.common, "openspec-runner", "migrations", id);
  ensureUnredirected(dirname(directory), "migration root");
  ensureUnredirected(directory, "migration directory");
  const stat = lstatSync(directory, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Redirected migration journal directory");
  const result: Journal[] = [];
  for (const name of readdirSync(directory).sort(bytewise)) {
    const path = resolve(directory, name), entry = lstatSync(path);
    if (entry.isDirectory() && (name === "guard" || name.endsWith(".lock"))) continue;
    if (!entry.isFile() || !name.endsWith(".json")) throw new Error("Malformed entry in migration journal directory");
    const operationId = basename(name, ".json");
    result.push(readJournal(path, { common: checked.common, id, operationId }));
  }
  return result;
}

export function readMigrationJournal(store: Checkout, id: string, operationId: string): Journal | undefined {
  const checked = ensureStore(store);
  const path = journalPath(checked.common, id, operationId);
  ensureUnredirected(dirname(path), "migration path");
  if (!existsSync(path)) return undefined;
  return readJournal(path, { common: checked.common, id, operationId });
}

/** Return nonterminal operations; only a validated matching immutable journal intent can exempt itself. */
export function pendingMigrations(storeRoot: string, exceptOperation?: Journal): string[] {
  const store = repository(storeRoot);
  const state = resolve(store.common, "openspec-runner"), root = resolve(state, "migrations");
  ensureUnredirected(state, "state path");
  ensureUnredirected(root, "root path");
  const rootStat = lstatSync(root, { throwIfNoEntry: false });
  if (!rootStat) return [];
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error("Redirected Store migration journal root");
  const pending: Array<{ path: string; journal: Journal }> = [];
  for (const id of readdirSync(root).sort(bytewise)) {
    const directory = resolve(root, id), stat = lstatSync(directory);
    if (stat.isDirectory() && id.endsWith(".lock")) continue;
    if (!stat.isDirectory() || stat.isSymbolicLink() || !validSegment(id))
      throw new Error("Malformed Store migration journal directory");
    for (const name of readdirSync(directory).sort(bytewise)) {
      const path = resolve(directory, name), entry = lstatSync(path);
      if (entry.isDirectory() && (name === "guard" || name.endsWith(".lock"))) continue;
      if (!entry.isFile() || !name.endsWith(".json")) throw new Error("Malformed Store migration journal entry");
      const operationId = basename(name, ".json");
      const journal = readJournal(path, { common: store.common, id, operationId });
      if (!terminal.has(journal.stage)) pending.push({ path, journal });
    }
  }
  if (exceptOperation !== undefined) {
    validateJournal(exceptOperation);
    if (exceptOperation.checkouts.store.common !== store.common)
      throw new Error("Migration operation exemption belongs to another Store identity");
  }
  const matching = exceptOperation ? pending.filter(item => item.journal.operationId === exceptOperation.operationId) : [];
  if (matching.length > 1) throw new Error("Migration operation exemption is ambiguous across local journals");
  if (exceptOperation && matching.some(item => !sameIntent(item.journal, exceptOperation)))
    throw new Error("Migration operation exemption differs from the authenticated journal intent identity");
  return pending.filter(item => !matching.includes(item)).map(item => item.path).sort(bytewise);
}
