# Managed Store Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Import one or more existing OpenSpec projects into a shared Git Store, prove preservation, and independently transition each participating repository under explicit review.

**Architecture:** Build a read-only projection from pinned Git objects. A guarded publisher turns an approved projection into one local Store review ref, then separately approved cleanup refs, one per source. Verification reconstructs ownership from Git history so the CLI, coordinator and dashboard share the same decisions across machines.

**Tech Stack:** Node.js 22.13 or newer, strict TypeScript ESM, pnpm, Git, existing YAML, Ink and Node test tooling.

**Spec:** [Managed migration design at c9d72cc](../specs/2026-12-24-managed-store-migration-design.md). Read it alongside this plan. All tasks are pending. Proposed commands are unavailable until their tasks land.

## Global Constraints

- One Store, a nonempty map of arbitrary component IDs, one root `openspec/` per distinct source repository. Preserve per-repository branches. No role inference, dependency inference or repository count assumptions.
- Import the entire selected group or publish nothing. Keep existing Store projects and unrelated working changes intact. Never move a user's branch, edit their index, fetch, push, merge, rewrite history or recursively remove a project.
- An import token never authorizes cleanup. No hooks, filters, agents, providers, project setup, upstream registration, external reference fetching or verification commands during migration. The maintainer owns each delivery and the planning freeze.
- Retain raw bytes, Git modes, historical assignments and task states except for documented conversions. No worker state, bindings, approval credit or local paths in portable evidence. No changes to the existing v1 and unrelated v2 protocols.
- Keep Git and platform effects in adapters, TypeScript under `src/`, ESM tests under `test/*.test.mjs` importing `../dist/*.js`. Never edit `dist/`. Use disposable local repositories exclusively.
- Follow the [approval, evidence and recovery rules](../specs/2026-12-24-managed-store-migration-design.md#safety-transactions-and-recovery). Hold locks only for bounded local operations. A missing observation never counts as successful delivery.
- Option C receives a versioned read-only inventory. AI generation, new manifest creation and automatic contract extraction are excluded.

## Review Focus

1. A partial machine map omits unrelated checkouts. Resolve only identities the requested action needs, while still rejecting duplicate JSON keys (tasks 1 and 16).
2. A checkout has CRLF conversion, an unsafe filter or a nested ignored repository. Preserve committed bytes without invoking the filter or losing local material (tasks 2–3).
3. A reviewed change contains the same net files after receipt replacement or temporary planning reintroduction. Reject the intervening history (tasks 7 and 14).
4. A process dies on either side of ref publication. Do not turn a missing ref into automatic permission to repeat a write (tasks 9–11).
5. A filtered dashboard changes selection while an older preview returns. Never let a stale token follow the highlighted row (tasks 18–19).

---

## Delivery order and file ownership

One plan covers one workflow. The dashboard is a separately shippable client of the completed CLI. Each checkpoint below can be tested without implementing the next one.

| Checkpoint | Tasks | Deliverable | Release condition |
| --- | --- | --- | --- |
| A | 1–6 | Offline inventory and `store migrate plan` | No writes, even on malformed inputs |
| B | 7–11 | Store candidate, verification and restart | Keep writes internal until recovery, delivery and coordinator checks ship |
| C | 12–17 | Complete supported CLI and coordination handoff | Pass failure injection and actual multi-repository CLI lifecycle |
| D | 18–19 | Store settings onboarding | Same authority and output as CLI, no passive migration activity |

Follow numbered order for a single implementer. The “Requires” line gives logical prerequisites. Sequence edits to shared files, especially the CLI router, guards and fixture helper. Keep fixtures independent except for deliberate concurrency tests. Tasks 4 and 5 can proceed independently after 3, as can 7 and 8 after 6. Keep the publication and recovery work in order.

| Files under `src/` unless stated | Responsibility |
| --- | --- |
| New `migration-types.ts`, `migration-selection.ts`, `migration-git.ts`, `migration-inventory.ts` | Contracts, checkout selection, offline Git reads and path safety |
| New `migration-project.ts`, `migration-references.ts`, `migration-evidence.ts`, `migration-plan.ts` | Project projection, reference findings, canonical records and approval material |
| New `migration-verify.ts`, `migration-guards.ts`, `migration-journal.ts`, `migration-publish.ts`, `migration-recover.ts` | Reproduction, guarded publication and restart |
| New `migration-cleanup.ts`, `migration-ownership.ts`, `migration-delivery.ts`, `migration-status.ts` | Source review commits, withdrawal replay, delivery proofs and progress |
| New `migration-cli.ts`, changes to `cli.ts`, `coordination.ts`, `store-setup.ts`, `store-settings-guards.ts` | Existing command, setup, mutation and coordination boundaries |
| New `dashboard-migration-transport.ts`, `dashboard-migration.tsx`, changes to `dashboard-settings.tsx` | Typed transport and explicit interactive view |
| New `test/helpers/migration-fixture.mjs`, task-specific tests listed below | Real isolated Git histories and deterministic boundary failures |

### Working conventions

From the repository root run `pnpm install --frozen-lockfile` if dependencies are missing, then `pnpm run build`. Use `test/helpers/git-seed.mjs` and the existing fixtures as patterns. Commands below rebuild before running tests. A red run must fail at the new assertion or missing planned export. Correct environment failures before coding. Each green run must exit zero with no unexpected skips.

Each test block gives the exact test name and core assertions. Supply imports and create the stated fixtures in the same test. Use `node:test` and `node:assert/strict`. Additional cases in the text belong to the same test file. Paths in commit steps are scoped to that task. Inspect the diff before committing.

### Shared contracts

Define the shared contracts below in `src/migration-types.ts` in task 1. Define task-specific types beside their producing functions. Use the exact interface signatures in each task. Properties named `id`, `component`, `ref`, `head` and `operationId` always refer to migration ID, component ID, fully qualified Git ref, observed commit and operation ID respectively in migration requests and candidates. Domain calls are synchronous unless otherwise specified. Map keys are validated IDs, revisions are full Git IDs, paths in evidence use forward slashes. Use explicit null for absent file sides. Fail closed on unknown fields, versions and enum values.

| Name | Required shape |
| --- | --- |
| `Selection` | Exact version 1 JSON in the [walkthrough](../specs/2026-12-24-managed-store-migration-design.md#1-choose-repositories-and-destination), including `components: Record<string, {repository: string, branch: string}>` |
| `Location`, `PlanInput`, `Lookup` | `Location = {store: string, map: string}` with file paths. `PlanInput = Location & {file: string}`. `Lookup = Location & {id: string, component?: string}`. |
| `Checkout`, `Scope` | `Checkout = {root: string, common: string, repository: string, branch: string, head: string}`. Scope holds selection, Store checkout, required component checkouts by ID, private map identity and findings. Missing checkout entries remain absent, with an explicit finding. |
| `Finding` | Stable code, `severity` (blocker, warning or info), phase, scope, optional component and relative path, remediation. Use one ordered list sorted by component, path and code. |
| `Blob`, `Snapshot`, `Edit` | Blob holds path, mode, raw Buffer and digest. Snapshot holds checkout, tree ID, sorted blobs and findings. Edit holds repository-relative path, before and after blobs or null, and reason. |
| `Projection`, `Inventory`, `Receipt` | Projection holds component ID, inventory, edits and findings. Use the exact [durable record fields](../specs/2026-12-24-managed-store-migration-design.md#durable-records) for inventory and receipt. No Buffer or private checkout information crosses that boundary. |
| `Candidate` | Private intent with action, ID, component if applicable, operation ID, predecessor, target checkout, parent, expected-absent review ref, edits, findings and portable receipt digest. |
| `Preview`, `Result` | Preview contains public file summaries, redacted diffs, observations, optional token and private candidate. Result is the closed v1 [command envelope](../specs/2026-12-24-managed-store-migration-design.md#command-and-state-contract), including scope and verified IDs. Serialize only explicitly allowed public fields. |
| `Proof`, `Observation` | Proof carries receipt, delivered or candidate revision, verified IDs and findings. Observation holds component ID, source identity, branch, state, observed revisions, findings and next actions. A blocker prevents positive proof. |

## A. Read-only inventory and preview

### Task 1: Resolve only the selected projects

**Requires** No earlier task.

**Files**

- Create `src/migration-types.ts`, `src/migration-selection.ts`, `test/helpers/migration-fixture.mjs`.
- Test `test/migration-selection.test.mjs`.

**Interfaces** Export `decodeSelection(bytes: Buffer): Selection` and `resolveScope(input: PlanInput): Scope`. Use `storeId`, `parseMachineMap`, `resolveMachineMap`, `machineMapSource`, `repository` and `storeCheckout`.

- [ ] **1. Write the failing test.** Use `migrationFixture(t, ids)` with distinct component IDs, repository identities, named branches and a mapped but absent unselected path. Also test malformed or duplicate keys, reserved names, invalid refs, unsafe origins, mismatched Store IDs, an unborn branch, overlapping roots and duplicate source aliases.

```js
test("a migration has no privileged component", t => {
  for (const ids of [["docs"], ["z", "a"], ["m", "n", "p"]]) {
    const f = migrationFixture(t, ids);
    assert.deepEqual(Object.keys(resolveScope(f.input).components), [...ids].sort());
  }
  const {selection} = migrationFixture(t, ["single"]);
  assert.throws(() => decodeSelection(Buffer.from(JSON.stringify({...selection,components:{}}))), /component/i);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-selection.test.mjs` must fail on missing selection exports.
- [ ] **3.** Build the disposable fixture with `initializeTestRepository`. Return `input: PlanInput`, `store`, `roots` keyed by ID, `selection`, `lookup: {store,map,id}`, `git(root,...args)` and `commit(root, changes)` returning HEAD. Changes map relative paths to strings, buffers or null for removal. Seed a committed empty Store, a tracked spec per source, distinct matching Git identities, a fixed `f.metadata` commit identity and timestamp for publisher tests, and external JSON inputs. Return trimmed text from `f.git`. Use the regular fixture user as Git committer without writing global config.
- [ ] **4.** Decode closed JSON with duplicate-key detection before object construction. Validate portable IDs, credential-free repository identities and literal branch refs. Parse the full map, resolve only required identities, and compare physical roots and Git common directories. Return explicit findings for unavailable entries. Never substitute another branch. Keep the resolver usable for later actions that obtain selection from the receipt.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-selection.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-types.ts src/migration-selection.ts test/helpers/migration-fixture.mjs test/migration-selection.test.mjs
git commit -m "Resolve explicit Store migration selections" -- src/migration-types.ts src/migration-selection.ts test/helpers/migration-fixture.mjs test/migration-selection.test.mjs
```

### Task 2: Read Git data offline without side effects

**Requires** 1.

**Files**

- Create `src/migration-git.ts`.
- Modify `test/helpers/migration-fixture.mjs`.
- Test `test/migration-git.test.mjs`.

**Interfaces** Export `readTree(repo: Checkout, revision: string, prefix?: string): Blob[]` and `observeCheckout(repo: Checkout, paths: string[]): Finding[]`. Mirror the bounded batch approach of `committedBlobs` in `src/openspec-context.ts`.

- [ ] **1. Write the failing test.** Commit `openspec/example.bin` with bytes `[0,13,10,255]` and install sentinel hooks, filters and a failing remote helper after committing. Include a missing promised object, path with spaces and 100755 mode.

```js
test("raw inspection preserves bytes and never runs filters", t => {
  const f = migrationFixture(t, ["a"]);
  f.commit(f.roots.a, {"openspec/example.bin": Buffer.from([0,13,10,255])});
  const a = resolveScope(f.input).components.a;
  const before = f.observe();
  assert.deepEqual(readTree(a, a.head, "openspec").find(x => x.path.endsWith(".bin")).bytes,
    Buffer.from([0,13,10,255]));
  assert.deepEqual(f.observe(), before);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-git.test.mjs` must fail because offline tree inspection is absent.
- [ ] **3.** Add `f.observe()` capturing refs, HEADs, real index bytes, working files including ignored paths, journal/lock paths and sentinel calls without refreshing Git indexes. Add `src/migration-git.ts` as the only adapter for new Git process operations. Use existing platform command resolution, argument arrays, no shell, bounded binary I/O, explicit cwd, no optional locks, prompts, hooks, replacement refs, lazy fetch, fsmonitor or external diff. Clear inherited Git routing variables. Restrict revision inputs to validated refs or full IDs.
- [ ] **4.** Read NUL-delimited tree entries and batch raw blobs. Validate UTF-8 path bytes before conversion. Compare affected index modes and object IDs to the pinned tree, and working bytes to blobs using only provable Git EOL transformations. Block unknown filters, sparse or hidden changes, missing objects and unsupported encodings. Do not call Git operations that can execute checkout filters.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-git.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-git.ts test/helpers/migration-fixture.mjs test/migration-git.test.mjs
git commit -m "Read pinned migration inputs without project side effects" -- src/migration-git.ts test/helpers/migration-fixture.mjs test/migration-git.test.mjs
```

### Task 3: Inventory complete projects and enforce boundaries

**Requires** 2.

**Files**

- Create `src/migration-inventory.ts`.
- Test `test/migration-inventory.test.mjs`.

**Interfaces** Export `inventorySource(repo: Checkout): Snapshot` and `inspectDestination(scope: Scope, component: string): Finding[]` over task 2. Reuse `safeContextPath`, `unredirectedStorePath` and existing platform path checks.

- [ ] **1. Write the failing test.** Put ignored local data and nested Git metadata below one root. Cover dirty staged and unstaged work, empty change directories, symlinks, junctions, submodules, hard links, path aliases, disconnected ownership, a project with zero changes and unrelated dirt outside the scope.

```js
test("ignored material underneath planning blocks removal", t => {
  const f = migrationFixture(t, ["a"]);
  f.commit(f.roots.a, {".gitignore":"openspec/.local/\n"});
  mkdirSync(join(f.roots.a,"openspec/.local/.git"), {recursive:true});
  const result = inventorySource(resolveScope(f.input).components.a);
  assert.ok(result.findings.some(x => x.code === "nested_checkout" && x.severity === "blocker"));
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-inventory.test.mjs` must fail on missing inventory checks.
- [ ] **3.** Walk only affected physical roots without following redirects. Compare disk membership with Git, including dotfiles, untracked, ignored and special objects. Inventory all ordinary committed blobs with bytewise path sorting, SHA-256 and 100644/100755 mode. Reserve runtime, nested checkout and Store pointer findings for explicit remediation. Require a nonempty committed project. Count canonical specs, distinct active changes and archives separately.
- [ ] **4.** Inspect existing Store components, manifests and outputs for ownership, spelling and collisions. Permit only an empty target or a sole runner candidate for task 4 to compare. Check Store metadata and the shared target too. Use bounded batches. Start with 16 MiB per blob, 256 MiB and 50,000 entries per selected group. Test boundary values with injected smaller budgets. Report actual limits and suggest smaller explicit selections. Never truncate a successful inventory.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-inventory.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-inventory.ts test/migration-inventory.test.mjs
git commit -m "Inventory complete source trees and reject unsafe targets" -- src/migration-inventory.ts test/migration-inventory.test.mjs
```

### Task 4: Project portable artifacts and convert settings

**Requires** 3.

**Files**

- Create `src/migration-project.ts`.
- Modify `src/store-setup.ts`.
- Test `test/migration-project.test.mjs`.

**Interfaces** Export `projectComponent(scope: Scope, id: string, source: Snapshot): Projection` and `sharedSettings(scope: Scope): Edit[]`. Extract `storeRunnerTemplate(roles: HarnessSettings[], setup?: string[][], verifyIntegration?: string[][])` from `initStore` with unchanged inferred return type.

- [ ] **1. Write the failing test.** Seed `migrationFixture` with a valid v1 `runner.yaml` using model `session`, `maxParallel: 2`, and a custom command array. Include missing and valid v2 configs, incompatible existing targets, ambiguous YAML, opaque archives, checked tasks, missing drafts and legacy active executions.

```js
test("convert live runner defaults but preserve archived assignments", t => {
  const f = migrationFixture(t, ["pkg"]);
  const old = "version: 1\nreasoningEffort: high\n";
  f.commit(f.roots.pkg, {"openspec/runner.yaml":"version: 1\nmaxParallel: 2\n",
    "openspec/changes/archive/old/execution.yaml":old});
  const s = resolveScope(f.input);
  const p = projectComponent(s, "pkg", inventorySource(s.components.pkg));
  const body = name => p.edits.find(e => e.path.endsWith(name)).after.bytes.toString();
  assert.equal(parse(body("runner.yaml")).maxParallel, 2);
  assert.equal(parse(body("runner.yaml")).version, 2);
  assert.equal(body("old/execution.yaml"), old);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-project.test.mjs` must fail on missing projection logic.
- [ ] **3.** Use the [import policy](../specs/2026-12-24-managed-store-migration-design.md#inventory-and-projection) as a closed disposition table. Validate unique keys and reject YAML aliases on live settings. Use `configFrom` for effective v1 values, explicitly map Codex model and allowed fields into v2 and validate again. Generate shared and component defaults once using the extracted template with Codex/session. Preserve equivalent preinitialized bytes as `reuse`. Show comment loss. Never parse archived configuration as active.
- [ ] **4.** Map every other source path to its component root. Normalize a solitary `config.yml` to `config.yaml`. Validate `tasksFrom`, `executionAgentFrom` and `assignmentsFrom` where active execution exists. Warn on missing drafts, require remediation for invalid live settings. Include model policy, schemas, templates, contained presets and supplements. Block runtime data, unresolved required dependencies, external folders, sensitive and unclassified files. Preserve reviewed portable assets and byte-exact historical evidence.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-project.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-project.ts src/store-setup.ts test/migration-project.test.mjs
git commit -m "Project Store planning files and upgrade legacy runner settings" -- src/migration-project.ts src/store-setup.ts test/migration-project.test.mjs
```

### Task 5: Explain links, changes and scan gaps

**Requires** 3.

**Files**

- Create `src/migration-references.ts`.
- Test `test/migration-references.test.mjs`.

**Interfaces** Export `scanReferences(scope: Scope, sources: Record<string, Snapshot>): Finding[]` and `reviewEdits(edits: Edit[]): ReviewFile[]`. Define `ReviewFile` with paths, modes, sizes, before/after digests, reason, diff and truncation flag.

- [ ] **1. Write the failing test.** Use a proposal linking to `../../../docs/start.md`, a peer test referencing the old OpenSpec URL and a tracked binary. Exercise cross-project and archived references, external presets, unreadable files and secret-like settings.

```js
test("reference reports include inbound and outbound paths", t => {
  const f = migrationFixture(t, ["a","b"]);
  f.commit(f.roots.a, {"openspec/changes/demo/proposal.md":"[guide](../../../docs/start.md)"});
  f.commit(f.roots.b, {"check.txt":"../a/openspec/specs/shared/spec.md"});
  const s = resolveScope(f.input);
  const files = Object.fromEntries(Object.entries(s.components).map(([k,v]) => [k,inventorySource(v)]));
  const codes = scanReferences(s, files).map(x => x.code);
  assert.ok(codes.includes("link_leaves_project") && codes.includes("inbound_reference"));
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-references.test.mjs` must fail because references are not classified.
- [ ] **3.** Scan selected tracked sources once per repository. Distinguish prose findings from mandatory runner inputs. Include component, location, destination, origin revision and remedy. Report opaque or skipped content. Never invent web URLs or follow references outside the selection.
- [ ] **4.** Produce full file metadata and bounded plain-text diffs for generated or changed files. Redact credentials, control sequences and local path values before display. Cap displayed text at 16 KiB per file and 1 MiB per preview, explicitly flag truncation, and bind tokens to complete bytes. Keep raw diagnostics and private findings out of receipts.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-references.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-references.ts test/migration-references.test.mjs
git commit -m "Report migration references and bounded review diffs" -- src/migration-references.ts test/migration-references.test.mjs
```

### Task 6: Build the evidence and expose a read-only CLI

**Requires** 4–5.

**Files**

- Create `src/migration-evidence.ts`, `src/migration-plan.ts`, `src/migration-cli.ts`.
- Modify `src/cli.ts`, `test/helpers/migration-fixture.mjs`.
- Test `test/migration-plan.test.mjs`.

**Interfaces** Export `migrationDigest(domain: string, value: unknown): string`, `prepareImport(input: PlanInput): Preview`, `runMigration(args: string[]): Result` and `publicResult(preview: Preview): Result`. Use `stableDigest({value: {version:1,domain,value}})` after closed validation. Expose `runMigration` in `migration-cli.ts`, `prepareImport` in `migration-plan.ts`, and record encoding and hashing in `migration-evidence.ts`.

- [ ] **1. Write the failing test.** Add `f.cli(...args)` to spawn the actual `bin/openspec-runner.js` with an argument array and return `{exit, json, stderr}`. Bind tests to a fixture-specific selection. Include shuffled ID order, identical change names across projects, invalid action flags, one blocked source among many and secret redaction.

```js
test("plan previews the entire selected group without effects", t => {
  const f = migrationFixture(t, ["reader","docs","core"]);
  const before = f.observe();
  const {exit,json} = f.cli("store","migrate","plan","--store",f.store,
    "--file",f.input.file,"--map",f.input.map,"--json");
  assert.equal(exit, 0);
  assert.equal(json.state,"planned");
  assert.equal(Object.keys(json.components).length,3);
  assert.ok(json.token);
  assert.deepEqual(f.observe(),before);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-plan.test.mjs` must fail on the unknown command.
- [ ] **3.** Build canonical v1 inventory JSON and the receipt under `runner/migrations/<id>/files/<component>.json` and `runner/migrations/<id>/import.json`. Use sorted entries and SHA-256 on raw file bytes. Distinguish portable plan, inventory, receipt, operation and local token domains. Compute projected content first, inventory second, then portable plan digest and receipt, excluding self-references. Leave Store publication SHA out. Verify every input has a disposition. Do not persist raw diffs.
- [ ] **4.** Bind the operation ID to action, normalized selection, component, parents, projected edits and predecessor. Exclude the resulting ID, branch name, trailers, current time and token from that computation. Derive the absent review ref and bind the local token to all private identity, guard and diff inputs in the design. Deny tokens for any blocker. Factor token building for the cleanup path. Add `store migrate` dispatch before local project discovery in `cli.ts`. Implement only `plan --store PATH --map FILE --file FILE [--json]` here. Return the same public fields to the human renderer and JSON. Never emit private candidates, raw errors or filesystem authority.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-plan.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-evidence.ts src/migration-plan.ts src/migration-cli.ts src/cli.ts test/helpers/migration-fixture.mjs test/migration-plan.test.mjs
git commit -m "Preview complete managed Store imports offline" -- src/migration-evidence.ts src/migration-plan.ts src/migration-cli.ts src/cli.ts test/helpers/migration-fixture.mjs test/migration-plan.test.mjs
```

## B. Verified import and restart

### Task 7: Reproduce the imported tree independently

**Requires** 6.

**Files**

- Create `src/migration-verify.ts`.
- Modify `test/helpers/migration-fixture.mjs`.
- Test `test/migration-verify.test.mjs`.

**Interfaces** Export `verifyImport(input: Lookup & {candidate?: boolean}): Proof`, `verifyTree(scope: Scope, revision: string, mode: "candidate" | "delivered", component?: string): Proof` and `verifiedInventory(proof: Proof, store: Checkout): VerifiedInventory`. Consume only persisted Git data for historical projections.

- [ ] **1. Write the failing test.** Add a fixture-only `f.seedImport()` that materializes `prepareImport(f.input).candidate.edits` on a temporary review branch and restores the original checkout. Add `f.deliver(root, ref, mode = "merge")` for review delivery. Test synthetic candidates before implementing production publication. Compare two independent projections of an identical source snapshot.

```js
test("restoring edited receipts does not restore trust", t => {
  const f = migrationFixture(t, ["pkg"]);
  const ref = f.seedImport();
  f.deliver(f.store,ref);
  const key = "runner/migrations/"+f.lookup.id+"/import.json";
  const bytes = readFileSync(join(f.store,key));
  f.commit(f.store,{[key]:"{}"});
  f.commit(f.store,{[key]:bytes});
  assert.ok(verifyImport(f.lookup).findings.some(x => x.code === "receipt_rewritten"));
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-verify.test.mjs` must fail because independent history verification is missing.
- [ ] **3.** Split historical projection from live working-tree checks. Read pinned source and Store-parent blobs, reproduce outputs by rule version, compare exact membership, digests, modes, parent and allowed diff. Reject malformed records, extras, missing revisions, aliases and unsupported versions. Read candidate refs directly. Require the original parent for the candidate. Check the absent, conflicting and exact receipt cases on current branches and a replay with reordered selection keys.
- [ ] **4.** For delivered review locate receipt introduction on first-parent history, check previous tip ancestry and all subsequent record changes. Allow merge, squash and rebase with identical scoped content and unrelated changes elsewhere. Match local journal evidence when present. Support component-only replay using the selected source plus other inventory digests from the Store. Report current project drift separately from immutable proof. Test on a fresh clone without journals.
- [ ] **5.** Implement the read-only option C boundary in `migration-verify.ts`. Resolve verified IDs at the pinned revision, reject incomplete proof, and return v1 Store revision, component and source IDs, capabilities, changes, relative paths, file digests, task summaries and reference findings. Assert `assert.deepEqual(view.components.map(x => x.id), ["pkg"])` on a valid proof and `assert.throws(() => verifiedInventory(tampered, store))` on altered evidence. No raw commands, checkout paths, approvals, providers or AI calls.
- [ ] **6. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-verify.test.mjs` must pass.
- [ ] **7. Commit.**

```sh
git add -- src/migration-verify.ts test/helpers/migration-fixture.mjs test/migration-verify.test.mjs
git commit -m "Verify Store imports from pinned Git objects" -- src/migration-verify.ts test/helpers/migration-fixture.mjs test/migration-verify.test.mjs
```

### Task 8: Guard confirmations against activity and drift

**Requires** 6.

**Files**

- Create `src/migration-guards.ts`.
- Modify `src/migration-plan.ts`, `src/store-settings-guards.ts`.
- Test `test/migration-guards.test.mjs`.

**Interfaces** Export `observeMigration(scope: Scope): Finding[]` and `withMigrationGuards<T>(scope: Scope, work: () => T): T`. Use `withStoreSettingsMutation`, `locked`, `pendingStoreSettingsOperations` and linked-worktree activity checks.

- [ ] **1. Write the failing test.** Create a pending runtime operation without `runner.yaml`. Also cover unresolved jobs, v1 delegated work, active and retired bindings, stale locks, concurrently changed map identities, unrelated user files and peer worktrees.

```js
test("a missing runner file cannot hide pending work", t => {
  const f = migrationFixture(t, ["a"]);
  const dir = repository(f.roots.a).stateDir;
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,"demo.json"),JSON.stringify({transaction:{stage:"merge"}}));
  const preview = prepareImport(f.input);
  assert.equal(preview.token,undefined);
  assert.ok(preview.findings.some(x => x.code === "active_work"));
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-guards.test.mjs test/store-settings-concurrency.test.mjs` must fail because activity is invisible in the preview.
- [ ] **3.** Extract or adapt read-only local and Store checks without initializing a project. Include leases, owner refs, pending attempts, unresolved transactions, active feature/assignment evidence, active manifest references and malformed runtime. Preserve preexisting settings guard behavior. Call the same observation from preview, confirmation and immediate pre-publication checks.
- [ ] **4.** Lock Store settings, then migration operation, then applicable execution state directories in sorted canonical common-directory order. Avoid nested acquisition. Resolve and compare scope and identities under lock. Rebuild from the original inputs and compare the exact token. Never wait for operator input under lock. Reject unknown pending evidence and do not remove stale locks automatically.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-guards.test.mjs test/store-settings-concurrency.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-guards.ts src/migration-plan.ts src/store-settings-guards.ts test/migration-guards.test.mjs
git commit -m "Guard migration approvals across participating worktrees" -- src/migration-guards.ts src/migration-plan.ts src/store-settings-guards.ts test/migration-guards.test.mjs
```

### Task 9: Persist restartable publication intent

**Requires** 8.

**Files**

- Create `src/migration-journal.ts`.
- Modify `src/store-settings-guards.ts`.
- Test `test/migration-journal.test.mjs`.

**Interfaces** Export `openIntent(store: Checkout, candidate: Candidate, metadata: CommitMetadata): Journal`, `advanceJournal(previous: Journal, next: Journal): Journal` and `pendingMigrations(storeRoot: string, exceptOperation?: string): string[]`. Define `CommitMetadata` as fixed author, committer, timestamps and message. Production metadata comes from verified local Git identity and is journaled once. Define `Journal` with the design’s private restart fields and stage below.

- [ ] **1. Write the failing test.** Seed a real preview, controlled Git identity and timestamps. Test invalid transitions, two opens, stale generation, different scope with same operation name, redirected paths, truncated JSON and terminal journals.

```js
test("pending intent blocks other publications", t => {
  const f = migrationFixture(t, ["a"]);
  const store = resolveScope(f.input).store;
  const j = openIntent(store,prepareImport(f.input).candidate,f.metadata);
  assert.equal(pendingMigrations(f.store).length,1);
  assert.deepEqual(pendingMigrations(f.store,j.operationId),[]);
  assert.throws(() => advanceJournal(j,{...j,stage:"completed"}));
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-journal.test.mjs` must fail on missing journal storage.
- [ ] **3.** Use the fixed `f.metadata` in the test. Write exclusively under `<store-common>/openspec-runner/migrations/<id>/<operation>.json` via `publishExclusive`, then compare the stored digest and use `replaceJson` under lock. Persist the original scoped inputs, expected absent ref, rule versions, deterministic commit metadata, observed outcomes and repair hints. Keep raw source content out of journals.
- [ ] **4.** Allow intent → built (tree and commit known) → publishing → published → completed. A definitively rejected transaction can enter rejected. Only proven unpublished states can become abandoned. Retain all terminal records. Integrate pending scans in existing Store guards. Permit only the exact authenticated current operation to skip itself after matching its full journal identity. Do not let a similarly named legacy operation bypass guards.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-journal.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-journal.ts src/store-settings-guards.ts test/migration-journal.test.mjs
git commit -m "Record crash-safe migration intents and stages" -- src/migration-journal.ts src/store-settings-guards.ts test/migration-journal.test.mjs
```

### Task 10: Publish an isolated Store review ref

**Requires** 7–9.

**Files**

- Create `src/migration-publish.ts`.
- Modify `src/migration-git.ts`, `src/migration-guards.ts`.
- Test `test/migration-publish.test.mjs`.

**Interfaces** Export `publishCandidate(input: Publication): Result` and `importSelection(input: PlanInput & {confirm: string}): Result`. `Publication` carries scope, confirm, a fresh preview callback, historical validation callback and optional test-only stage callback. No environment-controlled fault injection.

- [ ] **1. Write the failing test.** Capture every source and the Store real index. Test hooks, missing author identity, conflicting refs, a linked checkout, token replay, one invalid project, mutation between checks and two competing processes.

```js
test("one import creates one isolated review ref", t => {
  const f = migrationFixture(t, ["one","two","three"]);
  const input = {...f.input,confirm:prepareImport(f.input).token};
  const head = f.git(f.store,"rev-parse","HEAD");
  const r = importSelection(input);
  assert.equal(r.state,"import_prepared");
  assert.equal(f.git(f.store,"rev-parse","HEAD"),head);
  assert.deepEqual(importSelection(input).effects,[]);
  assert.equal(verifyImport({...f.lookup,candidate:true}).verifiedComponentIds.length,3);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-publish.test.mjs` must fail because the guarded publisher is missing.
- [ ] **3.** Implement raw object construction in `migration-git.ts`. Start from the pinned parent tree, modify only listed paths, retain untouched subtrees and modes, write raw blobs without filters and build a single-parent commit with fixed journal metadata. Use plumbing with no worktree checkout, real index, signing, hooks or interactive prompts. Validate the candidate by object ID before publishing any ref.
- [ ] **4.** Under task 8 guards, store intent before objects, persist expected commit before the publishing marker, recheck selected inputs and create `refs/heads/migration/<id>/import` by an expected-absent ref transaction. Verify observed ref and mark complete. On exact retry compare the original approved token digest, operation identity, candidate and receipt before returning no effects. On ambiguity report actual observed effects and recovery ID. Maintain source cleanliness and never rewrite an occupied ref.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-publish.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-publish.ts src/migration-git.ts src/migration-guards.ts test/migration-publish.test.mjs
git commit -m "Publish one guarded Store migration review commit" -- src/migration-publish.ts src/migration-git.ts src/migration-guards.ts test/migration-publish.test.mjs
```

### Task 11: Recover or abandon an exact operation

**Requires** 10.

**Files**

- Create `src/migration-recover.ts`.
- Modify `src/migration-journal.ts`, `src/migration-publish.ts`, `test/helpers/migration-fixture.mjs`.
- Test `test/migration-recover.test.mjs`.

**Interfaces** Export `recoverOperation(input: Lookup & {operation: string, abandon?: boolean, dryRun?: true, confirm?: string}): Result`. Require exactly one preview or confirmation. Add `f.interrupt(stage)` around the test-only publication callback, returning the recorded operation ID.

- [ ] **1. Write the failing test.** Inject interruptions after intent, building, publishing marker, ref creation before journal advancement (`ref_created`) and final observation. Test missing refs after a publishing marker, a moved ref, drift, superseded work, abandoned evidence and replay twice.

```js
test("a crash after ref creation needs no second commit", t => {
  const f = migrationFixture(t, ["a"]);
  const operation = f.interrupt("ref_created");
  const args = {...f.lookup,operation};
  const before = f.git(f.store,"show-ref");
  const preview = recoverOperation({...args,dryRun:true});
  assert.ok(preview.token);
  recoverOperation({...args,confirm:preview.token});
  assert.equal(f.git(f.store,"show-ref"),before);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-recover.test.mjs` must fail on missing reconciliation.
- [ ] **3.** Compare original journal identity, dependencies, liveness, checkout identities and actual refs/history. Exact ref and expected tree permit completion only. Before publication, reproduce with saved metadata and current matching inputs. After a publishing marker an absent ref is uncertain unless a definitive rejection was recorded. Return no mutation token for uncertainty. Preserve evidence and report manual inspection.
- [ ] **4.** Bind recovery previews to the journal digest, inspected refs and specific repair including `--abandon`. Require separate confirmation after rechecking under lock. Permit abandonment only with proof of nonpublication, no dependants or publisher and negative ref/history evidence. Close the journal without deleting it. Keep the recovery engine action-neutral for cleanup in task 12.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-recover.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-recover.ts src/migration-journal.ts src/migration-publish.ts test/helpers/migration-fixture.mjs test/migration-recover.test.mjs
git commit -m "Reconcile interrupted migration publications without repeating writes" -- src/migration-recover.ts src/migration-journal.ts src/migration-publish.ts test/helpers/migration-fixture.mjs test/migration-recover.test.mjs
```

## C. Source transition and CLI delivery

### Task 12: Prepare a single source cleanup under separate consent

**Requires** 11.

**Files**

- Create `src/migration-cleanup.ts`.
- Modify `src/migration-recover.ts`, `test/helpers/migration-fixture.mjs`.
- Test `test/migration-cleanup.test.mjs`.

**Interfaces** Export `prepareCleanup(input: CleanupInput): Preview` and `finalizeComponent(input: CleanupInput & {confirm: string}): Result`, with `CleanupInput = Lookup & {component: string, supersede?: string}`. Reuse the verifier, review renderer, guards and publisher. Add `f.importAndDeliver()` using production import and fixture delivery.

- [ ] **1. Write the failing test.** Use three components. Attempt an import token and another component’s token. Change a checkbox after import. Include CRLF, non-English guidance, unmanaged text, bad markers, occupied review branches and tracked runtime.

```js
test("cleanup targets one reviewed component without changing its checkout", t => {
  const f = migrationFixture(t, ["lib","docs","jobs"]);
  f.importAndDeliver();
  const args = {...f.lookup,component:"docs"};
  const preview = prepareCleanup(args);
  const tip = f.git(f.roots.docs,"rev-parse","HEAD");
  const r = finalizeComponent({...args,confirm:preview.token});
  assert.equal(r.state,"cleanup_prepared");
  assert.equal(f.git(f.roots.docs,"rev-parse","HEAD"),tip);
  assert.equal(f.git(f.roots.docs,"ls-tree","-r","--name-only",preview.candidate.ref,"openspec"),"");
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-cleanup.test.mjs` must fail because no cleanup candidate exists.
- [ ] **3.** Reproduce the component from its source and Store evidence. Require actual Store delivery, a descendant code tip with exactly the approved planning tree, unchanged affected paths and idle authority. Only the selected source needs to be mapped. Generate exact inventoried removals. Block any uncovered entry, runtime or nested data. Verify the resulting entire tree against `assertStoreCodeTree` after building.
- [ ] **4.** Insert one marked `<!-- openspec-runner:migration -->` through `<!-- /openspec-runner:migration -->` block in AGENTS.md and applicable README.md and CLAUDE.md as specified. Retain mode, newlines and outside text. Include receipt ID, Store identity, branch, component path and archive guidance. Reject duplicate, unbalanced or redirected blocks. Present stale prose findings without editing arbitrary prose.
- [ ] **5.** Use `migration/<id>/cleanup-<component>-<operation>` and one trailer each for `Migration-Id`, `Migration-Component`, `Migration-Operation`, `Migration-Receipt`, `Migration-Store`, `Migration-Parent` and optional `Migration-Supersedes`. Bind the predecessor, review closure acknowledgement and branch observation to a fresh preview. Require matching undelivered evidence or a terminal abandoned predecessor. Retain earlier refs. Test recovery at ref creation for cleanup as well as import.
- [ ] **6. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-cleanup.test.mjs` must pass.
- [ ] **7. Commit.**

```sh
git add -- src/migration-cleanup.ts src/migration-recover.ts test/helpers/migration-fixture.mjs test/migration-cleanup.test.mjs
git commit -m "Prepare one independently reviewed source transition" -- src/migration-cleanup.ts src/migration-recover.ts test/helpers/migration-fixture.mjs test/migration-cleanup.test.mjs
```

### Task 13: Replay ownership and withdrawals

**Requires** 7, 12.

**Files**

- Create `src/migration-ownership.ts`.
- Modify `src/migration-plan.ts`, `src/migration-cleanup.ts`, `test/helpers/migration-fixture.mjs`.
- Test `test/migration-ownership.test.mjs`.

**Interfaces** Export `migrationOwner(store: Checkout, component: string, repository: string): Ownership` returning a discriminated `direct`, `active`, `withdrawn` or `blocked` result. Active carries the receipt and introduction revision. Withdrawn carries the withdrawal and digest. Expose `verifyWithdrawal(record: Withdrawal, source: Checkout): Finding[]`.

- [ ] **1. Write the failing test.** Add `f.withdraw(component)` to create a reviewed fixture withdrawal commit with its validated v1 record, and `f.owner(component)` to query fresh history. Test partial withdrawal, changed trees, incomplete path accounting, deleted records, conflicting live owners and subsequent import under a fresh ID.

```js
test("withdrawal ends exactly one component ownership interval", t => {
  const f = migrationFixture(t, ["one","two"]);
  f.importAndDeliver();
  f.withdraw("one");
  assert.equal(f.owner("one").kind,"withdrawn");
  assert.equal(f.owner("two").kind,"active");
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-ownership.test.mjs` must fail because historical ownership is unresolved.
- [ ] **3.** Replay first-parent changes to `runner/migrations/` at the selected Store SHA. Validate introductions, immutable records, component root and repository identity, then withdrawal and successor links in order. Reject conflicting live ownership, changed evidence, deleted targets alone or insufficient history. Keep unrelated v2 components eligible under existing checks. Cache only within one immutable history read.
- [ ] **4.** Validate all [withdrawal fields and reconciliation differences](../specs/2026-12-24-managed-store-migration-design.md#withdrawing-a-delivered-component), complete prior tree, simultaneous removal, absence of active references and restoration proof. Scope source checks to the affected repository. Expose no automatic rollback mutation. Require a fresh ID and prior withdrawal digest on reimport. Recheck these decisions during import and cleanup. Preserve the prior withdrawal digest in the new inventory. A missing canonical receipt must be distinguishable from a never-migrated component through first-parent history and cleanup evidence. Test a new clone with no runtime files.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-ownership.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-ownership.ts src/migration-plan.ts src/migration-cleanup.ts test/helpers/migration-fixture.mjs test/migration-ownership.test.mjs
git commit -m "Verify component ownership and reviewed withdrawals" -- src/migration-ownership.ts src/migration-plan.ts src/migration-cleanup.ts test/helpers/migration-fixture.mjs test/migration-ownership.test.mjs
```

### Task 14: Prove delivery across merge strategies

**Requires** 12–13.

**Files**

- Create `src/migration-delivery.ts`.
- Modify `test/helpers/migration-fixture.mjs`.
- Test `test/migration-delivery.test.mjs`.

**Interfaces** Export `observeDelivery(store: Checkout, source: Checkout, id: string, component: string): Observation`. Add `f.transition(component, mode)` for preview, confirm and fixture delivery and `f.delivery(component)` to observe current tips.

- [ ] **1. Write the failing test.** For merge, squash and rebase preserve trailers and verify the original parent. Test missing or duplicated trailers, a later planning reintroduction followed by deletion, a surviving superseded cleanup, manual doc repairs and normal later Store edits.

```js
test("post-cleanup planning writes cannot be hidden by deleting them", t => {
  const f = migrationFixture(t, ["x"]);
  f.importAndDeliver();
  f.transition("x","merge");
  assert.equal(f.delivery("x").state,"transitioned");
  f.commit(f.roots.x,{"openspec/tmp.md":"tmp"});
  f.commit(f.roots.x,{"openspec/tmp.md":null});
  assert.ok(f.delivery("x").findings.some(x => x.code === "delivery_unproven"));
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-delivery.test.mjs test/store-integration-artifacts.test.mjs` must fail on missing source history proof.
- [ ] **3.** Locate the unique eligible delivered transition. Require matching operation, parent ancestry, unchanged source tree immediately before removal, verified Store revision reachable from the current branch, exact inventory removal and the expected guidance at delivery. For a merge validate the reachable cleanup commit and first-parent integration result. For rewritten commits require preserved trailers, parent evidence and exact relevant content. Missing or competing proof never counts as success.
- [ ] **4.** Apply `assertStoreCodeTree` at delivery and `assertStoreCodeHistory` from the delivered transition boundary forward. Keep the migration itself outside worker history. Verify frozen Store content at the pinned revision. Report later component edits with both revisions and paths. Never order independent repositories by timestamps. Require a final check of the frozen project immediately before cleanup delivery. Support post-delivery inspection of current drift separately from the historical result. Distinguish release of a verified component from ongoing freeze checks for pending ones.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-delivery.test.mjs test/store-integration-artifacts.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-delivery.ts test/helpers/migration-fixture.mjs test/migration-delivery.test.mjs
git commit -m "Verify delivered cleanup and subsequent code ancestry" -- src/migration-delivery.ts test/helpers/migration-fixture.mjs test/migration-delivery.test.mjs
```

### Task 15: Enforce readiness at coordination boundaries

**Requires** 14.

**Files**

- Create `src/migration-readiness.ts`.
- Modify `src/coordination.ts`.
- Test `test/migration-readiness.test.mjs`.

**Interfaces** Export `assertMigrationReady(input: {storeRoot: string, storeRevision: string, storeId: string, component: string, repository: string, deliveryBranch: string, codeRoot: string, base: string}): void`. Consume task 13 ownership and task 14 observations. Preserve the approved record schema.

- [ ] **1. Write the failing test.** Construct real `Coordination` instances following `test/helpers/store-coordination-fixture.mjs`, with temporary project plans and fake providers. Define test-local `seedDemoPlans(f)` to commit valid demo inputs in each source before import. Add a fixture-local `coordinatorFor(f, ids)` returning `{coordinator, inputs}` for a unique committed shared change per invocation and those imported `demo` plans. Keep pending project bytes unchanged. Use it in the scenario below.

```js
test("approval requires only participating transitions", async t => {
  const f = migrationFixture(t, ["aa","bb","cc"]);
  seedDemoPlans(f);
  f.importAndDeliver();
  f.transition("aa","merge");
  const {coordinator,inputs} = await coordinatorFor(f,["aa"]);
  assert.ok(coordinator.approvalPreview(inputs).token);
  const pending = await coordinatorFor(f,["bb"]);
  assert.throws(() => pending.coordinator.approvalPreview(pending.inputs),/migration/i);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-readiness.test.mjs test/coordination-settings.test.mjs test/store-only-multi-repo.test.mjs` must fail because the pre-cleanup code base passes ordinary planning.
- [ ] **3.** In `Coordination.approvalPreview` check each actual v2 participant at `snapshot.head` and the proposed code base before recording any approval. Match the declared delivery branch and Store identity to the receipt. Require proven delivered cleanup reachable on that branch and ancestral to the actual base, plus existing forbidden-path checks. `assignmentPreview` already calls approval preview. Revalidate the effective selected base after historical peer normalization and include migration evidence in the existing under-lock freshness observation.
- [ ] **4.** Keep unmigrated Store components and v1 workflows on their current path. Exercise plans spanning separate migrations, a direct component plus migrated participants, an unrelated offline checkout and evidence changes between preview and commit. Do not initialize a provider, feature or assignment from the migration service.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-readiness.test.mjs test/coordination-settings.test.mjs test/store-only-multi-repo.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-readiness.ts src/coordination.ts test/migration-readiness.test.mjs
git commit -m "Check migrated code bases before approval and assignment" -- src/migration-readiness.ts src/coordination.ts test/migration-readiness.test.mjs
```

### Task 16: Expose scoped status, verification and safe CLI mutations

**Requires** 11–15.

**Files**

- Create `src/migration-status.ts`.
- Modify `src/migration-cli.ts`, `src/cli.ts`.
- Test `test/migration-cli.test.mjs`.

**Interfaces** Export `summarizeMigration(input: Lookup): Result`, `deliveryResult(input: Lookup): Result` and `summarizeStates(states: Observation[]): string`. Extend `runMigration` with the design’s full action matrix and explicit exit mapping.

- [ ] **1. Write the failing test.** Drive the CLI through `f.cli`, including absent checkout entries, invalid action/flag combinations, duplicate options, malformed maps and stale confirmation. Use a helper `statusRun(f, args)` that supplies the ID, Store, map and `--json` for the specified action and flags.

```js
test("verified withdrawals close work without granting delivery credit", t => {
  const f = migrationFixture(t, ["a","b","c"]);
  f.importAndDeliver();
  f.transition("a","merge");
  f.transition("b","merge");
  f.withdraw("c");
  assert.equal(statusRun(f,["status"]).json.state,"closed_with_withdrawals");
  assert.notEqual(statusRun(f,["verify","--delivery"]).exit,0);
  assert.equal(statusRun(f,["verify","--delivery","--component","a"]).exit,0);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-cli.test.mjs` must fail on missing actions or aggregate state.
- [ ] **3.** Compute per-ID state and next action from live Git evidence and any local pending operation. Implement the exact [status precedence table](../specs/2026-12-24-managed-store-migration-design.md#command-and-state-contract). Test every row, filtered overall state unassessed, one observation per original ID and 7 transitioned, 2 blocked, 1 unobserved. Keep reads free of lock creation, writes and runtime repair.
- [ ] **4.** Route `import`, `verify`, `finalize`, `status` and `recover` to the existing services. Enforce exact option sets including `--supersede`, `--operation`, `--abandon` and the exclusive preview/confirmation choice. Resolve ID through canonical receipt after delivery, local candidate or journal before, and reject disagreement. For scoped actions re-evaluate only relevant checkouts. Report full effects on errors. Use zero for valid status reads even if pending, nonzero for blocked previews, failed verification or ambiguous outcomes. Test every command in JSON and the human renderer.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-cli.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/migration-status.ts src/migration-cli.ts src/cli.ts test/migration-cli.test.mjs
git commit -m "Expose managed migration commands and scoped progress" -- src/migration-status.ts src/migration-cli.ts src/cli.ts test/migration-cli.test.mjs
```

### Task 17: Prove onboarding and publish the operator workflow

**Requires** 16.

**Files**

- Create `docs/store-migration.md`.
- Modify `README.md`, `docs/store-only-workflow.md`, `docs/README.md`, `test/helpers/migration-fixture.mjs`.
- Test `test/migration-acceptance.test.mjs`.

**Interfaces** Exercise the local executable through `f.cli` and ordinary v2 commands. Add `f.onboardByCli(ids)` returning the full verified delivery result using CLI previews, confirmations and external fixture merges. No new production API.

- [ ] **1. Write the failing test.** Keep a small real full lifecycle plus separate volume tests. Import 1, 2 and 3 components through the same driver. Exercise at least 20 arbitrary repositories for selection and planning, then at least 1,300 files as one project and spread across many. Test same-purpose repositories and later group additions.

```js
test("component membership survives onboarding in any order", t => {
  const ids = ["pkg03","pkg01","pkg02"];
  const f = migrationFixture(t, ids);
  const result = f.onboardByCli([...ids].reverse());
  assert.deepEqual([...result.verifiedComponentIds].sort(),[...ids].sort());
  assert.equal(result.state,"transitioned");
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-acceptance.test.mjs test/store-cli.test.mjs` must fail until the real CLI handoff fixture works.
- [ ] **3.** Use real Git review branches and at least one fresh Store clone with a remapped checkout. Reverse the cleanup order, interrupt one component, finish peers and resume with matching evidence. Add a new group without rewriting receipts. Check reachability of originals, exact historical bytes and absence of forbidden paths. Test unrelated dirt is unchanged. Measure against the existing 300,000 ms per-file timeout. Keep large synthetic fixtures out of worker launches and split them into smaller independent tests if needed.
- [ ] **4.** Using `test/store-only-multi-repo.test.mjs` as the protocol example, create a fresh shared change, initialize, approve, assign and import one real v2 component against a verified base with fake external executables. Assert no historical execution permissions or task evidence were transferred.
- [ ] **5.** Document JSON and human examples for each action, backup responsibility, branch delivery, trailer retention, freeze, withdrawal, supersession, failure remediation and partial checkout limitations. Link the guide from both indexes and the existing workflow.
- [ ] **6. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-acceptance.test.mjs test/store-cli.test.mjs` must pass.
- [ ] **7. Commit.**

```sh
git add -- docs/store-migration.md README.md docs/store-only-workflow.md docs/README.md test/helpers/migration-fixture.mjs test/migration-acceptance.test.mjs
git commit -m "Exercise and document managed migration from selection to assignment" -- docs/store-migration.md README.md docs/store-only-workflow.md docs/README.md test/helpers/migration-fixture.mjs test/migration-acceptance.test.mjs
```

## D. Dashboard onboarding

### Task 18: Use a typed dashboard client for migration

**Requires** 17.

**Files**

- Create `src/dashboard-migration-transport.ts`.
- Test `test/migration-dashboard-transport.test.mjs`.

**Interfaces** Export `migrationArgs(location: Location, request: MigrationRequest): string[]` and `runDashboardMigration(location: Location, request: MigrationRequest, signal: AbortSignal): Promise<Result>`. Define `MigrationRequest` as the discriminated action/flag union from task 16. Use `dashboardChild` in `src/dashboard-action-runner.ts`.

- [ ] **1. Write the failing test.** Exercise paths with spaces, cross-component token substitution, action mismatch, abort, diagnostic JSON on nonzero exit, oversized responses and lost confirmation output.

```js
test("dashboard cleanup preview explicitly targets one component", () => {
  const args = migrationArgs({store:"Team Store",map:"repos.json"},
    {action:"finalize",id:"batch",component:"docs",dryRun:true});
  assert.deepEqual(args.slice(0,4),["store","migrate","finalize","batch"]);
  assert.equal(args[args.indexOf("--component")+1],"docs");
  assert.ok(args.includes("--dry-run") && !args.includes("--confirm"));
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-dashboard-transport.test.mjs` must fail on missing typed transport.
- [ ] **3.** Build argument arrays for the bundled runner from the verified Store connection, operator-selected file and typed actions. No shell command strings, arbitrary argv or typed tokens from pasted JSON. Use explicit file paths for plan/import. Select raw UTF-8 output with diagnostic exit 1 enabled. Use mutation mode only for confirmations. Reject truncated responses at the existing 1 MiB child limit, including a truncation marker on a mutation response. For an initially empty Store, accept the same explicit selection file as CLI. Keep the full declared ID set intact through filtering.
- [ ] **4.** Validate the response version, migration ID, expected action and component scope. Keep dashboard selection and confirmation paired with the original request. The CLI independently verifies the token. Reject partial output and out-of-generation responses. Return structured findings for blocked responses. Respect child limits, surface an explicit CLI fallback when output exceeds them and never silently truncate. On interrupted mutation require status or recovery before another write. No automatic retries.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-dashboard-transport.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/dashboard-migration-transport.ts test/migration-dashboard-transport.test.mjs
git commit -m "Use the migration CLI as the dashboard authority" -- src/dashboard-migration-transport.ts test/migration-dashboard-transport.test.mjs
```

### Task 19: Add explicit Store settings onboarding

**Requires** 18.

**Files**

- Create `src/dashboard-migration.tsx`.
- Modify `src/dashboard-settings.tsx`, `docs/dashboard-guide.md`, `docs/store-migration.md`.
- Test `test/migration-dashboard.test.mjs`.

**Interfaces** Export `DashboardMigrationPanel(props: MigrationPanelProps): React.ReactElement` with `location`, `signal`, `onClose`, `onSaved` and injectable `run` matching task 18. Export a pure `migrationView(state: PanelState, event: PanelEvent): PanelState` reducer. Use the Ink harness from `test/dashboard-settings.test.mjs`.

- [ ] **1. Write the failing test.** Define `initialPanel(ids)` with the full selection and `previewResult(id)` as a delayed preview fixture. Mount the real panel at 40×10 and a wide terminal. Assert passive render performs zero calls, preview is explicit and confirmation sends exactly one unchanged selection and token.

```js
test("a delayed preview cannot authorize a different component", () => {
  const start = initialPanel(["one","two"]);
  const first = migrationView(start,{type:"preview",component:"one"});
  const next = migrationView(first,{type:"select",component:"two"});
  const late = migrationView(next,{type:"result",generation:first.generation,
    result:previewResult("one")});
  assert.equal(late.component,"two");
  assert.equal(late.confirmation,undefined);
});
```

- [ ] **2. Run red.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-dashboard.test.mjs test/dashboard-settings.test.mjs test/dashboard-reader.test.mjs` must fail on missing panel and reducer.
- [ ] **3.** Add an explicit `Migrate projects` entry on the Store settings scope screen, use `g` within that screen. Suspend parent input while the child is active. Require explicit Store and map with a useful connection hint when absent. Support a selection path for a new import or a migration ID for an existing one. Show mapped, selected and observed counts, search, status filters, stable ID pagination, findings, diff details, reviewed targets, next actions and recovery operations.
- [ ] **4.** Keep the selection file authoritative. A filter changes visibility only. Changing membership requires editing the selection and refreshing its preview. Invalidate confirmation on selection, file, connection or revision change, navigation, cancellation or newer observations. Restrict cleanup confirmation to one visible component and bind all writes to current action, generation and preview. Show prepared and delivered separately. Test passive collection, read abort, lost mutation output, keyboard navigation, narrow layouts and preserving selection across pages. Document the flow and its limits.
- [ ] **5. Run green.** `pnpm run build && node test/helpers/run-tests.mjs test/migration-dashboard.test.mjs test/dashboard-settings.test.mjs test/dashboard-reader.test.mjs` must pass.
- [ ] **6. Commit.**

```sh
git add -- src/dashboard-migration.tsx src/dashboard-settings.tsx docs/dashboard-guide.md docs/store-migration.md test/migration-dashboard.test.mjs
git commit -m "Guide multi-repository migration from Store settings" -- src/dashboard-migration.tsx src/dashboard-settings.tsx docs/dashboard-guide.md docs/store-migration.md test/migration-dashboard.test.mjs
```

## Release review

| Design obligation | Evidence to review |
| --- | --- |
| Arbitrary membership, stable IDs and no implied roles | 1, 3, 6, 16–17 |
| Portable inventory, archive fidelity, configuration policy and links | 2–7 |
| Independent approvals, exact effects, locks and interrupted publication | 8–12 |
| Scoped cleanup, provenance, rollback and authoritative ownership | 12–16 |
| Multi-machine handoff and legacy compatibility | 7, 13–17 |
| Operator experience and future read-only consumers | 6–7, 16–19 |

- [ ] From a clean implementation checkout run `pnpm test`. Require a successful build and zero failures. Review platform skips. Repeat the Git and dashboard tests on native Linux and Windows before claiming both platforms supported.
- [ ] Run `pnpm pack --dry-run` and inspect the package for compiled migration modules and operator guides. Exclude real maps, test credentials, journals and generated repositories.
- [ ] Rehearse the [operator walkthrough](../specs/2026-12-24-managed-store-migration-design.md#operator-walkthrough) using disposable repositories only. Save redacted preview counts, before/after refs, delivered IDs, scoped and aggregate verification and a recovered operation. Verify cleanup of one source leaves every peer and the caller's current index untouched.
- [ ] Confirm ordinary single-repository and legacy linked work can still run without migration metadata. Confirm the optional planning consumer can read the verified projection without mutation rights. Stop at the read-only contract for option C.

The implementation handoff is complete when the operator can reproduce a verified migration from Git records on a second machine and independently begin a feature using only its transitioned components.
