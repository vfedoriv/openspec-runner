# Dashboard planning rules and model policy

Date: 2026-12-05  
Status: proposed design for review; implementation is not authorized by this document.  
Repository inspected at: `06fcff3`.

User clarification: backward compatibility is not required. Use one current
contract; do not add legacy readers, patch aliases, digest preservation or
automatic migration. Existing planning/execution state may require regeneration
and fresh approval before use with the new contract.

Dashboard clarification: all requested capabilities must be visible and usable
from the dashboard. Deliver a dedicated top-level Planning & Models page, not
only contextual command links or an entry hidden inside Store settings.

## Intent and agreed scope

Let users inspect and edit planning guidance, maintain allowed/blocked model lists,
configure model names, effort and context windows, and map models to tasks from
the existing terminal dashboard. Support Codex and Claude Code. The user selected
runner-managed implementation, review and repair, with recommendations for the
interactive planning session. Starting or changing that interactive session is
outside this change.

The desired result is one explainable policy used by dashboard and CLI, rather
than selection restrictions that exist only in a picker. Recommendations remain
reviewable proposals; saving defaults never approves or starts work.

## Current behavior and evidence

| Area | Existing implementation | Required addition |
|---|---|---|
| Planning prose | `harnesses/{codex,claude}/planning-rules.md`; adapters return bundled documents plus an optional project supplement, with revision/hash | Inspect bundled and project guidance together; create/edit supplements through a guided flow |
| Planning workflow | `skills/openspec-runner-plan/SKILL.md` reads rules and models, proposes assignments, writes execution.yaml and obtains exact approval | Read structured policy, explain recommendations and validate restrictions |
| Catalog | `src/model-catalog.ts` normalizes selectors, labels and effort support | Preserve capability provenance, context metadata, policy status and configured entries |
| Discovery | Codex app-server model/list; Claude stream-json initialize; Claude catalog is explicitly non-exhaustive | Treat unknown/stale information separately from unsupported or forbidden choices |
| Task selection | `src/execution-settings.ts` and dashboard edit model/effort/dependencies/parallel; execution v2 chooses one harness per change | Task classification, context override, reusable profiles, policy validation and bulk application |
| Roles | `resolveFeatureApprovalSettings` resolves implementation/review/repair; approved tasks and roles freeze settings | Include context and policy validation without bypass through role inputs |
| Store UI | `src/dashboard-settings.tsx` edits configured supplements and canonical execution/coordination drafts | A discoverable Planning & models entry; effective rules; policy/profile editors; local-project access |
| Mutation | Settings use previews, tokens, authority checks and guarded publication | Extend those checks to policy bytes and new files; retain drafts after conflicts |
| Identity | `settingsIdentity` compares harness/model/effort/options | Define one identity covering harness, model, effort, context, options and policy |
| Portable planning | `projectPlanFiles`, `supplementPaths`, `pinStorePlan` select reviewed inputs | Include the optional policy in local fingerprints and committed Store pins |

The local knowledge graph was inspected. Its artifact identifies commit
`69fc45309e255771339602a9789e6be0dded3276`, indexed 2026-09-15, and describes the
older plan/adapter seams. Current source is authoritative for the later dashboard
and Store behavior. No project-specific online sources were used.

## Approaches considered

1. **Markdown only:** extend supplements with model tables. Smallest change, but
   cannot reliably validate assignments or enforce restrictions outside an agent's
   interpretation.
2. **Structured project policy plus Markdown guidance — recommended:** a small
   versioned policy, pure evaluator and existing settings publication flow. Gives
   deterministic restrictions while retaining prose for judgment and explanation.
3. **Automatic task router:** infer task difficulty, choose models and escalate
   after failures. Adds classification, spending and retry behavior beyond the
   requested controls. Defer it.

The recommendation is an implementation proposal, not a user-approved decision.

