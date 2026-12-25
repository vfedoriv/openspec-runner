# Migrate existing projects into a Store

Migration imports committed OpenSpec planning from arbitrary repositories into one shared Git Store. It creates local review refs; maintainers deliver those refs separately. It never pushes, merges, fetches, initializes agents, or grants historical execution permissions. Back up every repository and retain the original branches and commits before beginning. Use Node.js 22.13 or newer and the installed `openspec-runner` executable.

## Select and freeze

Agree on a planning freeze for every selected component until its cleanup is delivered and verified. Code changes outside planning remain possible. Each source has one root `openspec/`; component IDs have no implied roles or dependencies. Commit intended planning changes first and resolve blockers reported by the preview.

Create `migration.json`:

```json
{
  "version": 1,
  "id": "initial-import",
  "store": { "id": "team", "repository": "contracts", "branch": "main" },
  "components": {
    "library": { "repository": "library-repo", "branch": "main" },
    "service": { "repository": "service-repo", "branch": "delivery" }
  }
}
```

Create a private machine map, `repositories.json`:

```json
{
  "contracts": "/work/team-store",
  "library-repo": "/work/library",
  "service-repo": "/work/service"
}
```

Paths belong only in this local map. Do not commit maps, local journals, tokens, credentials or runtime state into portable migration evidence. On another machine clone the delivered repositories, configure their repository identities and remap the same logical identities to local paths. A partial map can verify one component; it cannot prove delivery of an absent peer.

## Import and review

The following shell walkthrough uses explicit paths throughout. Set `STORE=/work/team-store` and `MAP=/work/repositories.json`.

```sh
openspec-runner store migrate plan --file migration.json --store "$STORE" --map "$MAP"
openspec-runner store migrate import --file migration.json --store "$STORE" --map "$MAP" --dry-run --json
openspec-runner store migrate import --file migration.json --store "$STORE" --map "$MAP" --confirm '<reviewed token>' --json
openspec-runner store migrate verify initial-import --store "$STORE" --map "$MAP" --candidate --json
```

Review the preview findings, file summaries, diffs, pinned source revisions and effects. Use only the token from the matching current preview. The confirmation returns an `import_prepared` result and a review ref in `effects`; this is preparation, not delivery. Inspect that ref, then deliver it through your normal branch review process. In a disposable local rehearsal this is:

```sh
git -C "$STORE" merge --no-ff --no-edit '<import review ref>'
openspec-runner store migrate verify initial-import --store "$STORE" --map "$MAP" --json
openspec-runner store migrate status initial-import --store "$STORE" --map "$MAP"
openspec-runner store migrate status initial-import --store "$STORE" --map "$MAP" --json
```

Human output reports the action, state, findings and next actions. JSON is a versioned command envelope with `action`, `state`, `findings`, `effects` and verified IDs. A valid status read exits zero even when work is pending; failed verification and blocked previews exit nonzero. Check the envelope as well as the exit code.

## Transition sources independently

For each component, preview and separately authorize cleanup. Import consent never authorizes source cleanup.

```sh
openspec-runner store migrate finalize initial-import --component library --store "$STORE" --map "$MAP" --dry-run --json
openspec-runner store migrate finalize initial-import --component library --store "$STORE" --map "$MAP" --confirm '<cleanup token>' --json
openspec-runner store migrate verify initial-import --component library --review-ref '<cleanup review ref>' --store "$STORE" --map "$MAP" --json
```

The last command is the final freeze check immediately before delivering the source review. It returns `delivery_ready` without granting delivery credit. Inspect the removal and replacement guidance, then deliver the source ref on its declared branch. Keep all migration trailers when squashing or rebasing; lost or duplicated trailers cannot prove delivery.

```sh
git -C /work/library merge --no-ff --no-edit '<cleanup review ref>'
openspec-runner store migrate verify initial-import --component library --delivery --store "$STORE" --map "$MAP" --json
openspec-runner store migrate status initial-import --component library --store "$STORE" --map "$MAP"
openspec-runner store migrate verify initial-import --delivery --store "$STORE" --map "$MAP" --json
```

Repeat for `service` in either order. Release a component's freeze only after its delivery is proven. Scoped status leaves the overall state unassessed. Aggregate delivery verification requires every original component and all required checkouts; withdrawn components never receive delivery credit. Later planning reintroduction is rejected even if subsequently deleted. Ordinary code history remains subject to the Store-only forbidden-path rules.

