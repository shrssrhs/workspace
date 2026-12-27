import { config, planById } from './config.ts';
import { findCloudModel } from './catalog.ts';
import { all, get, parseJson, run, tx } from './db.ts';
import { ApiError } from './errors.ts';
import { newId, nowIso, sha256, canonicalJson } from './ids.ts';
import { formatMicrosUsd, computeCostMicros } from './money.ts';
import { defaultProjectForAccount, getProjectForAccount, type AccountRow } from './accounts.ts';
import {
  ACTIVE_RUN_STATUSES,
  type ApprovalDTO,
  type ArtifactDTO,
  type HomeDTO,
  type NotificationDTO,
  type RunDTO,
  type RunEventDTO,
  type RunLimits,
  type RunPermissions,
  type RunPricing,
  type RunResult,
  type RunSnapshotDTO,
  type RunStatus,
} from '../../shared/types.ts';
import {
  DEMO,
  DEMO_MACHINE_ID,
  DEMO_MODEL_ID,
  DEMO_STAND_RATE_PER_MINUTE_MICROS,
  DEMO_STORAGE_RATE_PER_MINUTE_MICROS,
} from '../../shared/demo.ts';

export interface RunRow {
  id: string;
  account_id: string;
  project_id: string | null;
  workspace_id: string | null;
  machine_id: string | null;
  agent_profile_id: string | null;
  title: string;
  instruction: string;
  scenario: string;
  executor: string;
  status: RunStatus;
  outcome: string | null;
  origin: 'demo' | 'real';
  model_id: string | null;
  model_label: string | null;
  model_provider: string | null;
  model_source: 'platform' | 'byok' | 'local' | 'builtin' | null;
  machine_kind: string | null;
  machine_label: string | null;
  limits_json: string;
  permissions_json: string;
  pricing_snapshot_json: string;
  base_revision: string | null;
  budget_micros: number;
  reserved_micros: number;
  cost_model_micros: number;
  cost_compute_micros: number;
  cost_storage_micros: number;
  cost_total_micros: number;
  elapsed_ms: number;
  active_since: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  error: string | null;
  cancel_requested: number;
  pause_requested: number;
  idempotency_key: string | null;
  result_json: string | null;
}

export interface ApprovalRow {
  id: string;
  run_id: string;
  account_id: string;
  operation_hash: string;
  tool: string;
  payload_json: string;
  reason: string | null;
  status: 'pending' | 'allowed' | 'denied' | 'expired' | 'stale';
  decision: string | null;
  decided_at: string | null;
  decided_by_session: string | null;
  decision_key: string | null;
  expires_at: string;
  created_at: string;
  result_json: string | null;
  resolution_note: string | null;
}

export const LIVE_RUN_STATUSES: RunStatus[] = [...ACTIVE_RUN_STATUSES];

export function isActiveStatus(status: string): boolean {
  return (ACTIVE_RUN_STATUSES as string[]).includes(status);
}

export function isTerminalStatus(status: string): boolean {
  return ['succeeded', 'failed', 'cancelled', 'limit_reached'].includes(status);
}

export function liveElapsedMs(row: Pick<RunRow, 'elapsed_ms' | 'active_since'>, nowMs = Date.now()): number {
  const extra = row.active_since ? Math.max(0, nowMs - Date.parse(row.active_since)) : 0;
  return Math.max(0, row.elapsed_ms + extra);
}

export function rowToRun(row: RunRow, projectName: string | null, nowMs = Date.now()): RunDTO {
  const limits = parseJson<RunLimits>(row.limits_json, {
    timeLimitMinutes: 20,
    budgetMicros: row.budget_micros,
    maxSteps: 20,
    fileAccess: 'read_write',
    network: false,
    runPrograms: true,
  });
  const permissions = parseJson<RunPermissions>(row.permissions_json, {
    readFiles: true,
    writeFiles: true,
    runTestsRequiresApproval: true,
    network: false,
    shell: false,
  });
  const pricing = parseJson<RunPricing>(row.pricing_snapshot_json, {
    model: { inputPerMillionMicros: 0, outputPerMillionMicros: 0, source: '', updatedAt: '' },
    compute: { ratePerMinuteMicros: 0, minimumMinutes: 0, label: '', testTariff: false },
    storage: { ratePerMinuteMicros: 0 },
    reservedModelMicros: 0,
    reservedComputeMicros: 0,
    currency: 'USD',
  });
  const preview=isActiveStatus(row.status)?Math.min(row.reserved_micros,previewCurrentCosts(row,nowMs).computeMicros):row.cost_compute_micros
  return {
    id: row.id,
    projectId: row.project_id,
    projectName,
    title: row.title,
    instruction: row.instruction,
    scenario: row.scenario,
    executor: row.executor,
    status: row.status,
    outcome: row.outcome,
    origin: row.origin,
    modelId: row.model_id,
    modelLabel: row.model_label,
    modelProvider: row.model_provider,
    modelSource: row.model_source,
    machineId: row.machine_id,
    machineKind: row.machine_kind,
    machineLabel: row.machine_label,
    limits,
    permissions,
    pricing,
    baseRevision: row.base_revision,
    budgetMicros: row.budget_micros,
    reservedMicros: isActiveStatus(row.status) ? row.reserved_micros : 0,
    costs: {
      modelMicros: row.cost_model_micros,
      computeMicros: preview,
      storageMicros: row.cost_storage_micros,
      totalMicros: isActiveStatus(row.status)?preview+row.cost_model_micros:row.cost_total_micros,
    },
    timing: {
      accumulatedMs: row.elapsed_ms,
      activeSince: row.active_since,
      serverNow: new Date(nowMs).toISOString(),
    },
    elapsedMs: liveElapsedMs(row, nowMs),
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    createdAt: row.created_at,
    error: row.error,
    cancelRequested: !!row.cancel_requested,
    pauseRequested: !!row.pause_requested,
    result: parseJson<RunResult | null>(row.result_json, null),
  };
}