```mermaid
flowchart LR
  P[Project policy] --> E[Policy evaluator]
  C[Provider capabilities] --> E
  T[Task type and role] --> E
  E --> R[Recommendation and explanation]
  R --> U[User reviews concrete assignments]
  U --> A[Approved policy and settings snapshot]
  A --> W[Worker validates and executes]
  D[Dashboard and CLI editors] --> P
```

## Goals, limits and invariants

- Use the existing TypeScript/ESM, React/Ink dashboard and node:test stack.
- Node.js 22.13 or newer is required; introduce no runtime dependency for this work.
- Support Windows and Linux; put provider/process behavior in adapters.
- Do not implement new Copilot policy, catalog, effort, context or routing behavior.
  Existing Copilot workflows remain covered by regression tests.
- Preserve one implementation harness per execution-v2 change. Review and repair
  may retain their existing different harnesses; no task-level harness selection.
- Shared and component planning projects have independent policy files. Shared
  policy does not implicitly inherit into components. A future organization layer
  would require a separate precedence design.
- Missing policy means unrestricted project policy. Malformed present policy blocks
  new approval/launch with a diagnostic; it must never behave like missing policy.
- Guidance can recommend; structured restrictions constrain. Manual choices cannot
  override a deny decision or known provider incompatibility.
- Policies constrain runner-requested selectors and settings. They do not control
  arbitrary external sessions or guarantee provider-internal routing/subagents.
- Persisted attempts and imported assignments never re-resolve against new defaults.
  A changed relevant planning input follows existing reconcile/reapproval rules.
- No automatic model, effort, context or harness fallback. Recommendations and
  assignment changes require explicit application; active work cannot be edited in place.
- Target runner config v2, execution v2 and Store manifests v2 under the new
  contract. Legacy v1 formats, reasoningEffort aliases, prior JSON shapes/tokens
  and old state replay are not requirements. Use effort as the single internal
  field; provider-specific model_reasoning_effort belongs only at the Codex boundary.
- Unsupported pre-change state gets an actionable regeneration/reapproval error.
  Never delete or reinterpret old files automatically. This is a release boundary,
  not a migration feature or a repository-wide compatibility cleanup project.

## Configuration design

Add an optional canonical project file, `openspec/model-policy.yaml`, independent
of runner.yaml's version. In Store mode it lives at shared `openspec/` or the
selected `components/<id>/openspec/`. This avoids adding a policy pointer and a
two-file publication requirement. The policy has its own version (`1`).

Illustrative shape; selectors below are placeholders, not executable defaults:

```yaml
version: 1
harnesses:
  codex:
    access:
      mode: allowlist
      allow: [MODEL_STANDARD, MODEL_STRONG]
      deny: [MODEL_RETIRED]
    models:
      - selector: MODEL_STANDARD
        label: Standard coding model
        declaredContextWindowTokens: 200000
        allowedEfforts: [medium, high]
        allowDefaultEffort: false
      - selector: MODEL_STRONG
        label: Strong coding model
    profiles:
      - id: routine
        label: Routine implementation
        model: MODEL_STANDARD
        effort: medium
        contextWindowTokens: 128000
      - id: careful
        label: Difficult implementation and review
        model: MODEL_STRONG
        effort: high
    taskTypes:
      - id: routine
        label: Routine implementation
      - id: durable-state
        label: Persistence, concurrency or migrations
    defaults:
      implementation: routine
      review: careful
      repair: careful
      planning: careful
    rules:
      - id: implementation-baseline
        role: implementation
        allowedProfiles: [routine, careful]
        recommendedProfile: routine
      - id: durable-state
        role: implementation
        taskType: durable-state
        allowedProfiles: [careful]
        recommendedProfile: careful
        reason: Require the stronger reviewed configuration for durable state
  claude:
    access: { mode: open, deny: [] }
    models: []
    profiles: []
    taskTypes: []
    defaults: {}
    rules: []
```

### Exact schema decisions

- `harnesses` permits only `codex` and `claude`; each is optional. An omitted
  harness has unrestricted project policy. Empty policy is valid, with no effect.
