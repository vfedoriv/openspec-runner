import { presetHandoff } from "./openspec-settings.js";
import { shellCommand } from "./system.js";
import React, { useEffect, useRef, useState } from "react";
import { Box, Text, useInput, useWindowSize } from "ink";
import { dashboardFrame, dashboardLayout, wrapDashboardText } from "./dashboard-layout.js";
import { runDashboardPlanning } from "./dashboard-action-runner.js";
import { planningScopes, type PlanningScope } from "./dashboard-planning-transport.js";
import type { DashboardSnapshot } from "./dashboard-types.js";
import type { OpenSpecHealth } from "./openspec-health.js";
import type { SettingsTarget } from "./settings-types.js";

const clean = (value: string) => value.slice(0, 768).replace(/[\p{Cc}\p{Cf}]/gu, " ");
export function healthLines(health?: OpenSpecHealth) {
  return health?.rows.slice(0, 64).flatMap(row => [
    clean(`${row.status} · ${row.id} · ${row.summary}`), ...(row.fix ? [clean(row.fix)] : []),
  ]) ?? [];
}

export function presetReview(text: string, files: string[]) {
  const input = JSON.parse(text);
  if (!Array.isArray(input)) throw Error("Expected an argument list");
  const command = shellCommand(presetHandoff(input[0], input.slice(1)));
  if (command.length > 768) throw Error("Command too long to display");
  return { changedFiles: [], lines: [
    "Review only · run manually in the selected project", command,
    "May change config, collection files and multiple active changes. Check these paths:",
    ...files.map(clean), "Review git status and git diff, commit reviewed files, refresh health and renew affected approvals.",
  ] };
}

type Props = {
  health?: OpenSpecHealth; onRefresh(preview?: boolean): void; onClose(): void;
  scope?: string; onNext?(): void; onHistory?(): void; detail?: string[]; message?: string; stale?: boolean;
};
export function OpenSpecPanel({ health, onRefresh, onClose, scope, onNext, onHistory, detail, message, stale }: Props) {
  const { columns, rows } = useWindowSize();
  const [offset, setOffset] = useState(0);
  const [inputText, setInputText] = useState<string>();
  const [review, setReview] = useState<string[]>();
  const { capacity } = dashboardLayout({ columns, rows });
  const lines = inputText !== undefined ? [clean(inputText) + " ▏"] : [
    clean(scope ?? health?.selection ?? "No selection"),
    "Explicit inspection may populate caches or require credentials.",
    ...(review ?? [...(message ? [message] : []), ...(detail ?? healthLines(health))]),
  ].flatMap(line => wrapDashboardText(line, Math.max(1, columns - 6)));
  const end = Math.max(0, lines.length - capacity);
  useInput((input, key) => {
    if (inputText !== undefined) {
      if (key.escape) setInputText(undefined);
      else if (key.return) {
        try { setReview(presetReview(inputText, health?.files ?? []).lines); }
        catch { setReview(['Check argv: ["add","name","path"], ["update"] or ["extract","name","path"]']); }
        setInputText(undefined);
      } else if (key.backspace || key.delete) setInputText(inputText.slice(0, -1));
      else if (!key.ctrl && !key.meta) setInputText((inputText + input).slice(0, 768));
      return;
    }
    if (key.escape && review) { setReview(undefined); setOffset(0); }
    else if (key.escape) onClose();
    else if (key.upArrow || key.downArrow) setOffset(n => Math.min(end, Math.max(0, n + (key.upArrow ? -1 : 1))));
    else {
      setOffset(0);
      setReview(undefined);
      if (input === "p") setInputText("");
      if (input === "r" || input === "u") onRefresh(input === "u");
      if (input === "h") onHistory?.();
      if (key.tab) onNext?.();
    }
  });
  const frame = dashboardFrame({ columns, rows, title: "[OpenSpec health]",
    status: stale ? "STALE · refresh before review" : health ? "Cached observation · read only" : "Not refreshed",
    filters: inputText !== undefined ? 'Preset argv e.g. ["update"]' : clean(scope ?? health?.selection ?? ""),
    lines: inputText !== undefined ? wrapDashboardText(lines[0], Math.max(1, columns - 6)).slice(-capacity) : lines.slice(Math.min(offset, end)),
    footer: inputText !== undefined ? ["Enter review · Esc cancel", "Read only · never executed"] : ["r refresh · u update preview · Esc back", "p presets · Tab scope · h history · ↑↓"],
  });
  return <Box flexDirection="column">{frame.map((line, i) => <Text key={i} wrap="truncate">{line}</Text>)}</Box>;
}

