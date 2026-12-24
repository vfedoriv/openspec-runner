import { posix } from "node:path";
import { isMap, isScalar, isSeq, parseDocument } from "yaml";
import { readTree } from "./migration-git.js";
import { configFrom } from "./plan.js";
import { validatePlanningSupplementPath } from "./planning-supplement-path.js";
import type { Blob, Edit, Finding, Scope, Snapshot } from "./migration-types.js";

const MAX_FILE_DIFF_BYTES = 16 * 1024;
const MAX_PREVIEW_DIFF_BYTES = 1024 * 1024;
const decoder = new TextDecoder("utf-8", { fatal: true });
const controlCharacters = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu;

export interface ReviewSide {
  path: string;
  mode: string;
  size: number;
  digest: string;
}

export interface ReviewFile {
  path: string;
  before: ReviewSide | null;
  after: ReviewSide | null;
  reason: string;
  diff: string;
  truncated: boolean;
}

interface ReferenceCandidate extends Finding {
  destination?: string;
  sourceRepository?: string;
  originRevision?: string;
  handling?: string;
}

function bytewise(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8"));
}

function addFinding(
  findings: ReferenceCandidate[],
  options: {
    code: string;
    severity: Finding["severity"];
    component?: string;
    path?: string;
    destination?: string;
    sourceRepository?: string;
    originRevision?: string;
    phase?: string;
    handling: string;
  },
): void {
  findings.push({
    code: options.code,
    severity: options.severity,
    phase: options.phase ?? "import",
    scope: "source",
    ...(options.component ? { component: options.component } : {}),
    ...(options.path ? { path: options.path } : {}),
    ...(options.destination ? { destination: options.destination } : {}),
    ...(options.sourceRepository ? { sourceRepository: options.sourceRepository } : {}),
    ...(options.originRevision ? { originRevision: options.originRevision } : {}),
    handling: options.handling,
    remediation: options.handling,
  });
}

