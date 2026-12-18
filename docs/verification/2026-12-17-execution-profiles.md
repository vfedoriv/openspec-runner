# Execution profiles on Linux

Linux x86_64 6.8.0-155-generic, Node v24.16.0, pnpm 11.7.0, openspec-runner 0.1.0. The installed OpenSpec CLI reported 2.4.0. Tests use disposable Git repositories and fake discovery, without live provider calls. Windows and the upstream CLI version matrix remain unverified.

- After an initial missing module error, the catalog and model-policy tests passed 14/14.
- The CLI initially rejected `--profile`. After implementation, the CLI, coordination editor and execution settings run passed 28 with two Windows skips. The local fixture reviewed and committed a project patch, rejected a stale token and compared approval values. The Store fixture committed a manifest edit, checked coordination approval and verified that a catalog-only commit retained imported assignment authority.
- `node bin/openspec-runner.js execution-profile preview demo --profile careful --dry-run --json` ran against the [documented sample](../model-policy-guide.md#execution-templates). The Store CLI case added `--store PATH --feature product --component api`. Both exited 0.
- The mapped v1 conflict case preserved existing verification commands. A manual-terminal launch with fake discovery retained the approved Codex model after a catalog edit. Registering the test session and changing the catalog again left the generated resume command unchanged.
- The dashboard transport, Ink interaction and example run passed 21/21 after the initial missing export failure. Cancellation retained explicit role edits. A separate transport regression confirmed that manifest components and project directory IDs can differ.
- In the local fixture, appending a missing verification command preserved the existing command order. The test checked that its marker file was absent after project review, commit and approval preview. A separate Store CLI exercise confirmed a runner patch and obtained the manifest patch after committing the project file. Oversized, invalid UTF-8 and symlinked catalogs were rejected in Linux spot checks.

## Review and release checks

The initial `pnpm test` run passed 1,303 tests with 28 skips and zero failures. Review regressions reproduced missing peer feature IDs in linked projects, lost Copilot tool restrictions and incorrect dashboard component selection. After the fixes, the mapped editor replayed a relative Store and map selection from a different working directory. The proposal retained narrower tool permissions and reported unsupported Claude numeric context overrides offline.

Focused commands used `pnpm run build` followed by each group below.

```sh
node test/helpers/run-tests.mjs test/execution-profiles.test.mjs test/model-policy-resolution.test.mjs
node test/helpers/run-tests.mjs test/execution-profile-cli.test.mjs test/coordination-settings.test.mjs test/execution-settings.test.mjs
node test/helpers/run-tests.mjs test/dashboard-execution-profiles.test.mjs test/dashboard-planning-interaction.test.mjs test/model-policy-examples.test.mjs
```

The final `pnpm test` run exited 0 on Linux. Of 1,338 tests, 1,310 passed, 28 skipped and none failed or were cancelled. Skips include platform-specific and opt-in checks. `pnpm pack --dry-run` included the profile modules, planning skill and guides. Relative links in the edited documents resolved and `git diff --check` passed.