## Interruptions and changed decisions

After missing confirmation output or an interruption, inspect status before another write. Read the operation ID from the reported local operation and preview recovery explicitly:

```sh
openspec-runner store migrate recover initial-import --operation '<operation ID>' --store "$STORE" --map "$MAP" --dry-run --json
openspec-runner store migrate recover initial-import --operation '<operation ID>' --store "$STORE" --map "$MAP" --confirm '<recovery token>' --json
```

To abandon a recoverable operation, add `--abandon` to both recovery preview and confirmation. A missing ref is not permission to repeat publication. Resolve reported ref conflicts and evidence ambiguity before proceeding. A stale token requires a fresh preview and review, never an automatic retry.

To replace an undelivered cleanup, use `finalize --component library --supersede '<prior operation ID>' --dry-run`, then the same options with `--confirm '<new token>'`. Review both generations; a surviving superseded cleanup must not be delivered.

Withdrawal is a separate reviewed evidence workflow, not a cleanup flag. Restore and reconcile the source planning, retain the original receipt, and record the versioned withdrawal proof in the Store. Do not delete migration records or rewrite ownership history. Status can close a group with withdrawals while aggregate delivery verification still fails. Use findings to identify missing restoration or reconciliation evidence.

If verification reports source drift, stop cleanup and reconcile against pinned bytes. If Store evidence changed, restore or deliberately reconcile records through review. Never bypass the freeze by deleting intervening history, manually copying approval records or editing private journals. Existing unrelated working changes must remain intact; migration blockers identify unsafe overlaps.

## Begin new work

Migration retains historical planning and task states as evidence; it transfers no worker state, bindings, approvals, assignments or task execution evidence. After verifying delivery, create a fresh shared change and a v2 manifest referencing the imported component planning path. Follow [the Store-only workflow](store-only-workflow.md) to initialize coordination, preview and approve the exact manifest, assign a component at its verified code base, then inspect and import that fresh assignment. Only participating components need transitioned bases. Setup, providers and external commands are part of this ordinary workflow, never migration. Add later groups with a new migration ID and preserve existing receipts.

For human-readable previews and observations, omit `--json` from the corresponding action. For example:

```sh
openspec-runner store migrate import --file migration.json --store "$STORE" --map "$MAP" --dry-run
openspec-runner store migrate verify initial-import --store "$STORE" --map "$MAP"
openspec-runner store migrate finalize initial-import --component library --store "$STORE" --map "$MAP" --dry-run
openspec-runner store migrate recover initial-import --operation '<operation ID>' --store "$STORE" --map "$MAP" --dry-run
```

Review the displayed state, findings and effects before copying any confirmation token. Human and JSON modes use the same authority and scope.

## Dashboard operator flow

The Store settings scope screen exposes **Migrate projects** on `g`. Launch
with an explicit Store and map; an empty Store can use the same selection file
as the CLI. Browsing the dashboard does not collect migration state. In the
migration panel, `f` accepts a selection path, `p` previews it and Enter confirms
the exact import. For existing records, `i` accepts the migration ID and `x`
explicitly reads status. The panel uses the bundled CLI's typed JSON transport.

Search (`/`), state filters (`t`) and stable ID pages (left/right) affect only
visibility. They never remove members from an import. Edit the selection file
and obtain a fresh preview to change membership. Counts concern the selected
group; available mappings are evidenced by returned revisions, and unavailable
or unobserved components do not receive positive credit. No unrelated machine
map checkout is probed just to populate a count.

Use `l` to inspect targets, findings and diffs; scroll with arrows, then refresh
the appropriate preview before Enter. Navigation and refreshed observations
invalidate confirmation. Use `v` for Store verification, `e` for candidate
verification, `d` for delivery verification of the highlighted visible component,
and `r` followed by `w` to verify that component's explicit review ref. Cleanup
is always separate: `c` previews one visible highlighted component and Enter
confirms it. `s` sets an optional prior operation ID for supersession.

Use `o` to enter an operation ID; `k` previews recovery, `b` previews abandonment,
and Enter confirms the reviewed operation. Cancellation, lost output and unknown
mutation outcomes require status or recovery before further writes. There are
no automatic retries. If response limits prevent full inspection, use the CLI.
The dashboard creates local prepared review refs; the maintainer still delivers
branches, retains trailers and backups, coordinates the planning freeze, and
verifies delivered evidence. Prepared never means delivered.
