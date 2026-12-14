# Copilot CLI Planning & Models design

Date: 2026-12-11
Status: proposed; documentation only, implementation requires review in a new chat.
Baseline: `8ed784a` on local `dev`; not pushed.

## Scope and relationship to existing policy

Extend the implemented 2026-12-05 Planning & Models policy to `copilot` (GitHub Copilot CLI), alongside Codex and Claude Code. This supersedes only that design's Copilot exclusion. `copilot-vscode` is excluded. Reuse policy evaluation, planning guidance, profiles, explicit application, approval, pinned Store inputs, worker preflight and protected publication. Do not build another runner or change lifecycle ownership.

No backward compatibility requirement applies, but adding this feature must not gratuitously change existing Codex/Claude serialized fields, identities or fixtures. Preserve existing numeric context semantics for those harnesses. Model selectors are opaque, case-sensitive invocation strings; deny wins. No automatic provider inference, model/effort/context fallback, task classification, escalation or global configuration saves.

## Evidence and uncertainties

Current source at the baseline is authoritative: `model-policy-types.ts`, parser, CLI, dashboard and enforcement admit only Codex/Claude; `model-catalog.ts` excludes Copilot policy metadata and effort. `copilot-settings.ts` rejects effort and does not propagate context; CLI initial/resume invocations only send model. The SDK 2.0.1 model probe maps responses to id/name and loses other metadata. Current process/hook supervision does not itself establish observed model, effort or context.

Installed Copilot CLI 1.0.116 help was verified during assessment: `--reasoning-effort none|minimal|low|medium|high|xhigh|max` (model-dependent), and `--context default|long_context`. Installed `copilot --help` is the primary evidence for these exact flags and values. These flags prove the CLI vocabulary, not model-specific support, effective application, routing control or parity on resume. Do not infer capabilities from model names or assume all listed efforts work on every model.

Official third-party references consulted in the assessment: [Copilot CLI programmatic reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-programmatic-reference) and [Copilot CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference). These provide vendor context; installed help and bounded local probes determine the demonstrated deployment contract. No project-specific online documentation was used.

Before implementation proceeds beyond the probe gate, inspect installed SDK types/runtime and bounded prompt-free version/help/model metadata. Timebox this investigation to one focused session (maximum 60 minutes). Record exact commands, sanitized selected fields, versions, initial/resume implications and cleanup. Verify whether autonomous model routing can be disabled or configured per invocation/session without touching global configuration. An explicit model alone is not proof. If no safe control is demonstrated, record a blocker for any guarantee requiring fixed routing; do not quietly claim that internal routing/subagents obey policy. Ordinary parent-request policy is still deliverable when internal routing or models are unobservable: explicitly label enforcement as runner-requested parent settings only, retain unknown observations, and state that provider-internal agents/routing are outside coverage. Root reviews this boundary; lack of internal observations alone does not block parent policy. A strict all-agent claim requires demonstrated enforceable disabling/configuration and is blocked without it.

Prefer retaining current process/hook transport. Investigate whether existing hooks or safe process evidence can supply observations; optionally inspect an SDK session path only where evidence proves it is necessary. A discovery SDK dependency does not justify replacing execution transport. Missing metadata remains unknown. Protocol changes need a separate concrete justification and review gate.

## Settings contract

Add `CopilotContextTier = "default" | "long_context"` and `contextTier?: CopilotContextTier` to resolved settings and complete profile/role choices. Add `contextTier?: CopilotContextTier | null` to execution task assignments. Absent task field inherits only from the same model/harness; null intentionally uses the harness default; explicit string overrides. Resolved settings never contain null. Complete profiles and role inputs use omission for harness default and reject null.

Explicit `default` deliberately sends `--context default`; omission sends no flag and remains identified as harness default. These choices have distinct identities. Task profile application writes null for omitted effort/context dimensions to prevent role settings reappearing. Numeric `contextWindowTokens` remains a distinct runtime override and is rejected for Copilot even if supplied through an inherited role, imported snapshot, direct worker or CLI. `declaredContextWindowTokens` and discovered maximum remain capacity metadata, never translated into a tier. Reject a tier on every other harness, including copilot-vscode; reject simultaneous numeric and tier fields. Reject malformed/null complete choices before allocation.

Copilot effort uses the common `effort` field, passed as `--reasoning-effort`; no provider-specific option aliases. The listed CLI vocabulary limits explicit strings; fresh model metadata may narrow support. Metadata absence means unverified, not supported or unsupported. Explicit known incompatibility blocks. Do not invent numeric capacities for tiers. Recommendations never silently substitute effort or tier.

Conservatively require a concrete explicit selector. Reject the Copilot automatic-routing selector `auto` initially, as well as unresolved/session choices, including defaults/profiles/imported state. This restriction must not become a case-insensitive rewrite of ordinary selectors; assess documented routing spellings at the probe gate and reject any additional reserved routing selector only on evidence.

Example policy fragment (placeholders, not runnable defaults):

```yaml
version: 1
harnesses:
  copilot:
    access: { mode: allowlist, allow: [MODEL_EXPLICIT], deny: [] }
    models:
      - selector: MODEL_EXPLICIT
        declaredContextWindowTokens: 200000
        allowedEfforts: [medium, high]
    profiles:
      - id: careful
        model: MODEL_EXPLICIT
        effort: high
        contextTier: long_context
    taskTypes: []
    defaults: { implementation: careful, review: careful, repair: careful }
    rules: []
```

