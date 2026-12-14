# Provider model settings capability evidence

Inspected on Windows, 2026-12-05. No inference was requested, no global provider
configuration was changed, and no credentials or complete provider configuration
were retained. These observations establish invocation contracts, not effective
server-side token allocation or undisclosed provider routing.

## Codex

Installed `codex-cli 0.172.0`. Bounded `--version`, `exec --help`, and
`resume --help` probes used 10-second child deadlines. Both help surfaces advertise
`-c, --config <key=value>` and model selection. The config value is TOML and
overrides the user's config for the invocation.

The [official configuration reference](https://developers.openai.com/codex/config-reference/)
documents `model_context_window` and `model_reasoning_effort` (consulted
2026-12-05). The adapter forwards numeric context as
`-c model_context_window=128000` on initial execution and interactive resume.
Common `effort` maps to `model_reasoning_effort` only when constructing argv and
wins over the transitional legacy alias. No compaction or output-budget setting
is substituted. Without a requested context override, no context config is added.

Prompt-free app-server initialize/model-list discovery completed with 12 entries
using the existing 20-second discovery deadline and owned-process cleanup. The
runner's normalized discovery exposed no context capacity field. Consequently no
model capacity is fabricated. The adapter validation hook enforces a trustworthy
`discoveredMaximumTokens` supplied by its caller before launch. Initial/resume
argv construction independently rejects non-positive, fractional and unsafe
integers; higher-level approval/launch must call the capability hook to enforce
discovered limits. User-declared capacity remains a separate policy concern.

Capability probing checks config support on both initial and resume help. This
uses a documented config contract plus observed CLI surfaces, not a guessed
universal minimum version. The test fixture is pinned to 0.172.0. No documented
effort/context environment variable that outranks these explicit Codex config
arguments was established; arbitrary provider configuration/routing remains
outside this contract.

## Claude Code

Installed `2.1.332 (Claude Code)`. Bounded `--version` and `--help` probes used
10-second deadlines. Help advertises `--model`, `--effort`, and `--resume`, with
efforts low/medium/high/xhigh/max; it has no numeric context-window flag.
Prompt-free stream initialize metadata discovery completed with five models
through the existing discovery cancellation/cleanup path. No paid turn was sent.

The [official model configuration](https://code.claude.com/docs/en/model-config)
and [environment reference](https://code.claude.com/docs/en/env-vars), consulted
2026-12-05, describe extended-context selectors and conditional
`CLAUDE_CODE_MAX_CONTEXT_TOKENS` handling. Its effect depends on recognized model
IDs, suffixes, deployment and compaction settings. No deployment-specific numeric
override was demonstrated. Therefore this adapter reports numeric context
unsupported and rejects requests on both initial launch and resume. A caller's
unverified conditional claim does not enable a gateway path. An advertised
extended-context selector is forwarded unchanged; numeric requests never acquire
a suffix or compaction override automatically.

The documented `CLAUDE_CODE_EFFORT_LEVEL` environment value outranks `--effort`.
Explicit effort is therefore also placed in the owned invocation's environment
for initial and resumed runs. The host environment is unchanged. Omitted effort
adds neither an effort flag nor an effort environment override, leaving provider
defaults identifiable as defaults. Context environment/config values are not
rewritten because no explicit numeric context path is supported.

## Automated evidence and limitations

`test/context-window.test.mjs` exercises real adapter construction and a spawned,
version-pinned fake Codex process, covering initial/resume argv, integer bounds,
known capacity, unsupported/conditional rejection, effort capability checks,
inherited environment precedence, omission and opaque Claude selectors. Existing
harness and Windows permission/lifecycle tests cover the affected invocation
consumers. Linux execution of these portable fixtures remains for the integration
gate. The installed provider checks prove metadata/help support only, not an
effective context or effort in a paid session. No capability cache, global config
edits, new dependencies, or Copilot behavior were introduced.
