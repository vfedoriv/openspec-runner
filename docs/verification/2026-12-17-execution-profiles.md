# Execution profiles on Linux

Linux x86_64 6.8.0-155-generic, Node v24.16.0, pnpm 11.7.0, openspec-runner 0.1.0. The installed OpenSpec CLI reported 2.4.0. Tests use disposable Git repositories and fake discovery, without live provider calls. Windows and the upstream CLI version matrix remain unverified.

- After an initial missing module error, the catalog and model-policy tests passed 14/14.
- The CLI initially rejected `--profile`. After implementation, the CLI, coordination editor and execution settings run passed 28 with two Windows skips. The local fixture reviewed and committed a project patch, rejected a stale token and compared approval values. The Store fixture committed a manifest edit, checked coordination approval and verified that a catalog-only commit retained imported assignment authority.
- `node bin/openspec-runner.js execution-profile preview demo --profile careful --dry-run --json` ran against the [documented sample](../model-policy-guide.md#execution-templates). The Store CLI case added `--store PATH --feature product --component api`. Both exited 0.
- The mapped v1 conflict case preserved existing verification commands. A manual-terminal launch with fake discovery retained the approved Codex model after a catalog edit. Registering the test session and changing the catalog again left the generated resume command unchanged.
