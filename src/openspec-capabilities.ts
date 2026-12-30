import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { run } from "./system.js";
import type { OpenSpecExecutor } from "./openspec-context.js";

export type Capability = "stores" | "lifecycle" | "presets" | "dedicated" | "updateAsks";
export type Support = { available: boolean; reason?: string };
export type OpenSpecCapabilities = { version: string; features: Partial<Record<Capability, Support>> };
export const supportedOpenSpecVersions = "2.1.1 or stable 2.x from 2.3.0";

// Patch releases share the same CLI contract. Check the actual commands and
// response shapes separately before using a feature.
function stableMinor(version: string): number {
  const match = /^2\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(version.trim());
  return match ? Number(match[1]) : -1;
}

export function supportsPresetsAndDedicated(version: string): boolean {
  return stableMinor(version) >= 4;
}

export function supportsLifecycle(version: string): boolean {
  return stableMinor(version) >= 3;
}

export const storeCommandContracts: Array<{ command: string[]; flags: string[] }> = [
  { command: ["store", "list"], flags: ["--json"] },
  { command: ["store", "doctor"], flags: ["--json"] },
  { command: ["config", "list"], flags: ["--json"] },
  { command: ["config", "path"], flags: [] },
  { command: ["store", "register"], flags: ["--json", "--id", "--yes"] },
  { command: ["store", "unregister"], flags: ["--json"] },
  { command: ["store", "setup"], flags: ["--json", "--path", "--init-git", "--no-init-git", "--remote"] },
  { command: ["config", "set"], flags: ["--string"] },
  { command: ["config", "unset"], flags: [] },
];
export function supportsOpenSpecFlags(help: string, flags: string[]): boolean {
  const tokens = new Set(help.match(/--[a-z][a-z0-9-]*/g) ?? []);
  return flags.every(flag => tokens.has(flag));
}
/** Commands without distinguishing flags still need positive command-specific help. */
export function supportsOpenSpecCommand(help: string, command: string[]): boolean {
  const contract = storeCommandContracts.find(candidate => candidate.command.join(" ") === command.join(" "));
  if (!contract || !supportsOpenSpecFlags(help, contract.flags)) return false;
  if (contract.flags.length) return true;
  return help.split(/\r?\n/).some(line => {
    const usage = /^\s*Usage:\s+openspec(?:\.exe)?\s+(.+)$/i.exec(line);
    if (!usage) return false;
    const words = usage[1].trim().split(/\s+/);
    return command.every((word, index) => words[index] === word) &&
      words.slice(command.length).every(word => /^[\[<]/.test(word));
  });
}
export function verifiedOpenSpecVersion(version: string): boolean {
  return version.trim() === "2.1.1" || supportsLifecycle(version);
}
export function dedicatedContracts(cwd: string, execute: OpenSpecExecutor, version: string) {
  const call = (...args: string[]) => execute({ command: "openspec", cwd, args }).trim();
  if (!supportsPresetsAndDedicated(version)) throw new Error("Dedicated checkouts require stable OpenSpec 2.x from 2.4.0");
  const help = ["bind", "unbind"].map(kind => {
    const text = call("store", kind, "--help");
    const usage = kind === "bind" ? /^Usage: openspec store bind \[options\] <path>\s*$/m : /^Usage: openspec store unbind \[options\]\s*$/m;
    if (!usage.test(text) || !supportsOpenSpecFlags(text, ["--json"])) throw new Error("Missing store " + kind + " capability");
    return text;
  });
  return { version, help };
}

/** Observations are deliberately operation-local; discovery invokes help only. */
export function probeOpenSpec(cwd: string, requested: Capability[], execute: OpenSpecExecutor = request => run(request.command, request.args, request.cwd)): OpenSpecCapabilities {
  const version = execute({ command: "openspec", args: ["--version"], cwd }).trim();
  const features: OpenSpecCapabilities["features"] = {};
  for (const capability of new Set(requested)) {
    try {
      if (!verifiedOpenSpecVersion(version)) throw new Error(`Unverified OpenSpec ${version}; supported versions: ${supportedOpenSpecVersions}`);
      if (capability === "dedicated") {
        dedicatedContracts(cwd, execute, version);
        features.dedicated = { available: true };
        continue;
      }
      if (capability !== "stores") throw new Error(`${capability} is unsupported for new runner operations; remove the declaration or use upstream OpenSpec and renew approval`);
      for (const { command } of storeCommandContracts) {
        const help = execute({ command: "openspec", args: [...command, "--help"], cwd });
        if (!supportsOpenSpecCommand(help, command)) throw new Error(`OpenSpec ${command.join(" ")} capability unavailable; inspect installed help`);
      }
      features[capability] = { available: true };
    } catch (error) { features[capability] = { available: false, reason: error instanceof Error ? error.message : String(error) }; }
  }
  return { version, features };
}
/** Inspect declarations before an active operation. Passive readers do not call this guard. */
export function assertSupportedOpenSpecDeclarations(cwd: string, change?: string, verifiedPresets = false): void {
  const home = join(cwd, "openspec");
  const configs = ["config.yaml", "config.yml"].map(name => join(home, name)).filter(existsSync);
  if (configs.length > 1) throw new Error("Ambiguous OpenSpec config.yaml and config.yml; retain one reviewed configuration");
  const paths = [...configs];
  if (change !== undefined) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(change)) throw new Error("Invalid change ID");
    for (const name of [".openspec.yaml", ".openspec.yml"]) {
      const path = join(home, "changes", change, name);
      if (existsSync(path)) paths.push(path);
    }
  }
  for (const path of paths) {
    const value = parse(readFileSync(path, "utf8"), { uniqueKeys: true });
    assertSupportedOpenSpecConfiguration(verifiedPresets ? { ...value, presets: undefined, preset: undefined, lifecycle: undefined } : value, path);
  }
}
export function assertSupportedOpenSpecConfiguration(value: any, source = "OpenSpec settings"): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${source} requires a mapping`);
  if (value.preset !== undefined || value.presets !== undefined) throw new Error(`${source}: configured presets are unsupported for new runner operations; remove the declaration in a reviewed change`);
  if (value.lifecycle !== undefined || value.actions !== undefined || Object.values(value.operations ?? {}).some((operation: any) => operation && typeof operation === "object" && Object.keys(operation).some(key => key !== "guidance"))) throw new Error(`${source}: lifecycle actions are unsupported for new runner operations; resolve through upstream OpenSpec and renew approval`);
  if (value.references !== undefined && !Array.isArray(value.references) || value.store !== undefined && typeof value.store !== "string" || Array.isArray(value.references) && value.references.some((reference: any) => reference && typeof reference === "object" && (Object.keys(reference).some(key => !["id", "remote"].includes(key))))) throw new Error(`${source}: map-form Store declarations are unsupported for new runner operations; use a legacy Store ID declaration`);
}