type ViewProps = {
  snapshot: DashboardSnapshot; signal: AbortSignal; target?: SettingsTarget;
  onClose(): void; run?: typeof runDashboardPlanning;
};
type HealthChoice = { scope: PlanningScope; change?: string; featureId?: string };

export function openSpecChoices(snapshot: DashboardSnapshot): HealthChoice[] {
  const choices: HealthChoice[] = [];
  for (const scope of planningScopes(snapshot)) {
    const selection = scope.selection;
    if (scope.pinned) {
      const { feature, component, change } = scope.pinned;
      choices.push({ scope: { ...scope, label: `Current settings · assignment evidence ${feature}/${component}` }, change });
      continue;
    }
    if (selection.kind === "local") {
      const changes = [snapshot.setup?.scopedChange, ...snapshot.features.filter(f => !f.executionScope).map(f => f.change)];
      for (const change of new Set(changes)) if (change) choices.push({ scope, change });
    } else {
      const owners = new Map<string, HealthChoice>();
      for (const target of snapshot.settings?.targets ?? []) {
        const { storeRoot, componentId, change } = target.selection;
        if (storeRoot !== selection.storeRoot || componentId !== selection.componentId) continue;
        if (change) owners.set(change, { scope, change });
        for (const ref of target.references ?? []) {
          if (componentId) owners.set(ref.change, { scope, change: ref.change });
          else owners.set(JSON.stringify([ref.featureId, ref.change]), {
            scope: { ...scope, label: `Shared Store · ${ref.featureId}` }, change: ref.change, featureId: ref.featureId,
          });
        }
      }
      choices.push(...owners.values());
    }
    choices.push({ scope });
  }
  return choices;
}

export function OpenSpecView(props: ViewProps) {
  const { snapshot, target } = props;
  const choices = openSpecChoices(snapshot);
  const [index, setIndex] = useState(() => Math.max(0, choices.findIndex(({ scope, change, featureId }) =>
    scope.selection.kind === "store" && scope.selection.storeRoot === target?.selection.storeRoot &&
    scope.selection.componentId === target.selection.componentId && (!target.selection.featureId || target.selection.featureId === featureId) && (!target.selection.change || target.selection.change === change))));
  const selected = choices[index % choices.length];
  return <Observation key={JSON.stringify([snapshot.repository.root, snapshot.storeContext, selected])} {...props} {...selected}
    onNext={() => setIndex((index + 1) % choices.length)} />;
}

function Observation({ snapshot, signal, scope, change, featureId, onClose, onNext, run = runDashboardPlanning }: ViewProps & HealthChoice & {
  onNext(): void;
}) {
  const [health, setHealth] = useState<OpenSpecHealth>();
  const [message, setMessage] = useState("");
  const [detail, setDetail] = useState<string[]>();
  const controller = useRef<AbortController | undefined>(undefined);
  const cancel = () => controller.current?.abort();
  useEffect(() => {
    signal.addEventListener("abort", cancel);
    return () => { signal.removeEventListener("abort", cancel); cancel(); };
  }, [signal]);
  const request = async (history: boolean, updatePreview = false) => {
    cancel();
    if (signal.aborted) return;
    const current = controller.current = new AbortController();
    setMessage("Reading…"); setDetail(undefined);
    try {
      const value = await run(snapshot.repository.root, scope, "codex", {
        resource: history ? "history" : "health", change, featureId, head: health?.head, updatePreview,
      }, current.signal);
      if (current.signal.aborted) return;
      if (history) {
        const lines = value.operations.slice(0, 32).flatMap((op: any) => [
          clean(`${op.operationId} · ${op.pending?.state ?? "settled"}`),
          ...op.events.slice(-10).map((event: any) => clean(`${event.from} → ${event.to} · ${event.evidence ?? ""}`)),
        ]);
        setDetail(lines.length ? lines : ["No recorded operations"]);
      } else setHealth(value);
      setMessage("");
    } catch {
      if (!current.signal.aborted) setMessage("Read failed · check scope and connection, then refresh");
    }
  };
  const s = scope.selection;
  return <OpenSpecPanel health={health} detail={detail} message={message}
    scope={`${scope.label} · ${s.kind === "local" ? s.root : s.storeRoot} · ${change ?? "project"}`}
    stale={!!health && (!!message || snapshot.settings?.stale || Date.parse(snapshot.collectedAt) > health.generation)}
    onRefresh={preview => void request(false, preview)} onNext={onNext}
    onHistory={() => void request(true)} onClose={() => { cancel(); onClose(); }} />;
}
