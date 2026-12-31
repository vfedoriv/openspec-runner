import { parseNamedResults, type NamedResults } from "./scenario-coverage.js";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { statSync } from "node:fs";
import { git, runCheck, atomic, json } from "./system.js";
import { hashParts } from "./lifecycle-actions.js";
import { unredirectedPath } from "./platform-paths.js";
import type { Runner, State } from "./runner.js";

type Phase = "task" | "repair" | "final" | "pre-archive" | "post-archive";
export type RunRef = { id: string; sequence: number; phase: Phase; subject: string; scope: string;
  fingerprint: string; expectedHead: string; digest?: string };
type Observation = { named?: NamedResults; ordinal: number; startedAt: string; elapsedMs?: number; exitCode?: number;
  outcome: "started" | "passed" | "failed" | "unavailable"; basis: "merge-tree" | "commit" | "uncertain";
  head?: string; tree?: string };
export type VerificationRun = RunRef & { change: string; version: 1; observations: Observation[];
  commandDigest: string; expectedCount: number };
type Input = Omit<RunRef, "id" | "sequence" | "digest"> & { cwd: string; commands: string[][]; change: string };
export function scopeOf(runner: Runner, change: string) {
  const s = runner.execution?.store;
  return hashParts(change, s?.featureId, s?.componentId, s?.assignmentId);
}
export function runHistory(state: Pick<State, "verificationRuns">) {
  const refs = state.verificationRuns === undefined ? [] : state.verificationRuns;
  const ids = new Set<string>();
  if (!Array.isArray(refs) || !refs.every((r, i) => {
    if (!r || typeof r.id !== "string" || !/^[a-f0-9-]{36}$/.test(r.id) || ids.has(r.id)) return false;
    ids.add(r.id);
    return r.sequence === i + 1 && typeof r.subject === "string" &&
      ["task","repair","final","pre-archive","post-archive"].includes(r.phase) &&
      [r.scope, r.fingerprint, r.expectedHead].every(v => typeof v === "string") &&
      (r.digest === undefined || /^[a-f0-9]{64}$/.test(r.digest));
  })) return { refs: [] as RunRef[], invalid: true };
  return { refs, invalid: false };
}
function location(dir: string, id: string) {
  const p = join(dir, "verification", id + ".json");
  if (!/^[a-f0-9-]{36}$/.test(id) || !unredirectedPath(p)) throw Error("Invalid check path");
  return p;
}
export function readRun(dir: string, ref: RunRef) {
  try {
    const p = location(dir, ref.id);
    if (statSync(p).size > 4194304) return;
    const run = json<VerificationRun>(p);
    if (run.version === 1 && ref.digest === hashParts(run) &&
        Object.entries(ref).every(([k,v]) => k === "digest" || run[k as keyof RunRef] === v) &&
        Array.isArray(run.observations) && run.observations.every((o,i) => o.ordinal === i + 1 &&
          ["passed","failed","unavailable"].includes(o.outcome) &&
          ["merge-tree","commit","uncertain"].includes(o.basis) &&
          (o.exitCode === undefined || Number.isInteger(o.exitCode)) &&
          (o.tree === undefined || /^[a-f0-9]{40,64}$/.test(o.tree)) &&
          (!o.named || Array.isArray(o.named.cases) && o.named.cases.every(c =>
            /^[a-f0-9]{64}$/.test(c.key) && ["passed","failed","skipped","error"].includes(c.outcome))))) return run;
  } catch { return; }
}
function observe({ cwd, phase, expectedHead }: Input) {
  try {
    const head = git(cwd,"rev-parse","HEAD");
    if (head !== expectedHead) return;
    if (phase === "task" || phase === "repair") {
      if (git(cwd,"diff","--name-only") || git(cwd,"ls-files","--others","--exclude-standard")) return;
      return { head, tree: git(cwd,"write-tree"), basis: "merge-tree" as const };
    }
    if (!git(cwd, "--no-optional-locks", "status", "--porcelain", "--untracked-files=all")) return { head, tree: git(cwd,"rev-parse","HEAD^{tree}"), basis: "commit" as const };
  } catch { return; }
}
export function executeChecks(input: Input, owner?: { runner: Runner; state: State }) {
  const { cwd, commands, change, ...identity } = input;
  if (owner && runHistory(owner.state).invalid) {
    console.error("Invalid verification history retained. No verification receipt saved.");
    owner = undefined;
  }
  const refs = owner?.state.verificationRuns ?? [];
  const ref: RunRef = { ...identity, id: randomUUID(), sequence: owner ? (refs.at(-1)?.sequence ?? 0) + 1 : 0 };
  const run: VerificationRun = { ...ref, change, version: 1, commandDigest: hashParts(commands), expectedCount: commands.length, observations: [] };
  if (!commands.length) return run;
  let durable = !!owner;
  if (owner) {
    if (!owner.runner.inMutation) throw Error("Verification requires runner lock");
    owner.state.verificationRuns = [...refs, ref];
    owner.runner.save(owner.state);
  }
  function save() {
    if (!durable || !owner) return;
    try {
      if (Buffer.byteLength(JSON.stringify(run,null,2)) >= 4194304) throw Error();
      atomic(location(owner.runner.repo.stateDir, ref.id), run);
    } catch {
      durable = false;
      console.error("Verification evidence unavailable for this run");
    }
  }
  for (const argv of commands) {
    const o: Observation = { ordinal: run.observations.length + 1, startedAt: new Date().toISOString(), basis: "uncertain", outcome: "started" };
    run.observations.push(o);
    save();
    const before = observe(input), start = performance.now();
    const result = runCheck(argv, cwd);
    o.elapsedMs = Math.round(performance.now() - start);
    const after = observe(input);
    if (before && before.tree === after?.tree) Object.assign(o, before);
    o.named = parseNamedResults(result.stdout);
    if (run.observations.reduce((n,x) => n + (x.named?.cases.length ?? 0), 0) > 5000) o.named = { status: "invalid", cases: [] };
    o.exitCode = result.exitCode ?? undefined;
    o.outcome = result.exitCode === null ? "unavailable" : result.failure ? "failed" : "passed";
    save();
    if (owner && durable && (result.failure || o.ordinal === commands.length)) {
      ref.digest = hashParts(run);
      owner.runner.save(owner.state);
    }
    if (result.failure) throw result.failure;
  }
  return run;
}
export function verify(runner: Runner, state: State, commands: string[][], phase: Phase, subject: string, expectedHead: string) {
  const { change, fingerprint } = state;
  return executeChecks({ cwd: state.integration.path, change, fingerprint, commands, phase, subject, expectedHead,
    scope: scopeOf(runner, change) }, phase === "final" && !runner.inMutation ? undefined : { runner, state });
}
