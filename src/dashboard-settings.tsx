import { DashboardMigrationPanel } from "./dashboard-migration.js";
import { OpenSpecView } from "./dashboard-openspec.js";
import stringWidth from "string-width";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { DashboardConnectionsPanel } from "./dashboard-connections.js";
import { Box, Text, useInput, useWindowSize } from "ink";
import type { DashboardSnapshot } from "./dashboard-types.js";
import type { CatalogEntry } from "./model-catalog.js";
import type { SettingsDocument, SettingsEdit, SettingsPatch, SettingsPreview } from "./settings-types.js";
import { actionsFor } from "./dashboard-actions.js";
import { readDashboardCatalog, runDashboardAction } from "./dashboard-action-runner.js";
import { loadPickerCatalog, searchCatalog, settingsCatalogKey, catalogSelectorAllowed, type CatalogCache } from "./dashboard-catalog.js";
import { harnessIds } from "./harnesses/registry.js";
import { dashboardFrame, dashboardLayout, wrapDashboardText } from "./dashboard-layout.js";
import { samePath } from "./platform-paths.js";
import { dashboardViews, safeText } from "./dashboard-view.js";

export type SettingsField = { label: string; path: string[]; type: "lifecycle" | "text" | "effort" | "multiline" | "references" | "boolean" | "model" | "enum" | "integer" | "list" | "argv" | "dependencies" | "mapping" | "verification" | "machine-map"; choices?: string[]; min?: number; max?: number; harness?: string; model?: string; reason?: string };
export type SettingsDraft = Record<string, SettingsEdit>;
const valueAt = (value: any, path: string[]): any => path.reduce((current, key) => current?.[key], value);
const shown = (value: unknown) => JSON.stringify(value) ?? "unset";
export function connectionSettingsFields(kind: "metadata" | "machine-map", explicit: any): SettingsField[] {
  if (kind === "machine-map") return [{ label: "Repository identity / checkout path rows", path: ["rows"], type: "machine-map" }];
  return [{ label: "Canonical remote (d clears)", path: ["remote"], type: "text" }, ...["version", "id"].map(name => ({ label: `Identity · ${name}`, path: [name], type: "text" as const, reason: "Read-only Store identity; use migration workflows" }))];
}
export function machineMapRowsPatch(before: Record<string, string>, rows: string[][]): SettingsPatch {
  const seen = new Set<string>(), changes: SettingsEdit[] = [];
  for (const row of rows) {
    if (row.length !== 2 || !row[0]?.trim() || !row[1]?.trim() || ["__proto__", "prototype", "constructor"].includes(row[0])) throw new Error("Map rows require repository identity and checkout path");
    if (seen.has(row[0])) throw new Error("Duplicate machine map identity"); seen.add(row[0]);
    if (before[row[0]] !== row[1]) changes.push({ path: [row[0]], value: row[1] });
  }
  for (const id of Object.keys(before)) if (!seen.has(id)) changes.push({ path: [id], remove: true });
  return { changes };
}
export function runnerSettingsFields(explicit: any): SettingsField[] {
  const fields: SettingsField[] = [
    { label: "Parallel workers", path: ["maxParallel"], type: "integer", min: 1 },
    { label: "Worktrees", path: ["worktrees"], type: "enum", choices: ["auto", "git", "worktrunk", "orca"] },
    { label: "Terminal", path: ["terminal"], type: "enum", choices: ["auto", "manual", "herdr", "orca"] },
    { label: "Cleanup", path: ["cleanup"], type: "enum", choices: ["automatic", "manual"] },
    { label: "Setup commands", path: ["setup"], type: "argv" },
    { label: "Integration commands", path: ["verifyIntegration"], type: "argv" },
  ];
  if (explicit?.version === 1) return [{ label: "Default model", path: ["defaultModel"], type: "model", harness: "codex" }, ...fields];
  fields.unshift({ label: "Default harness", path: ["defaultAgent"], type: "enum", choices: Object.keys(explicit?.agents ?? {}) });
  for (const harness of harnessIds()) {
    const reason = explicit?.agents?.[harness] ? undefined : "Harness is not configured; initialize its configuration separately";
    const add = (name: string, type: SettingsField["type"], extra: Partial<SettingsField> = {}) => fields.push({ label: `${harness} · ${name}`, path: ["agents", harness, name], type, harness, reason, ...extra });
    add("defaultModel", "model");
    add("planningRules", "text");
    add("permissionMode", "text", { reason: reason ?? (harness === "codex" ? "Read-only ineffective Codex policy" : harness.startsWith("copilot") ? "Copilot permissionMode is unsupported" : undefined) });
    add("allowedTools", "list", { reason: reason ?? (harness === "codex" ? "Read-only ineffective Codex policy" : harness === "copilot-vscode" ? "Configure tool permissions in the editor" : undefined) });
    if (harness.startsWith("copilot")) {
      for (const name of ["hookFormat", "startupTimeoutMs", "completionTimeoutMs", "allowedTools", ...(harness === "copilot-vscode" ? ["executable", "profile"] : [])]) {
        fields.push({ label: `${harness} · ${name}`, path: ["agents", harness, "options", name], harness, reason,
          type: name.endsWith("TimeoutMs") ? "integer" : name === "allowedTools" ? "list" : name === "hookFormat" ? "enum" : "text",
          ...(name === "hookFormat" ? { choices: ["copilot", "vscode"] } : {}),
          ...(name.endsWith("TimeoutMs") ? { min: 1000, max: name === "startupTimeoutMs" ? 600000 : 86400000 } : {}),
          ...(name === "allowedTools" && harness === "copilot-vscode" ? { reason: reason ?? "Configure tool permissions in the editor" } : {}),
        });
      }
    }
  }
  return fields;
}
export function executionSettingsFields(explicit: any, effective?: any): SettingsField[] {
  const harness = explicit?.agent ?? effective?.agent ?? "codex";
  return [
    { label: "Change harness (restore default: d)", path: ["agent"], type: "enum", choices: harnessIds(), reason: explicit?.version === 1 ? "Version 1 remains Codex; migrate explicitly outside this editor" : undefined },
    ...Object.keys(explicit?.tasks ?? {}).flatMap(id => [
      { label: `Task ${id} · model`, path: ["tasks", id, "model"], type: "model" as const, harness },
      { label: `Task ${id} · effort`, path: ["tasks", id, "effort"], type: "effort" as const, harness, model: explicit.tasks[id].model, reason: harness.startsWith("copilot") ? "Effort unavailable for this harness; d restores default" : undefined },
      { label: `Task ${id} · dependencies (task IDs)`, path: ["tasks", id, "dependsOn"], type: "list" as const },
      { label: `Task ${id} · parallel permission`, path: ["tasks", id, "parallel"], type: "boolean" as const, choices: ["true", "false"] },
    ]),
  ];
}
export function coordinationSettingsFields(explicit: any, effective?: any): SettingsField[] {
  const fields: SettingsField[] = [];
  for (const [id, component] of Object.entries(explicit?.components ?? {}) as Array<[string, any]>) {
    const base = ["components", id];
    fields.push({ label: `${id} · delivery branch (history may freeze)`, path: [...base, "deliveryBranch"], type: "text", reason: effective?.settingsEvidence?.frozenDeliveryBranches?.includes(id) ? "Delivery branch is frozen by immutable history" : undefined },
      { label: `${id} · dependencies (component, accepted/merged)`, path: [...base, "dependencies"], type: "dependencies" },
      { label: `${id} · maximum repair rounds`, path: [...base, "settings", "maxFixRounds"], type: "integer", min: 0, max: Number.MAX_SAFE_INTEGER },
      { label: `${id} · setup argv (must match committed runner)`, path: [...base, "settings", "setup"], type: "argv" },
      { label: `${id} · verification argv (must match committed runner)`, path: [...base, "settings", "verifyIntegration"], type: "argv" });
    for (const role of ["implementation", "review", "repair", ...[...new Set([...Object.keys(component.settings?.tasks ?? {}), ...(effective?.settingsEvidence?.componentTaskIds?.[id] ?? [])])].map(task => `tasks/${task}`)]) {
      const path = [...base, "settings", ...role.split("/")], setting = valueAt(explicit, path), harness = setting?.harness ?? component.settings?.implementation?.harness;
      fields.push({ label: `${id} · ${role} harness`, path: [...path, "harness"], type: "enum", choices: harnessIds() },
        { label: `${id} · ${role} model`, path: [...path, "model"], type: "model", harness },
        { label: `${id} · ${role} effort`, path: [...path, "effort"], type: "effort", harness, model: setting?.model, reason: harness?.startsWith("copilot") ? "Effort unavailable for this harness; d restores default" : undefined });
      if (harness?.startsWith("copilot")) for (const name of ["hookFormat", "startupTimeoutMs", "completionTimeoutMs", ...(harness === "copilot" ? ["allowedTools"] : ["executable", "profile"])]) fields.push({ label: `${id} · ${role} ${name}`, path: [...path, "options", name], type: name.endsWith("TimeoutMs") ? "integer" : name === "hookFormat" ? "enum" : name === "allowedTools" ? "list" : "text", ...(name === "hookFormat" ? { choices: ["copilot", "vscode"] } : {}), ...(name.endsWith("TimeoutMs") ? { min: 1000, max: name === "startupTimeoutMs" ? 600000 : 86400000 } : {}) });
    }
  }
  for (const id of Object.keys(explicit?.taskMapping ?? {})) fields.push({ label: `Shared task ${id} · milestones (merged/component or final-verification)`, path: ["taskMapping", id], type: "mapping" });
  fields.push({ label: "Final verification (owner component, literal argv)", path: ["verification"], type: "verification" });
  const reason = "Inspect only: structural identity and completion policy use the existing coordination init/migration workflow";
  for (const name of ["version", "featureId", "storeId", "sharedChange", "coordinationBranch"]) fields.push({ label: `Identity · ${name}`, path: [name], type: "text", reason });
  fields.push({ label: "Require every component merged", path: ["completion", "requireAllMerged"], type: "boolean", reason });
  fields.push({ label: "Component membership", path: ["components"], type: "text", reason });
  for (const id of Object.keys(explicit?.components ?? {})) for (const path of [["repository"], ["change"], ...(explicit.version === 2 ? [["planning", "repository"], ["planning", "openspecRoot"]] : [])]) fields.push({ label: `${id} · identity ${path.join(".")}`, path: ["components", id, ...path], type: "text", reason });
  return fields;
}
export function coordinationDraftValue(explicit: any, draft: SettingsDraft): any {
  const result = structuredClone(explicit ?? {});
  for (const edit of Object.values(draft)) {
    let parent = result;
    for (const key of edit.path.slice(0, -1)) { parent[key] ??= {}; parent = parent[key]; }
    if (edit.remove) delete parent[edit.path.at(-1)!]; else parent[edit.path.at(-1)!] = edit.value;
  }
  return result;
}
export function coordinationRows(type: string, value: any[]): string[][] {
  return value.map(item => type === "dependencies" ? [item.componentId, item.milestone] : type === "mapping" ? [item.type, item.componentId ?? ""] : [item.componentId, ...item.command]);
}
export function coordinationRowValue(type: string, rows: string[][]): unknown[] {
  return rows.map(item => {
    if (type === "dependencies") { if (item.length !== 2 || !item[0] || !["accepted", "merged"].includes(item[1])) throw new Error("Dependency rows require component and accepted/merged"); return { componentId: item[0], milestone: item[1] }; }
    if (type === "mapping") { if (item[0] === "final-verification" && !item[1]) return { type: item[0] }; if (item[0] !== "merged" || !item[1] || item.length !== 2) throw new Error("Mapping rows require merged and component, or final-verification"); return { type: item[0], componentId: item[1] }; }
    if (!item[0] || item.length < 2 || !item[1]) throw new Error("Verification rows require owner component and executable argv");
    return { componentId: item[0], command: item.slice(1) };
  });
}
export function openSpecSettingsFields(explicit: any, schemas: string[] = []): SettingsField[] {
  return [
    { label: "Schema", path: ["schema"], type: "enum", choices: schemas },
    { label: "Context", path: ["context"], type: "multiline" },
    ...[...new Set(["proposal", "specs", "design", "tasks", ...Object.keys(explicit?.rules ?? {})])].map(id => ({ label: `Artifact rules · ${id}`, path: ["rules", id], type: "list" as const })),
    { label: "Apply guidance", path: ["operations", "apply", "guidance"], type: "list" },
    { label: "Archive guidance", path: ["operations", "archive", "guidance"], type: "list" },
    { label: "Store references (ID, optional remote)", path: ["references"], type: "references" },
    { label: "Skills scope", path: ["skillsScope"], type: "enum", choices: ["global", "project"] },
    { label: "Copilot cloud agent", path: ["githubCopilot", "cloudAgent"], type: "boolean", choices: ["true", "false"] },
    ...Object.keys(explicit?.lifecycle?.actions ?? {}).map(id => ({
      label: `Local action · ${id} (JSON)`, path: ["lifecycle", "actions", id], type: "lifecycle" as const,
    })),
    { label: "New local action (JSON with id)", path: ["lifecycle", "actions"], type: "lifecycle" },
    { label: "Ordered local triggers (JSON array)", path: ["lifecycle", "triggers"], type: "lifecycle" },
    ...(explicit?.store === undefined ? [] : [{ label: "Fallback Store pointer", path: ["store"], type: "text" as const, reason: "Inspect only in a real Store project; checkout selection is separate from registered IDs" }]),
  ];
}
/** Match the existing effort editor: restrict only known model capabilities. */
export function settingsEffortField(field: SettingsField, entries: CatalogEntry[]): SettingsField {
  if (field.type !== "effort") return field;
  const entry = entries.find(entry => entry.selector === field.model);
  const unavailable = field.harness === "copilot" || field.harness === "copilot-vscode" || entry?.effortSupport === "unsupported";
  return { ...field, choices: unavailable ? [] : entry?.efforts, reason: unavailable ? "Effort unavailable for this model/harness; d restores default" : undefined };
}
export function parseSettingsField(field: SettingsField, text: string): unknown {
  if (field.type === "effort") {
    if (field.reason) throw new Error(field.reason);
    if (!text.trim() || /[\x00-\x1f\x7f]/.test(text)) throw new Error("Enter a safe effort identifier");
    if (field.choices?.length && !field.choices.includes(text)) throw new Error("Choose a supported effort or restore default");
    return text;
  }
  if (field.type === "lifecycle") {
    const value = JSON.parse(text);
    if (field.path[1] === "triggers" ? !Array.isArray(value) : !value || typeof value !== "object" || Array.isArray(value))
      throw Error("Enter an action object or an ordered trigger array");
    return value;
  }
  if (field.type === "multiline") return text;
  if (field.type === "boolean") { if (!["true", "false"].includes(text)) throw new Error("Choose true or false"); return text === "true"; }
  if (field.type === "integer") {
    if (!/^[0-9]+$/.test(text) || !Number.isSafeInteger(Number(text))) throw new Error("Enter a safe integer");
    const value = Number(text);
    if (field.min !== undefined && value < field.min) throw new Error(`Enter at least ${field.min}`);
    if (field.max !== undefined && value > field.max) throw new Error(`Enter at most ${field.max}`);
    return value;
  }
  if (field.type === "enum" && !field.choices?.includes(text)) throw new Error("Choose an available value");
  if (text.includes("\0") || text.includes("\n") || text.includes("\r")) throw new Error("Enter one literal value");
  if (field.type === "model" && !text.trim()) throw new Error("Enter a model selector");
  return text;
}
export function settingsDraftPatch(draft: SettingsDraft): SettingsPatch { return { changes: Object.values(draft) }; }
export function settingsPreviewConfirmable(preview: Pick<SettingsPreview, "changes" | "impacts">): boolean {
  return preview.changes.length > 0 && !preview.impacts.some(impact => impact.blockers.length);
}