- `access.mode` is `open` (default) or `allowlist`. In open mode, allow must be
  absent/empty. In allowlist mode, allow is an exact-selector list; empty means
  deny all. Deny always wins. Lists compare case-sensitively; no regex/glob in v1.
- Model selector is the provider's opaque invocation string. Label is editable
  display text. Never substitute labels for selectors or normalize aliases.
- Models, profiles and task types are arrays with unique selector/ID values.
  IDs use portable lowercase `[a-z][a-z0-9-]*`; labels/reasons are plain UTF-8.
  Unknown fields, duplicate YAML keys, aliases and unsafe object keys are rejected.
- A manual model row augments discovery; it is not proof of access or capability.
  Profiles can reference a discovered selector or an explicit manual selector;
  offline parsing does not require discovery or provider credentials.
- `declaredContextWindowTokens` is optional manual metadata, a positive safe
  integer. It is displayed as declared, never discovered or observed.
- `allowedEfforts` is an optional exact list limiting explicit effort strings.
  Empty permits no explicit effort. `allowDefaultEffort` defaults to true and
  governs omission separately. Restrictions cannot add provider capabilities.
- Profile effort is an optional nonempty string. Omission intentionally requests
  the harness default; a profile is a complete tuple, not a partial overlay.
  Managed Codex still requires a resolved explicit effort before approval.
- Profile `contextWindowTokens` is an optional positive safe integer requesting a
  runtime context override. Omission means provider default. It is not a token
  budget, output limit, context usage estimate or compaction threshold.
- No `disabled` flag in v1: use deny lists for model access and remove profiles
  from allowedProfiles for task suitability. This avoids overlapping mechanisms.
- Rule role is one of implementation/review/repair/planning. taskType is optional
  and only valid for implementation. At most one rule per (role, taskType-or-all)
  key; references must exist. allowedProfiles is an exact list, possibly empty.
  recommendedProfile, when present, must be a member of that rule's allowedProfiles.
- When implementation has typed rules, every unfinished, unsatisfied task must
  carry an explicitly chosen taskType from that harness's taskTypes before
  approval/launch. Do not silently
  classify untagged tasks. A role-wide rule and a typed rule intersect.
- Defaults are recommendations only. Invalid references are errors; temporarily
  blocked profiles can be retained for repair, with diagnostics. A blocked default
  or rule recommendation never causes automatic substitution.

## Resolution and enforcement

### Recommendation and restriction algorithm

1. Select the existing project and harness; load its immutable policy snapshot.
2. Match role-wide and, for implementation, explicit taskType rules. Reject missing
   required classification. Intersect allowed profile IDs across matched rules;
   no matched rules means no profile restriction.
3. Resolve profiles to complete tuples: model selector, explicit effort or default,
   requested context override or default. Filter access-denied models and known
   provider incompatibilities. Keep unknown verification status visible.
4. Recommend the typed rule's recommendation, then role rule's recommendation,
   then role default. If the selected recommendation is invalid/blocked, return
   a blocker with alternatives; do not select a different model silently.
5. An explicit assignment wins over a recommendation, but must satisfy every
   restriction. With a matched rule, its full effective tuple must equal at least
   one allowed profile tuple; manual entry cannot bypass a task constraint.
6. Return requested/effective fields, field sources, matching rule IDs, admissible
   profiles, verification status and machine-readable diagnostics.

Evaluation input distinguishes `subject: task | role | planning`. An implementation
role default is not a task: validate access, capabilities and role-wide rules only,
without requiring taskType. It must be valid even when every unfinished task has
an explicit model override, because approval requires a valid implementation
default. Review/repair defaults likewise receive their role-wide checks. Only
actual task subjects receive classification/typed rules.

Reapproval evaluates new policy eligibility only for unfinished, unsatisfied
tasks and future roles. Completed/satisfied tasks remain inspect-only historical
work: retain their prior approved/attempt settings when available, and do not
require editing their type or retroactively satisfying a new deny/profile rule.
For tasks already checked complete before any runner history, preserve their
existing plan settings for inspection and apply structural parsing only. They
cannot be dispatched. A task reopened through a separately supported planning
change is unfinished again and must satisfy current policy before dispatch.

