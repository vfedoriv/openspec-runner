export type Signal = "requirement" | "capability" | "component" | "path" | "migration";
export type Conflict = { signal: Signal; key: string; other: string; refs: string[]; strength: "direct" | "possible" };
export type ConflictReport = { scanned: string[]; gaps: string[]; matches: Conflict[] };
export type ChangeSignals = {
  repositoryId: string;
  change: string;
  signals: { signal: Signal; key: string; ref: string }[];
  gaps: string[];
};

const unique = (values: string[]) => [...new Set(values)].sort();
export function combineReports(reports: ConflictReport[]): ConflictReport {
  const matches = new Map<string, Conflict>();
  for (const report of reports) for (const match of report.matches) {
    const id = JSON.stringify([match.other, match.signal, match.key, match.strength]);
    const previous = matches.get(id);
    if (previous) previous.refs.push(...match.refs);
    else matches.set(id, { ...match, refs: [...match.refs] });
  }
  return {
    scanned: unique(reports.flatMap(r => r.scanned)),
    gaps: unique(reports.flatMap(r => r.gaps)),
    matches: [...matches.keys()].sort().map(id => {
      const match = matches.get(id)!;
      return { ...match, refs: unique(match.refs) };
    }),
  };
}

export function compareSignals(target: ChangeSignals, others: ChangeSignals[]): ConflictReport {
  const report: ConflictReport = { scanned: [target.change], gaps: [...target.gaps], matches: [] };
  const index = new Map<string, Set<string>>();
  const directory = (key: string) => key.slice(0, key.lastIndexOf("/"));
  for (const { signal, key, ref } of target.signals) {
    for (const id of [signal + ":" + key, ...(signal === "migration" ? ["directory:" + directory(key)] : [])]) {
      if (!index.has(id)) index.set(id, new Set());
      index.get(id)!.add(ref);
    }
  }
  for (const peer of others) {
    if (peer.repositoryId !== target.repositoryId || peer.change === target.change) continue;
    report.scanned.push(peer.change);
    report.gaps.push(...peer.gaps);
    for (const { signal, key, ref } of peer.signals) {
      const exact = index.get(signal + ":" + key);
      const refs = exact ?? (signal === "migration" && index.get("directory:" + directory(key)));
      if (!refs) continue;
      report.matches.push({ signal, key: exact ? key : directory(key), other: peer.change,
        strength: exact && signal !== "component" && signal !== "capability" ? "direct" : "possible",
        refs: [refs.values().next().value!, ref] });
    }
  }
  return combineReports([report]);
}
