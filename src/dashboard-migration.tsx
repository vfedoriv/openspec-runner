import React, { useEffect, useRef, useState } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import { runDashboardMigration, type MigrationRequest } from "./dashboard-migration-transport.js";
import type { Location, Observation, Result } from "./migration-types.js";
import { safeText } from "./dashboard-view.js";
import { wrapDashboardText } from "./dashboard-layout.js";

export interface PanelState {
  ids: string[];
  observations: Record<string, Observation>;
  component?: string;
  generation: number;
  file: string;
  id: string;
  search: string;
  filter: string;
  request?: MigrationRequest;
  confirmation?: { request: MigrationRequest; token: string; generation: number };
  result?: Result;
  busy: boolean;
  uncertain: boolean;
  error: string;
}
export type PanelEvent =
  | { type: "select"; component?: string }
  | { type: "change"; field: "file" | "id" | "search" | "filter"; value: string }
  | { type: "invalidate" }
  | { type: "preview"; component?: string; request?: MigrationRequest }
  | { type: "result"; generation: number; result: Result }
  | { type: "error"; generation: number; message: string; mutation: boolean };
export function initialPanel(ids: string[] = []): PanelState {
  return { observations: {}, ids: [...ids].sort(), component: [...ids].sort()[0], generation: 0, file: "", id: "", search: "", filter: "", busy: false, uncertain: false, error: "" };
}
export function migrationView(state: PanelState, event: PanelEvent): PanelState {
  if (event.type === "result" || event.type === "error") {
    if (event.generation !== state.generation) return state;
    if (event.type === "error") return { ...state, busy: false, confirmation: undefined, uncertain: state.uncertain || event.mutation, error: event.message };
    const result = event.result, request = state.request;
    const ids = request?.action === "plan" ? Object.keys(result.components).sort() : [...new Set([...state.ids, ...Object.keys(result.components), ...(request?.action === "verify" ? result.scope : [])])].sort();
    const matches = request && result.action === request.action && (!("id" in request) || result.migrationId === request.id) &&
      (!("component" in request) || !request.component || result.scope.length === 1 && result.scope[0] === request.component && state.component === request.component);
    if (!matches) return { ...state, busy: false, confirmation: undefined, error: "Response does not match current action" };
    const preview = request && (request.action === "plan" || "dryRun" in request && request.dryRun);
    const resolved = (request?.action === "status" && !request.component && !["uncertain", "unobserved", "unassessed"].includes(result.state) || request?.action === "recover" && "confirm" in request && ["abandoned", "import_prepared", "cleanup_prepared"].includes(result.state)) && !result.findings.some(f => f.severity === "blocker");
    return { ...state, ids, observations: request?.action === "plan" ? { ...result.components } : { ...state.observations, ...result.components }, id: result.migrationId, component: state.component && ids.includes(state.component) ? state.component : ids[0], result, busy: false, error: "", uncertain: state.uncertain && !resolved,
      confirmation: preview && result.token && !result.findings.some(f => f.severity === "blocker") ? { request: { ...request }, token: result.token, generation: state.generation } : undefined };
  }
  const next = { ...state, generation: state.generation + 1, confirmation: undefined, busy: false, error: "" };
  if (event.type === "select") return { ...next, component: event.component };
  if (event.type === "change") return { ...next, [event.field]: event.value, ...(event.field === "file" || event.field === "id" ? { ids: [], observations: {}, component: undefined, result: undefined } : {}) };
  if (event.type === "preview") return { ...next, component: event.component ?? state.component, request: event.request, busy: true };
  return next;
}
export interface MigrationPanelProps {
  location: Location;
  signal: AbortSignal;
  onClose(): void;
  onSaved(): void;
  run?: typeof runDashboardMigration;
  observationKey?: string;
}
export function DashboardMigrationPanel({ location, signal, onClose, onSaved, run = runDashboardMigration, observationKey }: MigrationPanelProps): React.ReactElement {
  const [state, setState] = useState(initialPanel);
  const live = useRef(state); live.current = state;
  const controller = useRef<AbortController | undefined>(undefined);
  const mutationInFlight = useRef(false);
  const [editing, setEditing] = useState<"file" | "id" | "search" | "operation" | "reviewRef" | "supersede">();
  const [text, setText] = useState("");
  const [operation, setOperation] = useState(""), [reviewRef, setReviewRef] = useState(""), [supersede, setSupersede] = useState("");
  const [details, setDetails] = useState(false), [offset, setOffset] = useState(0), [help, setHelp] = useState(false);
  const { columns, rows } = useWindowSize();
  const invalidate = () => {
    controller.current?.abort();
    setState(s => ({ ...migrationView(s, { type: "invalidate" }), busy: mutationInFlight.current, uncertain: s.uncertain || Boolean(s.busy && s.request && "confirm" in s.request) }));
  };
  useEffect(() => {
    invalidate();
    const abort = () => { controller.current?.abort(); setState(s => migrationView(s, { type: "invalidate" })); };
    signal.addEventListener("abort", abort);
    return () => { controller.current?.abort(); signal.removeEventListener("abort", abort); };
  }, [location.store, location.map, signal, observationKey]);
  const visible = state.ids.filter(id => id.toLowerCase().includes(state.search.toLowerCase()) && (!state.filter || state.observations[id]?.state === state.filter));
  async function execute(request: MigrationRequest): Promise<void> {
    if (!location.store || !location.map) { setState(s => ({ ...s, error: "Set explicit --store PATH and --map FILE; use THIS MACHINE to connect" })); return; }
    const mutation = "confirm" in request;
    if (mutationInFlight.current || live.current.busy || mutation && live.current.uncertain && request.action !== "recover") return;
    controller.current?.abort(); const child = new AbortController(); controller.current = child;
    mutationInFlight.current = mutation;
    const start = migrationView(live.current, { type: "preview", request }); live.current = start; setState(start); setOffset(0); setDetails(true); setHelp(false);
    try {
      const result = await run({ ...location }, { ...request }, child.signal);
      if (child.signal.aborted) return;
      setState(s => migrationView(s, { type: "result", generation: start.generation, result }));
      if (mutation) onSaved();
    } catch (error) {
      if (!child.signal.aborted) setState(s => migrationView(s, { type: "error", generation: start.generation, mutation, message: String(error) + (mutation ? " Outcome unknown; inspect status or recovery. No retry." : "") }));
    } finally {
      if (mutation) {
        mutationInFlight.current = false;
        if (child.signal.aborted) setState(s => ({ ...s, busy: false, uncertain: true, confirmation: undefined, error: "Outcome unknown; inspect status or recovery before writing" }));
      }
    }
  }
  useInput((input, key) => {
    if (signal.aborted) return;
    if (key.escape) {
      const mutation = live.current.busy && live.current.request && "confirm" in live.current.request;
      invalidate(); if (mutation) setState(s => ({ ...s, uncertain: true, error: "Outcome unknown; inspect status or recovery before writing" }));
      if (editing) setEditing(undefined); else if (details || help || state.busy) { setDetails(false); setHelp(false); } else onClose();
      return;
    }
    if (state.busy) return;
    if (editing) {
      if (key.return) {
        if (editing === "operation") setOperation(text);
        else if (editing === "reviewRef") setReviewRef(text);
        else if (editing === "supersede") setSupersede(text);
        else setState(s => migrationView(s, { type: "change", field: editing, value: text }));
        setEditing(undefined); setOffset(0); return;
      }
      if (key.backspace || key.delete) setText(t => t.slice(0, -1)); else if (!key.ctrl && !key.meta) setText(t => t + input);
      return;
    }
    if (["f", "i", "/", "o", "r", "s"].includes(input)) {
      invalidate(); const field = ({ f: "file", i: "id", "/": "search", o: "operation", r: "reviewRef", s: "supersede" } as const)[input as "f" | "i" | "/" | "o" | "r" | "s"];
      setEditing(field); setText(field === "operation" ? operation : field === "reviewRef" ? reviewRef : field === "supersede" ? supersede : state[field]); return;
    }
    if (input === "?" || input === "l") { invalidate(); setHelp(input === "?"); setDetails(input === "l"); setOffset(0); return; }
    if (key.upArrow || key.downArrow || key.leftArrow || key.rightArrow) {
      invalidate();
      if (details || help) setOffset(o => Math.max(0, o + (key.upArrow || key.leftArrow ? -1 : 1)));
      else {
        const delta = key.leftArrow || key.rightArrow ? Math.max(1, rows - 6) : 1;
        const index = Math.max(0, visible.indexOf(state.component ?? ""));
        setState(s => migrationView(s, { type: "select", component: visible[Math.max(0, Math.min(visible.length - 1, index + (key.upArrow || key.leftArrow ? -delta : delta)))] }));
      } return;
    }
    if (input === "t") { invalidate(); const filters = ["", ...new Set(Object.values(state.observations).map(c => c.state).sort())]; setState(s => migrationView(s, { type: "change", field: "filter", value: filters[(filters.indexOf(s.filter) + 1) % filters.length] })); return; }
    if (key.return) {
      const approval = state.confirmation;
      if (!approval || approval.generation !== state.generation || state.uncertain && approval.request.action !== "recover") return;
      const original = approval.request;
      if (original.action === "plan") void execute({ action: "import", file: original.file, confirm: approval.token });
      else if (original.action === "finalize" && visible.includes(original.component) && state.component === original.component || original.action === "recover") {
        const { dryRun: _dryRun, ...fields } = original;
        void execute({ ...fields, confirm: approval.token } as MigrationRequest);
      }
      return;
    }
    if (input === "p" && state.file) { void execute({ action: "plan", file: state.file }); return; }
    if (!state.id) { setState(s => ({ ...s, error: "f: selection file then p: plan; or i: existing migration ID" })); return; }
    const id = state.id, component = state.component && visible.includes(state.component) ? state.component : undefined;
    if (input === "x") void execute({ action: "status", id });
    if (input === "v") void execute({ action: "verify", id });
    if (input === "d") void execute({ action: "verify", id, delivery: true, ...(component ? { component } : {}) });
    if (input === "e") void execute({ action: "verify", id, candidate: true });
    if (input === "w" && component && reviewRef) void execute({ action: "verify", id, component, reviewRef });
    if (input === "c" && component) void execute({ action: "finalize", id, component, dryRun: true, ...(supersede ? { supersede } : {}) });
    if ((input === "k" || input === "b") && operation) void execute({ action: "recover", id, operation, dryRun: true, ...(input === "b" ? { abandon: true } : {}) });
  });
  const result = state.result;
  const helpLines = ["f selection file · i existing migration ID", "p preview entire selection · Enter confirm", "x status · v verify Store · e candidate", "d delivery verification (highlighted component)", "r review ref · w verify highlighted review ref", "c preview cleanup of visible highlighted ID", "s superseded operation ID (optional for cleanup)", "o operation ID · k recovery preview · b abandon preview", "/ search · t state filter · arrows/pages navigate", "l findings/diffs/targets · arrows scroll · Esc list", "Filtering never edits membership. Edit the selection file and refresh p.", "Each navigation cancels confirmation. Read all details, then refresh preview before Enter.", "Prepared refs are local review branches; delivery and planning freeze remain your responsibility.", "Oversized output: use store migrate CLI. No automatic retries."];
  const detailLines = result ? [
    ...(state.error ? [state.error] : []),
    `${result.action} · ${result.state} · ${result.migrationId}`,
    `Prepared refs: ${result.effects.filter(e => e.ref).length} · delivered cleanup IDs: ${Object.values(result.components).filter(c => c.state === "transitioned").map(c => c.componentId).join(", ") || "none"}`,
    `Verified IDs (${state.request?.action === "verify" && state.request.candidate ? "candidate" : state.request?.action === "verify" && state.request.delivery ? "delivered cleanup" : "reported scope"}): ${result.verifiedComponentIds.join(", ") || "none"}`,
    ...result.effects.map(e => `Target ${e.repository} ${e.branch} ${e.ref ?? ""} @ ${e.head}`),
    ...Object.values(result.components).flatMap(c => [`${c.componentId}: ${c.state} · ${c.repository} ${c.branch}`, ...Object.entries(c.observedRevisions).map(([name, rev]) => `${name}: ${rev}`), ...c.findings.map(f => `${f.severity} ${f.code} ${f.path ?? ""}: ${f.remediation}`), ...c.nextActions]),
    ...result.findings.map(f => `${f.severity} ${f.code} ${f.component ?? ""} ${f.path ?? ""}: ${f.remediation}`),
    ...result.preview?.files.map(f => `${f.path}: ${f.reason} (${f.beforeBytes ?? "absent"} → ${f.afterBytes ?? "absent"})`) ?? [],
    ...result.preview?.diffs.flatMap(d => [d.path, d.text, ...(d.truncated ? ["Diff truncated; inspect complete CLI output before confirmation"] : [])]) ?? [],
    ...result.nextActions,
  ] : ["No observation yet. Choose a selection file or existing migration ID; commands run only on explicit keys."];
  const capacity = Math.max(1, rows - 6);
  const index = Math.max(0, visible.indexOf(state.component ?? ""));
  const page = Math.floor(index / capacity), list = visible.slice(page * capacity, (page + 1) * capacity).map(id => `${id === state.component ? ">" : " "} ${id} · ${state.observations[id]?.state ?? "unobserved"}`);
  const content = (help ? helpLines : details ? detailLines : list.length ? list : ["f selection file · p preview; i migration ID · x status", "? all keys · no passive migration reads"])
    .flatMap(line => wrapDashboardText(safeText(line), Math.max(1, columns - 1)));
  const start = Math.min(offset, Math.max(0, content.length - capacity));
  return <Box flexDirection="column" width={columns} height={rows}>
    <Text wrap="truncate">Migrate projects{state.busy ? " · Running" : ""}</Text>
    <Text wrap="truncate">{safeText(`Selected ${state.ids.length} · mapped ${Object.values(state.observations).filter(c => Boolean(c.observedRevisions.source)).length} · observed ${Object.values(state.observations).filter(c => c.state !== "unobserved").length}`)}</Text>
    <Text wrap="truncate">{safeText(editing ? `${editing}: ${text}▏` : `page ${page + 1} · ${state.id || state.file || location.store || "Explicit Store required"} · search ${state.search} · filter ${state.filter || "all"}`)}</Text>
    <Text color="yellow" wrap="truncate">{safeText(state.error || (!location.store || !location.map ? "Connect --store PATH --map FILE via THIS MACHINE" : state.uncertain ? "Outcome unknown; x status or recovery required" : state.confirmation ? "Exact preview ready · Enter confirm · navigation cancels" : "Selection file controls membership · ? help"))}</Text>
    {content.slice(start, start + capacity).map((line, i) => <Text key={i} wrap="truncate">{line}</Text>)}
    <Text wrap="truncate">{editing ? "Type · Enter accept · Esc cancel" : "f file · i ID · p plan · x status · ? keys"}</Text>
    <Text wrap="truncate">{details || help ? "↑↓ scroll · Esc list · Enter confirm" : "↑↓ IDs · ←→ pages · l details · Esc close"}</Text>
  </Box>;
}