The concrete choice is optional when requesting recommendations before selection;
the evaluator can return eligible profiles without resolving a caller session.
Approval/launch still requires a concrete resolved choice. An unresolved current
assignment is explicitly labeled unresolved, never accepted as a verified choice.

Keep this evaluator pure. Provider discovery is an optional separately supplied
capability snapshot. Discovery failure must not erase saved selectors or change
decisions based solely on configured restrictions. Known incompatibility is an
error. Unknown provider support is `unverified`, not `allowed-by-provider`.
Explicit manually configured selectors may still use the existing explicit choice
workflow; an explicit context override requires adapter support as described below.

Catalog output retains exhaustive/non-exhaustive status as well as freshness;
absence from a non-exhaustive catalog never proves a selector unsupported.

Capability verification is performed in the selected execution/provider scope at
launch. It need not match a planning checkout's catalog. Catalog refresh never
rewrites configuration. UI caches include project, harness and policy digest;
never share decisions between components.

### Persistence and precedence

Add optional `taskType` and `contextWindowTokens` to execution-v2 assignments.
Retain concrete model/effort values in execution.yaml. Applying a profile copies
its complete tuple into the draft and records a descriptive source in preview;
do not persist a live profile reference that could mutate assignments later.
Execution v2 distinguishes three states for effort/context: absent means inherit,
an explicit string/integer means override, and YAML null means intentionally use
the harness default without inheriting the role's setting. Applying a profile with
omitted effort/context writes null, so a same-model role default cannot reappear.
Managed Codex still rejects default/unresolved effort at approval. Resolved
HarnessSettings contains only strings/integers or omitted fields, never null.
On model change, clear dependent effort/context unless the user supplies a complete
compatible replacement in the same patch.

Use the same typed SettingsPatch contract for execution, role and policy editors:
`{changes:[{path:[...], value:...} | {path:[...], remove:true}]}`.
For task assignment effort/context, value:null writes intentional harness default;
remove:true restores inheritance. taskType/model removal also uses remove:true;
null is not a valid type/model. Role inputs and profiles are complete settings
without a parent: remove:true expresses their effort/context default and value:null
is invalid. The shared patch envelope does not override each target's schema.
Reject duplicate/overlapping paths. There is no useDefaults shim or legacy row-patch
translator. Task controls name Inherit, Harness default and Explicit separately;
complete role/profile controls offer Harness default and Explicit.

Resolved order: explicit task setting, approved role defaults where applicable,
project defaults/current inherited session where already supported, harness default.
TaskType selects restrictions; it never changes the inherited model implicitly.
Profile/default recommendations only affect this chain when the user applies them.
Resolve effort/context inheritance only when the model identity matches; selecting
a different model must not inherit another model's settings.

Add `contextWindowTokens?: number` to HarnessSettings and role settings inputs.
New planning uses execution v2 with effort as the single field. Unsupported older
formats require regeneration using current templates; no migration task or
compatibility alias is planned.

Add the optional policy file to projectPlanFiles and Store pin inventories. Bind
policy bytes/digest to relevant settings previews and existing plan fingerprints.
Do not persist discovery timestamps in approval identities. Define one canonical
`settingsIdentity(settings: HarnessSettings, modelPolicy: ModelPolicySnapshot | null): string`
covering harness/model/effort/context/options and normalized policy digest, using
null for an absent value. Existing fingerprints, tokens and identity digests may change.

New reservations also need a runtime policy snapshot: define
`ModelPolicySnapshot = {version: 1; policy: ModelPolicy; digest: string}`, digesting
the validated normalized policy deterministically. Add required `modelPolicy:
ModelPolicySnapshot | null` to new
FeatureApproval, CodeSnapshot/assignments and TaskAttempt (FeatureJob inherits it),
and optional taskType to TaskAttempt. Copy the exact approved snapshot/type when
reserving a task or role job; do not discover policy again in the child. Store v2
snapshots must match the policy in planningSource. Validate snapshot content/digest
in decoders. Null explicitly means no project policy. A missing field in pre-change
state is unsupported and produces regeneration/reapproval guidance, never a
fallback to the current checkout's policy. Do not rewrite prior records in place.
Fingerprint and authority checks still determine whether a new reservation is
permitted. State version handling should reject unsupported shapes at the boundary;
do not branch into separate old/new resolution paths.

