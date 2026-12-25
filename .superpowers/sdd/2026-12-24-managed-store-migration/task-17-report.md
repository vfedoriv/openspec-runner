# Task 17 report

Implemented the real CLI onboarding driver and operator migration guide, linked from both indexes and Store-only workflow. Acceptance exercises 1/2/3 components, reverse cleanup order, same-purpose repositories, 20-repository planning, 1,300 files in one and many projects, original reachability and bytes, forbidden-path removal, unrelated dirt, a fresh remapped Store clone, later independent groups without receipt rewriting, paused cleanup with peer completion, and ordinary v2 CLI initialization/approval/assignment/import at a verified base.

The driver includes candidate verification, delivered Store verification, per-component --review-ref final freeze checks, scoped delivery and aggregate delivery. No production API added. Git seed teardown uses one exit listener; sealed imported fixture contexts are made writable only during disposable cleanup. Synthetic volume excludes worker launches. CLI fixture buffer allows full volume previews. Added 600-second integration budget for headroom; measured complete focused run remains below default 300 seconds.

Red: missing onboardByCli failed at intended assertion. Green: pnpm run build && node test/helpers/run-tests.mjs test/migration-acceptance.test.mjs test/store-cli.test.mjs: 10 passed, zero failures/skips, 240580 ms. Focused volume/handoff: 3 passed in 42399 ms. git diff --check clean. Root runs pnpm test.

Decisions: ordinary coordination map uses absolute paths; migration supports relative paths resolved from map. CRLF synthetic working material correctly blocked committed-byte mismatch, so volume uses LF; raw-byte fidelity is separately covered by migration inventory tests. Imported contexts require explicit fixture teardown unlocking. Migration helper CLI runs from Store checkout, and component calls explicitly select their root.

Concerns: native Windows rehearsal remains a release requirement; this evidence is Linux only. Guide describes reviewed withdrawal evidence rather than inventing an unavailable withdrawal CLI action.
