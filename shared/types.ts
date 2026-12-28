// Общие типы клиента и сервера. Деньги — целые микро-доллары (1 USD = 1_000_000).

export type Locale = 'ru' | 'en';
export type ModelSource = 'platform' | 'byok' | 'local' | 'builtin';
export type RunStatus =
  | 'queued'
  | 'preparing'
  | 'running'
  | 'awaiting_approval'
  | 'pausing'
  | 'paused'
  | 'cancelling'
  | 'cancelled'
  | 'succeeded'
  | 'failed'
  | 'limit_reached';

export const ACTIVE_RUN_STATUSES: RunStatus[] = [
  'queued',
  'preparing',
  'running',
  'awaiting_approval',
  'pausing',
  'paused',
  'cancelling',
];

export interface AccountDTO {
  testAdapters?:boolean;
  id: string;
  email: string;
  name: string;
  plan: 'free' | 'plus' | 'pro';
  locale: Locale;
  balanceMicros: number;
  spendLimitMicros: number;
  isLocal: boolean;
  notifyEmail: boolean;
  notifyPush: boolean;
  createdAt: string;
}

export interface ModelPricing {
  requestMicros?: number;
  freeRoute?: boolean;
  inputPerMillionMicros: number | null;
  outputPerMillionMicros: number | null;
  source: string;
  updatedAt: string;
  note?: string;
}

export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  streaming: boolean;
  contextWindow: number | null;
  maxOutputTokens: number | null;
}

export interface ModelDescriptor {
  id: string;
  provider: string;
  providerLabel: string;
  family: string;
  label: string;
  source: 'cloud' | 'local';
  available: boolean;
  availabilityNote?: string;
  keyConfigured?: boolean;
  capabilities: ModelCapabilities;
  pricing: ModelPricing;
  description?: string;
  /** Встроенный демо-ответчик: не языковая модель и не вызывает внешние API. */
  builtin?: boolean;
  /** Можно ли выбрать модель для чата в этой сборке. */
  chatRoutable?: boolean;
  /** Для облачных моделей: свои ключи и/или оплата с баланса workspace. */
  modes?: { byok: boolean; balance: boolean; serverKeyConfigured: boolean };
  local?: {
    runtime: 'lmstudio' | 'ollama';
    format?: string;
    quantization?: string;
    sizeBytes?: number | null;
    loaded?: boolean | null;
    deviceId?: string;
    deviceName?: string;
    memoryBytes?: number | null;
    estimatedFit?: 'fits' | 'tight' | 'too_large' | 'unknown';
  };
}

export interface LocalRuntimeStatus {
  runtime: 'lmstudio' | 'ollama';
  label: string;
  status: 'online' | 'offline';
  endpoint: string;
  lastCheckedAt: string;
  error?: string;
  models: ModelDescriptor[];
}

export interface RunDTO {
  id: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  instruction: string;
  scenario: string;
  executor: string;
  status: RunStatus;
  outcome: string | null;
  origin: 'demo' | 'real';
  modelId: string | null;
  modelLabel: string | null;
  modelProvider: string | null;
  modelSource: ModelSource | null;
  machineId: string | null;
  machineKind: string | null;
  machineLabel: string | null;
  limits: RunLimits;
  permissions: RunPermissions;
  pricing: RunPricing;
  baseRevision: string | null;
  budgetMicros: number;
  reservedMicros: number;
  costs: {
    modelMicros: number;
    computeMicros: number;
    storageMicros: number;
    totalMicros: number;
  };
  timing: {
    accumulatedMs: number;
    activeSince: string | null;
    serverNow: string;
  };
  elapsedMs: number;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  error: string | null;
  cancelRequested: boolean;
  pauseRequested: boolean;
  result: RunResult | null;
}

export interface RunLimits {
  timeLimitMinutes: number;
  budgetMicros: number;
  maxSteps: number;
  fileAccess: 'read' | 'read_write';
  network: boolean;
  runPrograms: boolean;
}

export interface RunPermissions {
  readFiles: boolean;
  writeFiles: boolean;
  runTestsRequiresApproval: boolean;
  network: boolean;
  shell: boolean;
}

export interface RunPricing {
  model: {
    inputPerMillionMicros: number;
    outputPerMillionMicros: number;
    source: string;
    updatedAt: string;
    note?: string;
  };
  compute: {
    ratePerMinuteMicros: number;
    minimumMinutes: number;
    label: string;
    testTariff: boolean;
  };
  storage: { ratePerMinuteMicros: number };
  reservedModelMicros: number;
  reservedComputeMicros: number;
  currency: 'USD';
}

export interface RunResult {
  outcome: string;
  summary: string;
  tests: {
    before: { passed: number; total: number } | null;
    after: { passed: number; total: number } | null;
    rerunSkipped?: boolean;
    addedTest?: string;
  };
  changedFiles: { path: string; additions: number; deletions: number }[];
  artifactIds: { patch?: string; diff?: string; report?: string };
  verification?: {
    applyCheck: boolean;
    applied: boolean;
    testsPassed: number;
    testsTotal: number;
    verifiedAt: string;
    cleanCopy: boolean;
  } | null;
  denialNotice?: string | null;
  unresolved?: string[];
}

