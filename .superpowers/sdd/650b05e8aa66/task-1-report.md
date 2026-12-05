# Task 1 report

Implemented provider context/effort contracts in the four assigned source files,
`test/context-window.test.mjs`, and
`docs/verification/2026-12-05-model-policy-capabilities.md`.

## Exported contracts

- `HarnessSettings.contextWindowTokens?: number`.
- `ContextWindowCapability`: `status` (`unsupported | supported | conditional`),
  `reason`, optional `discoveredMaximumTokens`.
- Optional `HarnessCapabilities.contextWindow` and
  `HarnessAdapter.validateModelSettings(settings, capabilities): void`.
- `validateCodexModelSettings` and `validateClaudeModelSettings`; implemented on
  the corresponding adapter objects. Effort checks use reported capabilities,
  never a new universal vocabulary.
- Transitional `Settings.effort` and `Settings.contextWindowTokens` in
  `src/codex.ts`; invocation chooses common effort before the legacy alias.

## RED / GREEN evidence

1. `pnpm run build` succeeded; `node test/helpers/run-tests.mjs test/context-window.test.mjs`
   initially produced 1 pass / 5 failures. Missing numeric argv, missing numeric
   rejection, absent validation hooks and missing Claude effort env override were
   the causes; fixture setup succeeded.
2. After implementation the same focused command produced 6 pass / 0 fail.
3. Added inheritance and spawned fake-provider coverage. Focused RED was 7 pass /
   1 fail: inherited common effort was missing. After the resolution change this
   passed. Added capability-based effort rejection: RED was 8 pass / 1 fail,
   missing expected exception; implemented reported-effort validation.
4. Final `pnpm run build` succeeded.
   `node test/helpers/run-tests.mjs test/context-window.test.mjs test/harness.test.mjs test/harness-lifecycle.test.mjs test/codex-windows-permissions.test.mjs`
   produced 21 pass / 1 opt-in installed-sandbox skip / 0 fail.
5. A preceding affected suite including `test/windows-harnesses.test.mjs`
   produced 25 pass / 1 opt-in skip / 0 fail (26 total), including all four
   existing native lifecycle fixtures. That run used the same invocation argv/env
   changes; the subsequent changes added effort validation and resume help probing.

Full suite is deferred to the controller's integration gate as explicitly
instructed; the supplied baseline was 662 pass / 210 skip / 0 fail.

## Provider evidence / limitations

Installed Codex 0.172.0 and Claude Code 2.1.332 were inspected using bounded,
prompt-free version/help and metadata probes. Codex model-list: 12 normalized
entries, no context fields; Claude initialize: five models. Full provider configs
and secrets were not retained. No inference or global configuration mutation.
Official dependency documentation and precise support limitations are linked in
the verification document. Numeric Claude gateway support is deliberately
unsupported until a deployment path is demonstrated; the controller approved
this conservative ruling. Conditional claims are rejected, never guessed.

Discovered capacity enforcement requires callers to supply trustworthy metadata
to the adapter validation hook; Task 5 owns final approval/launch calls. Invocation
construction itself checks local schema before returning argv. The existing
`reasoningEffort` repository compatibility fields remain until Task 4 per the
controller ruling. No Copilot contracts or runtime dependencies changed.

## Self-review

Reviewed source diff and focused failures/results. Context config appears only in
Codex argument construction; Claude numeric requests cannot be silently ignored;
effort environment overrides remain scoped to the owned invocation. Omitted
settings preserve provider defaults. No generated dist files are staged. Fake
providers and discovery processes use cleanup; installed probes exited. Linux
execution and full integration remain controller gates.