## Capability and evidence contract

Use `PolicyHarness = "codex" | "claude" | "copilot"` consistently. Capability snapshots add per-model `contextTiers?: CopilotContextTier[]`, snapshot-level `contextTierOverrideSupported?: boolean`, and model metadata effort/default support where actually available. Adapter capabilities expose tier support separately from numeric context support. Keep freshness, exhaustive status, provenance, declared/discovered capacity and scope. A missing row in a non-exhaustive catalog cannot prove unsupported.

Normalize a small allowlist of verified SDK metadata fields at the child boundary; never emit raw SDK objects, authentication/configuration or provider errors. Preserve existing timeout, signal cleanup and termination-uncertain handling. Catalog refresh is read-only; saved/manual selectors survive offline discovery, and no label becomes an invocation selector.

Requests and observations remain separate. Do not copy requested values into observed fields or treat successful spawn, hook begin or session ID as evidence that the tuple applied. Record safe observed model/effort/tier only when the provider exposes them with provenance. Preserve known policy violations durably; block acceptance/integration and later resume with resources retained. State explicitly when observations are unavailable, including internal subagents. Initial and exact resume must carry the same approved tuple and routing control; refusal is required if a requested setting cannot be reapplied safely.

## Policy, persistence and mutation

Extend parser, typed policy paths, evaluator, profile equality/materialization and field sources to Copilot and tier. Access, typed/role rule intersection, complete tuple restrictions, completed-task historical handling and no-fallback behavior stay identical. Include Copilot at every check boundary: recommendation, approval, reservation, pre-allocation/pre-spawn, direct worker invocation, role jobs, resume and integration evidence checks.

Carry tier through execution parsing, role inputs, task patches, settings validation, settings identity, feature approval/attempt snapshots, Store coordination assignment/import decoders and canonical pinned settings comparisons. Include tier when present in identity without gratuitously adding a null tier to all existing Codex/Claude identities. Bind policy bytes/digest through existing projectPlanFiles, Store pins, guarded preview tokens and runtime snapshots; verify existing generic plumbing includes Copilot instead of adding parallel inventories. Persisted attempts never re-resolve against current defaults or catalogs.

Task patch semantics remain value:null = harness default and remove:true = inherit. Model/harness changes clear dependent effort and both context dimensions unless a complete compatible replacement is supplied in the same patch. Role/profile application replaces complete tuples, not overlays. Retain authority checks, stale-preview conflicts, protected paths, exclusive file creation, comment/line-ending preservation and import/delegation mutation refusal. Saving settings never approves, starts or commits work.

## CLI and dashboard

Expose Copilot through existing `model-policy`, `recommend-models`, `models --catalog`, `planning-rules`, guidance supplement preview/save and task/role settings transports. Add tier to JSON with accurate field sources and verification diagnostics. Keep existing command shapes; Copilot VS Code remains outside policy controls.

Planning & Models gains Copilot selection, configured labels/capacity, access lists, profiles, task types/rules, explicit model/effort/tier choices, complete profile application to selected unfinished tasks and future roles, explanations and requested/effective/approved/observed evidence. Numeric capacity stays visible as metadata; Copilot runtime context uses a tier control. Task controls distinguish Inherit, Harness default and Explicit; roles/profiles expose default versus explicit. Do not make a universal effort picker from the CLI vocabulary: mark unknown model support visibly.

Keep catalog inputs separate from decision/preview identities. Existing planningCatalogInputs tracks project/component, harness and persisted selector-affecting model/default/role/task inputs only; exclude effort, tier, unsaved drafts and timestamps. Preserve catalog rows across unchanged two-second polling. Decision/preview identities include policy digest, complete tuple (tier included), field sources and semantic capability content; a tier-only change invalidates decisions, not catalog rows. Timestamp-only refreshes do not invalidate unchanged decisions. Refresh in one scope must not bless another scope or hide an unsaved draft. Continue the existing preview/save and separate approval journey, narrow terminal layouts, retained conflict drafts and pinned historical read-only views.

Update `harnesses/copilot/planning-rules.md`, planning skill and README to describe explicit selection, policy/routing/observation limits and context tiers. Do not change VS Code guidance as part of this feature.

## Acceptance and gates

The implementation plan owns focused fake-provider, parser/evaluator, persistence, CLI and Ink coverage. Test initial/resume argv exactly; deny-before-allocation and observed violations; absent/null/explicit tier; numeric/tier rejection; same-model inheritance; role/profile application; stale policy/pinned imported snapshots and cache separation. Extend existing changed tests rather than run unrelated native/WSL/bootstrap suites. User-authorized validation is build plus changed focused tests only; this overrides the repository's blanket full-suite instruction for this work. Optional authenticated live initial/resume verification is a later separately authorized action, never an automatic prompt-bearing probe.

Unresolved evidence gates are autonomous routing control, SDK metadata shape and availability of reliable observations. If a gate cannot establish a necessary guarantee, report the exact blocker and proposed coverage boundary for review before implementation that depends on it. No global saves, automatic provider inference or transport rewrite is authorized by this design.
