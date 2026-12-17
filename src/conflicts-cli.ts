import { readdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { combineReports, compareSignals, type ChangeSignals, type ConflictReport } from "./change-conflicts.js";
import { checkedPath, collectChangeSignals, extractSignals, localPeers, safeName, scanBudget, type Budget } from "./conflict-sources.js";
import { Coordination } from "./coordination.js";
import { committedBlob, withBlobGuard, type ContextFile } from "./openspec-context.js";
import { historicalInventory } from "./plan-diff.js";
import { readStorePlanRevision } from "./planning-source.js";
import { machineMapSource, parseMachineMap, resolveMachineMap } from "./repository-map.js";
import { git, gitRaw, repository } from "./system.js";

export type ConflictSelection = { cwd: string; change: string } | { feature: string; store: string; map: string };

function charge(budget: Budget, size: number) {
  if (size > 1048576 || size > budget.bytes) throw Error("Planning text exceeds scan size limit");
  budget.bytes -= size;
}

function pinnedSignals(files: ContextFile[], prefix: string, label: string, repositoryId: string) {
  const out: ChangeSignals = { change: label, repositoryId, signals: [], gaps: [] };
  let count = 0;
  for (const { path, content } of files) {
    if (!path.startsWith(prefix)) continue;
    const part = path.slice(prefix.length);
    const delta = /^specs\/[^/]+\/spec\.md$/.test(part);
    if (!delta && !["tasks.md", "proposal.md", "design.md"].includes(part)) continue;
    if (!content.trim() || content.includes("\0")) throw Error("Malformed " + path);
    extractSignals(out, label + "/" + path, content, delta ? part : undefined);
    count++;
  }
  if (!count) throw Error("No approved active planning artifacts");
  return out;
}

function mappedScan({ feature, store, map }: Extract<ConflictSelection, { feature: string }>, budget: Budget) {
  const bytes = machineMapSource(map).bytes;
  if (!bytes) throw Error("Missing machine map");
  const raw = parseMachineMap(bytes);
  const repositories: Record<string, string> = Object.create(null);
  const gaps: string[] = [];
  const root = resolve(store);
  if (repository(root).root !== root) throw Error("Select the exact Store checkout root");
  const directory = checkedPath(root, ["runner", "features"])!;
  const candidates = new Set(readdirSync(directory));
  function includeCommitted(revision: string) {
    const entries = gitRaw(root, "ls-tree", "-z", "--name-only", revision + ":runner/features");
    for (const name of entries.split("\0")) if (name) candidates.add(name);
  }
  includeCommitted("HEAD");
  function mapped(id: string) {
    if (!Object.hasOwn(raw, id)) throw Error("Missing mapping for " + id);
    if (!Object.hasOwn(repositories, id)) {
      const expected = resolve(dirname(resolve(map)), raw[id]);
      const checkout = resolveMachineMap({ [id]: raw[id] }, map)[id];
      if (checkout !== expected) throw Error("Mapping must select exact repository root: " + id);
      repositories[id] = checkout;
    }
    return repositories[id];
  }
  function inspect(id: string) {
    budget.changes--;
    if (!safeName(id)) throw Error("Invalid feature ID");
    checkedPath(directory, [id, "manifest.yaml"]);
    const c = new Coordination({ root, featureId: id, repositories });
    const snapshot = c.snapshot();
    if (id === feature) includeCommitted(snapshot.head);
    const approval = c.store.authoritativeApproval({ snapshot });
    if (approval) {
      for (const context of [approval.contract, ...approval.contract.references ?? []]) {
        try { c.repositories[context.repository] = mapped(context.repository); }
        catch (error) { gaps.push(id + ": " + error); }
      }
    }
    const current = c.conflictSnapshot(snapshot, approval);
    const groups: ChangeSignals[] = [];
    if (!current) return groups;
    if ("gap" in current) { gaps.push(id + ": " + current.gap); return groups; }
    const { contract, components } = current.approval;

    try {
      if (mapped(contract.repository) !== root || !current.contractCurrent) throw Error("Stale or unmapped shared contract");
      groups.push(pinnedSignals(contract.files, "openspec/changes/" + contract.change + "/", id + "/shared",
        "contract:" + snapshot.manifest.storeId));
    } catch (error) { gaps.push(id + "/shared: " + error); }
    for (const [name, component] of Object.entries(components)) {
      const label = id + "/" + name;
      if (budget.changes <= 0) { gaps.push(label + ": 200 change limit reached"); break; }
      budget.changes--;
      try {
        const checkout = mapped(component.repository);
        const source = component.planningSource;
        const files: ContextFile[] = [];
        if (source) {
          const plan = readStorePlanRevision({ storeRoot: root, source, revision: current.snapshot.head });
          if (plan.fingerprint !== source.fingerprint) throw Error("Stale approved Store plan");
          files.push(...source.files);
        } else {
          const head = git(checkout, "rev-parse", "HEAD");
          historicalInventory(checkout, component.change, head, component.planFingerprint, component.instructions, (options, path) => {
            const data = committedBlob(options);
            files.push({ path, content: new TextDecoder("utf8", { fatal: true }).decode(data) });
            return data;
          });
        }
        const prefix = (source?.openspecRoot ?? "openspec") + "/changes/" + component.change + "/";
        const out = pinnedSignals(files, prefix, label, "code:" + component.repository);
        out.signals.push({ signal: "component", key: name, ref: "runner/features/" + id + "/manifest.yaml#components." + name });
        groups.push(out);
      } catch (error) { gaps.push(label + ": stale or unavailable component: " + error); }
    }
    return groups;
  }
  let targets: ChangeSignals[];
  try { targets = inspect(feature); }
  catch (error) { throw Error("Unreadable target " + feature + ": " + error); }
  const peers: ChangeSignals[] = [];
  const scanned = targets.map(t => t.change);
  for (const id of [...candidates].sort()) {
    if (id === feature) continue;
    if (budget.changes <= 0) { gaps.push("200 change limit reached"); break; }
    try { peers.push(...inspect(id)); }
    catch (error) { gaps.push(id + ": " + error); }
  }
  scanned.push(...peers.map(p => p.change));
  return combineReports([{ scanned, gaps, matches: [] }, ...targets.map(t => compareSignals(t, peers))]);
}

export function readConflicts(selection: ConflictSelection): ConflictReport {
  const budget = scanBudget();
  if ("feature" in selection) {
    if ("change" in selection) throw Error("Ambiguous conflict scope");
    const sizes = new Map<string, number>();
    return withBlobGuard((root, object) => {
      const key = JSON.stringify([root, object]);
      const size = sizes.get(key) ?? Number(git(root, "cat-file", "-s", object));
      charge(budget, size);
      sizes.set(key, size);
    }, () => mappedScan(selection, budget));
  }
  if ("store" in selection || "map" in selection) throw Error("Ambiguous conflict scope");
  const { cwd, change } = selection;
  let target: ChangeSignals;
  try {
    target = collectChangeSignals(cwd, change, resolve(cwd), budget);
    if (target.gaps.includes(change + ": no readable change artifacts")) throw Error(target.gaps.join(", "));
  } catch (error) { throw Error("Unreadable target " + change + ": " + error); }
  return compareSignals(target, localPeers(cwd, target, budget));
}

export function conflictLines(report: ConflictReport) {
  return [
    "Advisory scan · " + report.scanned.length + " scopes · " + report.matches.length + " overlaps",
    ...report.gaps.map(gap => "Skipped: " + gap),
    ...report.matches.flatMap(m => [m.strength + " " + m.signal + " " + m.key + " · " + m.other, ...m.refs]),
    "Review both sources with the owners before integration. A clear scan cannot guarantee mergeability.",
  ];
}

export function conflictsCommand(args: string[], cwd: string) {
  const flags = new Map<string, string>();
  let change: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--json") continue;
    if (!arg.startsWith("-") && !change) { change = arg; continue; }
    if (!["--feature", "--map", "--store"].includes(arg) || flags.has(arg) || !args[i+1] || args[i+1].startsWith("-"))
      throw Error("Invalid conflict argument " + arg);
    flags.set(arg, args[++i]);
  }
  if (change ? flags.size : flags.size !== 3) throw Error("Choose CHANGE or --feature ID --store PATH --map FILE");
  const report = readConflicts(change ? { cwd, change } : {
    feature: flags.get("--feature")!, store: resolve(cwd, flags.get("--store")!), map: resolve(cwd, flags.get("--map")!),
  });
  return args.includes("--json") ? report : conflictLines(report).join("\n");
}