export function getRunRow(id: string): RunRow | undefined {
  return get<RunRow>('SELECT * FROM runs WHERE id = ?', id);
}

export function getRunForAccount(id: string, accountId: string): RunRow {
  const row = get<RunRow>('SELECT * FROM runs WHERE id = ? AND account_id = ?', id, accountId);
  if (!row) throw new ApiError(404, 'run_not_found', 'Запуск не найден');
  return row;
}

export function projectNameOf(row: Pick<RunRow, 'project_id'>): string | null {
  if (!row.project_id) return null;
  return get<{ name: string }>('SELECT name FROM projects WHERE id = ?', row.project_id)?.name ?? null;
}

export function getRunDTO(row: RunRow): RunDTO {
  return rowToRun(row, projectNameOf(row));
}

// ---------- События, уведомления, аудит ----------

export function appendRunEvent(
  runId: string,
  type: string,
  payload: Record<string, unknown>,
  occurredAt: string = nowIso(),
): RunEventDTO {
  const max = get<{ m: number | null }>('SELECT MAX(seq) AS m FROM run_events WHERE run_id = ?', runId);
  const seq = (max?.m ?? 0) + 1;
  const eventId = newId('evt');
  run(
    `INSERT INTO run_events (run_id, seq, event_id, type, payload_json, occurred_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    runId,
    seq,
    eventId,
    type,
    JSON.stringify(payload),
    occurredAt,
  );
  return { eventId, runId, seq, type, payload, occurredAt };
}

export function getEventsAfter(runId: string, afterSeq: number, limit = 1000): RunEventDTO[] {
  const rows = all<{
    event_id: string;
    run_id: string;
    seq: number;
    type: string;
    payload_json: string;
    occurred_at: string;
  }>(
    `SELECT event_id, run_id, seq, type, payload_json, occurred_at
     FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`,
    runId,
    afterSeq,
    limit,
  );
  return rows.map((r) => ({
    eventId: r.event_id,
    runId: r.run_id,
    seq: r.seq,
    type: r.type,
    payload: parseJson<Record<string, unknown>>(r.payload_json, {}),
    occurredAt: r.occurred_at,
  }));
}

export function getTailEvents(runId: string, limit: number): { events: RunEventDTO[]; latestSeq: number; truncated: boolean } {
  const latest = get<{ m: number | null }>('SELECT MAX(seq) AS m FROM run_events WHERE run_id = ?', runId)?.m ?? 0;
  const rows = all<{
    event_id: string;
    run_id: string;
    seq: number;
    type: string;
    payload_json: string;
    occurred_at: string;
  }>(
    `SELECT event_id, run_id, seq, type, payload_json, occurred_at
     FROM run_events WHERE run_id = ? ORDER BY seq DESC LIMIT ?`,
    runId,
    limit,
  );
  const events = rows
    .map((r) => ({
      eventId: r.event_id,
      runId: r.run_id,
      seq: r.seq,
      type: r.type,
      payload: parseJson<Record<string, unknown>>(r.payload_json, {}),
      occurredAt: r.occurred_at,
    }))
    .reverse();
  const firstSeq = events[0]?.seq ?? latest + 1;
  return { events, latestSeq: latest, truncated: firstSeq > 1 };
}

export function getEventsBefore(runId: string, beforeSeq: number, limit = 200): RunEventDTO[] {
  const rows = all<{
    event_id: string;
    run_id: string;
    seq: number;
    type: string;
    payload_json: string;
    occurred_at: string;
  }>(
    `SELECT event_id, run_id, seq, type, payload_json, occurred_at
     FROM run_events WHERE run_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?`,
    runId,
    beforeSeq,
    limit,
  );
  return rows
    .map((r) => ({
      eventId: r.event_id,
      runId: r.run_id,
      seq: r.seq,
      type: r.type,
      payload: parseJson<Record<string, unknown>>(r.payload_json, {}),
      occurredAt: r.occurred_at,
    }))
    .reverse();
}

export function createNotification(
  accountId: string,
  kind: string,
  title: string,
  body: string,
  opts: { runId?: string | null; approvalId?: string | null } = {},
): string {
  const id = newId('ntf');
  run(
    `INSERT INTO notifications (id, account_id, kind, title, body, run_id, approval_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    accountId,
    kind,
    title,
    body,
    opts.runId ?? null,
    opts.approvalId ?? null,
    nowIso(),
  );
  return id;
}

export function recordAudit(
  accountId: string | null,
  actor: string,
  action: string,
  resourceType: string | null = null,
  resourceId: string | null = null,
  metadata: Record<string, unknown> | null = null,
): void {
  run(
    `INSERT INTO audit_events (id, account_id, actor, action, resource_type, resource_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    newId('aud'),
    accountId,
    actor,
    action,
    resourceType,
    resourceId,
    metadata ? JSON.stringify(metadata) : null,
    nowIso(),
  );
}

// ---------- Бюджет и резервы ----------

export function activeReservedMicros(accountId: string): number {
  const placeholders = LIVE_RUN_STATUSES.map(() => '?').join(',');
  const runs = get<{ s: number | null }>(
    `SELECT SUM(reserved_micros) AS s FROM runs WHERE account_id = ? AND status IN (${placeholders})`,
    accountId,
    ...LIVE_RUN_STATUSES,
  );
  const holds = get<{ s: number | null }>(
    'SELECT SUM(amount_micros) AS s FROM budget_holds WHERE account_id = ? AND released_at IS NULL',
    accountId,
  );
  return (runs?.s ?? 0) + (holds?.s ?? 0);
}

export function availableBalanceMicros(accountId: string): number {
  const acc = get<{ balance_micros: number }>('SELECT balance_micros FROM accounts WHERE id = ?', accountId);
  return (acc?.balance_micros ?? 0) - activeReservedMicros(accountId);
}

// ---------- Создание запуска ----------

export interface CreateRunInput {
  projectId: string;
  instruction: string;
  scenario: string;
  executor: string;
  modelId: string;
  machineId: string;
  timeLimitMinutes: number;
  budgetMicros: number;
  maxSteps: number;
  origin: 'demo' | 'real';
  idempotencyKey: string;
  title?: string;
  permissions?: Partial<RunPermissions>;
  consentModelId?:string;
  consentMachineId?:string;
}

export function estimateRunReserve(input: {
  timeLimitMinutes: number;
  modelId: string;
  ratePerMinuteMicros: number;
  modelMaxMicros: number;
}): { computeMaxMicros: number; modelMaxMicros: number; totalMicros: number } {
  const computeMaxMicros = Math.round(input.timeLimitMinutes * input.ratePerMinuteMicros);
  const modelMaxMicros = input.modelId === DEMO_MODEL_ID ? 0 : Math.max(0, input.modelMaxMicros);
  return { computeMaxMicros, modelMaxMicros, totalMicros: computeMaxMicros + modelMaxMicros };
}

export function createRun(account: AccountRow, input: CreateRunInput): { run: RunDTO; created: boolean } {
  return tx(() => {
    const existing = get<RunRow>(
      'SELECT * FROM runs WHERE account_id = ? AND idempotency_key = ?',
      account.id,
      input.idempotencyKey,
    );
    if (existing) return { run: getRunDTO(existing), created: false };

    const project = getProjectForAccount(account.id, input.projectId);
    if (!project) throw new ApiError(404, 'project_not_found', 'Проект не найден');

    if (input.scenario !== 'demo_reading_list') {
      throw new ApiError(
        422,
        'unsupported_scenario',
        'В этой сборке автоматический исполнитель поддерживает только демо-сценарий reading-list. Для произвольной задачи используйте чат или подключите внешнего агента.',
      );
    }
    const seed=findCloudModel(input.modelId)
    const local=!config.openrouterOnly&&/^(lmstudio|ollama):.+/.test(input.modelId)&&account.is_local
    const own=seed&&get('SELECT id FROM provider_credentials WHERE account_id=? AND provider=?',account.id,seed.provider)
    const guided=input.executor==='guided'&&input.consentModelId===input.modelId&&(local||own)
    if (!guided&&(input.executor !== 'builtin-demo' || input.modelId !== DEMO_MODEL_ID)) {
      throw new ApiError(
        422,
        'unsupported_executor',
        'Для демо-сценария доступен встроенный детерминированный исполнитель. Языковая модель не выбирается: стоимость модели $0,00.',
      );
    }
    const device=get<{name:string}>(`SELECT name FROM devices WHERE id=? AND account_id=? AND status='online' AND revoked_at IS NULL AND last_seen_at>? AND EXISTS(SELECT 1 FROM json_each(projects_json) WHERE json_extract(value,'$.name')='reading-list')`,input.machineId,account.id,new Date(Date.now()-30000).toISOString())
    const rental=!config.testAdapters&&config.rentalsEnabled&&config.daytonaApiKey&&get("SELECT id FROM machines WHERE id=? AND account_id=? AND status='started' AND name='Node.js' AND provider='daytona' AND deleted_at IS NULL AND json_extract(spec_json,'$.expires')>?",input.machineId,account.id,nowIso())
    if (!(input.machineId===DEMO_MACHINE_ID&&config.demoStandEnabled)&&!(input.consentMachineId===input.machineId&&(device||rental))) {
      throw new ApiError(
        422,
        'machine_unavailable',
        'Демо-сценарий выполняется только на демо-стенде. Свой ПК подключается в разделе «Машины», аренда Daytona требует ключа провайдера на сервере.',
      );
    }
    if (project.name !== DEMO.projectName) {
      throw new ApiError(422, 'project_mismatch', 'Демо-сценарий относится только к проекту reading-list.');
    }
    if (input.timeLimitMinutes < 1 || input.timeLimitMinutes > 120) {
      throw new ApiError(400, 'invalid_limit', 'Лимит времени должен быть от 1 до 120 минут.');
    }
    if (input.maxSteps < 3 || input.maxSteps > 50) {
      throw new ApiError(400, 'invalid_limit', 'Число шагов должно быть от 3 до 50.');
    }

    const rate = device||rental?0:DEMO_STAND_RATE_PER_MINUTE_MICROS;
    const reserve = estimateRunReserve({
      timeLimitMinutes: input.timeLimitMinutes,
      modelId: input.modelId,
      ratePerMinuteMicros: rate,
      modelMaxMicros: 0,
    });

    if (reserve.totalMicros > input.budgetMicros) {
      throw new ApiError(
        422,
        'budget_too_low',
        `Жёсткий лимит невозможен: за ${input.timeLimitMinutes} мин демо-стенд может стоить до ${formatMicrosUsd(reserve.totalMicros)}, а бюджет ${formatMicrosUsd(input.budgetMicros)}. Уменьшите лимит времени или увеличьте бюджет.`,
        { requiredMicros: reserve.totalMicros, budgetMicros: input.budgetMicros, computeMaxMicros: reserve.computeMaxMicros },
      );
    }
    if (input.budgetMicros > account.spend_limit_micros) {
      throw new ApiError(
        422,
        'spend_limit',
        `Бюджет задачи превышает ваш лимит расходов ${formatMicrosUsd(account.spend_limit_micros)}.`,
      );
    }

    const activeCount = get<{ c: number }>(
      `SELECT COUNT(*) AS c FROM runs WHERE account_id = ? AND status IN (${LIVE_RUN_STATUSES.map(() => '?').join(',')})`,
      account.id,
      ...LIVE_RUN_STATUSES,
    )!.c;
    const plan = planById(account.plan);
    if (activeCount >= plan.concurrentRuns) {
      throw new ApiError(
        409,
        'plan_limit',
        `На плане ${plan.name} доступно одновременно ${plan.concurrentRuns} активных задач. Дождитесь завершения текущей или смените план.`,
        { plan: plan.id, limit: plan.concurrentRuns, active: activeCount },
      );
    }

    const available = availableBalanceMicros(account.id);
    if (available < reserve.totalMicros) {
      throw new ApiError(
        402,
        'insufficient_balance',
        `Недостаточно свободного баланса с учётом резервов других задач: доступно ${formatMicrosUsd(Math.max(0, available))}, нужно зарезервировать ${formatMicrosUsd(reserve.totalMicros)}.`,
        { availableMicros: available, requiredMicros: reserve.totalMicros },
      );
    }

    const now = nowIso();
    const id = newId('run');
    const permissions: RunPermissions = {
      readFiles: true,
      writeFiles: true,
      runTestsRequiresApproval: true,
      network: false,
      shell: false,
      ...(input.permissions ?? {}),
    };
    const limits: RunLimits = {
      timeLimitMinutes: input.timeLimitMinutes,
      budgetMicros: input.budgetMicros,
      maxSteps: input.maxSteps,
      fileAccess: 'read_write',
      network: false,
      runPrograms: true,
    };
    const pricing: RunPricing = {
      model: {
        inputPerMillionMicros: 0,
        outputPerMillionMicros: 0,
        source: guided?seed?'BYOK · справочно в расходах':'Локальный рантайм':'Встроенный детерминированный исполнитель (без вызовов LLM)',
        updatedAt: now.slice(0, 10),
        note: seed?'Отдельная оплата провайдеру':'Стоимость модели $0,00',
      },
      compute: {
        ratePerMinuteMicros: rate,
        minimumMinutes: 0,
        label: device?'Свой ПК':rental?'Аренда оплачивается отдельно':'Демо-стенд Node.js 22 · тестовый тариф, не VM',
        testTariff: !device&&!rental,
      },
      storage: { ratePerMinuteMicros: DEMO_STORAGE_RATE_PER_MINUTE_MICROS },
      reservedModelMicros: reserve.modelMaxMicros,
      reservedComputeMicros: reserve.computeMaxMicros,
      currency: 'USD',
    };

    const title = (input.title || DEMO.title).slice(0, 140);
    run(
      `INSERT INTO runs (
        id, account_id, project_id, title, instruction, scenario, executor, status, origin,
        model_id, model_label, model_provider, model_source, machine_id, machine_kind, machine_label,
        limits_json, permissions_json, pricing_snapshot_json, budget_micros, reserved_micros,
        elapsed_ms, active_since, created_at, idempotency_key
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?)`,
      id,
      account.id,
      project.id,
      title,
      input.instruction.slice(0, 4000),
      input.scenario,
      input.executor,
      input.origin,
      input.modelId,
      guided?seed?.label??input.modelId:'Встроенный демо-исполнитель',
      guided?seed?.provider??input.modelId.split(':')[0]:'workspace',
      guided?seed?'byok':'local':'builtin',
      input.machineId,
      device?'device':rental?'container':'demo',
      device?.name??(rental?'Daytona · Node.js':'Демо-стенд · Node.js 22'),
      JSON.stringify(limits),
      JSON.stringify(permissions),
      JSON.stringify(pricing),
      input.budgetMicros,
      reserve.totalMicros,
      now,
      input.idempotencyKey,
    );
    run(
      `INSERT INTO jobs (id, kind, run_id, payload_json, status, attempts, available_at, created_at, updated_at)
       VALUES (?, 'run.execute', ?, ?, 'queued', 0, ?, ?, ?)`,
      newId('job'),
      id,
      JSON.stringify({ runId: id }),
      now,
      now,
      now,
    );
    appendRunEvent(id, 'run.status', {
      status: 'queued',
      previous: null,
      label: 'В очереди',
      message: 'Задача создана и ждёт исполнителя',
    });
    recordAudit(account.id, 'user', 'run.created', 'run', id, {
      scenario: input.scenario,
      budgetMicros: input.budgetMicros,
      reservedMicros: reserve.totalMicros,
    });
    const row = getRunRow(id)!;
    return { run: rowToRun(row, project.name), created: true };
  });
}

// ---------- Снимок, разрешения ----------

export function approvalRowToDTO(row: ApprovalRow): ApprovalDTO {
  const payload = parseJson<ApprovalDTO['payload']>(row.payload_json, {
    argv: [],
    cwd: '.',
    workspaceRevision: '',
  });
  return {
    id: row.id,
    runId: row.run_id,
    operationHash: row.operation_hash,
    tool: row.tool,
    payload: {
      ...payload,
      command: payload.command ?? (payload.argv?.length ? payload.argv.join(' ') : row.tool),
      expiresAt: row.expires_at,
      reason: payload.reason ?? row.reason ?? undefined,
    },
    reason: row.reason,
    status: row.status === 'allowed' || row.status === 'denied' ? row.status : row.status,
    decision: row.decision,
    decidedAt: row.decided_at,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    resolutionNote: row.resolution_note,
  };
}

export function artifactRowToDTO(
  row: { id: string; run_id: string; kind: string; name: string; content: string; sha256: string; bytes: number; created_at: string },
  includeContent = true,
): ArtifactDTO {
  return {
    id: row.id,
    runId: row.run_id,
    kind: row.kind as ArtifactDTO['kind'],
    name: row.name,
    ...(includeContent ? { content: row.content } : {}),
    sha256: row.sha256,
    bytes: row.bytes,
    createdAt: row.created_at,
  };
}

export function getRunSnapshot(
  account: AccountRow,
  runId: string,
  opts: { eventsLimit?: number; includeEventContent?: boolean } = {},
): RunSnapshotDTO {
  const row = getRunForAccount(runId, account.id);
  const project = row.project_id ? getProjectForAccount(account.id, row.project_id) : undefined;
  const approvals = all<ApprovalRow>('SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at ASC', runId).map(
    approvalRowToDTO,
  );

  // Автоистечение просроченных разрешений (если воркер ещё не успел)
  const now = nowIso();
  for (const a of approvals) {
    if (a.status === 'pending' && a.expiresAt <= now) {
      a.status = 'expired';
      a.resolutionNote = 'Срок действия запроса истёк';
    }
  }

  let events: RunEventDTO[];
  let latestSeq: number;
  let eventsTruncated = false;
  if (row.project_id) {
    // project join не обязателен для событий
  }
  const limit = opts.eventsLimit ?? 500;
  if (limit >= 20000) {
    events = getEventsAfter(runId, 0, 20000);
    latestSeq = events.length ? events[events.length - 1]!.seq : 0;
    // если событий больше лимита, добираем хвост
    const maxNow = get<{ m: number | null }>('SELECT MAX(seq) AS m FROM run_events WHERE run_id = ?', runId)?.m ?? 0;
    if (maxNow > latestSeq) {
      const tail = getTailEvents(runId, limit);
      events = tail.events;
      latestSeq = tail.latestSeq;
      eventsTruncated = true;
    }
  } else {
    const tail = getTailEvents(runId, limit);
    events = tail.events;
    latestSeq = tail.latestSeq;
    eventsTruncated = tail.truncated;
  }

  const artifactRows = all<{
    id: string;
    run_id: string;
    kind: string;
    name: string;
    content: string;
    sha256: string;
    bytes: number;
    created_at: string;
  }>('SELECT * FROM artifacts WHERE run_id = ? ORDER BY created_at ASC, kind ASC', runId);

  const activeApproval = approvals.find((a) => a.status === 'pending') ?? null;
  return {
    run: rowToRun(row, project?.name ?? null),
    events,
    latestSeq,
    approvals,
    activeApproval,
    artifacts: artifactRows.map((a) => artifactRowToDTO(a, true)),
    project: project ? { id: project.id, name: project.name, description: project.description } : null,
    eventsTruncated,
  };
}

export function decideApproval(
  account: AccountRow,
  runId: string,
  approvalId: string,
  body: { decision: 'allow_once' | 'deny'; operationHash: string; idempotencyKey: string },
  sessionId: string,
): { snapshot: RunSnapshotDTO; duplicate: boolean } {
  const outcome = tx(() => {
    const runRow = getRunForAccount(runId, account.id);
    const approval = get<ApprovalRow>(
      'SELECT * FROM approvals WHERE id = ? AND run_id = ? AND account_id = ?',
      approvalId,
      runId,
      account.id,
    );
    if (!approval) throw new ApiError(404, 'approval_not_found', 'Запрос разрешения не найден');

    if (approval.operation_hash !== body.operationHash) {
      throw new ApiError(
        409,
        'operation_changed',
        'Параметры операции изменились. Запросите разрешение заново и проверьте команду.',
      );
    }
    const storedPayload = parseJson<Record<string, unknown>>(approval.payload_json, {});
    const recomputed = sha256(
      canonicalJson({
        runId: approval.run_id,
        tool: approval.tool,
        argv: storedPayload.argv,
        cwd: storedPayload.cwd,
        workspaceRevision: storedPayload.workspaceRevision,
      }),
    );
    if (recomputed !== approval.operation_hash) {
      // Иммутабельные параметры не совпадают с хэшем: запрос повреждён/устарел
      run(
        `UPDATE approvals SET status = 'stale', resolution_note = ?, decided_at = ? WHERE id = ? AND status = 'pending'`,
        'Параметры операции не совпадают с зафиксированным хэшем. Требуется новый запрос.',
        nowIso(),
        approval.id,
      );
      appendRunEvent(runId, 'approval.resolved', {
        approvalId: approval.id,
        status: 'stale',
        reason: 'operation_changed',
        note: 'Параметры операции изменились — запросите разрешение заново',
      });
      return { kind: 'error' as const, error: new ApiError(409, 'operation_changed', 'Параметры операции изменились. Запросите разрешение заново.') };
    }

    const now = nowIso();
    if (approval.status === 'pending') {
      if (approval.expires_at <= now) {
        return {
          kind: 'error' as const,
          error: new ApiError(409, 'approval_expired', 'Срок действия запроса истёк. Задача будет остановлена.', {
            expiresAt: approval.expires_at,
          }),
        };
      }
      if (runRow.status !== 'awaiting_approval') {
        throw new ApiError(409, 'run_not_waiting', 'Задача уже не ждёт этого разрешения.');
      }
      const status = body.decision === 'allow_once' ? 'allowed' : 'denied';
      const changed = run(
        `UPDATE approvals
         SET status = ?, decision = ?, decided_at = ?, decided_by_session = ?, decision_key = ?
         WHERE id = ? AND status = 'pending'`,
        status,
        body.decision,
        now,
        sessionId,
        body.idempotencyKey,
        approval.id,
      );
      if (changed.changes !== 1) {
        throw new ApiError(409, 'already_decided', 'Запрос уже обработан. Обновите состояние.');
      }
      appendRunEvent(runId, 'approval.resolved', {
        approvalId: approval.id,
        status,
        decision: body.decision,
        decidedAt: now,
        note: body.decision === 'allow_once' ? 'Разрешено один раз' : 'Отклонено',
      });
      recordAudit(account.id, 'user', 'approval.decided', 'approval', approval.id, {
        runId,
        decision: body.decision,
        idempotencyKey: body.idempotencyKey,
      });
      return { kind: 'ok' as const, duplicate: false };
    }

    // Уже обработано (этим же или другим устройством)
    if (approval.decision_key === body.idempotencyKey && approval.decision===body.decision) {
      return { kind: 'ok' as const, duplicate: true };
    }
    if (approval.status === 'expired') {
      return {
        kind: 'error' as const,
        error: new ApiError(409, 'approval_expired', 'Срок действия запроса истёк.', { status: approval.status }),
      };
    }
    if (approval.decision === body.decision) {
      // То же решение с другого устройства/клиента: не повторяем выполнение, возвращаем текущее состояние.
      return { kind: 'ok' as const, duplicate: true };
    }
    return {
      kind: 'error' as const,
      error: new ApiError(
        409,
        'already_decided',
        body.decision === 'allow_once'
          ? 'Запрос уже отклонён на другом устройстве.'
          : 'Запрос уже разрешён на другом устройстве.',
        { status: approval.status, decision: approval.decision, decidedAt: approval.decided_at },
      ),
    };
  });

  if (outcome.kind === 'error') throw outcome.error;
  return { snapshot: getRunSnapshot(account, runId), duplicate: outcome.duplicate };
}

// ---------- Управление запуском ----------

export function pauseRun(account: AccountRow, runId: string): RunSnapshotDTO {
  tx(() => {
    const row = getRunForAccount(runId, account.id);
    if (row.status === 'awaiting_approval') {
      throw new ApiError(409, 'cannot_pause', 'Пока задача ждёт разрешения, пауза недоступна. Можно отменить задачу или принять решение.');
    }
    if (row.status !== 'running' && row.status !== 'pausing') {
      throw new ApiError(409, 'cannot_pause', 'Пауза доступна только во время выполнения задачи.');
    }
    if (!row.pause_requested) {
      run("UPDATE runs SET pause_requested = 1, status = 'pausing' WHERE id = ?", runId);
      appendRunEvent(runId, 'run.status', {
        status: 'pausing',
        previous: row.status,
        label: 'Пауза после шага',
        message: 'Текущий вызов не прерывается. Демо-стенд продолжает тарифицироваться до остановки таймера.',
      });
      appendRunEvent(runId, 'run.warning', {
        code: 'pausing_after_step',
        message: 'Пауза после текущего шага. Текущий вызов не прерывается; тарификация остановится вместе с таймером.',
      });
    }
  });
  return getRunSnapshot(account, runId);
}

export function resumeRun(account: AccountRow, runId: string): RunSnapshotDTO {
  tx(() => {
    const row = getRunForAccount(runId, account.id);
    if (row.status === 'paused' || row.status === 'pausing') {
      const now = nowIso();
      if (row.status === 'pausing') {
        // Пауза ещё не вступила в силу: отменяем запрос, таймер не прерывался
        run("UPDATE runs SET pause_requested = 0, status = 'running' WHERE id = ?", runId);
        appendRunEvent(runId, 'run.status', { status: 'running', previous: 'pausing', label: 'Выполняется', message: 'Пауза отменена, шаг продолжается' });
      } else {
        run("UPDATE runs SET pause_requested = 0, status = 'running', active_since = ? WHERE id = ?", now, runId);
        appendRunEvent(runId, 'run.status', { status: 'running', previous: 'paused', label: 'Выполняется', message: 'Продолжаем после паузы' });
      }
    } else if (row.status !== 'running' && row.status !== 'awaiting_approval') {
      throw new ApiError(409, 'cannot_resume', 'Продолжить можно только приостановленную задачу.');
    }
  });
  return getRunSnapshot(account, runId);
}

export function cancelRun(account: AccountRow, runId: string): RunSnapshotDTO {
  tx(() => {
    const row = getRunForAccount(runId, account.id);
    if (isTerminalStatus(row.status)) {
      throw new ApiError(409, 'run_finished', 'Задача уже завершена.');
    }
    if (row.status === 'cancelling') return;
    run('UPDATE runs SET cancel_requested = 1, status = ?, pause_requested = 0 WHERE id = ?', 'cancelling', runId);
    appendRunEvent(runId, 'run.status', {
      status: 'cancelling',
      previous: row.status,
      label: 'Останавливается',
      message: 'Запрошена остановка. Ждём подтверждения исполнителя.',
    });
  });
  return getRunSnapshot(account, runId);
}

export function addRunMessage(account: AccountRow, runId: string, text: string): RunSnapshotDTO {
  tx(() => {
    const row = getRunForAccount(runId, account.id);
    if (isTerminalStatus(row.status)) throw new ApiError(409, 'run_finished', 'Задача уже завершена.');
    appendRunEvent(runId, 'user.message', { text: text.slice(0, 1000) });
  });
  return getRunSnapshot(account, runId);
}

// ---------- Home ----------

function startOfUtcDay(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function getHome(account: AccountRow, period: 'today' | '7d' | '30d' = '7d'): HomeDTO {
  const activeRows = all<RunRow>(
    `SELECT * FROM runs WHERE account_id = ? AND status IN (${LIVE_RUN_STATUSES.map(() => '?').join(',')})
     ORDER BY created_at DESC`,
    account.id,
    ...LIVE_RUN_STATUSES,
  );
  const activeRuns = activeRows.map((r) => rowToRun(r, projectNameOf(r)));

  // Самый срочный запрос разрешения
  const pendingRows = all<ApprovalRow & { run_created_at: string }>(
    `SELECT a.* FROM approvals a JOIN runs r ON r.id = a.run_id
     WHERE a.account_id = ? AND a.status = 'pending' AND a.expires_at > ? AND r.status = 'awaiting_approval'
     ORDER BY a.expires_at ASC LIMIT 1`,
    account.id,
    nowIso(),
  );
  let urgentApproval: HomeDTO['urgentApproval'] = null;
  if (pendingRows[0]) {
    const runRow = getRunRow(pendingRows[0].run_id)!;
    urgentApproval = {
      approval: approvalRowToDTO(pendingRows[0]),
      run: getRunDTO(runRow),
      expiresAt: pendingRows[0].expires_at,
    };
  }

  // Активная задача (самая приоритетная): ожидающая разрешение, затем выполняющаяся
  const priority: RunStatus[] = ['awaiting_approval', 'running', 'pausing', 'paused', 'preparing', 'queued', 'cancelling'];
  const sortedActive = [...activeRuns].sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status));
  const activeRun = sortedActive[0] ?? null;

  const recentRows = all<RunRow>(
    'SELECT * FROM runs WHERE account_id = ? ORDER BY created_at DESC LIMIT 8',
    account.id,
  );
  const recentRuns = recentRows.map((r) => rowToRun(r, projectNameOf(r)));

  // Расходы по дням (UTC), только подтверждённые/списанные суммы (без справочных byok)
  const now = new Date();
  const todayStart = startOfUtcDay(now);
  const days = period === 'today' ? 1 : period === '7d' ? 7 : 30;
  const from = new Date(todayStart.getTime() - (days - 1) * 86_400_000);
  const prevFrom = new Date(from.getTime() - days * 86_400_000);
  const usageRows = all<{ amount_micros: number; occurred_at: string; created_at: string; category: string }>(
    `SELECT amount_micros, occurred_at, created_at, category FROM usage_entries
     WHERE account_id = ? AND status = 'confirmed' AND billable = 1 AND occurred_at >= ? AND occurred_at < ?`,
    account.id,
    prevFrom.toISOString(),
    new Date(todayStart.getTime() + 86_400_000).toISOString(),
  );
  const buckets = new Map<string, number>();
  for (let i = 0; i < days; i++) {
    buckets.set(new Date(from.getTime() + i * 86_400_000).toISOString().slice(0, 10), 0);
  }
  let total = 0;
  let previousTotal = 0;
  for (const u of usageRows) {
    const t = Date.parse(u.occurred_at);
    if (t >= from.getTime()) {
      const key = new Date(t).toISOString().slice(0, 10);
      if (buckets.has(key)) {
        buckets.set(key, (buckets.get(key) ?? 0) + u.amount_micros);
        total += u.amount_micros;
      }
    } else {
      previousTotal += u.amount_micros;
    }
  }
  const points = [...buckets.entries()].map(([date, amountMicros]) => ({ date, amountMicros }));
  const hasData = usageRows.some((u) => Date.parse(u.occurred_at) >= from.getTime());

  // До первого запуска используем дату создания проекта.
  const projectActivity = all<{ id: string; name: string; description: string | null; updated_at: string }>(
    `SELECT p.id, p.name, p.description,
            MAX(COALESCE((SELECT MAX(r.created_at) FROM runs r WHERE r.project_id = p.id), p.created_at),
                COALESCE((SELECT MAX(c.updated_at) FROM conversations c WHERE c.project_id = p.id), '')) AS updated_at
     FROM projects p WHERE p.account_id = ?`,
    account.id,
  )
    .filter((p) => !!p.updated_at)
    .sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1))
    .slice(0, 5)
    .map((p) => ({
      id: p.id,
      name: p.name,
      description: p.description,
      updatedAt: p.updated_at,
      openRuns: get<{ c: number }>(
        `SELECT COUNT(*) AS c FROM runs WHERE project_id = ? AND status IN (${LIVE_RUN_STATUSES.map(() => '?').join(',')})`,
        p.id,
        ...LIVE_RUN_STATUSES,
      )!.c,
    }));

  const recentConversations = all<{
    id: string;
    project_id: string | null;
    title: string;
    model_id: string | null;
    comparison_json: string | null;
    archived_at: string | null;
    created_at: string;
    updated_at: string;
    project_name: string | null;
  }>(
    `SELECT c.*, p.name AS project_name FROM conversations c LEFT JOIN projects p ON p.id = c.project_id
     WHERE c.account_id = ? AND c.archived_at IS NULL ORDER BY c.updated_at DESC LIMIT 4`,
    account.id,
  ).map((c) => ({
    id: c.id,
    projectId: c.project_id,
    projectName: c.project_name,
    title: c.title,
    modelId: c.model_id,
    comparison: parseJson<string[] | null>(c.comparison_json, null),
    archivedAt: c.archived_at,
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  }));

  const unread = get<{ c: number }>(
    'SELECT COUNT(*) AS c FROM notifications WHERE account_id = ? AND read_at IS NULL',
    account.id,
  )!.c;

  return {
    urgentApproval,
    activeRun,
    activeRuns,
    recentRuns,
    spend: {
      period,
      totalMicros: total,
      previousTotalMicros: previousTotal,
      points,
      hasData,
      ...(hasData ? {} : { emptyReason: 'Расходы появятся после первого завершённого запуска или сообщения модели.' }),
    },
    recentProjects: projectActivity,
    recentConversations,
    counts: {
      active: activeRuns.length,
      awaitingApproval: activeRuns.filter((r) => r.status === 'awaiting_approval').length,
      unreadNotifications: unread,
    },
  };
}

export function listNotifications(account: AccountRow, limit = 30): NotificationDTO[] {
  const rows = all<{
    id: string;
    kind: string;
    title: string;
    body: string;
    run_id: string | null;
    approval_id: string | null;
    read_at: string | null;
    created_at: string;
  }>('SELECT * FROM notifications WHERE account_id = ? ORDER BY created_at DESC LIMIT ?', account.id, limit);
  return rows.map((n) => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    body: n.body,
    runId: n.run_id,
    approvalId: n.approval_id,
    readAt: n.read_at,
    createdAt: n.created_at,
  }));
}

/** Рассчитывает и записывает финальную стоимость запуска (идемпотентно по статусу). */
export function previewCurrentCosts(row: RunRow, nowMs = Date.now()): { computeMicros: number; totalMicros: number; elapsedMs: number } {
  const pricing = parseJson<RunPricing>(row.pricing_snapshot_json, {
    model: { inputPerMillionMicros: 0, outputPerMillionMicros: 0, source: '', updatedAt: '' },
    compute: { ratePerMinuteMicros: 0, minimumMinutes: 0, label: '', testTariff: false },
    storage: { ratePerMinuteMicros: 0 },
    reservedModelMicros: 0,
    reservedComputeMicros: 0,
    currency: 'USD',
  });
  const elapsedMs = liveElapsedMs(row, nowMs);
  const computeMicros =
    computeCostMicros(elapsedMs, pricing.compute.ratePerMinuteMicros) +
    computeCostMicros(elapsedMs, pricing.storage.ratePerMinuteMicros);
  return { computeMicros, totalMicros: row.cost_model_micros + computeMicros, elapsedMs };
}

export function defaultProject(accountId: string) {
  return defaultProjectForAccount(accountId);
}
