import type { PolicyHarness } from "./model-policy-types.js";
import React, { useEffect, useRef, useState } from "react";
import { Text, useInput, useWindowSize } from "ink";
import type { DashboardSnapshot } from "./dashboard-types.js";
import type { FeatureSettings } from "./feature.js";
import type { HarnessModelPolicy, ModelPolicy, PolicyDecision } from "./model-policy-types.js";
import type { SettingsEdit, SettingsPatch, SettingsPreview, PlanningProjectSelection } from "./settings-types.js";
import type { SettingsField } from "./dashboard-settings.js";
import type { ModelCatalog } from "./model-catalog.js";
import { samePath } from "./platform-paths.js";
import { resolvePlanningTaskChoice } from "./planning-choice.js";
import { dashboardFrame, dashboardLayout, wrapDashboardText } from "./dashboard-layout.js";
import { safeText } from "./dashboard-view.js";
import { runDashboardPlanning } from "./dashboard-action-runner.js";
import { conflictRevision } from "./dashboard-planning-reader.js";
import { conflictLines } from "./conflicts-cli.js";
import { planningScopes, type PlanningScope, type PlanningRequest } from "./dashboard-planning-transport.js";
import { executionTemplateView, emptyPlanningHarness, planningHarnessForForms, planningSections, planningPolicyFields, planningProfilePatch, planningChoiceAllowed, planningExplain, planningCapabilitySnapshot, planningDecisionKey, planningCatalogInputs } from "./dashboard-planning-forms.js";

type Row = { label: string; field?: SettingsField; value?: unknown; run?: () => void; readonly?: boolean };
type Choice = { harness: string; model: string; effort?: string; contextWindowTokens?: number; contextTier?: "default" | "long_context" };
type ScopedDraft = { policy?: HarnessModelPolicy; changed: string[]; execution: SettingsEdit[]; roles?: FeatureSettings };
const at = (object: any, path: string[]): any => path.reduce((value, part) => value?.[part], object);
const display = (value: unknown) => value === undefined ? "Inherit / unset" : value === null ? "Harness default" : Array.isArray(value) ? value.join(", ") || "(empty)" : String(value);
const decisionLines = (decision: PolicyDecision | undefined): string[] => decision ? [
  `Eligibility: ${decision.allowed ? "allowed" : "blocked"} · provider ${decision.verification} · ${decision.resolution}`,
  `Requested: ${display(decision.requested?.model)} · effort ${display(decision.requested?.effort)} · runtime context ${display(decision.requested?.contextWindowTokens)} · tier ${display(decision.requested?.contextTier)}`,
  `Effective: ${display(decision.effective?.model)} · effort ${display(decision.effective?.effort)} · runtime context ${display(decision.effective?.contextWindowTokens)} · tier ${display(decision.effective?.contextTier)}`,
  `Sources: ${Object.entries(decision.fieldSources).map(([k, v]) => `${k}: ${v}`).join(" · ")}`,
  `Rules: ${decision.matchingRuleIds.join(", ") || "none"}`,
  `Alternate allowed profiles: ${decision.admissibleProfiles.map(p => `${p.id} (${p.verification})`).join(", ") || "none"}`,
  ...decision.diagnostics.map(d => `${d.code}: ${d.message}`),
  ...(decision.recommendation ? [`Recommendation: ${decision.recommendation.profileId} · ${decision.recommendation.source} · ${decision.recommendation.verification}`] : []),
] : ["No selection decision yet. Choose a change and check policy."];