export interface RunEventDTO {
  eventId: string;
  runId: string;
  seq: number;
  type: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface ApprovalDTO {
  id: string;
  runId: string;
  operationHash: string;
  tool: string;
  payload: {
    argv: string[];
    cwd: string;
    workspaceRevision: string;
    expiresAt?: string;
    command?: string;
    reason?: string;
    consequences?: string;
    machineLabel?: string;
    projectName?: string;
  };
  reason: string | null;
  status: 'pending' | 'allowed' | 'denied' | 'expired' | 'stale';
  decision: string | null;
  decidedAt: string | null;
  expiresAt: string;
  createdAt: string;
  resolutionNote?: string | null;
}

export interface ArtifactDTO {
  id: string;
  runId: string;
  kind: 'patch' | 'diff' | 'test_report' | 'file_diff';
  name: string;
  content?: string;
  sha256: string;
  bytes: number;
  createdAt: string;
}

export interface RunSnapshotDTO {
  run: RunDTO;
  events: RunEventDTO[];
  latestSeq: number;
  approvals: ApprovalDTO[];
  activeApproval: ApprovalDTO | null;
  artifacts: ArtifactDTO[];
  project: { id: string; name: string; description: string | null } | null;
  eventsTruncated?: boolean;
}

export interface ConversationDTO {
  id: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  modelId: string | null;
  comparison: string[] | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  preview?: string | null;
  messageCount?: number;
}

export interface MessageDTO {
  id: string;
  conversationId: string;
  parentId: string | null;
  role: 'user' | 'assistant' | 'system';
  content: string;
  modelId: string | null;
  modelLabel: string | null;
  branchIndex: number;
  status: 'complete' | 'streaming' | 'stopped' | 'error';
  error: string | null;
  usage: { inputTokens?: number; outputTokens?: number; totalTokens?: number } | null;
  costMicros: number;
  costSource: string | null;
  createdAt: string;
  updatedAt: string;
  siblings?: number;
  siblingIndex?: number;
  attachments?: { id: string; name: string; mediaType: string; sizeBytes: number }[];
}

export interface NotificationDTO {
  id: string;
  kind: string;
  title: string;
  body: string;
  runId: string | null;
  approvalId: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface UsageEntryDTO {
  id: string;
  runId: string | null;
  conversationId: string | null;
  category: 'subscription' | 'model_platform' | 'model_byok' | 'compute' | 'storage';
  source: string;
  description: string;
  amountMicros: number;
  status: string;
  billable: boolean;
  projectId: string | null;
  projectName?: string | null;
  machineId: string | null;
  modelId: string | null;
  provider: string | null;
  occurredAt: string;
}

export interface HomeDTO {
  urgentApproval: {
    approval: ApprovalDTO;
    run: RunDTO;
    expiresAt: string;
  } | null;
  activeRun: RunDTO | null;
  activeRuns: RunDTO[];
  recentRuns: RunDTO[];
  spend: {
    period: 'today' | '7d' | '30d';
    totalMicros: number;
    previousTotalMicros: number;
    points: { date: string; amountMicros: number }[];
    hasData: boolean;
    emptyReason?: string;
  };
  recentProjects: { id: string; name: string; description: string | null; updatedAt: string; openRuns: number }[];
  recentConversations: ConversationDTO[];
  counts: { active: number; awaitingApproval: number; unreadNotifications: number };
}

export interface PlanConfig {
  id: 'free' | 'plus' | 'pro';
  name: string;
  concurrentRuns: number;
  priceMicros: number | null;
  priceNote: string;
}

export interface AppConfigDTO {
  plans: PlanConfig[];
  demo: {
    enabled: boolean;
    projectId: string | null;
    projectName: string;
    title: string;
    instruction: string;
    modelId: string;
    machineId: string;
    ratePerMinuteMicros: number;
    stepMs: number;
  };
  providers: {
    id: string;
    label: string;
    configuredOnServer: boolean;
    keyConfigured: boolean;
    keyHint: string | null;
    baseUrlHost: string;
  }[];
  payments: { adapter: string; testMode: boolean };
  rental: { provider: string; configured: boolean; label: string; note: string };
  features: { registration: boolean; localAccount: boolean };
  version: string;
}

export interface DeviceDTO {
  id: string;
  name: string;
  platform: string | null;
  status: 'online' | 'offline' | 'revoked';
  telemetry: DeviceTelemetry | null;
  projects: { name: string; path: string }[];
  models: { runtime: string; name: string; sizeBytes?: number | null; quantization?: string | null }[];
  lastSeenAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface DeviceTelemetry {
  cpuPercent: number | null;
  cpuModel: string | null;
  cpuCount: number | null;
  memoryUsedBytes: number | null;
  memoryTotalBytes: number | null;
  gpuName: string | null;
  vramUsedBytes: number | null;
  vramTotalBytes: number | null;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  latencyMs: number | null;
  loadAverage?: number[] | null;
  uptimeSeconds?: number | null;
}

export interface LiveDTO {
  activeRuns: RunDTO[];
  pendingApprovals: { runId: string; approvalId: string; expiresAt: string }[];
  serverNow: string;
}

export type RunEventType =
  | 'run.status'
  | 'step.started'
  | 'step.completed'
  | 'step.failed'
  | 'approval.requested'
  | 'approval.resolved'
  | 'tool.output'
  | 'user.message'
  | 'run.completed'
  | 'run.failed'
  | 'run.cancelled'
  | 'run.cost'
  | 'run.warning';
