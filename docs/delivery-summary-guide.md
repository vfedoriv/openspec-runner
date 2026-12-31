# Delivery summaries and presentations

## Provider verification scope — 2026-11-21

Deterministic brief and CLI handoff tests pass15/15, including malformed provider
configuration, optional version, config-relative paths, missing/directory/symlink
providers, asset references, source digest, narrative validation and fallback.
The executable fixture marker proves provider configuration is read without
invoking the provider. No production change was needed. Real provider outline,
deck rendering and export compatibility remain BLOCKED/unverified; no provider
was installed or executed. Optional editor discovery bridge remains DEFERRED.


The runner automatically saves a basic summary after task integration, satisfaction
of an unmanaged batch, managed feature completion, completed component receipt
export, and shared feature completion. A coordinating agent then uses the installed
`openspec-runner-summarize` skill to add a narrative. Direct CLI use produces basic
output without starting an AI session. An unavailable narrative remains pending.

## Read, regenerate, and export

```sh
openspec-runner summary my-change
openspec-runner summary my-change --task 1.1 --json
openspec-runner summary my-change --refresh --json
openspec-runner summary my-change --export ./feature-summary --json
openspec-runner coordination summary my-feature --store ./contracts --map ./repositories.json --json
```

Reads and dashboard inspection do not generate artifacts or execute checks.
`--refresh` creates/reuses the basic artifact without calling a model. Export
requires an existing artifact and a new destination directory. Shared commands
support the same modes; narrative publication uses `--publish` on the shared
command instead of the local `summary publish CHANGE` spelling.

Summaries are stored under the Git common directory's
`openspec-runner/summaries/<subject-key>/<source-digest>/`. They survive ordinary
task cleanup and remain local unless explicitly exported. Export includes Markdown,
portable evidence and provenance; known repository/runtime path aliases are removed.
Review free text before external sharing: export is not a general secret detector.
If output writing fails partway, the destination can be incomplete; select a new
directory when retrying and inspect the previous output before deleting it.

Each snapshot identifies exact result revisions and evidence gaps. Worker-reported
checks remain distinguishable from runner/Store evidence. Missing history or check
logs do not become invented verification. New source evidence creates a new digest;
older snapshots remain saved. Shared summaries can be rebuilt from locally available
Store history in another clone, with missing per-task runtime details labeled.

Completion meanings remain distinct:

| Summary | Meaning |
|---|---|
| Task | Integrated into the integration branch |
| Unmanaged change | Planned batch satisfied; no managed final review implied |
| Managed feature | Reviewed, verified, archived on its integration branch; delivery separate |
| Component | Handoff ready; coordinator acceptance/delivery may be pending |
| Shared feature | Reviewed merged tuple completed with consent; archival can remain pending |

## Narrative enrichment

`init` installs the summarize/present skills alongside existing workflows for
each selected harness, including Copilot CLI and VS Code Copilot. Rerun init in existing
projects to update installed skills; it preserves an existing runner configuration.
Coordinating agents enrich completed feature/batch/handoff summaries automatically.
Individual tasks reuse worker prose rather than requiring another writing session.

The narrative schema is version 1, with `sourceDigest` and six section arrays:
`problem`, `behavior`, `implementation`, `verification`, `limitations`, `delivery`.
Claims contain `text` and `evidenceIds` from the bundle's fact IDs. Expected benefits
can add `expectedBenefit: true`; measured impact must have supporting evidence.
Implementation, verification and delivery claims require evidence IDs.

```sh
openspec-runner summary publish my-change --source DIGEST --file narrative.json --json
```

Files are limited to 1 MiB. Stale digests and unknown evidence IDs are rejected.
Replacing a selected narrative requires inspection and `--expected-revision HASH`,
the content hash in its filename. Direct edits to selected narrative files are
detected as conflicts and preserved; regenerate into a new revision after review.
The basic artifact is retained independently of prose.

## Slides on request