Validate at execution edits, validate --json, managed role/task approval, shared
coordination approval/assignment and unmanaged launch/retry before allocation.
Repeat structural restrictions at the final worker/job spawn boundary using the
same approved/pinned inputs. Direct worker commands must not bypass policy.
Attach/resume uses saved settings and the attempt's existing authority rules;
never re-route a saved attempt. A new retry resolves only under its current valid
approval. New-contract imports remain pinned; current defaults cannot replace them.

Policy edits invalidate relevant future execution through existing fingerprints
and reapproval requirements. They do not forcibly terminate running workers. A
running attempt continues under its approved policy snapshot. An immediate global
kill/revocation list is outside scope; existing revoke/stop operations remain the
way to stop authorized work. Display that effect before a deny-list save.

### Alias and observed identity limits

Access entries apply to requested selectors, including aliases. Deny a known
resolved target too when trustworthy provider metadata supplies it. If resolution
is unknown, display that fact. An alias can change underlying models; use exact
provider IDs where strict reproducibility matters. Do not claim a selector-level
deny list can preclude undisclosed provider routing.

Preserve requested and observed model separately. If new observed evidence shows
a policy violation, mark the attempt blocked for further dispatch/integration,
retain resources and evidence, and offer the existing stop/review workflow. This
cannot undo usage already incurred. Do not label an alias expansion as a runner
model change. Provider-native allowlists/fallback controls may strengthen this
boundary only when supported and covered by adapter tests; do not modify global
provider settings or promise control over unseen provider child agents.

## Context-window behavior and capability spike

The dashboard must label three separate concepts: discovered/declared capacity,
requested runtime override and observed runtime value (often unavailable).
Reject zero, negative, fractional, unsafe integers and known capacity violations;
a manually declared capacity never overrules a smaller trustworthy discovered cap.
Unknown capacity remains unknown. No arbitrary global maximum is invented.

