import React, { useEffect, useRef, useState } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import { runDashboardConnections } from "./dashboard-action-runner.js";
import type { StoreConnectionOperation } from "./settings-types.js";
import type { StoreConnections, editStoreConnections } from "./store-connections.js";
import { dashboardViews, safeText } from "./dashboard-view.js";
import { dashboardFrame, dashboardLayout, wrapDashboardText } from "./dashboard-layout.js";

type Kind = StoreConnectionOperation["kind"];
type Draft = { id: string; path: string; remote: string; consent: boolean };
export function connectionFormOperation(kind: Kind, draft: Draft): StoreConnectionOperation {
  if (kind === "bind") return { kind, project: draft.id, path: draft.path };
  if (kind === "unbind") return { kind, project: draft.id };
  if (kind === "register") return { kind, path: draft.path, ...(draft.id ? { id: draft.id } : {}), createMetadata: draft.consent };
  if (kind === "setup") return { kind, id: draft.id, path: draft.path, ...(draft.remote ? { remote: draft.remote } : {}), initGit: draft.consent };
  return { kind, id: kind === "default-store" && !draft.id ? null : draft.id } as StoreConnectionOperation;
}
export function DashboardConnectionsPanel({ root, signal, onClose, onSaved, runConnections = runDashboardConnections, framed = false }: { framed?: boolean; root: string; signal: AbortSignal; onClose(): void; onSaved(): void; runConnections?: typeof runDashboardConnections }) {
  const { columns, rows } = useWindowSize();
  const [state, setState] = useState<StoreConnections>(), [kind, setKind] = useState<Kind>("register"), [draft, setDraft] = useState<Draft>({ id: "", path: "", remote: "", consent: false });
  const [field, setField] = useState(0), [editing, setEditing] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState("");
  const [preview, setPreview] = useState<{ operation: StoreConnectionOperation; result: ReturnType<typeof editStoreConnections> }>(), [result, setResult] = useState<string[]>();
  const [offset, setOffset] = useState(0);
  const generation = useRef(0), mounted = useRef(true);
  useEffect(() => () => { mounted.current = false; generation.current++; }, []);
  const request = async (operation?: StoreConnectionOperation, confirmation?: string) => {
    const current = ++generation.current; setBusy(true); setError("");
    try {
      const value = await runConnections(root, signal, operation, confirmation);
      if (!mounted.current || current !== generation.current) return;
      if (!operation) setState(value as StoreConnections);
      else if (confirmation === undefined) { setPreview({ operation, result: value as ReturnType<typeof editStoreConnections> }); setOffset(0); }
      else {
        const applied = value as ReturnType<typeof editStoreConnections> & { nextSteps?: string[]; stderr?: string; payload?: unknown; after?: StoreConnections };
        setPreview(undefined); setResult([applied.applied ? "Operation completed" : "Operation attempted; inspect partial effects", ...applied.effects, ...(applied.nextSteps ?? []), ...(applied.stderr ? [applied.stderr] : []), ...(applied.payload ? [JSON.stringify(applied.payload)] : [])]);
        if (applied.after) setState(applied.after);
        onSaved();
      }
    } catch (failure) { if (mounted.current && current === generation.current) { setError(String(failure)); setPreview(undefined); } }
    finally { if (mounted.current && current === generation.current) setBusy(false); }
  };
  useEffect(() => { setPreview(undefined); setResult(undefined); setState(undefined); setEditing(false); void request(); }, [root]);
  const fields: Array<keyof Draft | "kind"> = ["kind", "id", ...(["register", "setup", "bind"].includes(kind) ? ["path" as const] : []), ...(kind === "setup" ? ["remote" as const] : []), ...(["register", "setup"].includes(kind) ? ["consent" as const] : [])];
  const change = () => { setPreview(undefined); setResult(undefined); setOffset(0); };
  useInput((input, key) => {
    if (busy) return;
    if (preview || result) {
      if (key.escape) { setPreview(undefined); setResult(undefined); return; }
      if (key.upArrow || key.downArrow) setOffset(value => Math.max(0, value + (key.upArrow ? -1 : 1)));
      if (key.return && preview) void request(preview.operation, preview.result.token);
      return;
    }
    if (editing) {
      if (key.escape || key.return) { setEditing(false); return; }
      const name = fields[field] as "id" | "path" | "remote";
      if (key.backspace || key.delete) setDraft(value => ({ ...value, [name]: value[name].slice(0, -1) }));
      else if (!key.ctrl && !key.meta) setDraft(value => ({ ...value, [name]: value[name] + input }));
      change(); return;
    }
    if (key.escape) { onClose(); return; }
    if (input === "r") { void request(); return; }
    if (input === "p") { void request(connectionFormOperation(kind, draft)); return; }
    if (key.upArrow || key.downArrow) setField(value => Math.max(0, Math.min(fields.length - 1, value + (key.upArrow ? -1 : 1))));
    if (key.return) {
      const name = fields[field]; change();
      if (name === "kind") { const kinds: Kind[] = ["register", "setup", "unregister", "default-store", "bind", "unbind"]; setKind(kinds[(kinds.indexOf(kind) + 1) % kinds.length]); setDraft({ id: "", path: "", remote: "", consent: false }); setField(0); }
      else if (name === "consent") setDraft(value => ({ ...value, consent: !value.consent }));
      else setEditing(true);
    }
  });
  const lines = preview ? [...preview.result.command, ...preview.result.effects, "Enter confirms this exact preview; Escape discards"] : result ?? [
    `Registered: ${state?.stores.map(store => `${store.id} → ${store.root}`).join("; ") ?? "loading"}`,
    `Default Store: ${String(state?.config.defaultStore ?? "unset")}`,
    `Doctor: ${JSON.stringify(state?.doctor ?? {})}`,
    "Other global preferences: inspect only via openspec config list --json",
    ...fields.map((name, index) => `${index === field ? ">" : " "} ${name === "consent" ? kind === "register" ? "Create identity metadata if missing" : "Initialize Git + initial commit" : name === "id" && ["bind", "unbind"].includes(kind) ? "Project absolute path" : name === "id" && kind === "default-store" ? "Store ID (blank clears default)" : name}: ${name === "kind" ? kind : String(draft[name])}${editing && index === field ? " ▏" : ""}`),
    ...(kind === "unregister" ? ["Files remain on disk; default/references will not be repaired"] : []),
  ];
  const wrapped = lines.flatMap(line => wrapDashboardText(safeText(line), Math.max(1, columns - (framed ? 6 : 1))));
  const capacity = framed ? dashboardLayout({ columns, rows, error }).capacity : Math.max(1, rows - 4);
  const selectedLine = lines.slice(0, 4 + field).reduce((count, line) => count + wrapDashboardText(safeText(line), Math.max(1, columns - (framed ? 6 : 1))).length, 0);
  const start = preview || result ? Math.min(offset, Math.max(0, wrapped.length - capacity)) : Math.max(0, selectedLine - capacity + 1);
  if (framed) {
    const frame = dashboardFrame({ columns, rows, error,
      title: dashboardLayout({ columns, rows }).compact ? "[Store]" : dashboardViews.map(view => view === "Store" ? "[Store]" : view).join(" │ "),
      status: `THIS MACHINE · Store connections${busy ? " · Waiting for upstream operation" : ""}`,
      filters: "Independent machine registry · explicit preview before apply",
      lines: wrapped.slice(start, start + capacity),
      footer: [editing ? "Type value · Enter done · Esc done" : preview ? "↑↓ scroll · Enter apply · Esc back" : result ? "↑↓ scroll · Esc back" : "↑↓ fields · Enter · p preview · Esc", "Esc returns to Store scope · r refresh (form)"],
    });
    return <Box flexDirection="column" width={columns} height={rows}>{frame.map((line, index) => <Text key={index} wrap="truncate">{line}</Text>)}</Box>;
  }
  return <Box flexDirection="column" width={columns} height={rows}>
    <Text color="cyan">THIS MACHINE · Store connections{busy ? " · Waiting for upstream operation" : ""}</Text>
    <Text color="yellow">{safeText(error)}</Text>
    {wrapped.slice(start, start + capacity).map((line, index) => <Text key={index} wrap="truncate">{line}</Text>)}
    <Text color="green">{editing ? "Type value · Enter done · Esc done" : "↑↓ field/scroll · Enter edit/cycle/confirm · p preview · r refresh · Esc back"}</Text>
  </Box>;
}