Ask the coordinating agent to use `openspec-runner-present` with the summary and
audience. The skill prepares a brief, reviews the outline with you, then hands it
to an explicitly configured installed presentation skill. No provider is bundled.
[Frontend Slides](https://github.com/zarazhangrui/frontend-slides) is the first
documented target, using its core skill for supported coding agents.

```sh
openspec-runner summary my-change --presentation-brief ./demo-brief \
  --audience "Product stakeholders" --provider-config ./slides-provider.json --json
```

Provider configuration is local JSON:

```json
{ "skillPath": "./installed-frontend-slides/SKILL.md", "version": "your-installed-revision" }
```

Paths resolve relative to the configuration file. Optional `--assets FILE` reads a
JSON array of user-selected asset paths without copying them or taking screenshots.
With no readable provider, the command still saves a brief and setup information.
The command never invokes a provider itself; the requesting agent follows the
provider skill. Default outline length is five to seven slides. HTML is the initial
format; PDF depends on available provider export tools. Provider version and source
digest belong beside the deck. Installation, publication/hosting and screenshots
require separate requests; feature completion never performs them.

Summary/prose/provider failures do not roll back integration, completion or receipt
export. Inspect warnings and retry only the failed summary/presentation work.

## Inspect delivery evidence

Use the completed subject's normal selectors. These read-only commands work
without a saved narrative or a summary refresh.

```sh
openspec-runner summary demo --delivery-report --json
openspec-runner summary demo --task 1.1 --delivery-report
openspec-runner coordination summary FEATURE --store PATH --map FILE --delivery-report --json
openspec-runner summary demo --delivery-report --export ./handoff
```

For a Store component, keep the same `--store`, `--feature`, `--component`
and `--assignment` selectors as the task run. Omit `--json` for Markdown.
A local fixture produced this row in `rows`.

```json
{"section":"checks","claim":"Task 1.1 reported check 1","authority":"worker-report","refs":["attempt:attempt-1"]}
```

Look up each ID in `references`. A worker report records a claim. A process
exit describes the worker itself. Only a recorded check result establishes
that check's exit status. Commands, prompts and free-form messages are omitted.
Under a `### Requirement: …` heading in a committed spec, a line such as
`Tasks: 1.1, 1.2` explicitly links integrated tasks within that plan. Names
alone leave coverage unknown. Baselines appear separately.

Export writes `delivery.md`, `delivery.json` and `provenance.json` in a new
directory after checking the report digest again. If the destination exists
or the source changed, inspect the latest report and retry export to a new
path. The report's `summaryDigest` identifies the source used for narratives.
Its own `digest` identifies the expanded evidence. Reopen after archive delivery
to see the updated record. A prepared archive still awaits delivery. Report
inspection never publishes a narrative or creates a presentation.

## Scenario verification

A committed change can include `scenario-tests.json` beside `proposal.md`.
Use the capability directory name and the exact requirement and scenario
headings, without the Markdown prefixes. For example, this mapping refers
to `specs/auth/spec.md`.

```json
{
  "scenarios": [{
    "capability": "auth",
    "requirement": "Session expiry",
    "scenario": "Revoked token",
    "tests": [{ "classname": "SessionTests", "name": "rejects revoked tokens" }]
  }]
}
```

A `Tasks: 1.1, 1.2` line before the first scenario applies to the whole
requirement. Inside a scenario it applies to that scenario. Fenced examples
do not establish links. A regenerated report may therefore have fewer
requirement links and a different digest. Mapping edits are planning edits
and follow the usual approval process.

An existing `verifyIntegration` command may print one JSON line on stdout
after gathering the actual named outcomes. In a JavaScript reporter, use
the test framework's results to populate the array.

```js
console.log("OPENSPEC_RUNNER_RESULTS_V1=" + JSON.stringify({
  tests: results.map(({ classname, name, outcome }) => ({
    classname: classname ?? "", name, outcome,
  })),
}));
```

Use `passed`, `failed`, `error` or `skipped`. Limit the line to 1 MiB and
the run to 5,000 cases. A repeated class/name pair is ambiguous, including
reruns and parameterized cases with identical names. Only emit unique case
names if the test framework actually distinguishes them. Malformed output
cannot establish a pass. Keep existing nonzero exits for failed checks.

Inspect `feature approve CHANGE --final --dry-run --json` for ephemeral
results. Confirmed checks record per-command observations in the selected
runner runtime under `verification/`. A task or repair tests a pending merge
tree before the commit. A current pass requires a clean exact commit,
all checks successful and every mapped case uniquely passing together.
Review and archive targets remain distinct. Use the scenario path and
one-based line suffix in the reference index to find the source. Portable
reports use hashed test identities. A configured reporter supplies the
outcomes and remains responsible for their accuracy.

Missing, interrupted and legacy observations remain gaps. Inspect the
original failed operation before using its existing recovery command.
Retries create new runs. Keep sidecars with the corresponding runtime state.
Store-wide summaries cannot recover local named results from tuple checks.
Coverage findings are advisory and do not change approval requirements.
