harness: claude
revision: 2026-12-07
last_reviewed: 2026-12-07
evidence: Current project policy, scoped installed CLI catalog/capabilities and verification evidence; no universal model ranking.

# Claude planning rules

Rule H1 — Read project policy and bundled/project guidance with source,
revision and hash. Access and allowed-profile rules constrain choices; prose
recommendations never override policy or provider capabilities. Respect explicit
user cost/latency preferences within those constraints.

Rule H2 — Classify unfinished tasks explicitly using declared task types.
For mechanical work choose an economical admissible tuple with strong checks;
for routine implementation weigh scope and tests; for uncertain debugging first
reproduce; for migrations, concurrency, security and durable recovery require
failure-path evidence and independent review. No selector or effort is universally
best or guaranteed available. Explain the chosen rule/profile and tradeoff.

Rule H3 — Intersect all matching allowed-profile rules. Recommendation
precedence is typed rule, role-wide rule, then role default. A blocked recommendation
requires an explicit reviewed choice, never silent substitution. Materialize the
complete profile tuple into execution-v2 task and role settings; omitted effort
or context means intentional harness default, not inheritance from another profile.

Rule H4 — Check current scoped catalog provenance and adapter capabilities.
Discovery is not entitlement; configured/manual/example selectors are not live
proof. Missing discovery leaves an explicit manual choice unverified. Declared
context capacity is metadata; a runtime override requires supported capability.
Claude may intentionally omit effort for its CLI default. Explicit effort must be advertised and compatible. Numeric context overrides currently reject; aliases and example names are not entitlement or effective-model proof.

Rule H5 — Diagnose failed verification, access and environment before any
new tuple. No automatic model, effort, context or harness fallback. Present
requested/effective tuple, task type, field sources, rule/profile IDs, diagnostics
and capability unknowns. Planning-role recommendations are advice only and never
switch the current session. Saved attempts/imports retain their approved pins.