/** This component owns all modal input and drafts; collector refreshes only replace observations. */
export function DashboardSettingsPanel({ snapshot, onClose, onSaved, onRoles, onPlanning, onConnectionChange, signal, runAction = runDashboardAction, readCatalog = readDashboardCatalog, framed = false, onNavigate, onQuit, onRefresh }: {
  onPlanning?(selection?: import("./settings-types.js").PlanningProjectSelection): void;
  framed?: boolean; onNavigate?(delta: number): void; onQuit?(): void; onRefresh?(): void;
  snapshot: DashboardSnapshot; onClose(): void; onSaved(): void; onConnectionChange?(connection: { store: string; map?: string }): void; onRoles?(featureId: string): void; signal: AbortSignal;
  runAction?: typeof runDashboardAction; readCatalog?: typeof readDashboardCatalog;
}) {
  const { columns, rows } = useWindowSize();
  const targets = snapshot.settings?.targets ?? [];
  const selectedStoreRoot = snapshot.storeContext?.store ?? targets[0]?.selection.storeRoot;
  const [screen, setScreen] = useState<"scope" | "fields" | "edit" | "collection" | "cell" | "preview" | "evidence" | "artifact" | "check">("scope");
  const [checkResult, setCheckResult] = useState<string[]>();
  const [health, setHealth] = useState(false);
  const [machine, setMachine] = useState(false);
  const [migration, setMigration] = useState(false);
  const [scopeIndex, setScopeIndex] = useState(0), [targetId, setTargetId] = useState<string>();
  const target = targets.find(item => item.id === targetId);
  const [document, setDocument] = useState<SettingsDocument>();
  const [drafts, setDrafts] = useState<Record<string, SettingsDraft>>({});
  const draft = drafts[targetId ?? ""] ?? {};
  const [fieldIndex, setFieldIndex] = useState(0), [text, setText] = useState("");
  const [collection, setCollection] = useState<string[][]>([]), [row, setRow] = useState(0), [cell, setCell] = useState(0);
  const [error, setError] = useState(""), [busy, setBusy] = useState(false), [saving, setSaving] = useState(false), [offset, setOffset] = useState(0);
  const [preview, setPreview] = useState<{ result: SettingsPreview; patch: SettingsPatch; targetId: string }>();
  const previewLines = useMemo(() => {
    if (!preview) return [];
    const result = preview.result;
    const lines = [result.target.path, result.diff, ...result.impacts.flatMap(impact => [`Feature ${impact.featureId} · ${impact.componentId ?? "shared"} · ${impact.change}`, ...impact.blockers, ...(impact.requiresCommit ? ["Commit required"] : []), ...(impact.requiresReapproval ? ["Reapproval required"] : [])]), ...result.nextSteps];
    if (!result.changes.length) lines.push("No changes; nothing to confirm");
    return lines.flatMap(line => wrapDashboardText(line, Math.max(1, columns - (framed ? 6 : 1))));
  }, [preview, columns, framed]);
  const executionAgentEdit = draft[JSON.stringify(["agent"])];
  const fields = target?.kind === "execution" ? executionSettingsFields(coordinationDraftValue(document?.explicit, draft), executionAgentEdit?.remove ? { ...(document?.effective as any), agent: (document?.effective as any)?.defaultAgent } : document?.effective) : target?.kind === "coordination" ? coordinationSettingsFields(coordinationDraftValue(document?.explicit, draft), document?.effective) : target?.kind === "openspec" ? openSpecSettingsFields(coordinationDraftValue(document?.explicit, draft), document?.capabilities?.schemas) : target?.kind === "planning-rules" ? [{ label: "Supplement content", path: ["content"], type: "multiline" as const }] : target?.kind === "metadata" || target?.kind === "machine-map" ? connectionSettingsFields(target.kind, document?.explicit) : runnerSettingsFields(document?.explicit), field = fields[Math.min(fieldIndex, fields.length - 1)];
  const [cursor, setCursor] = useState(0);
  const newAction = field.type === "lifecycle" && field.path.length === 2 && field.path[1] === "actions";
  const multiline = field.type === "lifecycle" || field.type === "multiline" || screen === "cell" && target?.kind === "openspec" && field.type === "list";
  const generation = useRef(0), readController = useRef<AbortController | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; readController.current?.abort(); }; }, []);
  const cache = useRef<CatalogCache>(new Map());
  const [catalog, setCatalog] = useState<Awaited<ReturnType<typeof readDashboardCatalog>>>(), [notice, setNotice] = useState("");
  const [modelIndex, setModelIndex] = useState<number>();
  const catalogOpen = screen === "edit" && (field.type === "model" || field.type === "effort");
  const catalogSelection = target?.kind === "coordination" && field.path[0] === "components" ? { ...target.selection, componentId: field.path[1] } : target?.selection;
  const catalogKey = target && field.harness ? settingsCatalogKey(snapshot.repository.root, field.harness, catalogSelection!) : "";
  useEffect(() => {
    setCatalog(undefined); setNotice(""); setModelIndex(undefined);
    if (!catalogOpen || !target || !field.harness || signal.aborted) return;
    const controller = new AbortController(), cancel = () => controller.abort();
    signal.addEventListener("abort", cancel, { once: true });
    void loadPickerCatalog(cache.current, catalogKey, controller.signal, s => readCatalog(snapshot.repository.root, field.harness!, s, catalogSelection), (result, message) => { setCatalog(result); setNotice(message); });
    return () => { controller.abort(); signal.removeEventListener("abort", cancel); };
  }, [catalogOpen, catalogKey, signal, readCatalog]);
  const activeField = settingsEffortField(field, catalog && catalog.harness === field.harness ? catalog.entries : []);
  const modelEntries = [...(catalog?.entries ?? [])];
  const savedModel = valueAt(document?.explicit, field.path);
  if (typeof savedModel === "string" && !modelEntries.some(entry => entry.selector === savedModel)) modelEntries.push({ selector: savedModel, source: "saved", provenance: ["saved"] });
  const matches = searchCatalog(modelEntries, text).filter(entry => catalogSelectorAllowed(catalog, entry.selector));
  const action = actionsFor(snapshot, "project").find(item => item.id === "project:store-settings")!;
  const editable = !!target?.editable && document?.target?.editable !== false && !!document && !snapshot.settings?.stale && !document.errors.length;
  const request = async (operation: "read" | "preview" | "apply" | "approval-check", id: string, patch?: SettingsPatch, token?: string) => {
    const current = ++generation.current;
    readController.current?.abort();
    const controller = new AbortController(), cancel = () => controller.abort();
    readController.current = controller;
    if (signal.aborted) controller.abort();
    signal.addEventListener("abort", cancel, { once: true });
    setBusy(true); setError("");
    if (operation === "apply") setSaving(true);
    try {
      const result = await runAction({ snapshot, action, signal: controller.signal, input: { settings: { targetId: id, operation, patch } }, confirmation: token });
      if (!mounted.current || current !== generation.current) return;
      if (result.settingsDocument) setDocument(result.settingsDocument);
      if (result.settingsCheck) { setCheckResult([result.text, `Committed HEAD: ${result.settingsCheck.head}`, ...JSON.stringify(result.settingsCheck.preview, null, 2).split("\n")]); setScreen("check"); setOffset(0); }
      if (result.settingsPreview && operation === "preview") { setPreview({ result: result.settingsPreview, patch: patch!, targetId: id }); setScreen("preview"); setOffset(0); }
      if (operation === "apply") {
        setDrafts(previous => ({ ...previous, [id]: {} })); setPreview(undefined); setScreen("fields");
        onSaved();
        const reread = await runAction({ snapshot, action, signal: controller.signal, input: { settings: { targetId: id, operation: "read" } } });
        if (mounted.current && current === generation.current) setDocument(reread.settingsDocument);
      }
    } catch (failure) {
      if (mounted.current && current === generation.current) { setError(failure instanceof Error ? failure.message : String(failure)); if (operation === "apply") { setPreview(undefined); setScreen("fields"); } }
    } finally {
      signal.removeEventListener("abort", cancel);
      if (mounted.current && current === generation.current) { setBusy(false); setSaving(false); }
    }
  };
  const stage = (edit: SettingsEdit) => { setDrafts(previous => ({ ...previous, [targetId!]: { ...previous[targetId!], [JSON.stringify(edit.path)]: edit } })); setPreview(undefined); setError(""); };
  const fieldValue = () => {
    if (target?.kind === "machine-map") return Object.entries(coordinationDraftValue(document?.explicit, draft));
    const edit = draft[JSON.stringify(field.path)];
    return edit ? edit.remove ? undefined : edit.value : target?.kind === "planning-rules" ? document?.explicit : valueAt(document?.explicit, field.path) ?? valueAt(document?.effective, field.path);
  };
  useInput((input, key) => {
    if (health || machine || migration) return;
    if (screen === "scope" && input === "g" && !busy) { setMigration(true); setPreview(undefined); return; }
    if (screen === "scope" && input === "o" && !busy) { setHealth(true); setPreview(undefined); return; }
    if (screen === "scope" && input === "p" && onPlanning) { const selected = targets[scopeIndex]?.selection; onPlanning(selected ? { kind: "store", storeRoot: selected.storeRoot, ...(selected.componentId ? { componentId: selected.componentId } : {}) } : undefined); return; }

    if (saving) return;
    if (busy) {
      if (key.escape) { generation.current++; readController.current?.abort(); setBusy(false); setPreview(undefined); setScreen("scope"); }
      return;
    }
    if (screen === "scope") {
      if (key.leftArrow || key.rightArrow) { onNavigate?.(key.leftArrow ? -1 : 1); return; }
      if (input === "q" && onQuit) { onQuit(); return; }
      if (input === "r" && onRefresh) { onRefresh(); return; }
      if (input === "m") { setMachine(true); return; }
      if (key.escape) { onClose(); return; }
      if (input === "i") { setScreen("evidence"); setOffset(0); return; }
      if (key.upArrow || key.downArrow) setScopeIndex(index => Math.max(0, Math.min(targets.length - 1, index + (key.upArrow ? -1 : 1))));
      if (key.return && targets[scopeIndex]) {
        const selected = targets[scopeIndex];
        if (selected.kind === "model-policy" && onPlanning) { onPlanning({ kind: "store", storeRoot: selected.selection.storeRoot, ...(selected.selection.componentId ? { componentId: selected.selection.componentId } : {}) }); return; }
        setTargetId(selected.id); setDocument(undefined); setPreview(undefined); setFieldIndex(0); setError("");
        if (!["runner", "openspec", "planning-rules", "execution", "coordination", "metadata", "machine-map"].includes(selected.kind)) { setError(selected.reason ?? "Editing available in a later phase"); return; }
        setScreen("fields"); void request("read", selected.id);
      }
      return;
    }
    if (screen === "evidence" || screen === "preview") {
      if (key.escape) { setScreen(screen === "evidence" ? "scope" : "fields"); setPreview(undefined); setOffset(0); return; }
      if (key.upArrow || key.downArrow) setOffset(value => Math.max(0, value + (key.upArrow ? -1 : 1)));
      if (screen === "preview" && key.return && preview && editable && settingsPreviewConfirmable(preview.result)) void request("apply", preview.targetId, preview.patch, preview.result.token);
      return;
    }
    if (screen === "check") {
      if (key.escape) { setScreen("fields"); setCheckResult(undefined); return; }
      if (key.upArrow || key.downArrow) setOffset(value => Math.max(0, value + (key.upArrow ? -1 : 1)));
      if (key.return && !checkResult && target) void request("approval-check", target.id);
      return;
    }
    if (screen === "fields") {
      if (input === "u" && target?.kind === "machine-map" && onConnectionChange && !Object.keys(draft).length) {
        const current = ++generation.current; setBusy(true); setError("");
        void runAction({ snapshot, action, signal, input: { settings: { targetId: target.id, operation: "connection-check" } } }).then(result => {
          if (!mounted.current || current !== generation.current) return;
          const checked = result.settingsDocument;
          if (!checked?.connection || checked.errors.length || checked.connection.store !== target.selection.storeRoot || checked.connection.map !== target.selection.mapPath) throw new Error("Validate every machine map association before Use connection");
          onConnectionChange(checked.connection);
        }).catch(failure => { if (mounted.current && current === generation.current) setError(String(failure)); }).finally(() => { if (mounted.current && current === generation.current) setBusy(false); });
        return;
      }
      if (input === "a" && target?.kind === "coordination") {
        if (Object.keys(draft).length) { setError("Save and commit the manifest draft before checking approval of committed inputs"); return; }
        if (!target.selection.mapPath) { setError("Separate approval check needs --map FILE; reopen dashboard with --store PATH --map FILE, or use coordination approve FEATURE --store PATH --map FILE --dry-run --json"); return; }
        setCheckResult(undefined); setOffset(0); setScreen("check"); return;
      }
      if (input === "a" && onRoles && target?.kind === "execution") {
        const feature = snapshot.features.find(feature => feature.change === target.selection.change && !target.selection.componentId && !feature.executionScope &&
          !!feature.state?.planningRoot && samePath(feature.state.planningRoot, target.selection.storeRoot));
        if (feature) onRoles(feature.id); else setError("Open the matching managed feature to edit roles and approve separately");
        return;
      }
      if (key.escape) { setScreen("scope"); setPreview(undefined); if (target?.kind === "openspec") setDrafts(previous => ({ ...previous, [target.id]: {} })); return; }
      if (key.upArrow || key.downArrow) setFieldIndex(index => Math.max(0, Math.min(fields.length - 1, index + (key.upArrow ? -1 : 1))));
      if (!editable) return;
      if (input === "n" && (target?.kind === "openspec" || target?.kind === "coordination")) { setText(""); setScreen("artifact"); return; }
      if (input === "p") {
        const patch = settingsDraftPatch(draft);
        if (!patch.changes.length) { setError("No draft changes"); return; }
        void request("preview", targetId!, patch); return;
      }
      if (field.reason && !(field.type === "effort" && input === "d")) { if (key.return || input === "d") setError(field.reason); return; }
      if (input === "d" && newAction) return;
      if (input === "d") { if (target?.kind === "machine-map") { setError("Remove individual identity/path rows in the map form"); return; } if (target?.kind === "planning-rules" || target?.kind === "openspec" && field.path[0] === "schema") { setError("Required field; stage an explicit value (empty supplement text is allowed)"); return; } stage({ path: field.path, remove: true }); return; }
      if (key.return) {
        setError(""); const value = fieldValue();
        if (field.type === "machine-map" || field.type === "list" || field.type === "argv" || field.type === "verification" || field.type === "references" || ["dependencies", "mapping", "verification"].includes(field.type)) { setCollection(field.type === "machine-map" ? value : ["dependencies", "mapping", "verification"].includes(field.type) ? coordinationRows(field.type, value ?? []) : field.type === "references" ? (value ?? []).map((item: string | { id: string; remote?: string }) => typeof item === "string" ? [item] : [item.id, item.remote ?? ""]) : field.type === "argv" ? structuredClone(value ?? []) : (value ?? []).map((item: string) => [item])); setRow(0); setCell(0); setScreen("collection"); }
        else { const initial = newAction ? "" : field.type === "lifecycle" ? JSON.stringify(value ?? [], null, 2) : value === undefined ? "" : String(value); setText(initial); setCursor(initial.length); setScreen("edit"); }
      }
      return;
    }
    if (screen === "collection") {
      if (key.escape) { setScreen("fields"); return; }
      if (key.upArrow || key.downArrow) { setRow(index => Math.max(0, Math.min(collection.length - 1, index + (key.upArrow ? -1 : 1)))); setCell(0); }
      if (key.leftArrow || key.rightArrow) setCell(index => Math.max(0, Math.min((collection[row]?.length ?? 1) - 1, index + (key.leftArrow ? -1 : 1))));
      if (input === "n") { setCollection(previous => [...previous, ["dependencies", "mapping", "machine-map"].includes(field.type) ? ["", ""] : field.type === "verification" ? ["", ""] : [""]]); setRow(collection.length); setCell(0); }
      if (input === "a" && (field.type === "argv" || field.type === "verification" || field.type === "references" && collection[row]?.length < 2) && collection[row]) { setCollection(previous => previous.map((item, index) => index === row ? [...item, ""] : item)); setCell(collection[row].length); }
      if (input === "x") { setCollection(previous => previous.filter((_, index) => index !== row)); setRow(0); setCell(0); }
      if (input === "z" && collection[row]) { setCollection(previous => previous.map((item, index) => index === row ? item.filter((_, i) => i !== cell) : item).filter(item => item.length)); setRow(0); setCell(0); }
      if (key.return && collection[row]) { setText(collection[row][cell] ?? ""); setCursor((collection[row][cell] ?? "").length); setScreen("cell"); }
      if (input === "s") {
        if (collection.some(item => !item.length || item.some(value => value.includes("\0")))) { setError("Commands require literal argument cells"); return; }
        try { if (field.type === "machine-map") {
          const edits = machineMapRowsPatch(document?.explicit as Record<string, string>, collection);
          setDrafts(previous => ({ ...previous, [targetId!]: Object.fromEntries(edits.changes.map(edit => [JSON.stringify(edit.path), edit])) })); setPreview(undefined); setError(""); setScreen("fields"); return;
        } stage({ path: field.path, value: ["dependencies", "mapping", "verification"].includes(field.type) ? coordinationRowValue(field.type, collection) : field.type === "references" ? collection.map(item => item.length > 1 ? { id: item[0], ...(item[1] ? { remote: item[1] } : {}) } : item[0]) : field.type === "argv" ? collection : collection.map(item => item[0]) }); setScreen("fields"); } catch (failure) { setError((failure as Error).message); }
      }
      return;
    }
    if (key.escape) { setScreen(screen === "cell" ? "collection" : "fields"); setError(""); return; }
    if (screen === "artifact" && key.return) {
      if (!text.trim() || /[\x00-\x1f\x7f]/.test(text) || ["__proto__", "constructor", "prototype"].includes(text)) { setError("Enter a safe artifact ID"); return; }
      stage({ path: [target?.kind === "coordination" ? "taskMapping" : "rules", text], value: [] });
      setDocument(previous => previous ? { ...previous, explicit: { ...(previous.explicit as any), [target?.kind === "coordination" ? "taskMapping" : "rules"]: { ...((previous.explicit as any)?.[target?.kind === "coordination" ? "taskMapping" : "rules"] ?? {}), [text]: [] } } } : previous);
      setScreen("fields"); return;
    }
    if (multiline && (key.leftArrow || key.rightArrow || key.upArrow || key.downArrow)) {
      setCursor(position => {
        if (key.leftArrow) return position - ([...text.slice(0, position)].at(-1)?.length ?? 0);
        if (key.rightArrow) return Math.min(text.length, position + ((text.codePointAt(position) ?? 0) > 0xffff ? 2 : 1));
        const start = text.lastIndexOf("\n", position - 1) + 1, column = position - start;
        if (key.upArrow) { if (!start) return 0; const previous = text.lastIndexOf("\n", start - 2) + 1; return Math.min(start - 1, previous + column); }
        const next = text.indexOf("\n", position); if (next < 0) return text.length; const end = text.indexOf("\n", next + 1); return Math.min(end < 0 ? text.length : end, next + 1 + column);
      }); return;
    }
    if (multiline && key.return && !key.ctrl) { setText(value => value.slice(0, cursor) + "\n" + value.slice(cursor)); setCursor(cursor + 1); return; }
    if (screen === "edit" && (key.upArrow || key.downArrow)) {
      const choices = activeField.choices;
      if (choices?.length) { const index = Math.max(0, choices.indexOf(text)); setText(choices[(index + (key.upArrow ? -1 : 1) + choices.length) % choices.length]); }
      else if (field.type === "model" && matches.length) setModelIndex(index => Math.max(0, Math.min(matches.length - 1, (index ?? -1) + (key.upArrow ? -1 : 1))));
      return;
    }
    if (key.return || multiline && key.ctrl && input === "s") {
      try {
        if (screen === "cell") { parseSettingsField({ ...field, type: multiline ? "multiline" : "text" }, text); setCollection(previous => previous.map((item, index) => index === row ? item.map((value, i) => i === cell ? text : value) : item)); setScreen("collection"); }
        else if (newAction) {
          const { id, ...action } = parseSettingsField(field, text) as Record<string, any>;
          if (typeof id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || id === "constructor" ||
              fields.some(f => f.path[1] === "actions" && f.path[2] === id)) throw Error("Enter an unused kebab-case action id");
          stage({ path: [...field.path, id], value: action });
          setScreen("fields");
        }
        else { const value = modelIndex === undefined ? text : matches[modelIndex]?.selector ?? text; if (field.type === "model" && !catalogSelectorAllowed(catalog, value)) { setError("Model is blocked by access policy"); return; } stage({ path: field.path, value: parseSettingsField(activeField, value) }); setScreen("fields"); }
        setError("");
      } catch (failure) { setError((failure as Error).message); }
      return;
    }
    if (multiline) {
      if (key.backspace) { if (cursor > 0) { const previous = cursor - ([...text.slice(0, cursor)].at(-1)?.length ?? 0); setText(value => value.slice(0, previous) + value.slice(cursor)); setCursor(previous); } }
      else if (key.delete) setText(value => value.slice(0, cursor) + value.slice(cursor + ((text.codePointAt(cursor) ?? 0) > 0xffff ? 2 : 1)));
      else if (!key.ctrl && !key.meta && input) { setText(value => value.slice(0, cursor) + input + value.slice(cursor)); setCursor(cursor + input.length); }
    } else if (key.backspace || key.delete) setText(value => value.slice(0, -1));
    else if (!key.ctrl && !key.meta && input) setText(value => value + input);
    setModelIndex(undefined);
  });
  const help = {
    scope: "g Migrate projects · o OpenSpec health · ↑↓ scopes · Enter open · m THIS MACHINE · i pinned evidence · Esc close",
    fields: "↑↓ field · Enter edit · d restore default · p preview · a separate approval/roles · n artifact/shared mapping · u Use connection (map) · Esc scopes",
    edit: multiline ? "Type/paste · arrows move · Enter newline · Ctrl+S stage · Esc cancel" : "Type value · ↑↓ choose · Enter stage · Esc cancel",
    artifact: "Enter artifact ID · Enter add · Esc cancel",
    cell: multiline ? "Type/paste · arrows move · Enter newline · Ctrl+S stage · Esc cancel" : "Type literal cell · Enter stage · Esc cancel",
    collection: "↑↓ row ←→ argument · Enter edit · n add row · a argument · x remove row · z argument · s stage · Esc cancel",
    preview: `↑↓ scroll · ${preview && editable && settingsPreviewConfirmable(preview.result) ? "Enter confirm exact preview · " : ""}Esc cancel`,
    evidence: "↑↓ scroll · Esc scopes",
    check: checkResult ? "↑↓ scroll · Esc fields · approval/assignment remain separate CLI steps" : "Enter run separate committed approval check · Esc cancel",
  };
  const footer = help[screen];
  const footerRows = Math.max(1, Math.ceil(footer.length / Math.max(1, columns - 2)));
  const capacity = framed ? dashboardLayout({ columns, rows, error: error || (snapshot.settings?.stale ? "stale" : document?.errors.join("; ") || target?.reason || "") }).capacity : Math.max(1, rows - 4 - footerRows);
  let lines: string[] = [];
  if (screen === "artifact") lines = [`Artifact ID: ${text}`];
  else if (screen === "scope") {
    lines = targets.map((item, index) => `${index === scopeIndex ? ">" : " "} ${item.kind === "coordination" ? `Feature ${item.selection.featureId}` : item.selection.componentId ?? "shared"} · ${item.selection.change ? `Change ${item.selection.change} · ` : ""}${item.kind} · ${item.path} ${item.editable && ["runner", "openspec", "planning-rules", "execution", "coordination", "metadata", "machine-map"].includes(item.kind) ? "" : `· ${item.reason ?? "Later phase"}`}`);
    if (!lines.length) lines = ["g Migrate projects", selectedStoreRoot ?? "No Store selected · use --store PATH", "--map PATH optional · m THIS MACHINE", "No settings inventory. Refresh; no project is initialized automatically."];
    const start = Math.max(0, scopeIndex - capacity + 1); lines = lines.slice(start, start + capacity);
  } else if (screen === "fields") {
    lines = fields.map((item, index) => {
      if (item.type === "lifecycle" && item.path.length === 2 && item.path[1] === "actions")
        return `${index === fieldIndex ? ">" : " "} ${item.label}`;
      const key = JSON.stringify(item.path), edit = draft[key];
      return `${index === fieldIndex ? ">" : " "} ${item.label}: ${edit ? edit.remove ? "restore default" : shown(edit.value) : shown(valueAt(document?.explicit, item.path))} · current effective ${shown(valueAt(document?.effective, item.path))}${item.reason ? ` · ${item.reason}` : ""}`;
    });
    const start = Math.max(0, fieldIndex - capacity + 1); lines = lines.slice(start, start + capacity);
  } else if (screen === "edit" || screen === "cell") {
    if (catalogOpen && field.type === "model") {
      const resultCapacity = Math.max(1, capacity - 1);
      const start = Math.max(0, (modelIndex ?? 0) - resultCapacity + 1);
      const results = matches.slice(start, start + resultCapacity).map((item, index) => `${start + index === modelIndex ? ">" : " "} ${item.selector}${item.label ? ` · ${item.label}` : ""}`);
      lines = [...(capacity > 1 ? [`Value: ${text}`] : []), ...(results.length ? results : ["No matches · enter a selector"])];
    } else if (multiline) {
      const display = text.slice(0, cursor) + "▏" + text.slice(cursor), parts = display.split("\n");
      const line = text.slice(0, cursor).split("\n").length - 1, start = Math.max(0, line - capacity + 1);
      lines = parts.slice(start, start + capacity).map(part => {
        const marker = part.indexOf("▏");
        if (!framed || marker < 0) return part.slice(Math.max(0, marker - columns + 4));
        const bodyWidth = Math.max(1, columns - 4), after = part.slice(marker + 1);
        const prefix = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(part.slice(0, marker))].map(item => item.segment);
        // Keep the cursor and nearby suffix inside the padded frame, including wide graphemes.
        const room = Math.max(0, bodyWidth - 1 - Math.min(stringWidth(after), Math.floor(bodyWidth / 2)));
        let used = 0, first = prefix.length;
        while (first > 0 && used + stringWidth(prefix[first - 1]) <= room) used += stringWidth(prefix[--first]);
        return prefix.slice(first).join("") + "▏" + after;
      });
    } else lines = [...(capacity > 1 ? [field.label] : []), `Value: ${text}`, ...(activeField.choices?.length ? [`Choices: ${activeField.choices.join(" · ")}`] : []), ...(activeField.reason ? [activeField.reason] : [])];
  } else if (screen === "collection") {
    lines = [field.label, ...collection.map((item, index) => `${index === row ? ">" : " "} ${item.map((value, i) => `${index === row && i === cell ? "[" : ""}${shown(value)}${index === row && i === cell ? "]" : ""}`).join("  ")}`)];
    const start = Math.max(0, row - capacity + 2); lines = lines.slice(start, start + capacity);
  } else if (screen === "preview" && preview) {
    const start = Math.min(offset, Math.max(0, previewLines.length - capacity));
    lines = previewLines.slice(start, start + capacity);
  } else if (screen === "evidence") {
    lines = ["Pinned imported settings · read-only evidence", "Future defaults do not replace approvals or assignments", ...snapshot.features.flatMap(feature => feature.state?.approval ? [`${feature.id} · pinned approval`, ...JSON.stringify(feature.state.approval, null, 2).split("\n")] : []), ...snapshot.assignments.flatMap(assignment => [`${assignment.id} · pinned assignment`, ...JSON.stringify(assignment.binding?.assignment ?? assignment, null, 2).split("\n")])];
    lines = lines.slice(Math.min(offset, Math.max(0, lines.length - capacity)), offset + capacity);
  } else if (screen === "check") {
    const content = checkResult ?? ["Separate approval check · may write tool files", "Runs OpenSpec discovery, validation and readiness commands via coordination approve --dry-run --json. No approval or assignment is recorded.", "Requires committed manifest/planning inputs and the current coordination HEAD. Changed inputs discard the result.", "Press Enter to run this check, or Escape to cancel."];
    const wrapped = content.flatMap(line => wrapDashboardText(line, Math.max(1, columns - (framed ? 6 : 1))));
    const start = Math.min(offset, Math.max(0, wrapped.length - capacity)); lines = wrapped.slice(start, start + capacity);
  }
  const refs = target?.references?.map(reference => `${reference.featureId}/${reference.componentId ?? "shared"}`).join(", ");
  if (migration) return <DashboardMigrationPanel location={{ store: selectedStoreRoot ?? "", map: snapshot.storeContext?.map ?? targets.find(item => item.selection.storeRoot === selectedStoreRoot && item.selection.mapPath)?.selection.mapPath ?? "" }} observationKey={snapshot.collectedAt} signal={signal} onClose={() => setMigration(false)} onSaved={onSaved} />;
  if (health) return <OpenSpecView snapshot={snapshot} signal={signal} target={targets[scopeIndex]} onClose={() => setHealth(false)} />;
  if (machine) return <DashboardConnectionsPanel framed={framed} root={snapshot.repository.root} signal={signal} onClose={() => setMachine(false)} onSaved={onSaved} />;
  if (framed) {
    const frame = dashboardFrame({ columns, rows,
      title: dashboardLayout({ columns, rows }).compact ? "[Store]" : dashboardViews.map(view => view === "Store" ? "[Store]" : view).join(" │ "),
      status: `Store settings · ${screen}${saving ? " · Saving; wait for publication" : busy ? " · Loading" : ""}`,
      filters: `${target?.path ?? selectedStoreRoot ?? "No Store selected · --store PATH"}${refs ? ` · ${refs}` : ""}`,
      error: error || (snapshot.settings?.stale ? "Stale settings inventory; refresh before saving" : document?.errors.join("; ") || target?.reason || ""),
      lines, footer: [
        screen === "scope" ? "g Migrate projects · o health · ↑↓ Enter · m machine" : screen === "fields" ? "↑↓ fields · Enter edit · Esc back" : screen === "preview" ? preview && editable && settingsPreviewConfirmable(preview.result) ? "↑↓ scroll · Enter save · Esc cancel" : "↑↓ scroll · Esc cancel" : screen === "edit" || screen === "cell" ? multiline ? "Arrows move · Ctrl+S stage · Esc back" : "Type · ↑↓ choose · Enter · Esc back" : screen === "collection" ? "↑↓ ←→ · Enter edit · s stage · Esc" : "↑↓ scroll · Esc back",
        screen === "scope" ? "←→ views · r refresh · q exit · m THIS MACHINE · i pinned evidence" : footer,
      ],
    });
    return <Box flexDirection="column" width={columns} height={rows}>{frame.map((line, index) => <Text key={index} wrap="truncate">{line}</Text>)}</Box>;
  }
  return <Box flexDirection="column" width={columns} height={rows}>
    <Text color="cyan" wrap="truncate">Store settings · {screen}{saving ? " · Saving; wait for publication" : busy ? " · Loading" : ""}</Text>
    <Text wrap="truncate">{target?.path ?? selectedStoreRoot ?? "Choose explicit scope"}{refs ? ` · ${refs}` : ""}</Text>
    <Text color="yellow" wrap="truncate">{safeText(error || (snapshot.settings?.stale ? "Stale settings inventory; refresh before saving" : document?.errors.join("; ") || target?.reason || (screen === "edit" && draft[JSON.stringify(field.path)]?.remove ? "Enter an explicit override; Esc keeps restore default" : catalogOpen ? notice || (field.type === "effort" ? activeField.reason ?? "Type an effort · discovered model restrictions apply" : "Type a selector · saved selectors remain valid") : "Future defaults · one file per save")))}</Text>
    {lines.slice(0, capacity).map((line, index) => <Text key={index} wrap="truncate">{safeText(line)}</Text>)}
    <Text color="green" wrap="wrap">{footer}</Text>
  </Box>;
}