Official Codex configuration documents a model_context_window setting and
model-specific reasoning effort. Claude documents model/context selection and
conditional gateway context overrides; those mechanisms are not a universal
numeric context flag. See [Codex configuration](https://developers.openai.com/codex/config-reference/)
and [Claude model configuration](https://code.claude.com/docs/en/model-config),
consulted 2026-12-05. Reverify against the installed versions during implementation.

First implementation task is a bounded capability spike: identify supported
invocation paths and test initial launch AND resume. Codex should pass supported
numeric overrides via per-invocation config. Claude must either use a verified
numeric mechanism for the selected deployment, or reject a numeric override with
an actionable diagnostic. A user may separately choose an advertised extended
context selector. Never append a suffix, set a gateway variable or alter a
compaction setting as an unverified translation of a numeric request.

Requested context remains editable as declared metadata even where a runtime
override is unavailable; those two controls are distinctly labeled. A profile with
an unsupported runtime override is not launchable and shows the supported route.
This limitation is part of the UI, not a silently dropped field. No changes to
global ~/.codex or ~/.claude configuration. Scope environment/config overrides
to the owned child process and preserve safe shell/argv handling.

## Dashboard and CLI experience

### Dedicated dashboard page and scopes

Add **Planning** to dashboardViews alongside Overview/Features/Sessions/etc.,
rendering the full **Planning & Models** page. Reach it directly through main tab
navigation; Project actions and Store settings can link to the same page with a
preselected scope. It must work without a Store, without a selected task and
without a --change argument. Reuse keyboard navigation, list/multiline editors,
narrow-terminal layout, drafts, previews and guarded saves. This is an Ink terminal
page, not a new web application.

At the top, select the local planning project or an explicit shared/component
Store project, then Codex or Claude Code. Show project path, harness, source,
policy validity and current-vs-pinned state. A summary lists configured models,
blocked models, profiles, mapping rules and unresolved assignments, with actions
to open the relevant section. With no initialized project, bundled rules/catalog
remain inspectable and edits show setup requirements; navigation never initializes
anything automatically. Missing tasks/changes show a useful empty state.

The following sections must be reachable and editable on this page; do not leave
any requested control available only through CLI or a launch modal:

```text
Overview | Attention | Features | Sessions | Assignments | Planning | Store

Planning & Models
Project: local / shared Store / component     Harness: Codex / Claude Code
Policy: valid / needs attention               Source: current / approved snapshot

Rules | Models | Access | Profiles & mappings | Task & role assignments

Selected section: view values → edit draft → preview changes → save → refresh
Selected assignment: model · effort · context · source · rule · validation
Actions: explain selection · check policy against change · apply profile
```

1. **Rules:** read bundled guidance with revision/hash; edit project guidance;
   view the ordered effective documents and explain that structured restrictions
   win. Project guidance overrides conflicting bundled recommendations; it cannot
   override enforced restrictions. Show no supplement and a Create action even
   before one is configured.
2. **Models:** discovered/configured/saved entries; selector and label; capacity
   and its source; effort support/default; verification age; allowed/blocked reason.
   Blocked entries remain inspectable but cannot be selected for execution.
3. **Access:** open/allowlist mode, allow and deny lists, exact matching help,
   conflicts and impact. Allow model entry even if discovery is unavailable.
4. **Profiles & mappings:** CRUD profiles and task types; edit default profiles,
   role/type allowed profiles and recommendation; show dangling references before
   save and require repair within the draft. Delete/rename never silently rewrites
   references or existing plans.
5. **Task & role assignments:** choose a discovered change; show every task with
   its description/type, requested/approved model, effort and context, matching
   profile/rule, source and allowed/blocked/unverified state. Expose existing
   per-task fields plus type/context, apply profile
   to selected unfinished tasks, filter by task type, show concrete before/after.
   Implementation/review/repair defaults and planning-session recommendations
   are visible in their own role rows and use the same evaluator. Inspect approved
   and running values separately from future recommendations. Changes to active
   or pinned work are inspect-only, with the canonical editing path explained.

Include **Explain selection**: effective tuple, matching rules, sources, blocked
reason, alternate allowed profiles and whether provider support is verified.
Include **Preview policy against change**: find affected task and role assignments
without rewriting them. A settings save may retain a policy that blocks existing
drafts; show those conflicts and ordered repair/commit/reapproval steps. Referenced
profile deletion is a schema error; denied but referenced profiles are diagnostics.

Dashboard acceptance is a product requirement: starting at Overview, a user can
open Planning, inspect/edit guidance, add/rename a configured model, change
declared capacity and supported runtime context/effort, edit access lists, create
profiles/mappings, choose task/role settings, inspect explanations, preview and
save, and refresh to see persisted values without leaving the dashboard. The
usual separate approval remains visible as a distinct action; settings save does
not imply it. Test this complete journey with both harnesses and local/Store scopes.

### Publication and supplement creation

Create policy in one explicit preview/save using exclusive publication; no file
creation on panel open. Policy edits retain comments, key order and line endings
through the existing yaml document approach. Lists/objects have typed patch paths,
not arbitrary property writes. File limit is 1 MiB, UTF-8 only, ordinary unredirected
files. Apply standard protected-path and stale/authority checks.

Creating guidance uses two explicit, explained steps to retain one file per save:
create `openspec/planning-rules/<harness>.md` exclusively, then set the existing
runner.yaml pointer in its own reviewed save. If pointer publication fails, show
the retained unreferenced file and let the user retry; do not delete user content
or report the supplement active. Existing files are inspected, never overwritten
by Create. Restore bundled guidance removes the pointer in a separate preview and
retains the supplement file. Bundled package documents remain read-only.

Generalize only the scope/transport needed for local policy and guidance editing.
Do not replace the whole Store settings subsystem or relax its authority guards.
Local scopes reject imported/delegated mutation just as execution settings do;
point users to their canonical coordinator project.

### Public command contract

Keep command names where useful; normalize their payloads to the new contract and add:

```text
model-policy [--store PATH [--component ID]] --json
model-policy [scope] --file PATCH --dry-run|--confirm TOKEN --json
model-policy [scope] --change CHANGE --check --json
recommend-models CHANGE [scope] --json
```

No scope flags means the current repository's canonical planning project. Store
selection is explicit; imported execution uses pinned policy for inspection and
blocks mutation. recommend-models is read-only and returns task/role/planning
recommendations plus diagnostics; it never classifies prose or writes assignments.
Unclassified required tasks get a diagnostic, not an inferred type. Errors use
stable codes such as model-denied, missing-task-type, profile-not-allowed,
unsupported-effort, context-override-unsupported and stale-preview.

Return normalized policy/context fields from models --catalog --json and
planning-rules --json. JSON shapes may change; update every in-repository consumer
together rather than retaining parallel old/raw response formats. Preserve actual
document content as source evidence, not old response wrappers. Feed the same
policy/evaluation objects to dashboard transports. Execution and role draft editors
accept typed SettingsPatch; assignment fields include type/context. Approval still
consumes a complete resolved settings package, not an edit patch.

Update planning skill and both bundled rules to consult policy, classify tasks
explicitly, present a reason/rule/profile, and materialize selected tuples before
approval. Avoid new fixed model rankings or universal effort vocabularies. A
planning recommendation is advice for the caller, not control of that session.

## Validation and acceptance

- Policy parser/evaluator tests: allow/deny precedence; empty allowlist; typed and
  role rule intersection; missing task type; dangling profile; complete tuple
  comparisons; opaque selectors; default effort; no automatic fallback.
- Context tests: integer validation, discovered-vs-declared cap, unknown support,
  model-change clearing, same-model inheritance, explicit clear, launch/resume argv
  and process-scoped environment behavior.
- Security/correctness tests: direct CLI/worker bypass, stale previews, new-file
  races, cross-component cache separation, redirected files, terminal-control
  sanitization, no secret/provider-config dumping, no allocation before rejection.
- Persisted state tests: context/policy changes identity; new-contract snapshots
  round-trip and stay pinned; unsupported prior shapes fail with regeneration
  guidance; imported authority blocks local edits; role settings cannot bypass constraints.
- Ink flows at 40/80/140 columns: inspect bundled rules, create supplement, add
  offline model/profile, edit access, classify tasks, apply/cancel, save/refresh,
  recover stale previews and retain drafts. Saving does not launch or approve.
- Windows/Linux fake providers cover all meaningful settings branches. Opt-in real
  Codex/Claude launch/resume verifies requested/observed evidence and cleanup;
  model discovery alone is not proof of effective context or effort.
- Run pnpm test before submitting implementation, CLI --json/--dry-run smoke
  checks and pnpm pack --dry-run. Record provider limitations without overstating
  successful startup as end-to-end execution.

## Delivery slices and deferred proposals

1. Confirm provider context capabilities; implement policy schema/evaluator.
2. Bind policy/context to plans, approvals, Store pins and launch boundaries.
3. Expose CLI previews/checks/recommendations and editable guidance.
4. Ship dashboard policy/profile/mapping and assignment flows.
5. Update skills/docs and complete current-contract/live acceptance.

Include explain-selection, policy-vs-plan validation and source/freshness labels
in the initial release: they make the requested controls understandable and help
avoid costly configuration mistakes. Defer pricing/spend tracking, automatic
escalation, fallback chains, benchmarks, machine/organization inheritance,
automatic task classification, editing external planning sessions and Copilot.
No reliable time estimate is asserted before the context capability spike.

Remaining product decisions can be reviewed against this proposal: selector-level
access semantics, independent Store scopes and classification-required typed
rules. Implementation should not silently expand any of these boundaries.
