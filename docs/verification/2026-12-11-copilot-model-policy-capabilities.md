# Copilot CLI capability evidence

2026-12-11; baseline fec9827. Root reviewed the parent-request boundary before implementation.

## Probe method

Read-only commands: `copilot --version`, `copilot --help`, `copilot help hooks`, `copilot help config`; local SDK package.json, dist/client.d.ts and generated/rpc.d.ts inspection with rg and Get-Content. CLI 1.0.116; optional SDK 2.0.1 (bundled runtime 1.0.114). No prompt, create/resume-session execution, configuration command, global save, or execution transport change. No probe-created session resources require cleanup. No authenticated live catalog was required to establish field types; per-model availability remains unknown until ordinary discovery succeeds.

## Routing and scope decision

Strict all-agent coverage: blocked. No per-invocation routing-disable control demonstrated. Do not invent a flag. `--model <model>` advertises `auto` as automatic selection; config help explicitly says CLI and SDK accept `fusion` as an alias with stored model ID `auto`. Dependent policy rejects exactly `auto` and `fusion`, case sensitively, without rewriting other selectors.

Config help also documents `continueOnAutoMode` rate-limit switching, independent planModel/planEffortLevel/planContextTier, and per-subagent model/effortLevel/contextTier. Explicit --model does not prove fixed routing. Root approved coverage limited to runner-requested parent settings; internal agents, internal routing and effective application remain outside coverage. Initial and exact resume already preserve the same explicit --model; neither adds an unverified routing option.

## Vocabulary and metadata

Global CLI options include --resume, --model, --reasoning-effort (none|minimal|low|medium|high|xhigh|max; help says model-dependent), and --context (default|long_context; overrides persisted setting). The same global options are available alongside --resume, but authenticated effective application on resume is untested. CLI support is conditional, never a universal per-model effort list.

SDK listModels returns Model[]. Allowlisted child output: id/name; supportedReasoningEfforts string list; defaultReasoningEffort string; supportedContextTiers containing only the two known tier names; capabilities.supports.reasoningEffort boolean; capabilities.limits.max_context_window_tokens positive safe integer. Missing fields are omitted. Unknown fields, raw metadata, authentication, policy, billing and diagnostics are excluded. Numeric context maximum is capacity metadata, never a tier mapping.

SDK types say supportedContextTiers declares tiers independently of pricing; Copilot pricing may instead describe billing.tokenPrices.longContext and maxPromptTokens (prompt budget excludes output). Those price fields are deliberately not emitted or used to infer tier support. Missing tier list remains unknown even if billing exists. Empty explicit lists remain explicit empty lists. A list with any malformed or unrecognized member is omitted in full, preserving unknown semantics instead of publishing a possibly incomplete support set.

## Observations

Existing process transport provides process identity/exit and hook ownership, not effective model/effort/tier. Hook help documents sessionId/timestamp/cwd, prompt/tool fields and subagent IDs. Existing normalizeHook maps these to ownership events only. No safe model/effort/tier observation mapping is established on this transport; all three remain unavailable for parent and internal agents. SDK session model events exist in installed types but are not connected to current execution and are not evidence of observed values. No transport rewrite is authorized or necessary for parent-request coverage.

The 15-second discovery timeout, signal handlers, stop cleanup, fixed-code failure envelopes and non-exhaustive catalogs remain intact.

## Later prompt-free recheck and deployment limits

Root's later read-only recheck found installed CLI 1.0.125, versus 1.0.116 in the
original probe above; no agent performed an update. Preserve that original
version-specific evidence. SDK evidence remains 2.0.1. Current --help retained
--context default|long_context, --reasoning-effort, --resume and --model. Root
measured version at 731 ms and help at 106 ms. Fresh synchronous checks on saved
resume remain an accepted tradeoff; these timings do not establish live resume
application or provider availability.

User screenshots show Free offering only Fusion with "--model will be overridden".
Other explicit models appear for non-Free plans subject to account availability;
this is not a universal entitlement claim. Separate routing profiles, Fusion tier
and provider controls remain outside scope. No global configuration was saved.
The parent-request boundary remains unchanged, with no routing-disable proof and
no effective model/effort/tier observations. Authenticated prompt-bearing initial
and resume checks were not performed and require separate authorization.