export function DashboardPlanningPage({ snapshot, selection, source, onNavigate, onClose, onQuit, onSaved, onReviewApproval, signal, runPlanning = runDashboardPlanning }: {
  snapshot: DashboardSnapshot; selection?: PlanningProjectSelection; source?: "current" | "pinned";
  onNavigate?(delta: number): void; onClose(): void; onQuit?(): void; onSaved(): void;
  onReviewApproval?(featureId: string, settings: FeatureSettings): void;
  signal: AbortSignal; runPlanning?: typeof runDashboardPlanning;
}) {
  const { columns, rows: height } = useWindowSize();
  const scopes = planningScopes(snapshot);
  const [scopeIndex, setScopeIndex] = useState(() => Math.max(0, scopes.findIndex(s => (!selection || JSON.stringify(s.selection) === JSON.stringify(selection)) && (!source || Boolean(s.pinned) === (source === "pinned")))));
  const scope = scopes[Math.min(scopeIndex, scopes.length - 1)];
  const [harness, setHarness] = useState<PolicyHarness>("codex");
  const projectIdentity = JSON.stringify([scope.selection, scope.pinned]);
  const identity = JSON.stringify([scope.selection, scope.pinned, harness]);
  const [drafts, setDrafts] = useState<Record<string, ScopedDraft>>({});
  const draft = drafts[identity] ?? { changed: [], execution: [] };
  const updateDraft = (fn: (d: ScopedDraft) => ScopedDraft) => setDrafts(previous => ({ ...previous, [identity]: fn(previous[identity] ?? { changed: [], execution: [] }) }));
  const [section, setSection] = useState(0), [index, setIndex] = useState(0), [offset, setOffset] = useState(0);
  const [policyEnvelope, setPolicyEnvelope] = useState<any>(), [guidance, setGuidance] = useState<any>(), [supplement, setSupplement] = useState<any>();
  const [catalogEvidence, setCatalogEvidence] = useState<Record<string, { catalog: ModelCatalog; capabilities: any }>>({});
  const [providerCapabilities, setProviderCapabilities] = useState<Record<string, any>>({});
  const [recommendations, setRecommendations] = useState<any>(), [change, setChange] = useState("");
  const [assignmentRows, setAssignmentRows] = useState<any[]>(), [assignmentHarness, setAssignmentHarness] = useState<string>();
  const [assignmentContext, setAssignmentContext] = useState<any>();
  const [roleSource, setRoleSource] = useState<string>("");
  const roleRows = recommendations?.roles ?? (assignmentContext?.roleScopes ?? []).flatMap((scope: any) => ["implementation", "review", "repair"].map(role => ({ role, source: scope.source })));
  const selectedRoleSource = roleSource || (roleRows.find((row: any) => row.source?.kind === "coordination-manifest") ? JSON.stringify(roleRows.find((row: any) => row.source?.kind === "coordination-manifest").source) : "");
  const taskIdentity = JSON.stringify([projectIdentity, change]);
  const roleIdentity = JSON.stringify([projectIdentity, change, selectedRoleSource]);
  const taskDraft = drafts[taskIdentity] ?? { changed: [], execution: [] };
  const roleDraftState = drafts[roleIdentity];
  const updateTaskDraft = (fn: (d: ScopedDraft) => ScopedDraft) => setDrafts(previous => ({ ...previous, [taskIdentity]: fn(previous[taskIdentity] ?? { changed: [], execution: [] }) }));
  const updateRoleDraft = (roles: FeatureSettings, role: string) => setDrafts(previous => ({
    ...previous, [roleIdentity]: { changed: [...new Set([...(previous[roleIdentity]?.changed ?? []), role])], execution: [], roles },
  }));
  const [canonicalDocuments, setCanonicalDocuments] = useState<Record<string, any>>({});
  const [selectedTasks, setSelectedTasks] = useState<string[]>([]), [filter, setFilter] = useState("");
  const [editor, setEditor] = useState<{ label: string; text: string; multiline?: boolean; choices?: string[]; commit(text: string): void }>();
  const [text, setText] = useState(""), [cursor, setCursor] = useState(0);
  const [notice, setNotice] = useState(""), [evidence, setEvidence] = useState<string[]>();
  const [preview, setPreview] = useState<{ result: SettingsPreview<PlanningProjectSelection>; request: PlanningRequest }>();
  const [template, setTemplate] = useState<{ lines: string[]; next?: string; proceed(): void }>();
  const [busy, setBusy] = useState(false), busyRef = useRef(false), generation = useRef(0);
  const decisions = useRef(new Map<string, PolicyDecision>());
  const sourceDigests = useRef(new Map<string, string>());
  const selectedSection = planningSections[section];
  const effectivePolicy = policyEnvelope?.policy as ModelPolicy | undefined;
  const explicitHarness = policyEnvelope?.document?.explicit?.harnesses?.[harness];
  const current = effectivePolicy?.harnesses[harness] ?? planningHarnessForForms(explicitHarness);
  const policy = draft.policy ?? current;
  const futurePolicy: ModelPolicy = { version: 1, harnesses: { ...effectivePolicy?.harnesses } };
  for (const agent of ["codex", "claude", "copilot"] as const) {
    const scoped = drafts[JSON.stringify([scope.selection, scope.pinned, agent])]?.policy;
    if (scoped) futurePolicy.harnesses[agent] = scoped;
  }
  const catalogInputs = planningCatalogInputs(assignmentContext);
  const evidenceKey = (agent: string) => JSON.stringify([projectIdentity, change, selectedRoleSource, agent, JSON.stringify(Object.entries(effectivePolicy?.harnesses ?? {}).map(([agent, value]) => [agent, value?.models.map(model => [model.selector, model.label, model.declaredContextWindowTokens]), value?.access, value?.profiles.map(profile => profile.model)])), catalogInputs]);
  const evidenceFor = (agent: string) => catalogEvidence[evidenceKey(agent)] ?? (providerCapabilities[JSON.stringify([projectIdentity, agent])] ? {
    capabilities: providerCapabilities[JSON.stringify([projectIdentity, agent])],
    catalog: { harness: agent, status: "unavailable" as const, exhaustive: false, entries: [], scope: projectIdentity, fetchedAt: "" },
  } : undefined);
  const catalog = evidenceFor(harness)?.catalog, capabilities = evidenceFor(harness)?.capabilities;
  const pinned = !!scope.pinned;
  const editable = !pinned && policyEnvelope?.document?.target?.editable === true;
  const readOnlyReason = pinned ? "Approved snapshot is inspect-only; choose the current canonical project for future settings" : policyEnvelope?.document?.target?.reason ?? "Set up the selected planning project before editing";
  const changes = [...new Set([
    ...snapshot.features.filter(f => f.origin === "local" && scope.selection.kind === "local").map(f => f.change).filter((v): v is string => !!v),
    ...snapshot.settings?.targets.filter(t => t.kind === "execution" && scope.selection.kind === "store" && t.selection.storeRoot === scope.selection.storeRoot && t.selection.componentId === scope.selection.componentId).map(t => t.selection.change).filter((v): v is string => !!v) ?? [],
    ...(scope.pinned ? [scope.pinned.change] : []),
  ])];
  const feature = snapshot.features.find(f => {
    if (f.change !== change || f.origin !== "local") return false;
    if (scope.pinned) return f.executionScope?.store === (scope.selection.kind === "store" ? scope.selection.storeRoot : undefined) && f.executionScope?.feature === scope.pinned.feature && f.executionScope?.component === scope.pinned.component && f.executionScope?.assignment === scope.pinned.assignment;
    return scope.selection.kind === "local" && !f.executionScope && samePath(scope.selection.root, snapshot.repository.root) && (!f.state?.planningRoot || samePath(f.state.planningRoot, scope.selection.root));
  });
  const tasks = assignmentRows?.map(row => {
    const runtime = snapshot.tasks.find(t => t.featureId === feature?.id && t.task.id === row.task.id);
    return { ...row, satisfied: runtime?.satisfied ?? row.satisfied, id: runtime?.id ?? `${identity}:${change}:${row.task.id}`, featureId: feature?.id ?? change, harness: assignmentHarness, attempts: runtime?.attempts ?? [] };
  }) ?? snapshot.tasks.filter(t => t.featureId === feature?.id);
  const configuredTaskHarness = assignmentRows ? assignmentHarness : tasks[0]?.harness;
  const agentEdit = taskDraft.execution.find(e => e.path.length === 1 && e.path[0] === "agent");
  const implementationHarness: string | undefined = agentEdit && !agentEdit.remove ? String(agentEdit.value) : configuredTaskHarness;
  const taskHarness: PolicyHarness | undefined = implementationHarness === "codex" || implementationHarness === "claude" || implementationHarness === "copilot" ? implementationHarness : undefined;
  const taskPolicy: HarnessModelPolicy = taskHarness ? futurePolicy.harnesses[taskHarness] ?? emptyPlanningHarness() : emptyPlanningHarness();
  const taskEvidence = taskHarness ? evidenceFor(taskHarness) : undefined;
  const taskAssignment = (task: any) => {
    const assignment = { ...task.assignment };
    for (const e of taskDraft.execution.filter(e => e.path[0] === "tasks" && e.path[1] === task.task.id)) { if (e.remove) delete assignment[e.path[2]]; else assignment[e.path[2]] = e.value; }
    return assignment;
  };
  const canonicalRoles = roleRows.filter((r: any) => r.source?.kind === "coordination-manifest" && JSON.stringify(r.source) === selectedRoleSource);
  const activeRoleSource = selectedRoleSource;
  const selectedScope = assignmentContext?.roleScopes?.find((entry: any) => JSON.stringify(entry.source) === selectedRoleSource);
  const canonicalSeed: any = { ...selectedScope?.settings };
  for (const row of canonicalRoles) {
    const saved = canonicalDocuments[row.source.featureId]?.explicit?.components?.[row.source.componentId]?.settings?.[row.role];
    if (saved) canonicalSeed[row.role] = saved;
  }
  const roleBaseline = roleSeed(scope.selection.kind === "store" ? canonicalSeed : feature?.state?.approval ?? assignmentContext?.roleScopes?.[0]?.settings, taskHarness ?? "");
  const roleDraft = structuredClone(roleDraftState?.roles ?? roleBaseline);
  if (agentEdit && taskHarness && roleDraft.implementation.harness !== taskHarness) roleDraft.implementation = { harness: taskHarness, model: "" };
  const implementationSource = JSON.stringify(roleDraft.implementation) !== JSON.stringify(roleBaseline.implementation) ? "role-draft"
    : scope.selection.kind === "store" ? selectedScope?.source.kind ?? (canonicalRoles.length ? "coordination-manifest" : "unconfigured")
      : feature?.state?.approval ? "feature-approval" : assignmentContext?.roleScopes?.[0]?.source.kind ?? "unconfigured";
  const taskEffortEvidence = (task: any) => {
    if (!taskHarness) return undefined;
    try {
      const resolved = resolvePlanningTaskChoice({ harness: taskHarness, assignment: taskAssignment(task), implementation: roleDraft.implementation, implementationSource, defaultModel: assignmentContext?.defaults?.[taskHarness] });
      return taskEvidence?.catalog.entries.find(entry => entry.selector === resolved.choice?.model);
    } catch {
      // Invalid drafts remain editable; they cannot establish model support.
      return undefined;
    }
  };
  const contextReason = (agent: string) => evidenceFor(agent)?.capabilities?.contextWindow?.status === "unsupported" ? evidenceFor(agent)!.capabilities.contextWindow.reason || `${agent} does not support runtime context overrides` : undefined;
  const active = pinned || !!feature?.state?.delegated || feature?.phase === "completed" || snapshot.sessions.some(s => s.featureId === feature?.id && ["preparing", "running", "launching", "manual"].includes(s.phase));
  const begin = (label: string, initial: unknown, commit: (text: string) => void, multiline = false, choices?: string[]) => { const value = initial === undefined ? "" : Array.isArray(initial) ? initial.join("\n") : String(initial); setEditor({ label, text: value, commit, multiline, choices }); setText(value); setCursor(value.length); setNotice(""); };
  const [scan, setScan] = useState<{ revision: string; signal: AbortSignal; lines: string[] }>();
  const revision = () => conflictRevision(snapshot, scope.selection, change);
  const visibleRevision = React.useMemo(() => evidence && evidence === scan?.lines ? revision() : undefined,
    [snapshot, projectIdentity, change, evidence, scan]);
  const perform = async (request: PlanningRequest, save = false, requestHarness = harness) => {
    if (busyRef.current || signal.aborted) return;
    const scanRevision = request.resource === "conflicts" ? revision() : undefined;
    busyRef.current = true; setBusy(true); const own = generation.current;
    try {
      const result = await runPlanning(snapshot.repository.root, scope, requestHarness, request, signal);
      if (generation.current !== own || signal.aborted) return;
      if (request.resource === "template") {
        const view = executionTemplateView(result, roleBaseline, Object.fromEntries(tasks.map(row => [row.task.id, row.assignment])));
        const lines = view.lines.map(line => safeText(line));
        setTemplate({ lines, next: view.next, proceed() {
          if (result.projectPatch.changes.length) void perform({ resource: "project", operation: "preview", patch: result.projectPatch });
          else if (result.manifestPatch?.changes.length) void perform({ resource: "coordination", operation: "preview", featureId: request.featureId, patch: result.manifestPatch });
          else if (view.canApprove && feature?.state && onReviewApproval) onReviewApproval(feature.id, result.settings);
          else setNotice("Manage this feature before requesting approval");
        } });
        setEvidence(lines); setOffset(0);
      } else if (scanRevision) {
        const lines = conflictLines(result).map(line => safeText(line));
        setScan({ revision: scanRevision, signal, lines });
        setEvidence(lines); setOffset(0);
      } else if (request.operation === "preview") { setPreview({ result, request }); setOffset(0); }
      else if (save) {
        setPreview(undefined); setEvidence(undefined);
        if (request.resource === "policy") updateDraft(d => ({ ...d, policy: undefined, changed: [] }));
        if (request.resource === "execution") updateTaskDraft(d => ({ ...d, execution: [] }));
        setNotice("Saved one file. Commit, repair affected drafts and renew approval separately. Running attempts retain pinned settings."); onSaved(); await load(own, true);
      } else if (request.resource === "catalog") { setCatalogEvidence(previous => ({ ...previous, [evidenceKey(requestHarness)]: { catalog: result.catalog, capabilities: result.capabilities } })); setProviderCapabilities(previous => ({ ...previous, [JSON.stringify([projectIdentity, requestHarness])]: result.capabilities })); }
      else if (request.resource === "recommendations") { setRecommendations(result); decisions.current.clear(); setEvidence(["Policy against change · affected task and role assignments (read-only)", ...result.tasks.flatMap((r: any) => [`Task ${r.task} · ${sourceLabel(r.source)}`, ...decisionLines(r)]), ...result.roles.flatMap((r: any) => [`Role ${r.role} · ${sourceLabel(r.source)}`, ...decisionLines(r)]), "Planning recommendation is advice only; it does not control this session", ...decisionLines(result.planning)]); setOffset(0); }
      else if (request.resource === "coordination") setEvidence(["Canonical role settings", ...Object.entries(result.explicit?.components ?? {}).flatMap(([id, c]: [string, any]) => [`Component ${id}`, ...Object.entries(c.settings ?? {}).map(([r, v]) => `${r}: ${JSON.stringify(v)}`)])]);
    } catch (error) { if (generation.current === own && !signal.aborted) { setNotice(safeText((error as Error).message)); if (request.operation === "apply") setPreview(undefined); } }
    finally { busyRef.current = false; setBusy(false); }
  };
  const load = async (own = generation.current, afterSave = false) => {
    const results = await Promise.allSettled([
      runPlanning(snapshot.repository.root, scope, harness, { resource: "policy" }, signal),
      runPlanning(snapshot.repository.root, scope, harness, { resource: "guidance" }, signal),
      pinned ? Promise.resolve(undefined) : runPlanning(snapshot.repository.root, scope, harness, { resource: "supplement" }, signal),
    ]);
    if (own !== generation.current || signal.aborted) return;
    if (results[0].status === "fulfilled") {
      const digest = results[0].value.document?.sourceDigest ?? results[0].value.modelPolicy?.digest ?? "absent";
      const previous = sourceDigests.current.get(identity);
      if (previous && previous !== digest && !afterSave) { setNotice("Persisted source changed; scoped drafts retained. Review a fresh preview; previous decisions discarded."); setEvidence(undefined); }
      sourceDigests.current.set(identity, digest); setPolicyEnvelope(results[0].value); if (previous !== digest) { decisions.current.clear(); setRecommendations(undefined); }
    }
    if (results[1].status === "fulfilled") setGuidance(results[1].value);
    if (results[2].status === "fulfilled") setSupplement(results[2].value);
    const errors = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    if (errors.length) setNotice(errors.map(r => safeText(r.reason?.message ?? r.reason)).join("; "));
  };
  useEffect(() => {
    const own = ++generation.current; setPolicyEnvelope(undefined); setGuidance(undefined); setSupplement(undefined); setRecommendations(undefined); decisions.current.clear(); setPreview(undefined); setEditor(undefined); setEvidence(undefined); setIndex(0); setOffset(0); setNotice(""); void load(own);
    return () => { generation.current++; };
  }, [identity, signal]);
  useEffect(() => { setChange(scope.pinned?.change ?? ""); setAssignmentRows(undefined); setAssignmentHarness(undefined); setAssignmentContext(undefined); setRoleSource(""); setCanonicalDocuments({}); setSelectedTasks([]); setFilter(""); }, [projectIdentity]);
  useEffect(() => { if (!busyRef.current) void load(); }, [snapshot.collectedAt]);
  useEffect(() => { setRoleSource(""); setAssignmentRows(undefined); setAssignmentContext(undefined); setCanonicalDocuments({}); setRecommendations(undefined); decisions.current.clear(); }, [projectIdentity, change]);
  useEffect(() => {
    if (!recommendations || scope.selection.kind !== "store" || pinned) return;
    let alive = true;
    const ids = [...new Set<string>(recommendations.roles.filter((r: any) => r.source?.kind === "coordination-manifest").map((r: any) => r.source.featureId))];
    void Promise.allSettled(ids.map(async id => {
      const document = await runPlanning(snapshot.repository.root, scope, harness, { resource: "coordination", featureId: id }, signal);
      if (alive) setCanonicalDocuments(previous => ({ ...previous, [id]: document }));
    }));
    return () => { alive = false; };
  }, [recommendations, identity]);
  useEffect(() => {
    if (pinned) return;
    let alive = true;
    void runPlanning(snapshot.repository.root, scope, harness, { resource: "assignments", change: change || undefined }, signal).then(result => {
      if (alive && !signal.aborted) {
        if (JSON.stringify(assignmentContext?.roleScopes) !== JSON.stringify(result.roleScopes)) setCanonicalDocuments({});
        const canonicalSource = result.roleScopes?.find((entry: any) => entry.source.kind === "coordination-manifest")?.source;
        if (canonicalSource) setRoleSource(current => current || JSON.stringify(canonicalSource));
        setAssignmentRows(result.tasks); setAssignmentHarness(result.harness); setAssignmentContext(result);
      }
    }).catch(error => { if (alive) setNotice(safeText(error.message)); });
    return () => { alive = false; };
  }, [projectIdentity, change, snapshot.collectedAt]);
  const stagePolicy = (path: string[], value: unknown, remove = false) => {
    if (!editable) { setNotice(readOnlyReason); return; }
    const next = structuredClone(policy) as any; let parent = next;
    for (const part of path.slice(0, -1)) parent = parent[part];
    if (remove) delete parent[path.at(-1)!]; else parent[path.at(-1)!] = value;
    updateDraft(d => ({ ...d, policy: next, changed: [...new Set([...d.changed, path[0]])] })); setPreview(undefined);
  };
  const stageExecution = (edits: SettingsEdit[]) => {
    if (active || !editable) { setNotice(active ? "Active, completed or pinned work is inspect-only; use the canonical coordinator after work is quiescent" : readOnlyReason); return; }
    if (edits.some(e => e.path[0] === "tasks" && tasks.some(t => t.task.id === e.path[1] && (t.task.completed || t.satisfied || t.attempts.at(-1)?.phase === "integrated")))) { setNotice("Satisfied/completed tasks are inspect-only; refresh unfinished selections"); return; }
    const switchedHarness = edits.find(e => e.path.length === 1 && e.path[0] === "agent" && !e.remove && e.value !== implementationHarness);
    if (switchedHarness) {
      const unfinished = tasks.filter(t => !t.task.completed && !t.satisfied && t.attempts.at(-1)?.phase !== "integrated");
      edits = [...edits, ...unfinished.flatMap(t => ["model", "effort", "contextWindowTokens", "contextTier"].map(field => ({ path: ["tasks", t.task.id, field], remove: true as const })))];
      const nextTypes = futurePolicy.harnesses[switchedHarness.value as PolicyHarness]?.taskTypes ?? [];
      edits.push(...unfinished.filter(t => taskAssignment(t).taskType && !nextTypes.some(type => type.id === taskAssignment(t).taskType)).map(t => ({ path: ["tasks", t.task.id, "taskType"], remove: true as const })));
      decisions.current.clear(); setSelectedTasks([]); setFilter("");
    }
    updateTaskDraft(d => ({ ...d, execution: [...d.execution.filter(old => !edits.some(e => JSON.stringify(e.path) === JSON.stringify(old.path))), ...edits] }));
  };
  const profileChoices = taskPolicy.profiles.map(p => p.id);
  const chooseProfile = (ids: string[]) => begin(`Apply complete profile tuple to selected unfinished tasks · ${taskHarness ?? "unknown harness"}`, "", id => { const p = taskPolicy.profiles.find(p => p.id === id); if (!p || !taskHarness) throw new Error("Choose a profile ID for the implementation harness"); if (!planningChoiceAllowed(futurePolicy, taskHarness, p.model)) throw new Error("Profile model is blocked by access policy"); if (p.contextWindowTokens && contextReason(taskHarness)) throw new Error(contextReason(taskHarness)); stageExecution(planningProfilePatch(ids, p, taskHarness).changes); }, false, profileChoices);
  const inspect = (lines: string[]) => { setEvidence(lines); setOffset(0); };
  const copilotCoverage = "Runner-requested parent settings only; effective model/effort/tier observations unavailable. Internal routing/subagents outside coverage. Explicit selection is plan-dependent: Free may offer only Fusion and override --model; catalog does not certify eligibility. Fusion routing/profile controls outside scope.";
  const rows: Row[] = [
    { label: `Project: ${scope.label} · ${scope.selection.kind === "local" ? scope.selection.root : scope.selection.storeRoot}`, run: () => { setScopeIndex((scopeIndex + 1) % scopes.length); } },
    { label: `Harness: ${harness} · Enter switches Codex / Claude Code / Copilot CLI`, run: () => setHarness(harness === "codex" ? "claude" : harness === "claude" ? "copilot" : "codex") },
    { label: `Source: ${pinned ? "approved snapshot (read-only)" : "current future defaults"} · Policy: ${policyEnvelope?.document?.errors?.length || policyEnvelope?.valid === false ? "needs attention" : policyEnvelope ? "valid" : "loading"}`, run: () => inspect([readOnlyReason, ...policyEnvelope?.document?.errors ?? [], `Policy source: ${policyEnvelope?.document?.target?.path ?? "immutable assignment modelPolicy snapshot"}`, `Digest: ${policyEnvelope?.document?.sourceDigest ?? policyEnvelope?.modelPolicy?.digest ?? "absent"}`]) },
    { label: `Summary: ${policy.models.length} configured models · ${policy.models.filter(m => !planningChoiceAllowed(futurePolicy, harness, m.selector)).length} blocked · ${policy.profiles.length} profiles · ${policy.rules.length} mapping rules · ${recommendations?.tasks?.filter((r: any) => r.resolution === "unresolved").length ?? "unknown"} unresolved assignments`, run: () => inspect([`Configured models ${policy.models.length}`, `Blocked models ${policy.models.filter(m => !planningChoiceAllowed(futurePolicy, harness, m.selector)).length}`, `Profiles ${policy.profiles.length}`, `Mapping rules ${policy.rules.length}`, "Use sections 1–5 to open controls; check a change to count unresolved assignments."]) },
    ...planningSections.map((name, i) => ({ label: `${section === i ? "●" : "○"} ${i + 1} ${name}`, run: () => { setSection(i); setIndex(9); } })),
  ];
  const action = (label: string, run: () => void, readonly = false) => rows.push({ label, run, readonly });
  if (selectedSection === "Rules") {
    action("Inspect ordered effective guidance · structured restrictions win", () => inspect(["Project guidance overrides conflicting bundled recommendations; enforced policy restrictions win.", ...guidance?.guidance?.documents?.flatMap((d: any) => [`${d.source ?? d.path ?? d.name} · ${d.scope ?? "current"} · revision ${d.version ?? "unknown"} · hash ${d.hash ?? "unknown"}`, d.content]) ?? ["Bundled guidance loading; no supplement configured."]]));
    action(`Edit project guidance · ${supplement?.target?.editable ? "active" : "no active supplement"}`, () => begin("Project supplement content", supplement?.explicit, content => { void perform({ resource: "supplement", operation: "preview", patch: { changes: [{ path: ["content"], value: content }] } }); }, true), pinned || !supplement?.target?.editable);
    action("Create retained supplement (save 1 of 2; does not activate)", () => begin("New project guidance (Ctrl+S previews creation)", "", content => { void perform({ resource: "supplement", operation: "preview", create: content }); }, true), !editable);
    action("Activate separately created supplement (save 2 of 2)", () => begin("Supplement relative path", `openspec/planning-rules/${harness}.md`, pointer => { void perform({ resource: "supplement", operation: "preview", pointer }); }), !editable);
    action("Restore bundled guidance · remove pointer, retain file", () => { void perform({ resource: "supplement", operation: "preview", pointer: null }); }, !editable);
    action("Inspect retained supplement and activation status", () => inspect([supplement?.target?.reason ?? "Configured active supplement", supplement?.target?.path ?? "No configured supplement", display(supplement?.explicit)]));
  }
  if (selectedSection === "Models") {
    action("Refresh discovered / configured / saved catalog (no inference)", () => { void perform({ resource: "catalog", change: change || undefined }); });
    if (harness === "copilot") action(copilotCoverage, () => inspect([copilotCoverage]));
    for (const entry of catalog?.entries ?? []) action(`${entry.selector} · ${entry.label ?? ""} · ${entry.provenance.join("/")} · ${planningChoiceAllowed(futurePolicy, harness, entry.selector) ? "allowed" : "BLOCKED"}`, () => inspect([`${entry.selector} · ${entry.providerLabel ?? ""}`, `Provenance: ${entry.provenance.join(", ")}`, `Declared capacity: ${entry.declaredContextWindowTokens ?? "unknown"} (metadata)`, `Discovered capacity: ${entry.discoveredContextWindowTokens ?? "unknown"}`, `Effort support: ${entry.effortSupport ?? "unknown"} · ${entry.efforts?.join(", ") ?? "unverified"} · default ${entry.defaultEffort ?? "unknown"}`, `Runtime context override: ${capabilities?.contextWindow?.status ?? "unknown"} · ${capabilities?.contextWindow?.reason ?? "No verified provider support"}`, `Runtime context tiers: ${entry.contextTiers?.join(", ") ?? "unverified"} · deployment ${capabilities?.contextTier?.status ?? "unknown"}`, `Observed model/effort/tier: unavailable unless retained provider evidence exists; declared capacity is metadata`, `Verification: ${catalog?.fetchedAt ?? "unknown"}`, planningChoiceAllowed(futurePolicy, harness, entry.selector) ? "Access allowed; provider verification remains separate" : "Blocked by exact allow/deny rules; inspectable but unavailable for execution"]));
    action("Add offline model", () => begin("Exact model selector", "", selector => { if (!selector.trim() || policy.models.some(m => m.selector === selector)) throw new Error("Enter a unique exact selector"); stagePolicy(["models"], [...policy.models, { selector, allowDefaultEffort: true }]); }), !editable);
  }
  if (selectedSection === "Profiles & mappings") {
    action("Add profile", () => begin("New profile ID", "", id => { if (!id || policy.profiles.some(p => p.id === id)) throw new Error("Enter a unique profile ID"); stagePolicy(["profiles"], [...policy.profiles, { id, model: policy.models[0]?.selector ?? "select-model" }]); }), !editable);
    action("Add task type", () => begin("New task type ID", "", id => { if (!id || policy.taskTypes.some(t => t.id === id)) throw new Error("Enter a unique task type ID"); stagePolicy(["taskTypes"], [...policy.taskTypes, { id }]); }), !editable);
    action("Add mapping rule", () => begin("New mapping rule ID", "", id => { if (!id || policy.rules.some(r => r.id === id)) throw new Error("Enter a unique rule ID"); stagePolicy(["rules"], [...policy.rules, { id, role: "implementation", allowedProfiles: policy.profiles.map(p => p.id) }]); }), !editable);
  }
  for (const field of planningPolicyFields(policy, selectedSection, harness)) rows.push({ label: field.label, field, value: at(policy, field.path), readonly: !editable, run: () => begin(field.label, at(policy, field.path), value => {
    if (field.type === "integer" && value && (!Number.isSafeInteger(Number(value)) || Number(value) < 1)) throw new Error("Enter a positive integer or blank for harness default");
    if (field.choices && !field.choices.includes(value)) throw new Error(`Choose ${field.choices.join(", ")}`);
    if (field.type === "boolean" && !["true", "false"].includes(value)) throw new Error("Choose true or false");
    if (!value && !["list", "boolean"].includes(field.type)) stagePolicy(field.path, undefined, true);
    else stagePolicy(field.path, field.type === "list" ? value.split(/\r?\n/).filter(Boolean) : field.type === "boolean" ? value === "true" : field.type === "integer" ? Number(value) : value);
  }, field.type === "list", field.choices ?? (field.type === "boolean" ? ["true", "false"] : undefined)) });
  if (selectedSection === "Models" || selectedSection === "Profiles & mappings") action("Delete selected collection row (references require explicit repair)", () => begin("Collection and exact ID: models/selector, profiles/id, taskTypes/id or rules/id", "", input => { const split = input.indexOf("/"), collection = input.slice(0, split), id = input.slice(split + 1); if (!["models", "profiles", "taskTypes", "rules"].includes(collection) || !id) throw new Error("Choose a named collection and exact row ID"); const values = (policy as any)[collection] as any[]; if (!values.some(v => (v.selector ?? v.id) === id)) throw new Error("Unknown row"); stagePolicy([collection], values.filter(v => (v.selector ?? v.id) !== id)); }), !editable);
  if (selectedSection === "Access") action("Inspect access help / conflicts", () => inspect(["Matching is exact, case-sensitive and harness-scoped. Deny wins over allow. An empty allowlist permits no selector.", ...policy.access.allow.filter(s => policy.access.deny.includes(s)).map(s => `Conflict: ${s} is denied despite allow entry`), "Unknown/offline models may be entered manually; metadata does not prove provider support."]));
  if (selectedSection === "Task & role assignments") {
    action(`Change: ${change || "none selected"}`, () => begin("Choose discovered change", change, name => { if (!changes.includes(name)) throw new Error("Choose a discovered change"); setChange(name); setRecommendations(undefined); decisions.current.clear(); setSelectedTasks([]); }, false, changes));
    if (!changes.length) action("No discovered changes/tasks · create an OpenSpec task list; navigation does not initialize projects", () => {});
    action(`Task type filter: ${filter || "all"}`, () => begin("Filter task type (blank = all)", filter, value => { if (value && !taskPolicy.taskTypes.some(t => t.id === value)) throw new Error("Choose a task type for the implementation harness"); setFilter(value); }, false, ["", ...taskPolicy.taskTypes.map(t => t.id)]));
    action(`Select all unfinished visible tasks (${selectedTasks.length} selected)`, () => setSelectedTasks(tasks.filter(t => !t.task.completed && !t.satisfied && (!filter || taskAssignment(t).taskType === filter)).map(t => t.task.id)), active);
    action("Bulk apply complete profile tuple · model + effort + context", () => { if (!selectedTasks.length) { setNotice("Select unfinished tasks first"); return; } chooseProfile(selectedTasks); }, active || !editable);
    action("Implementation harness (change-wide)", () => begin("Implementation harness for the entire change", taskHarness, value => { if (!["codex", "claude", "copilot"].includes(value)) throw new Error("Choose Codex, Claude or Copilot CLI for the entire change"); stageExecution([{ path: ["agent"], value }]); }, false, ["codex", "claude", "copilot"]), active || !editable);
    action(`Refresh implementation capability evidence · ${taskHarness ?? "unknown"}`, () => { if (taskHarness) void perform({ resource: "catalog", change }, false, taskHarness); }, !taskHarness);
    for (const task of tasks.filter(t => !filter || taskAssignment(t).taskType === filter)) {
      const readonly = active || task.task.completed || task.satisfied || task.attempts.at(-1)?.phase === "integrated";
      action(`${selectedTasks.includes(task.task.id) ? "[x]" : "[ ]"} ${task.task.id} ${task.task.description} · type ${taskAssignment(task).taskType ?? "unclassified"} ${readonly ? "· inspect-only" : ""}`, () => readonly ? inspect(["Completed/active/pinned task · retained values", ...decisionLines(recommendations?.tasks?.find((r: any) => r.task === task.task.id)), ...task.attempts.map((a: any) => `Attempt ${a.id} observed model: ${a.observedModel ?? "unavailable"} · effort ${a.observedEffort ?? "unavailable"} · tier ${a.observedContextTier ?? "unavailable"} · context: ${(a as any).observedContextWindowTokens ?? "unavailable"} · requested ${display(a.settings.contextWindowTokens)}`)]) : setSelectedTasks(ids => ids.includes(task.task.id) ? ids.filter(id => id !== task.task.id) : [...ids, task.task.id]));
      for (const key of ["taskType", "model", "effort", ...(taskHarness === "copilot" ? ["contextTier"] as const : ["contextWindowTokens"] as const), "dependsOn", "parallel"] as const) {
        const edit = taskDraft.execution.find(e => e.path[1] === task.task.id && e.path[2] === key);
        const value = edit ? edit.remove ? undefined : edit.value : task.assignment?.[key];
        action(`${task.task.id} · ${key}: ${display(value)}`, () => begin(`${task.task.id} ${key}${key === "effort" ? ` · model support: ${taskEffortEvidence(task)?.efforts?.join(", ") ?? "unverified"}` : ""} · :inherit removes override; :default clears effort/context`, value, input => {
          if (!taskHarness) throw new Error("Choose a supported implementation harness first");
          if (key === "model" && input && input !== ":inherit" && !planningChoiceAllowed(futurePolicy, taskHarness, input)) throw new Error("Model is blocked by access policy");
          if (key === "contextWindowTokens" && ![":inherit", ":default", ""].includes(input) && (!Number.isSafeInteger(Number(input)) || Number(input) < 1)) throw new Error("Enter positive runtime context tokens");
          if (key === "contextWindowTokens" && input && !input.startsWith(":") && contextReason(taskHarness)) throw new Error(contextReason(taskHarness));
          if (key === "taskType" && input && input !== ":inherit" && !taskPolicy.taskTypes.some(t => t.id === input)) throw new Error("Choose a task type for the implementation harness");
          if (key === "contextTier" && !["", ":inherit", ":default", "default", "long_context"].includes(input)) throw new Error("Choose default or long_context");
          if (key === "parallel" && !["true", "false", ":inherit", ""].includes(input)) throw new Error("Choose true or false");
          const assignment = taskAssignment(task), nextModel = input === ":inherit" || !input ? undefined : input;
          const resolvedModel = (model: string | undefined) => resolvePlanningTaskChoice({ harness: taskHarness, assignment: { ...assignment, model }, implementation: roleDraft.implementation, implementationSource, defaultModel: assignmentContext?.defaults?.[taskHarness] }).choice?.model;
          const modelChanged = key === "model" && resolvedModel(assignment.model) !== resolvedModel(nextModel);
          // The settings service clears unpatched dependent fields on raw model edits.
          const extra: SettingsEdit[] = modelChanged ? ["effort", "contextWindowTokens", "contextTier"].map(field => ({ path: ["tasks", task.task.id, field], remove: true as const }))
            : key === "model" && assignment.model !== nextModel ? ["effort", "contextWindowTokens", "contextTier"].filter(field => Object.hasOwn(assignment, field)).map(field => ({ path: ["tasks", task.task.id, field], value: assignment[field] })) : [];
          stageExecution([...extra, { path: ["tasks", task.task.id, key], ...(input === ":inherit" || !input ? { remove: true as const } : { value: input === ":default" ? null : key === "contextWindowTokens" ? Number(input) : key === "parallel" ? input === "true" : key === "dependsOn" ? input.split(/[,\n]/).map(v => v.trim()).filter(Boolean) : input }) }]);
        }, key === "dependsOn", key === "effort" && taskEffortEvidence(task)?.efforts !== undefined ? [":inherit", ":default", ...taskEffortEvidence(task)!.efforts!] : key === "contextTier" ? [":inherit", ":default", "default", "long_context"] : key === "parallel" ? ["true", "false", ":inherit"] : key === "taskType" ? ["", ...taskPolicy.taskTypes.map(t => t.id)] : key === "model" && taskHarness ? [...new Set([...(taskPolicy.models ?? []).map(m => m.selector), ...(taskEvidence?.catalog.entries ?? []).map(e => e.selector)])].filter(selector => planningChoiceAllowed(futurePolicy, taskHarness, selector)) : undefined), readonly || !editable);
      }
      action(`${task.task.id} · apply profile`, () => chooseProfile([task.task.id]), readonly || !editable);
      action(`${task.task.id} · explain selection`, () => {
        if (!taskHarness) { inspect(["Implementation harness is unresolved; choose it change-wide before explaining future task settings."]); return; }
        const assignment = taskAssignment(task);
        const historical = readonly ? feature?.state?.approval?.tasks[task.task.id] ?? task.attempts.at(-1)?.settings : undefined;
        const savedDecision = pinned ? recommendations?.tasks?.find((row: any) => row.task === task.task.id) : undefined;
        if (savedDecision) { inspect([`Task ${task.task.id} · retained assignment snapshot`, ...decisionLines(savedDecision)]); return; }
        const resolved = historical || pinned ? { choice: historical, fieldSources: { contextTier: historical?.contextTier === undefined ? "harness-default" : pinned ? "assignment-snapshot" : "feature-approval", model: pinned ? "assignment-snapshot" : "feature-approval", effort: pinned ? "assignment-snapshot" : "feature-approval", contextWindowTokens: pinned ? "assignment-snapshot" : "feature-approval" } }
          : resolvePlanningTaskChoice({ harness: taskHarness, assignment, implementation: roleDraft.implementation, implementationSource, defaultModel: assignmentContext?.defaults?.[taskHarness] });
        const choice = resolved.choice;
        const key = planningDecisionKey(scope.selection, taskHarness, JSON.stringify(futurePolicy), { feature: task.featureId, capabilities: planningCapabilitySnapshot(taskEvidence), source: selectedRoleSource, implementation: roleDraft.implementation, assignment }, task.task.id);
        const decision = decisions.current.get(key) ?? planningExplain(futurePolicy, taskHarness, "implementation", choice, assignment.taskType, "task", planningCapabilitySnapshot(taskEvidence)); decisions.current.set(key, decision);
        decision.fieldSources = resolved.fieldSources;
        inspect([`Task ${task.task.id} · ${taskHarness} · draft versus approved/runtime values`, ...decisionLines(decision), ...(contextReason(taskHarness) ? [`Runtime context support: ${contextReason(taskHarness)}`] : []), `Approved: ${JSON.stringify(feature?.state?.approval?.tasks[task.task.id] ?? null)}`, `Observed model/effort/tier: unavailable unless retained provider evidence exists. Runtime context is separate from declared capacity.`, ...(taskHarness === "copilot" ? [copilotCoverage] : [])]);
      });
    }
    if (scope.selection.kind === "store") action(`Canonical role source: ${activeRoleSource ? sourceLabel(JSON.parse(activeRoleSource)) : "check policy first"}`, () => {
      const refs = [...new Map(roleRows.filter((r: any) => r.source.kind === "coordination-manifest").map((r: any) => [sourceLabel(r.source), r.source])).entries()] as [string, any][];
      begin("Choose canonical Feature role source", activeRoleSource ? sourceLabel(JSON.parse(activeRoleSource)) : "", value => { const ref = refs.find(([label]) => label === value)?.[1]; if (!ref) throw new Error("Choose an observed canonical Feature source"); setRoleSource(JSON.stringify(ref)); }, false, refs.map(([label]) => label));
    });
    for (const role of ["implementation", "review", "repair"] as const) {
      const roleHarness = roleDraft[role].harness as PolicyHarness;
      const roleProfiles = futurePolicy.harnesses[roleHarness]?.profiles ?? [];
      action(`${role} · refresh capability evidence · ${roleHarness || "unknown"}`, () => { if (roleHarness === "codex" || roleHarness === "claude" || roleHarness === "copilot") void perform({ resource: "catalog", change: change || undefined }, false, roleHarness); }, !["codex", "claude", "copilot"].includes(roleHarness));
      action(`${role} · future role draft (approved values separate)`, () => inspect([scope.selection.kind === "local" ? "Local role draft remains unsaved until separate explicit plan approval." : "Canonical role draft requires a reviewed manifest save, commit and separate reapproval.", `Draft: ${JSON.stringify(roleDraft[role])}`, `Approved: ${JSON.stringify(feature?.state?.approval?.[role] ?? null)}`, ...(contextReason(roleHarness) ? [`Runtime context support: ${contextReason(roleHarness)}`] : []), ...decisionLines(planningExplain(futurePolicy, roleHarness, role, roleDraft[role], undefined, "role", planningCapabilitySnapshot(evidenceFor(roleHarness))))]));
      for (const key of ["harness", "model", "effort", ...(roleHarness === "copilot" ? ["contextTier"] as const : ["contextWindowTokens"] as const)] as const) action(`${role} · ${key}: ${display(roleDraft[role][key])}`, () => begin(`${role} ${key}${key === "effort" ? ` · model support: ${evidenceFor(roleHarness)?.catalog.entries.find(entry => entry.selector === roleDraft[role].model)?.efforts?.join(", ") ?? "unverified"}` : ""}${key === "contextWindowTokens" && contextReason(roleHarness) ? ` · ${contextReason(roleHarness)}` : ""}`, roleDraft[role][key], value => {
        if (role === "implementation" && key === "harness") { stageExecution([{ path: ["agent"], value }]); }
        if (key === "contextTier" && !["", "default", "long_context"].includes(value)) throw new Error("Choose default or long_context");
        if (key === "model" && value && !planningChoiceAllowed(futurePolicy, roleDraft[role].harness as PolicyHarness, value)) throw new Error("Model is blocked by policy");
        if (key === "contextWindowTokens" && value && (!Number.isSafeInteger(Number(value)) || Number(value) < 1)) throw new Error("Enter positive runtime context tokens");
        if (key === "contextWindowTokens" && value && contextReason(roleHarness)) throw new Error(contextReason(roleHarness));
        const next = structuredClone(roleDraft) as any; if (!value) delete next[role][key]; else next[role][key] = key === "contextWindowTokens" ? Number(value) : value;
        if (key === "model" && value !== roleDraft[role].model) { delete next[role].effort; delete next[role].contextWindowTokens; delete next[role].contextTier; }
        if (key === "harness" && value !== roleDraft[role].harness) { next[role].model = ""; delete next[role].effort; delete next[role].contextWindowTokens; delete next[role].contextTier; }
        updateRoleDraft(next, role);
      }, false, key === "effort" && evidenceFor(roleHarness)?.catalog.entries.find(entry => entry.selector === roleDraft[role].model)?.efforts !== undefined ? ["", ...evidenceFor(roleHarness)!.catalog.entries.find(entry => entry.selector === roleDraft[role].model)!.efforts!] : key === "contextTier" ? ["", "default", "long_context"] : key === "harness" ? ["codex", "claude", "copilot"] : key === "model" ? [...new Set([...(futurePolicy.harnesses[roleHarness]?.models ?? []).map(m => m.selector), ...(evidenceFor(roleHarness)?.catalog.entries ?? []).map(e => e.selector)])].filter(selector => planningChoiceAllowed(futurePolicy, roleHarness, selector)) : undefined), active || !editable);
      action(`${role} · apply complete profile tuple to future role draft`, () => begin(`${role} profile ID`, "", id => { const p = roleProfiles.find(p => p.id === id); if (!p || !planningChoiceAllowed(futurePolicy, roleHarness, p.model)) throw new Error("Choose an allowed profile for the selected role harness"); if (p.contextWindowTokens && contextReason(roleHarness)) throw new Error(contextReason(roleHarness)); const next = structuredClone(roleDraft); next[role] = { harness: roleDraft[role].harness, model: p.model, ...(p.effort ? { effort: p.effort } : {}), ...(p.contextWindowTokens ? { contextWindowTokens: p.contextWindowTokens } : {}), ...(p.contextTier !== undefined ? { contextTier: p.contextTier } : {}) }; updateRoleDraft(next, role); }, false, roleProfiles.map(p => p.id)), active || !editable);
    }
    if (scope.selection.kind === "local") action("Review plan approval separately (persists local role draft; explicitly approves)", () => { if (!feature?.state || !onReviewApproval) { setNotice("Adopt/set up a managed local Feature before reviewing plan approval"); return; } onReviewApproval(feature.id, roleDraft); }, active);
    if (scope.selection.kind === "store") {
      const references = roleRows.map((r: any) => r.source).filter((s: any) => s.kind === "coordination-manifest");
      const unique = [...new Map(references.map((r: any) => [JSON.stringify(r), r])).values()] as any[];
      for (const ref of unique.filter(ref => JSON.stringify(ref) === activeRoleSource)) action(`Save role draft to canonical ${ref.featureId}/${ref.componentId} (no approval)`, () => {
        const patch: SettingsPatch = { changes: (["implementation", "review", "repair"] as const).flatMap(role => (["harness", "model", "effort", "contextWindowTokens", "contextTier"] as const).map(key => ({ path: ["components", ref.componentId, "settings", role, key], ...(roleDraft[role][key] === undefined ? { remove: true as const } : { value: roleDraft[role][key] }) }))) };
        void perform({ resource: "coordination", operation: "preview", featureId: ref.featureId, patch });
      }, pinned || !editable || !canonicalDocuments[ref.featureId]?.target?.editable);
      if (!unique.length) action("Check policy to discover each canonical Feature role source", () => { void perform({ resource: "recommendations", change }); });
    }
    for (const row of [...recommendations?.tasks ?? [], ...recommendations?.roles ?? []]) action(`${row.task ? `Task ${row.task}` : `Role ${row.role}`} · ${sourceLabel(row.source)} · ${row.allowed ? "allowed" : "blocked"} · ${row.verification}`, () => inspect([sourceLabel(row.source), ...decisionLines(row)]));
    action("Planning role recommendation · ADVICE ONLY, does not control current session", () => inspect(["Planning recommendation is advice only; does not control the current session.", ...decisionLines(recommendations?.planning)]));
    if (change && !pinned) action("Select execution template · preview only", () => {
      if (assignmentContext?.templateError) { setNotice(safeText(assignmentContext.templateError)); return; }
      if (taskDraft.execution.length || ["codex", "claude", "copilot"].some(agent => drafts[JSON.stringify([scope.selection, scope.pinned, agent])]?.policy)) {
        setNotice("Resolve unsaved policy and task edits before selecting a template"); return;
      }
      const ref = selectedRoleSource && JSON.parse(selectedRoleSource);
      if (scope.selection.kind === "store" && !ref?.featureId) { setNotice("Choose a canonical role source first"); return; }
      begin("Execution template ID", "", profile => {
        const settings = Object.fromEntries((["implementation", "review", "repair"] as const)
          .filter(role => roleDraftState?.changed.includes(role))
          .map(role => [role, roleDraft[role]]));
        void perform({ resource: "template", profile, change, settings, featureId: ref?.featureId, componentId: ref?.componentId });
      }, false, assignmentContext?.templates);
    });
    action("Preview task assignment changes (save does not approve/launch)", () => { void perform({ resource: "execution", operation: "preview", change, patch: { changes: taskDraft.execution } }); }, active || !editable || !taskDraft.execution.length);
  }
  if (scope.selection.kind === "local")
    action("Scan planning conflicts", () => void perform({ resource: "conflicts", change }), !change);
  else if (!scope.pinned && !scope.selection.componentId && snapshot.storeContext && samePath(scope.selection.storeRoot, snapshot.storeContext.store)) {
    const map = snapshot.storeContext.map;
    for (const feature of snapshot.features) if (feature.coordination) {
      const featureId = feature.coordination.featureId;
      action("Scan planning conflicts · " + featureId, () => void perform({ resource: "conflicts", featureId, map }));
    }
  }
  action("Check policy against discovered change · affected tasks and roles", () => change ? void perform({ resource: "recommendations", change }) : begin("Choose change for policy check", "", value => { if (!changes.includes(value)) throw new Error("Choose a discovered change"); setChange(value); void perform({ resource: "recommendations", change: value }); }, false, changes));
  action(`Preview policy draft (${draft.changed.length} changed sections)`, () => {
    const explicit = policyEnvelope?.document?.explicit?.harnesses?.[harness];
    const patch: SettingsPatch = { changes: explicit ? draft.changed.map(name => ({ path: ["harnesses", harness, name], value: (policy as any)[name] })) : [{ path: ["harnesses", harness], value: policy }] };
    void perform({ resource: "policy", operation: "preview", patch });
  }, !editable || !draft.changed.length);
  action("Refresh persisted values (retain scoped drafts)", () => { void load(); });
  const row = rows[Math.min(index, rows.length - 1)];
  useInput((input, key) => {
    if (busyRef.current) return;
    if (editor) {
      if (key.escape) { setEditor(undefined); return; }
      if (key.ctrl && input === "s" || key.return && !editor.multiline) {
        try { editor.commit(text); setEditor(undefined); setNotice("Draft staged; preview and save are separate."); } catch (error) { setNotice((error as Error).message); } return;
      }
      if (editor.choices?.length && (key.upArrow || key.downArrow)) { const i = editor.choices.indexOf(text); const value = editor.choices[(i + (key.upArrow ? -1 : 1) + editor.choices.length) % editor.choices.length]; setText(value); setCursor(value.length); return; }
      if (key.leftArrow) { setCursor(c => Math.max(0, c - 1)); return; } if (key.rightArrow) { setCursor(c => Math.min(text.length, c + 1)); return; }
      if (key.ctrl && input === "u") { setText(""); setCursor(0); return; }
      if (key.backspace || key.delete) { if (cursor) { setText(t => t.slice(0, cursor - 1) + t.slice(cursor)); setCursor(c => c - 1); } return; }
      const added = key.return ? "\n" : !key.ctrl && !key.meta ? input : "";
      if (added) { setText(t => t.slice(0, cursor) + added + t.slice(cursor)); setCursor(c => c + added.length); } return;
    }
    if (preview || evidence) {
      if (template && template.lines === evidence && key.return && template.next) {
        setEvidence(undefined); setTemplate(undefined); setOffset(0); template.proceed(); return;
      }
      if (key.escape) { setTemplate(undefined); setPreview(undefined); setEvidence(undefined); setOffset(0); return; }
      if (key.upArrow || key.downArrow) { setOffset(n => Math.max(0, n + (key.upArrow ? -1 : 1))); return; }
      if (preview && key.return && preview.result.token && preview.result.changes?.length && !preview.result.impacts?.some(i => i.blockers.length)) void perform({ ...preview.request, operation: "apply", token: preview.result.token }, true);
      return;
    }
    if (key.escape) { onClose(); return; }
    if (key.leftArrow || key.rightArrow) { onNavigate?.(key.leftArrow ? -1 : 1); return; }
    if (input === "q") { onQuit?.(); return; }
    if (input === "r") { void load(); return; }
    if (input === "g") { setIndex(0); return; }
    if (/^[1-5]$/.test(input)) { setSection(Number(input) - 1); setIndex(9); return; }
    if (input === "s") { setScopeIndex((scopeIndex + 1) % scopes.length); return; }
    if (input === "h") { setHarness(harness === "codex" ? "claude" : harness === "claude" ? "copilot" : "codex"); return; }
    if (key.upArrow || key.downArrow) { setIndex(i => Math.max(0, Math.min(rows.length - 1, i + (key.upArrow ? -1 : 1)))); return; }
    if (key.return && row) { if (row.readonly) setNotice(readOnlyReason); else row.run?.(); }
  });
  const capacity = dashboardLayout({ columns, rows: height }).capacity;
  let content: string[];
  if (editor) content = [`${editor.label}`, "Ctrl+U clear · arrows choose/move · literal input (shortcuts disabled)", ...wrapDashboardText(text.slice(0, cursor) + "▌" + text.slice(cursor), Math.max(1, columns - 4))].slice(-capacity);
  else if (preview) content = ["REVIEW ONE FILE · Enter saves; no approval or launch", preview.result.target?.path ?? "", ...wrapDashboardText(preview.result.diff ?? "", Math.max(1, columns - 4)), ...preview.result.impacts?.flatMap(i => [`${i.featureId}/${i.componentId ?? ""} ${i.change} · commit/reapproval required`, ...i.blockers]) ?? [], ...preview.result.nextSteps ?? []].slice(offset, offset + capacity);
  else if (evidence && scan?.lines === evidence && (scan.signal !== signal || scan.revision !== visibleRevision))
    content = ["Stale conflict scan. Close and scan again to review current evidence."];
  else if (evidence) content = evidence.flatMap(line => wrapDashboardText(line, Math.max(1, columns - 4))).slice(offset, offset + capacity);
  else {
    const wrapped = rows.map((r, i) => wrapDashboardText(`${i === index ? ">" : " "} ${r.label}${r.field ? `: ${display(r.value)}` : ""}${r.readonly ? " [read-only]" : ""}`, Math.max(1, columns - 4)));
    const selectedStart = wrapped.slice(0, index).reduce((n, r) => n + r.length, 0);
    content = wrapped.flat().slice(Math.max(0, selectedStart - Math.floor(capacity / 3)), Math.max(0, selectedStart - Math.floor(capacity / 3)) + capacity);
  }
  return <Text>{dashboardFrame({ columns, rows: height, title: "[Planning] Planning & Models", status: `${scope.label} · ${harness} · ${pinned ? "PINNED inspect-only" : "current"}${busy ? " · saving/loading…" : ""}`, filters: editor ? editor.label : selectedSection, lines: notice ? [notice, ...content].slice(0, capacity) : content, footer: [editor ? editor.multiline ? "Type · Ctrl+S stage · Esc cancel" : "Type · ↑↓ choose · Enter stage · Esc" : preview ? "↑↓ scroll · Enter save · Esc cancel" : evidence ? template?.lines === evidence && template.next ? "Enter review · Esc cancel" : "↑↓ scroll · Esc back" : "↑↓ Enter · 1–5 sections · s scope · h harness", "←→ tabs · r persisted refresh · Esc back · q quit"] }).join("\n")}</Text>;
}
function sourceLabel(source: any): string { return source?.featureId ? `${source.kind} · ${source.featureId}/${source.componentId}${source.assignmentId ? `/${source.assignmentId}` : ""}` : source?.kind ?? "unconfigured"; }
function roleSeed(approval: any, harness: string): FeatureSettings {
  const seed = (saved: any): Choice => saved ? { harness: saved.harness ?? harness, model: saved.model, ...(saved.effort ? { effort: saved.effort } : {}), ...(saved.contextWindowTokens ? { contextWindowTokens: saved.contextWindowTokens } : {}), ...(saved.contextTier !== undefined ? { contextTier: saved.contextTier } : {}) } : { harness, model: "" };
  return { implementation: seed(approval?.implementation), review: seed(approval?.review), repair: seed(approval?.repair) };
}
