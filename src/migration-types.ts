/** Portable version 1 scope chosen by the maintainer. */
export interface SelectedRepository {
  repository: string;
  branch: string;
}

export interface Selection {
  version: 1;
  id: string;
  store: { id: string; repository: string; branch: string };
  components: Record<string, SelectedRepository>;
}

export interface Location {
  store: string;
  map: string;
}

export interface PlanInput extends Location {
  file: string;
}

export interface Lookup extends Location {
  id: string;
  component?: string;
}

/** Private local checkout observation. Paths do not cross portable record boundaries. */
export interface Checkout {
  root: string;
  common: string;
  repository: string;
  branch: string;
  head: string;
}

export type FindingSeverity = "blocker" | "warning" | "info";

export interface Finding {
  code: string;
  severity: FindingSeverity;
  phase: string;
  scope: string;
  component?: string;
  path?: string;
  destination?: string;
  sourceRepository?: string;
  originRevision?: string;
  handling?: string;
  remediation: string;
}

export interface Scope {
  selection: Selection;
  store?: Checkout;
  components: Record<string, Checkout>;
  mapPath: string;
  /** Identity captured by machineMapSource; keep it private to the local process. */
  mapIdentity: unknown;
  findings: Finding[];
  /** Original local inputs and approval state are process-private guard context. */
  input?: PlanInput;
  previewToken?: string;
  /** Action-specific read-only scope reproduction for scoped source operations. */
  refreshScope?: () => Scope;
}

export interface Blob {
  path: string;
  mode: string;
  bytes: Buffer;
  digest: string;
}

export interface Snapshot {
  checkout: Checkout;
  tree: string;
  blobs: Blob[];
  counts: InventoryCounts;
  findings: Finding[];
}

export interface Edit {
  path: string;
  before: Blob | null;
  after: Blob | null;
  reason: string;
}

export interface Projection {
  componentId: string;
  inventory: Inventory;
  edits: Edit[];
  findings: Finding[];
}

export type InventoryDisposition = "copy" | "rename" | "convert" | "generate" | "reuse";

export interface InventoryEntry {
  sourcePath: string | null;
  targetPath: string | null;
  sourceMode: string | null;
  targetMode: string | null;
  sourceBytes: number | null;
  targetBytes: number | null;
  sourceDigest: string | null;
  targetDigest: string | null;
  disposition: InventoryDisposition;
  reason: string;
}

export interface InventoryCounts {
  specs: number;
  active: number;
  archived: number;
  trackedFiles: number;
}

/** Canonical portable per-component import inventory. */
export interface Inventory {
  schemaVersion: 1;
  projectionVersion: 1;
  componentId: string;
  sourceRepository: string;
  sourceBranch: string;
  sourceCommit: string;
  sourceTree: string;
  destinationRoot: string;
  counts: InventoryCounts;
  entries: InventoryEntry[];
  conversionRuleIds: string[];
  priorWithdrawalDigest?: string;
}

/** Canonical portable import record. The published Store commit is intentionally absent. */
export interface Receipt {
  schemaVersion: 1;
  projectionVersion: 1;
  migrationId: string;
  storeId: string;
  storeRepository: string;
  storeBranch: string;
  previousStoreTip: string;
  components: Record<string, SelectedRepository>;
  sharedOutputs: InventoryEntry[];
  inventoryDigests: Record<string, string>;
  findings: Finding[];
  planDigest: string;
}

export type MigrationAction = "plan" | "import" | "verify" | "status" | "finalize" | "recover";

/** Private intent bound to the exact local checkout state observed in a preview. */
export interface Candidate {
  action: MigrationAction;
  id: string;
  component?: string;
  operationId: string;
  predecessor: string | null;
  target: Checkout;
  parent: string;
  expectedAbsentRef: string;
  edits: Edit[];
  findings: Finding[];
  receiptDigest: string;
  /** Process-private context for revalidating this candidate under migration locks. */
  guardScope?: Scope;
}

export interface FileSummary {
  path: string;
  beforeMode: string | null;
  afterMode: string | null;
  beforeBytes: number | null;
  afterBytes: number | null;
  beforeDigest: string | null;
  afterDigest: string | null;
  reason: string;
}

export interface RedactedDiff {
  path: string;
  text: string;
  truncated: boolean;
}

export interface Preview {
  files: FileSummary[];
  diffs: RedactedDiff[];
  observations: Observation[];
  migrationId?: string;
  findings?: Finding[];
  scope?: string[];
  observedHeads?: Record<string, string>;
  receiptDigest?: string;
  evidence?: {
    complete: boolean;
    inventories: Record<string, Inventory>;
    inventoryDigests: Record<string, string>;
    totals: InventoryCounts;
    receipt?: Receipt;
    unscannedScopes: Array<{ component: string; scope: "source" | "destination" }>;
  };
  token?: string;
  candidate?: Candidate;
}

export interface Observation {
  componentId: string;
  repository: string;
  branch: string;
  state: string;
  observedRevisions: Record<string, string>;
  findings: Finding[];
  nextActions: string[];
}

export interface Effect {
  repository: string;
  branch: string;
  head: string;
  ref?: string;
}

/** Closed version 1 command response. Serializers must select fields explicitly. */
export interface Result {
  version: 1;
  action: MigrationAction;
  migrationId: string;
  state: string;
  components: Record<string, Observation>;
  findings: Finding[];
  nextActions: string[];
  observedHeads: Record<string, string>;
  effects: Effect[];
  scope: string[];
  verifiedComponentIds: string[];
  operationId?: string;
  preview?: Preview;
  token?: string;
  receiptDigest?: string;
}

export interface Proof {
  receipt: Receipt;
  revision: string;
  verifiedComponentIds: string[];
  findings: Finding[];
}
