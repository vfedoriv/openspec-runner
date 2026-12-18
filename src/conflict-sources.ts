import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { repository } from "./system.js";
import type { ChangeSignals, Signal } from "./change-conflicts.js";

export const scanBudget = () => ({ changes: 200, bytes: 32 * 1024 * 1024 });
export type Budget = ReturnType<typeof scanBudget>;
export function safeName(name: string) {
  return Boolean(name && name !== "." && name !== ".." && !/[\\/:\x00-\x1f]/.test(name));
}

export function extractSignals(out: ChangeSignals, file: string, text: string, capability?: string) {
  const add = (signal: Signal, key: string, line: number) => {
    out.signals.push({ signal, key, ref: file + ":" + line });
  };
  if (capability) add("capability", capability, 1);
  let fence = "";
  for (const [index, line] of text.split(/\r\n?|\n/).entries()) {
    const trimmed = line.trim().replace(/^(?:>\s*)+/, "");
    if (fence) {
      if (trimmed.startsWith(fence) && !trimmed.split("").some(c => c !== fence[0])) fence = "";
      continue;
    }
    fence = trimmed.match(/^(?:`{3,}|~{3,})/)?.[0] ?? "";
    if (fence) continue;
    const requirement = trimmed.match(/^###\s+Requirement:\s*(.+)/)?.[1].replace(/\s+#+$/, "").trim().replace(/\s+/g, " ");
    if (capability && requirement) add("requirement", capability + ": " + requirement, index + 1);
    const component = trimmed.match(/^(?:[-*]\s+|#{1,6}\s+)?Component:\s*`?([\w.-]+)`?$/i)?.[1];
    if (component) add("component", component, index + 1);
    for (const span of line.matchAll(/`([^`]+)`/g)) {
      const path = span[1].replaceAll("\\", "/").replace(/^\.\//, "");
      if (!path.split("/").every(safeName) || /\s/.test(path) || !path.includes("/") && !/^.+\.\w+$/.test(path)) continue;
      add("path", path, index + 1);
      const migration = path.match(/^((?:.*\/)?migrations\/\d+)[_-][^/]+\.sql$/);
      if (migration) add("migration", migration[1], index + 1);
    }
  }
}

// Inspect each path segment before descending, including optional directories.
export function checkedPath(root: string, parts: string[], optional = false) {
  let path = resolve(root);
  for (const part of ["", ...parts]) {
    if (part) path = join(path, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat && optional) return;
    if (!stat || stat.isSymbolicLink()) throw Error("missing or symlink: " + path);
  }
  return path;
}

export function collectChangeSignals(root: string, change: string, repositoryId: string, budget = scanBudget()): ChangeSignals {
  const out: ChangeSignals = { change, repositoryId, signals: [], gaps: [] };
  if (!safeName(change) || change === "archive") throw Error("Invalid active change");
  if (--budget.changes < 0) throw Error("200 change limit");
  const base = ["openspec", "changes", change];
  const dir = checkedPath(root, base)!;
  if (!lstatSync(dir).isDirectory()) throw Error("Unreadable change " + change);
  let read = 0;
  function inspect(parts: string[], capability?: string) {
    const file = [...base, ...parts].join("/");
    try {
      const path = checkedPath(dir, parts, !capability);
      if (!path) return;
      const stat = lstatSync(path);
      if (!stat.isFile() || stat.size > 1048576 || stat.size > budget.bytes) throw Error("unsafe file or scan size limit");
      budget.bytes -= stat.size;
      const text = new TextDecoder("utf8", { fatal: true }).decode(readFileSync(path));
      if (text.includes("\0") || !text.trim()) throw Error("empty or malformed text");
      extractSignals(out, file, text, capability);
      read++;
    } catch (error) { out.gaps.push(file + ": " + error); }
  }
  for (const file of ["proposal.md", "design.md", "tasks.md"]) inspect([file]);
  try {
    const specs = checkedPath(dir, ["specs"], true);
    if (specs) for (const name of readdirSync(specs).sort()) {
      if (safeName(name)) inspect(["specs", name, "spec.md"], "specs/" + name + "/spec.md");
      else out.gaps.push(change + ": invalid capability");
    }
  } catch (error) { out.gaps.push(change + ": " + error); }
  if (!read) out.gaps.push(change + ": no readable change artifacts");
  return out;
}

function completed(root: string, name: string, budget: Budget) {
  const git = checkedPath(root, [".git"], true);
  if (!git) return false;
  const common = lstatSync(git).isDirectory() ? git : repository(root).common;
  const state = checkedPath(common, ["openspec-runner", "features", name + ".json"], true);
  if (!state) return false;
  const stat = lstatSync(state);
  if (!stat.isFile() || stat.size > Math.min(budget.bytes, 1048576)) throw Error("Unsafe or oversized feature state");
  budget.bytes -= stat.size;
  const value = JSON.parse(new TextDecoder("utf8", { fatal: true }).decode(readFileSync(state)));
  return value.change === name && value.phase === "completed";
}

export function localPeers(root: string, target: ChangeSignals, budget: Budget) {
  const peers: ChangeSignals[] = [];
  try {
    for (const name of readdirSync(checkedPath(root, ["openspec", "changes"])!).sort()) {
      if (name === target.change || name === "archive") continue;
      if (!budget.changes) { target.gaps.push("200 change limit reached"); break; }
      try {
        if (!safeName(name)) throw Error("Invalid change name");
        if (completed(root, name, budget)) { budget.changes--; continue; }
        peers.push(collectChangeSignals(root, name, target.repositoryId, budget));
      }
      catch (error) { target.gaps.push(name + ": " + error); }
    }
  } catch (error) { target.gaps.push(String(error)); }
  return peers;
}