function ordered(findings: ReferenceCandidate[]): Finding[] {
  const seen = new Set<string>();
  return findings
    .sort((left, right) => bytewise(left.component ?? "", right.component ?? "") ||
      bytewise(left.path ?? "", right.path ?? "") || bytewise(left.code, right.code) ||
      bytewise(left.destination ?? "", right.destination ?? ""))
    .filter(item => {
      const key = [item.code, item.component ?? "", item.path ?? "", item.destination ?? ""].join("\0");
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

function decodeText(bytes: Buffer): string | undefined {
  if (bytes.includes(0)) return undefined;
  try {
    return decoder.decode(bytes);
  } catch {
    return undefined;
  }
}

function archivePath(path: string): boolean {
  return /^openspec\/changes\/archive(?:\/|$)/.test(path);
}

function displayDestination(value: string): string {
  return redact(value).trim().slice(0, 2048);
}

function repositoryAliases(repository: string): string[] {
  const withoutGit = repository.replace(/\.git\/?$/i, "").replace(/\/$/, "");
  const aliases = [withoutGit];
  const scp = /^[^@]+@[^:]+:(.+)$/.exec(withoutGit);
  if (scp) aliases.push(scp[1]);
  try {
    const url = new URL(withoutGit);
    aliases.push(`${url.host}/${url.pathname.replace(/^\//, "")}`);
    aliases.push(url.pathname.replace(/^\//, ""));
  } catch {
    // Repository identities may be opaque local map keys rather than URLs.
  }
  return [...new Set(aliases.map(value => value.toLowerCase()).filter(Boolean))];
}

function openSpecSuffix(value: string): string | undefined {
  const match = /(?:^|\/)openspec\/(.+)$/i.exec(value.replaceAll("\\", "/"));
  return match?.[1];
}

function selectedTarget(value: string, current: string, scope: Scope): { id: string; suffix: string } | undefined {
  const normalized = value.replaceAll("\\", "/");
  for (const id of Object.keys(scope.selection.components).sort(bytewise)) {
    if (id === current) continue;
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`(?:^|/)${escaped}/(openspec/.+)$`, "i").exec(normalized);
    if (match) return { id, suffix: match[1].slice("openspec/".length) };
  }

  const lower = normalized.toLowerCase();
  for (const [id, selected] of Object.entries(scope.selection.components).sort(([a], [b]) => bytewise(a, b))) {
    if (id === current) continue;
    for (const alias of repositoryAliases(selected.repository)) {
      const at = lower.indexOf(alias);
      if (at < 0) continue;
      const tail = normalized.slice(at + alias.length).replace(/^\/+/, "");
      const suffix = openSpecSuffix(tail);
      if (suffix !== undefined) return { id, suffix };
    }
  }
  return undefined;
}

function ownTarget(value: string, component: string): string | undefined {
  const suffix = openSpecSuffix(value);
  return suffix === undefined ? undefined : `components/${component}/openspec/${suffix}`;
}

function plainMarkdownLinks(text: string): string[] {
  const withoutFences = text.replace(/^\s{0,3}(```+|~~~+)[^\n]*\n[\s\S]*?^\s{0,3}\1\s*$/gm, "");
  const links: string[] = [];
  const inline = /!?\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|((?:\\.|[^\s)\\])+))/g;
  for (const match of withoutFences.matchAll(inline)) links.push((match[1] ?? match[2]).replaceAll("\\ ", " "));
  const definitions = /^\s{0,3}\[[^\]]+\]:\s*(?:<([^>\n]+)>|(\S+))/gm;
  for (const match of withoutFences.matchAll(definitions)) links.push(match[1] ?? match[2]);
  return links;
}

function cleanHref(href: string): string {
  const trimmed = href.trim().replace(/^<|>$/g, "");
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

function isExternal(href: string): boolean {
  return /^(?:[A-Za-z][A-Za-z\d+.-]*:|\/\/)/.test(href);
}

function internalPath(sourcePath: string, href: string): string {
  const withoutQuery = href.split(/[?#]/, 1)[0];
  if (!withoutQuery) return sourcePath;
  if (withoutQuery.startsWith("/")) return posix.normalize(withoutQuery.slice(1));
  return posix.normalize(posix.join(posix.dirname(sourcePath), withoutQuery));
}

function addReference(
  findings: ReferenceCandidate[],
  scope: Scope,
  id: string,
  snapshot: Snapshot,
  blobPath: string,
  rawTarget: string,
  isLink: boolean,
): void {
  const target = cleanHref(rawTarget);
  if (!target || target.startsWith("#") || /^(?:mailto:|tel:|data:)/i.test(target)) return;
  const sourceRepository = scope.selection.components[id]?.repository;
  const archived = archivePath(blobPath);
  const peer = selectedTarget(target, id, scope);
  const resolved = isExternal(target) ? target : internalPath(blobPath, target);
  const externalPeer = peer ?? selectedTarget(resolved, id, scope);

  if (archived) {
    addFinding(findings, {
      code: "archived_reference",
      severity: "info",
      component: id,
      path: blobPath,
      destination: displayDestination(target),
      sourceRepository,
      originRevision: snapshot.checkout.head,
      handling: "Retain this historical link with its source repository and commit; inspect it in context before changing archived material.",
    });
    return;
  }

  if (externalPeer) {
    addFinding(findings, {
      code: "inbound_reference",
      severity: "warning",
      component: id,
      path: blobPath,
      destination: `components/${externalPeer.id}/openspec/${externalPeer.suffix} @ ${sourcesRevision(scope, externalPeer.id)}`,
      sourceRepository,
      originRevision: snapshot.checkout.head,
      handling: "Review the peer reference and update the source document to the Store component path after import delivery.",
    });
    return;
  }

  const own = ownTarget(target, id) ?? ownTarget(resolved, id);
  if (own) {
    addFinding(findings, {
      code: "old_root_reference",
      severity: "warning",
      component: id,
      path: blobPath,
      destination: `${own} @ ${snapshot.checkout.head}`,
      sourceRepository,
      originRevision: snapshot.checkout.head,
      handling: "Review this reference to the source planning root and update it to the Store path during the component transition.",
    });
    return;
  }

  if (isLink && !isExternal(target)) {
    const destination = resolved.startsWith("../") ? resolved : resolved.replace(/^\.\//, "");
    if (!destination.startsWith("openspec/")) {
      addFinding(findings, {
        code: "link_leaves_project",
        severity: "warning",
        component: id,
        path: blobPath,
        destination: displayDestination(destination),
        sourceRepository,
        originRevision: snapshot.checkout.head,
        handling: "Review the outbound document link and keep the referenced source available at delivery.",
      });
    }
    return;
  }

  const oldRoot = /(?:^|[\s"'`(<])((?:\.\.?\/)*openspec\/(?:specs|changes|schemas|templates|config\.ya?ml|runner\.yaml)(?:\/[A-Za-z0-9._-]+)*)/i.exec(target);
  if (oldRoot) {
    addFinding(findings, {
      code: "old_root_reference",
      severity: "warning",
      component: id,
      path: blobPath,
      destination: `unresolved ${displayDestination(oldRoot[1])}`,
      sourceRepository,
      originRevision: snapshot.checkout.head,
      handling: "Review this textual reference to an OpenSpec root. Embedded strings are identified heuristically and are not interpreted as executable dependencies.",
    });
  }
}

function sourcesRevision(scope: Scope, component: string): string {
  return scope.components[component]?.head ?? "unavailable";
}

function presetPaths(text: string): { path?: string; repo?: string; sha?: string }[] | undefined {
  try {
    const document = parseDocument(text, { uniqueKeys: true });
    if (document.errors.length) return undefined;
    const root = document.contents;
    if (!isMap(root)) return [];
    const presets = root.get("presets", true);
    if (presets === undefined || presets === null) return [];
    if (!isSeq(presets)) return undefined;
    const result: { path?: string; repo?: string; sha?: string }[] = [];
    for (const item of presets.items) {
      if (!isMap(item)) return undefined;
      const path = item.get("path", true);
      const repo = item.get("repo", true);
      const sha = item.get("sha", true);
      if (path !== undefined && !isScalar(path) || repo !== undefined && !isScalar(repo) || sha !== undefined && !isScalar(sha)) return undefined;
      const pathValue = isScalar(path) ? path.value : undefined;
      const repoValue = isScalar(repo) ? repo.value : undefined;
      const shaValue = isScalar(sha) ? sha.value : undefined;
      if (pathValue !== undefined && typeof pathValue !== "string" || repoValue !== undefined && typeof repoValue !== "string" || shaValue !== undefined && typeof shaValue !== "string") return undefined;
      if (typeof pathValue === "string" || typeof repoValue === "string") result.push({
        ...(typeof pathValue === "string" ? { path: pathValue } : {}),
        ...(typeof repoValue === "string" ? { repo: repoValue } : {}),
        ...(typeof shaValue === "string" ? { sha: shaValue } : {}),
      });
    }
    return result;
  } catch {
    return undefined;
  }
}

function scanPresetConfiguration(findings: ReferenceCandidate[], scope: Scope, id: string, snapshot: Snapshot, blob: Blob, text: string): void {
  if (blob.path !== "openspec/config.yaml" && blob.path !== "openspec/config.yml") return;
  const presets = presetPaths(text);
  if (!presets) {
    addFinding(findings, {
      code: "reference_scan_gap",
      severity: "blocker",
      component: id,
      path: blob.path,
      sourceRepository: scope.selection.components[id]?.repository,
      originRevision: snapshot.checkout.head,
      handling: "Resolve the unreadable or ambiguous OpenSpec settings before migration; preset dependencies could not be inventoried.",
    });
    return;
  }
  for (const preset of presets) {
    if (preset.path !== undefined && isExternalPresetPath(preset.path)) {
      addFinding(findings, {
        code: "external_preset",
        severity: "blocker",
        component: id,
        path: blob.path,
        destination: displayDestination(preset.path),
        sourceRepository: scope.selection.components[id]?.repository,
        originRevision: snapshot.checkout.head,
        handling: "Resolve the folder preset inside the selected project or replace it with a portable pinned source before import.",
      });
    } else if (preset.repo !== undefined) {
      addFinding(findings, {
        code: "external_preset",
        severity: "warning",
        component: id,
        path: blob.path,
        destination: `${displayDestination(preset.repo)} @ ${preset.sha ?? "unpinned"}`,
        sourceRepository: scope.selection.components[id]?.repository,
        originRevision: snapshot.checkout.head,
        handling: "Keep this preset pinned and have its availability validated separately after import; migration does not fetch external references.",
      });
    }
  }
}

function isExternalPresetPath(path: string): boolean {
  const portable = path.replaceAll("\\", "/");
  if (portable.startsWith("/") || /^[A-Za-z]:\//.test(portable) || portable.startsWith("//")) return true;
  const resolved = posix.normalize(posix.join("openspec", portable));
  return resolved !== "openspec" && !resolved.startsWith("openspec/");
}

function oldRootTokens(text: string): string[] {
  const pattern = /(?:(?:[A-Za-z][A-Za-z\d+.-]*:\/\/)|(?:\.\.?\/)+)?[^\s"'`<>()]*?openspec\/(?:specs|changes|schemas|templates|config\.ya?ml|runner\.yaml|planning-rules)(?:\/[A-Za-z0-9._-]+)*/gim;
  return [...text.matchAll(pattern)].map(match => match[0].replace(/[.,;]+$/g, ""));
}

function mappedDestination(value: string, current: string, scope: Scope): string {
  const peer = selectedTarget(value, current, scope);
  if (peer) return `components/${peer.id}/openspec/${peer.suffix} @ ${sourcesRevision(scope, peer.id)}`;
  const own = ownTarget(value, current);
  if (own) return `${own} @ ${sourcesRevision(scope, current)}`;
  return displayDestination(value);
}

function scanRunnerSettings(findings: ReferenceCandidate[], scope: Scope, id: string, snapshot: Snapshot, blob: Blob, text: string, tracked: Blob[]): void {
  let config: ReturnType<typeof configFrom>;
  try {
    const document = parseDocument(text, { uniqueKeys: true });
    if (document.errors.length) throw new Error("Invalid runner settings");
    config = configFrom(document.toJS());
  } catch {
    addFinding(findings, {
      code: "reference_scan_gap",
      severity: "blocker",
      component: id,
      path: blob.path,
      sourceRepository: scope.selection.components[id]?.repository,
      originRevision: snapshot.checkout.head,
      handling: "Resolve the invalid runner settings before reviewing runner-resolved inputs.",
    });
    return;
  }

  if (config.version === 2) {
    for (const [agent, settings] of Object.entries(config.agents)) {
      const input = settings.planningRules;
      if (!input) continue;
      let target: string;
      try {
        target = validatePlanningSupplementPath(input).replaceAll("\\", "/");
      } catch {
        addFinding(findings, {
          code: "runner_input_invalid",
          severity: "blocker",
          phase: "verification",
          component: id,
          path: blob.path,
          destination: displayDestination(input),
          sourceRepository: scope.selection.components[id]?.repository,
          originRevision: snapshot.checkout.head,
          handling: `The ${agent} planningRules setting is not a portable project path; correct it before verification.`,
        });
        continue;
      }
      if (!tracked.some(item => item.path === target)) {
        addFinding(findings, {
          code: "runner_input_missing",
          severity: "blocker",
          phase: "verification",
          component: id,
          path: blob.path,
          destination: displayDestination(target),
          sourceRepository: scope.selection.components[id]?.repository,
          originRevision: snapshot.checkout.head,
          handling: `The ${agent} planningRules setting resolves to a missing tracked input; restore it or update the setting before verification.`,
        });
      } else if (!target.startsWith("openspec/")) {
        addFinding(findings, {
          code: "runner_input_not_imported",
          severity: "blocker",
          phase: "verification",
          component: id,
          path: blob.path,
          destination: displayDestination(target),
          sourceRepository: scope.selection.components[id]?.repository,
          originRevision: snapshot.checkout.head,
          handling: `The ${agent} planningRules input is outside the imported OpenSpec project; include it in a reviewed project change or update the setting before verification.`,
        });
      } else {
        addFinding(findings, {
          code: "runner_input_reference",
          severity: "blocker",
          phase: "verification",
          component: id,
          path: blob.path,
          destination: mappedDestination(target, id, scope),
          sourceRepository: scope.selection.components[id]?.repository,
          originRevision: snapshot.checkout.head,
          handling: `The ${agent} planningRules setting resolves this required input. Update it to the projected Store path and verify the file after import.`,
        });
      }
    }
  }

  for (const [name, commands] of [["setup", config.setup], ["verifyIntegration", config.verifyIntegration]] as const) {
    for (const command of commands) {
      for (const argument of command) {
        for (const target of oldRootTokens(argument)) {
          addFinding(findings, {
            code: "runner_command_reference",
            severity: "warning",
            phase: "verification",
            component: id,
            path: blob.path,
            destination: mappedDestination(target, id, scope),
            sourceRepository: scope.selection.components[id]?.repository,
            originRevision: snapshot.checkout.head,
            handling: `The ${name} command argument mentions this old planning path. Review the command in context; migration does not execute or interpret commands.`,
          });
        }
      }
    }
  }
}

/** Reports visible cross-project references and explicit limits in the tracked source scan. */
export function scanReferences(scope: Scope, sources: Record<string, Snapshot>): Finding[] {
  const findings: ReferenceCandidate[] = [];
  const ids = Object.keys(scope.selection.components).sort(bytewise);
  for (const id of ids) {
    const snapshot = sources[id];
    if (!snapshot) {
      addFinding(findings, {
        code: "reference_scan_gap",
        severity: "blocker",
        component: id,
        sourceRepository: scope.selection.components[id]?.repository,
        handling: "Provide the selected source inventory before reviewing references; no checkout was scanned.",
      });
      continue;
    }

    for (const issue of snapshot.findings) {
      if (!["tree_unavailable", "inventory_limit", "inventory_blob_limit", "inventory_size_limit", "inventory_entry_limit", "unsupported_file_mode", "submodule", "unreadable_file", "opaque_file"].includes(issue.code)) continue;
      addFinding(findings, {
        code: "reference_scan_gap",
        severity: "blocker",
        component: id,
        ...(issue.path ? { path: issue.path } : {}),
        sourceRepository: scope.selection.components[id]?.repository,
        originRevision: snapshot.checkout.head,
        handling: "Restore or classify the unreadable, opaque or skipped tracked input before treating the reference scan as complete.",
      });
    }

    let tracked: Blob[];
    try {
      // Full source scans include root-level documentation and tests that point into openspec.
      tracked = readTree(snapshot.checkout, snapshot.checkout.head);
    } catch {
      addFinding(findings, {
        code: "reference_scan_gap",
        severity: "blocker",
        component: id,
        sourceRepository: scope.selection.components[id]?.repository,
        originRevision: snapshot.checkout.head,
        handling: "The complete tracked source tree could not be read; review remaining reference locations manually before treating this scan as complete.",
      });
      tracked = snapshot.blobs;
    }

    const runner = tracked.find(item => item.path === "openspec/runner.yaml");
    const runnerText = runner && (runner.mode === "100644" || runner.mode === "100755") ? decodeText(runner.bytes) : undefined;
    if (runner && runnerText !== undefined) scanRunnerSettings(findings, scope, id, snapshot, runner, runnerText, tracked);

    for (const blob of tracked) {
      if (blob.mode !== "100644" && blob.mode !== "100755") {
        addFinding(findings, {
          code: "reference_scan_opaque",
          severity: "warning",
          component: id,
          path: blob.path,
          sourceRepository: scope.selection.components[id]?.repository,
          originRevision: snapshot.checkout.head,
          handling: "Inspect this non-regular tracked entry manually; the reference scanner did not follow or decode it.",
        });
        continue;
      }
      const content = decodeText(blob.bytes);
      if (content === undefined) {
        addFinding(findings, {
          code: "reference_scan_opaque",
          severity: "warning",
          component: id,
          path: blob.path,
          sourceRepository: scope.selection.components[id]?.repository,
          originRevision: snapshot.checkout.head,
          handling: "Inspect this binary or non-UTF-8 tracked file manually; its embedded references were not scanned.",
        });
        continue;
      }

      if (blob.path === "openspec/runner.yaml") continue;
      scanPresetConfiguration(findings, scope, id, snapshot, blob, content);
      if (/\.(?:md|mdx)$/i.test(blob.path))
        for (const href of plainMarkdownLinks(content)) addReference(findings, scope, id, snapshot, blob.path, href, true);

      // This is a literal scan for visible old roots, not semantic analysis of code or configuration.
      for (const value of oldRootTokens(content)) {
        if (selectedTarget(value, id, scope)) {
          addReference(findings, scope, id, snapshot, blob.path, value, false);
        } else {
          const destination = ownTarget(value, id);
          addFinding(findings, {
            code: "old_root_reference",
            severity: "info",
            component: id,
            path: blob.path,
            destination: destination ? `${destination} @ ${snapshot.checkout.head}` : `unresolved ${displayDestination(value)}`,
            sourceRepository: scope.selection.components[id]?.repository,
            originRevision: snapshot.checkout.head,
            handling: "Review this visible OpenSpec-root string in context. Embedded code strings are not semantically interpreted.",
          });
        }
      }
    }
  }
  return ordered(findings);
}

function safePath(path: string): string {
  return redact(path).replaceAll("\\", "/").slice(0, 4096);
}

function safeSide(blob: Blob | null): ReviewSide | null {
  return blob ? { path: safePath(blob.path), mode: blob.mode, size: blob.bytes.length, digest: blob.digest } : null;
}

function redact(value: string): string {
  let safe = value.replace(controlCharacters, "�");
  safe = safe.replace(/(\bauthorization\b\s*[:=]\s*)(?:bearer|basic)\s+[^\s,;#}]+/giu, "$1[REDACTED]");
  safe = safe.replace(/(\b[\w.-]*(?:password|passwd|passphrase|token|secret|api[_-]?key|access[_-]?key|authorization)[\w.-]*\b\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;#}]+)/giu, "$1[REDACTED]");
  safe = safe.replace(/(\b[a-z][a-z\d+.-]*:\/\/)[^/@\s]+@/giu, "$1[REDACTED]@");
  safe = safe.replace(/\b(?:gh[pousr]_[A-Za-z\d_]{8,}|sk-[A-Za-z\d_-]{12,}|xox[baprs]-[A-Za-z\d-]{8,}|AKIA[A-Z\d]{16})\b/gu, "[REDACTED]");
  safe = safe.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu, "[REDACTED PRIVATE KEY]");
  safe = safe.replace(/\b[A-Za-z]:[\\/][^\s"'<>),;]+/gu, "[REDACTED_LOCAL_PATH]");
  safe = safe.replace(/(?<![:\w])\/(?!\/)[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)+/gu, "[REDACTED_LOCAL_PATH]");
  safe = safe.replace(/\\\\[^\\\s]+\\[^\s"'<>),;]+/gu, "[REDACTED_LOCAL_PATH]");
  return safe;
}

function lines(value: string | undefined): string[] {
  if (value === undefined || value.length === 0) return [];
  const output = value.replace(/\r\n?/g, "\n").split("\n");
  if (output.at(-1) === "") output.pop();
  return output;
}

function makeDiff(edit: Edit): { text: string; truncated: boolean } {
  const before = edit.before && (edit.before.mode === "100644" || edit.before.mode === "100755") ? decodeText(edit.before.bytes) : undefined;
  const after = edit.after && (edit.after.mode === "100644" || edit.after.mode === "100755") ? decodeText(edit.after.bytes) : undefined;
  if (edit.before && before === undefined || edit.after && after === undefined)
    return { text: `--- a/${safePath(edit.before?.path ?? edit.path)}\n+++ b/${safePath(edit.after?.path ?? edit.path)}\n[binary or non-UTF-8 content omitted]\n`, truncated: true };

  const oldLines = lines(before === undefined ? undefined : redact(before));
  const newLines = lines(after === undefined ? undefined : redact(after));
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix && oldLines[oldLines.length - suffix - 1] === newLines[newLines.length - suffix - 1]) suffix++;

  const safeFilePath = safePath(edit.path);
  const changedBefore = oldLines.slice(prefix, oldLines.length - suffix);
  const changedAfter = newLines.slice(prefix, newLines.length - suffix);
  const hunkStartBefore = Math.max(0, prefix - 3);
  const hunkStartAfter = Math.max(0, prefix - 3);
  const contextBefore = oldLines.slice(hunkStartBefore, prefix);
  const contextAfter = suffix ? oldLines.slice(oldLines.length - suffix, oldLines.length - suffix + Math.min(3, suffix)) : [];
  const body = [
    ...contextBefore.map(line => ` ${line}`),
    ...changedBefore.map(line => `-${line}`),
    ...changedAfter.map(line => `+${line}`),
    ...contextAfter.map(line => ` ${line}`),
  ];
  const header = `--- a/${safePath(edit.before?.path ?? safeFilePath)}\n+++ b/${safePath(edit.after?.path ?? safeFilePath)}\n@@ -${hunkStartBefore + 1},${contextBefore.length + changedBefore.length + contextAfter.length} +${hunkStartAfter + 1},${contextBefore.length + changedAfter.length + contextAfter.length} @@\n`;
  const full = `${header}${body.join("\n")}${body.length ? "\n" : ""}`;
  return limitText(full, MAX_FILE_DIFF_BYTES);
}

function limitText(value: string, limit: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(value, "utf8") <= limit) return { text: value, truncated: false };
  const marker = "\n[diff truncated]\n";
  if (limit < Buffer.byteLength(marker, "utf8")) return { text: "", truncated: true };
  const room = Math.max(0, limit - Buffer.byteLength(marker, "utf8"));
  const bytes = Buffer.from(value, "utf8").subarray(0, room);
  let prefix = bytes.toString("utf8").replace(/\uFFFD$/u, "");
  while (Buffer.byteLength(prefix, "utf8") > room) prefix = prefix.slice(0, -1);
  return { text: `${prefix}${marker}`, truncated: true };
}

/** Returns one public, redacted file summary per edit, with preview-wide diff bounds. */
export function reviewEdits(edits: Edit[]): ReviewFile[] {
  let used = 0;
  return edits.map(edit => {
    const rendered = makeDiff(edit);
    const remaining = Math.max(0, MAX_PREVIEW_DIFF_BYTES - used);
    const limited = limitText(rendered.text, remaining);
    const diff = limited.text;
    used += Buffer.byteLength(diff, "utf8");
    return {
      path: safePath(edit.path),
      before: safeSide(edit.before),
      after: safeSide(edit.after),
      reason: redact(edit.reason),
      diff,
      truncated: rendered.truncated || limited.truncated,
    };
  });
}
