import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { strategy } from './strategy.ts';
import {remoteTests} from './remote-tests.ts'
import {regression as REGRESSION_TEST,fixedSearch as FIXED_SEARCH} from '../../shared/reading.ts'
import { all, get, parseJson, run, tx } from './db.ts';
import { canonicalJson, newId, nowIso, sha256 } from './ids.ts';
import { computeCostMicros, formatMicrosUsd } from './money.ts';
import { cloneFixture, ensureFixtureRepo } from './fixture.ts';
import { redactSecrets } from './security.ts';
import {
  appendRunEvent,
  createNotification,
  getRunRow,
  isTerminalStatus,
  liveElapsedMs,
  type ApprovalRow,
  type RunRow,
} from './runs.ts';
import { DEMO } from '../../shared/demo.ts';
import type { RunPricing, RunResult } from '../../shared/types.ts';

async function testWorkspace(row:RunRow,repoDir:string){
 if(row.machine_kind==='demo')return runNodeTests(repoDir,row.id,config.stepTimeoutMs)
 const start=Date.now()
 const result=await remoteTests(row,repoDir)
 const counts=parseTestCounts(result.output)
 return {...result,...counts,testsPassed:counts.passed,testsTotal:counts.total,durationMs:Date.now()-start}
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function pricingOf(row: RunRow): RunPricing {
  return parseJson<RunPricing>(row.pricing_snapshot_json, {
    model: { inputPerMillionMicros: 0, outputPerMillionMicros: 0, source: '', updatedAt: '' },
    compute: { ratePerMinuteMicros: 0, minimumMinutes: 0, label: '', testTariff: false },
    storage: { ratePerMinuteMicros: 0 },
    reservedModelMicros: 0,
    reservedComputeMicros: 0,
    currency: 'USD',
  });
}

interface TestResult {
  exitCode: number;
  output: string;
  durationMs: number;
  passed: number;
  failed: number;
  total: number;
}

function stripAnsi(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/\u001b\[[0-9;]*m/g, '');
}

export function parseTestCounts(output: string): { passed: number; failed: number; total: number } {
  const text = stripAnsi(output);
  const passMatch = text.match(/^\s*(?:#|ℹ)\s*pass\s+(\d+)/m);
  const failMatch = text.match(/^\s*(?:#|ℹ)\s*fail\s+(\d+)/m);
  if (passMatch || failMatch) {
    const passed = passMatch ? Number(passMatch[1]) : 0;
    const failed = failMatch ? Number(failMatch[1]) : 0;
    return { passed, failed, total: passed + failed };
  }
  const checks = (text.match(/^\s*(?:✔|✖|ok \d+|not ok \d+)/gm) ?? []).length;
  const failed = (text.match(/^\s*(?:✖|not ok \d+)/gm) ?? []).length;
  return { passed: Math.max(0, checks - failed), failed, total: checks };
}

/** Запуск ограниченного набора тестов через node --test в рабочей копии. */
export async function runNodeTests(
  cwd: string,
  runId: string,
  timeoutMs: number,
): Promise<TestResult & { testsPassed: number; testsTotal: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    const safeEnv: Record<string, string> = {
      PATH: process.env.PATH ?? '',
      SYSTEMROOT: process.env.SYSTEMROOT ?? '',
      TEMP: process.env.TEMP ?? '',
      TMP: process.env.TMP ?? '',
      HOME: process.env.HOME ?? process.env.USERPROFILE ?? '',
      NO_COLOR: '1',
      FORCE_COLOR: '0',
    };
    const child = spawn(process.execPath, ['--test', 'search.test.mjs'], {
      cwd,
      env: safeEnv,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let settled = false;
    const append = (chunk: Buffer) => {
      if (out.length < 200_000) out += chunk.toString('utf8');
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    const killTimer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }, timeoutMs);
    const cancelTimer = setInterval(() => {
      const r = get<{ cancel_requested: number }>('SELECT cancel_requested FROM runs WHERE id = ?', runId);
      if (r?.cancel_requested) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
    }, 100);
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      clearInterval(cancelTimer);
      const counts = parseTestCounts(out);
      resolve({
        exitCode: code === null ? (signal ? 124 : 1) : code,
        output: stripAnsi(out).trim(),
        durationMs: Date.now() - started,
        ...counts,
        testsPassed: counts.passed,
        testsTotal: counts.total,
      });
    };
    child.on('error', (err) => {
      out += `\nОшибка запуска: ${err.message}`;
      finish(127, null);
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

function applyGit(repoDir: string, args: string[]): string {
  return spawnSyncText('git', args, repoDir);
}

function spawnSyncText(cmd: string, args: string[], cwd: string, timeoutMs = 15_000): string {
  // Небольшая синхронная обёртка без shell: безопасно для путей Windows.
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '0' },
  });
  if (res.status !== 0) {
    throw new Error(`git ${args[0] ?? ''}: ${(res.stderr || res.stdout || '').trim().slice(0, 300)}`);
  }
  return String(res.stdout ?? '');
}

function gitSync(args: string[], cwd: string): string {
  return spawnSyncText('git', ['-c', 'core.autocrlf=false', ...args], cwd);
}

function parseNumstat(diffStat: string): { path: string; additions: number; deletions: number }[] {
  return diffStat
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [add, del, ...rest] = line.split('\t');
      return {
        path: rest.join('\t'),
        additions: add === '-' ? 0 : Number(add) || 0,
        deletions: del === '-' ? 0 : Number(del) || 0,
      };
    });
}

function saveArtifact(runId: string, kind: 'patch' | 'diff' | 'test_report' | 'file_diff', name: string, content: string): string {
  const id = newId('art');
  const buf = Buffer.from(content, 'utf8');
  run(
    `INSERT INTO artifacts (id, run_id, kind, name, content, sha256, bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    runId,
    kind,
    name,
    content,
    sha256(buf),
    buf.length,
    nowIso(),
  );
  return id;
}

/**
 * Начисляет фактическую стоимость вычислений в рамках резерва.
 * Списывает с баланса аккаунта и создаёт подтверждённую запись usage + ledger.
 */
function settleCompute(row: RunRow, elapsedMs: number, descriptionSuffix: string, meterLabel: string): { computeMicros: number; totalMicros: number; billedElapsedMs: number } {
  const pricing = pricingOf(row);
  const maxMs = row.limits_json ? parseJson<{ timeLimitMinutes: number }>(row.limits_json, { timeLimitMinutes: 0 }).timeLimitMinutes * 60_000 : elapsedMs;
  const billedElapsedMs = Math.min(elapsedMs, maxMs);
  const raw = computeCostMicros(billedElapsedMs, pricing.compute.ratePerMinuteMicros);
  const maxCompute = Math.max(0, row.reserved_micros - row.cost_model_micros);
  const computeMicros = Math.min(raw, maxCompute);
  const totalMicros = row.cost_model_micros + computeMicros;
  const now = nowIso();

  if (totalMicros > 0) {
    const usageId = newId('use');
    run(
      `INSERT INTO usage_entries (
        id, account_id, run_id, category, source, description, amount_micros, status, billable,
        project_id, machine_id, model_id, provider, occurred_at, created_at, metadata_json
      ) VALUES (?, ?, ?, 'compute', ?, ?, ?, 'confirmed', 1, ?, ?, ?, 'workspace', ?, ?, ?)`,
      usageId,
      row.account_id,
      row.id,
      'demo_stand',
      `Демо-стенд: ${(billedElapsedMs / 1000).toFixed(1)} с · ${meterLabel}${descriptionSuffix}`,
      totalMicros,
      row.project_id,
      row.machine_id,
      row.model_id,
      now,
      now,
      JSON.stringify({
        elapsedMs: billedElapsedMs,
        ratePerMinuteMicros: pricing.compute.ratePerMinuteMicros,
        tariffVersion: 'demo-stand-v1',
        testTariff: pricing.compute.testTariff,
        runId: row.id,
      }),
    );
    const acc = get<{ balance_micros: number }>('SELECT balance_micros FROM accounts WHERE id = ?', row.account_id);
    const balance = acc?.balance_micros ?? 0;
    const charge = Math.min(totalMicros, Math.max(0, balance));
    const newBalance = balance - charge;
    run('UPDATE accounts SET balance_micros = ? WHERE id = ?', newBalance, row.account_id);
    run(
      `INSERT INTO ledger_entries (id, account_id, kind, amount_micros, balance_after_micros, description, reference_id, created_at)
       VALUES (?, ?, 'run_charge', ?, ?, ?, ?, ?)`,
      newId('led'),
      row.account_id,
      -charge,
      newBalance,
      `Вычисления демо-стенда по задаче «${row.title}»`,
      row.id,
      now,
    );
  }
  return { computeMicros, totalMicros, billedElapsedMs };
}

function expirePendingApprovals(runId: string, status: 'expired' | 'stale', note: string): void {
  const pending = all<ApprovalRow>("SELECT * FROM approvals WHERE run_id = ? AND status = 'pending'", runId);
  for (const a of pending) {
    run('UPDATE approvals SET status = ?, resolution_note = ?, decided_at = ? WHERE id = ?', status, note, nowIso(), a.id);
    appendRunEvent(runId, 'approval.resolved', { approvalId: a.id, status, note });
  }
}

function finalizeFailed(runId: string, outcome: string, message: string, extra?: { artifacts?: boolean; repoDir?: string; baseRevision?: string }): void {
  const row = getRunRow(runId);
  if (!row || isTerminalStatus(row.status)) return;
  const now = nowIso();
  const elapsedMs = liveElapsedMs(row);
  expirePendingApprovals(runId, 'stale', 'Задача остановлена');
  const cost = settleCompute(row, elapsedMs, '', 'тестовый тариф');
  let artifactIds: RunResult['artifactIds'] = {};
  if (extra?.artifacts && extra.repoDir && extra.baseRevision) {
    try {
      const diff = gitSync(['diff', '--no-color', '--no-ext-diff', extra.baseRevision, '--'], extra.repoDir);
      if (diff.trim()) {
        artifactIds = {
          diff: saveArtifact(runId, 'diff', 'changes.diff', diff),
          patch: saveArtifact(runId, 'patch', `${DEMO.projectName}.patch`, diff),
        };
      }
    } catch {
      // не удалось сохранить частичный diff — не мешаем финализации
    }
  }
  const cleanMessage = redactSecrets(message).slice(0, 600);
  run(
    `UPDATE runs SET status = 'failed', outcome = ?, finished_at = ?, active_since = NULL, elapsed_ms = ?,
       reserved_micros = 0, cost_compute_micros = ?, cost_total_micros = ?, error = ?, cancel_requested = 0, pause_requested = 0
     WHERE id = ?`,
    outcome,
    now,
    elapsedMs,
    cost.computeMicros,
    cost.totalMicros,
    cleanMessage,
    runId,
  );
  appendRunEvent(runId, 'run.failed', { outcome, message: cleanMessage, elapsedMs, costs: { computeMicros: cost.computeMicros, totalMicros: cost.totalMicros }, artifactIds });
  appendRunEvent(runId, 'run.status', { status: 'failed', previous: row.status, label: 'Ошибка', message: cleanMessage });
  createNotification(row.account_id, 'run_failed', 'Задача завершилась с ошибкой', cleanMessage, { runId });
}

export { finalizeCancelled, finalizeFailed };

export function finalizeInterruptedUncertain(runId: string): void {
  const row = getRunRow(runId);
  if (!row || isTerminalStatus(row.status)) return;
  finalizeFailed(
    runId,
    'interrupted_uncertain',
    'Исполнитель был перезапущен во время выполнения операции. Результат не подтверждён автоматически — проверьте файлы и тесты вручную. Опасное действие не повторялось.',
  );
}

function finalizeCancelled(runId: string, repoDir: string, baseRevision: string): void {
  const row = getRunRow(runId);
  if (!row || isTerminalStatus(row.status)) return;
  const now = nowIso();
  const elapsedMs = liveElapsedMs(row);
  expirePendingApprovals(runId, 'expired', 'Задача отменена пользователем');
  const cost = settleCompute(row, elapsedMs, '', 'тестовый тариф');
  let artifactIds: RunResult['artifactIds'] = {};
  let changedFiles: RunResult['changedFiles'] = [];
  try {
    if (fs.existsSync(repoDir)) {
      const diff = gitSync(['diff', '--no-color', '--no-ext-diff', baseRevision, '--'], repoDir);
      const numstat = gitSync(['diff', '--numstat', baseRevision, '--'], repoDir);
      changedFiles = parseNumstat(numstat);
      if (diff.trim()) {
        artifactIds = {
          diff: saveArtifact(runId, 'diff', 'changes.diff', diff),
          patch: saveArtifact(runId, 'patch', `${DEMO.projectName}.patch`, diff),
        };
      }
    }
  } catch {
    // ignore
  }
  const result: RunResult = {
    outcome: 'cancelled',
    summary: 'Задача отменена. Незавершённые изменения сохранены в diff, повторный прогон не выполнялся.',
    tests: { before: null, after: null, rerunSkipped: true },
    changedFiles,
    artifactIds,
    verification: null,
    unresolved: ['Задача остановлена до подтверждённых проверок'],
  };
  run(
    `UPDATE runs SET status = 'cancelled', outcome = 'cancelled', finished_at = ?, active_since = NULL, elapsed_ms = ?,
       reserved_micros = 0, cost_compute_micros = ?, cost_total_micros = ?, result_json = ?, cancel_requested = 0, pause_requested = 0
     WHERE id = ?`,
    now,
    elapsedMs,
    cost.computeMicros,
    cost.totalMicros,
    JSON.stringify(result),
    runId,
  );
  appendRunEvent(runId, 'run.cancelled', { elapsedMs, costs: { computeMicros: cost.computeMicros, totalMicros: cost.totalMicros }, artifactIds });
  appendRunEvent(runId, 'run.status', { status: 'cancelled', previous: row.status, label: 'Отменена', message: 'Остановлена по запросу пользователя' });
  createNotification(row.account_id, 'run_cancelled', 'Задача отменена', `«${row.title}» остановлена. Частичный diff сохранён.`, { runId });
}

interface StepInfo {
  stepId: string;
  kind: 'read' | 'edit' | 'test' | 'analyze';
  verb: string;
  object: string;
  detail?: string;
  tool: string;
}

/** Проверяет отмену, паузу, лимиты времени и бюджета перед шагом. Возвращает false, если выполнение прекращено. */
async function checkpoint(runId: string, repoDir: string, baseRevision: string): Promise<boolean> {
  while (true) {
    const row = getRunRow(runId);
    if (!row || isTerminalStatus(row.status)) return false;
    if (row.cancel_requested) {
      finalizeCancelled(runId, repoDir, baseRevision);
      return false;
    }
    const elapsedMs = liveElapsedMs(row);
    const limits = parseJson<{ timeLimitMinutes: number; budgetMicros: number }>(row.limits_json, { timeLimitMinutes: 20, budgetMicros: row.budget_micros });
    if (elapsedMs >= limits.timeLimitMinutes * 60_000) {
      finalizeLimit(runId, 'time_limit', `Достигнут лимит времени ${limits.timeLimitMinutes} мин. Новые вызовы не запускаются.`, repoDir, baseRevision);
      return false;
    }
    const pricing = pricingOf(row);
    const projected = computeCostMicros(elapsedMs, pricing.compute.ratePerMinuteMicros);
    if (pricing.compute.ratePerMinuteMicros>0&&projected >= Math.min(limits.budgetMicros, row.reserved_micros)) {
      finalizeLimit(runId, 'budget_limit', 'Достигнут бюджет задачи. Новые вызовы не запускаются.', repoDir, baseRevision);
      return false;
    }
    if (row.pause_requested) {
      // Пауза после текущего шага: останавливаем таймер и не тарифицируем время ожидания.
      if (row.status !== 'paused') {
        const corrected = liveElapsedMs(row, Date.now());
        run("UPDATE runs SET status = 'paused', elapsed_ms = ?, active_since = NULL WHERE id = ?", corrected, runId);
        appendRunEvent(runId, 'run.status', { status: 'paused', previous: row.status, label: 'На паузе', message: 'Пауза после текущего шага. Машина не тарифицируется.' });
        createNotification(row.account_id, 'run_paused', 'Задача на паузе', 'Текущий шаг завершён, таймер остановлен.', { runId });
      }
      // Ждём продолжения или отмены
      await sleep(100);
      const cur = getRunRow(runId);
      if (!cur) return false;
      if (cur.cancel_requested) {
        finalizeCancelled(runId, repoDir, baseRevision);
        return false;
      }
      if (cur.pause_requested) continue;
      // resumeRun already recorded the transition and restarted the clock.
      continue;
    }
    return true;
  }
}

function finalizeLimit(runId: string, outcome: 'time_limit' | 'budget_limit', message: string, repoDir: string, baseRevision: string): void {
  const row = getRunRow(runId);
  if (!row || isTerminalStatus(row.status)) return;
  const now = nowIso();
  const elapsedMs = liveElapsedMs(row);
  expirePendingApprovals(runId, 'expired', 'Достигнут лимит задачи');
  const cost = settleCompute(row, elapsedMs, '', 'тестовый тариф');
  const artifactIds: RunResult['artifactIds'] = {};
  let changedFiles: RunResult['changedFiles'] = [];
  try {
    const diff = gitSync(['diff', '--no-color', '--no-ext-diff', baseRevision, '--'], repoDir);
    changedFiles = parseNumstat(gitSync(['diff', '--numstat', baseRevision, '--'], repoDir));
    if (diff.trim()) {
      artifactIds.diff = saveArtifact(runId, 'diff', 'changes.diff', diff);
      artifactIds.patch = saveArtifact(runId, 'patch', `${DEMO.projectName}.patch`, diff);
    }
  } catch {
    // ignore
  }
  const result: RunResult = {
    outcome,
    summary: message,
    tests: { before: null, after: null, rerunSkipped: true },
    changedFiles,
    artifactIds,
    verification: null,
    unresolved: ['Лимит задачи исчерпан — проверки не подтверждены'],
  };
  run(
    `UPDATE runs SET status = 'limit_reached', outcome = ?, finished_at = ?, active_since = NULL, elapsed_ms = ?,
       reserved_micros = 0, cost_compute_micros = ?, cost_total_micros = ?, error = ?, result_json = ?, pause_requested = 0
     WHERE id = ?`,
    outcome,
    now,
    elapsedMs,
    cost.computeMicros,
    cost.totalMicros,
    message,
    JSON.stringify(result),
    runId,
  );
  appendRunEvent(runId, 'run.failed', { outcome, message, elapsedMs, costs: { computeMicros: cost.computeMicros, totalMicros: cost.totalMicros }, artifactIds });
  appendRunEvent(runId, 'run.status', { status: 'limit_reached', previous: row.status, label: 'Достигнут лимит', message });
  createNotification(row.account_id, 'run_limit', 'Достигнут лимит задачи', message, { runId });
}

async function stepStart(runId: string, info: Omit<StepInfo, 'stepId'> & { stepId?: string }): Promise<string> {
  const stepId = info.stepId ?? newId('stp');
  appendRunEvent(runId, 'step.started', {
    stepId,
    kind: info.kind,
    verb: info.verb,
    object: info.object,
    detail: info.detail ?? null,
    tool: info.tool,
  });
  return stepId;
}

function stepComplete(
  runId: string,
  stepId: string,
  info: StepInfo,
  data: {
    durationMs: number;
    status?: 'ok' | 'failed';
    detail?: string;
    call?: Record<string, unknown>;
    output?: string;
    exitCode?: number | null;
    diff?: string;
    tests?: { passed: number; total: number };
    summary?: string;
  },
): void {
  appendRunEvent(runId, 'step.completed', {
    stepId,
    kind: info.kind,
    verb: info.verb,
    object: info.object,
    detail: data.detail ?? info.detail ?? null,
    tool: info.tool,
    status: data.status ?? 'ok',
    durationMs: Math.max(0, Math.round(data.durationMs)),
    call: data.call ?? null,
    output: data.output ? data.output.slice(-12_000) : undefined,
    exitCode: data.exitCode ?? undefined,
    diff: data.diff ? data.diff.slice(0, 20_000) : undefined,
    tests: data.tests ?? undefined,
    summary: data.summary ?? undefined,
  });
}

function makeApproval(runId: string, row: RunRow, workspaceRevision: string): ApprovalRow {
  const existing = get<ApprovalRow>('SELECT * FROM approvals WHERE run_id = ? ORDER BY created_at DESC LIMIT 1', runId);
  if (existing && existing.status !== 'expired') return existing;
  const argv = ['node', '--test', 'search.test.mjs'];
  const cwd = '.';
  const approvalId = newId('ap');
  const operationHash = sha256(canonicalJson({ runId, tool: 'run_tests', argv, cwd, workspaceRevision }));
  const expiresAt = new Date(Date.now() + config.approvalTtlMs).toISOString();
  const payload = {
    argv,
    cwd,
    workspaceRevision,
    command: argv.join(' '),
    tool: 'run_tests',
    reason: 'Повторный запуск тестов после изменения кода. Профиль требует подтверждения перед этой командой.',
    consequences: row.machine_kind!=='demo'?`Три теста в отдельной копии на ${row.machine_label}. После успеха сервер проверит патч в чистой копии. ${row.machine_kind==='container'?'Аренда оплачивается до подтверждённой остановки.':''}`:
      'Будут выполнены 3 теста в рабочей копии. При успехе сервер применит патч в отдельной чистой копии и проверит её теми же тестами. Во время ожидания действует тестовый тариф $0,04/мин. При отказе повторного прогона не будет.',
    expiresAt,
    machineLabel: row.machine_label,
  };
  run(
    `INSERT INTO approvals (id, run_id, account_id, operation_hash, tool, payload_json, reason, status, expires_at, created_at)
     VALUES (?, ?, ?, ?, 'run_tests', ?, ?, 'pending', ?, ?)`,
    approvalId,
    runId,
    row.account_id,
    operationHash,
    JSON.stringify(payload),
    payload.reason,
    expiresAt,
    nowIso(),
  );
  return get<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', approvalId)!;
}

function baseCostData(row: RunRow, computeMicros: number, totalMicros: number, elapsedMs: number) {
  return {
    modelMicros: row.cost_model_micros,
    computeMicros,
    storageMicros: 0,
    totalMicros,
    elapsedMs,
  };
}

/**
 * Основной сценарий демо. Идемпотентно возобновляем после перезапуска:
 * рабочая копия всегда клонируется заново из начальной ревизии, approvals пересоздаются.
 */
export async function executeDemoRun(runId: string, onHeartbeat: () => void): Promise<void> {
  const initial = getRunRow(runId);
  if (!initial || isTerminalStatus(initial.status)) return;
  const stepMs = config.demoStepMs;
  const workRoot = path.join(config.runsDir, runId);
  const repoDir = path.join(workRoot, 'repo');
  let baseRevision = '';
  let stepIndex = 0;
  let beforeFix:{passed:number;total:number}|null=null

  try {
    const fixture = ensureFixtureRepo();

    // Подготовка: чистая рабочая копия
    run("UPDATE runs SET status = 'preparing', error = NULL, outcome = NULL, result_json = NULL, base_revision = ? WHERE id = ?", fixture.baseRevision, runId);
    run('UPDATE runs SET active_since = ?, started_at = COALESCE(started_at, ?) WHERE id = ?', nowIso(), nowIso(), runId);
    appendRunEvent(runId, 'run.status', {
      status: 'preparing',
      previous: initial.status,
      label: 'Готовит окружение',
      message: 'Создаёт изолированную рабочую копию reading-list',
    });
    cloneFixture(repoDir, fixture.baseRevision);
    baseRevision = fixture.baseRevision;
    const workspaceId = newId('wsp');
    run(
      `INSERT INTO workspaces (id, project_id, account_id, base_revision, path, dirty, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`,
      workspaceId,
      initial.project_id,
      initial.account_id,
      fixture.baseRevision,
      path.relative(config.rootDir, repoDir),
      nowIso(),
    );
    run('UPDATE runs SET workspace_id = ? WHERE id = ?', workspaceId, runId);
    await sleep(Math.min(stepMs * 0.6, 1200));
    if (!(await checkpoint(runId, repoDir, baseRevision))) return;

    run("UPDATE runs SET status = 'running' WHERE id = ?", runId);
    appendRunEvent(runId, 'run.status', {
      status: 'running',
      previous: 'preparing',
      label: 'Проверяет поиск',
      message: 'Агент изучает проект и воспроизводит ошибку',
    });

    // Шаг 1. Читает search.mjs
    {
      const info: StepInfo = { stepId: `stp_${++stepIndex}`, kind: 'read', verb: 'Открыл', object: 'search.mjs', tool: 'read_file', detail: 'ищет функцию поиска' };
      if(!(await checkpoint(runId, repoDir, baseRevision)))return
      await stepStart(runId, info);
      const t = Date.now();
      await sleep(stepMs);
      if (!(await checkpoint(runId, repoDir, baseRevision))) return;
      const source = fs.readFileSync(path.join(repoDir, 'search.mjs'), 'utf8');
      const lines = source.split(/\r?\n/).filter((l, i, arr) => i < arr.length - 1 || l !== '').length;
      stepComplete(runId, info.stepId, info, {
        durationMs: Date.now() - t,
        detail: `${lines} строки · export function search(books, query)`,
        call: { tool: 'read_file', path: 'search.mjs' },
        output: source,
        summary: 'Фильтрация идёт через book.includes(query) без нормализации запроса.',
      });
    }

    // Шаг 2. Добавляет регрессионный тест
    {
      const info: StepInfo = { stepId: `stp_${++stepIndex}`, kind: 'edit', verb: 'Добавил', object: 'тест на пробелы', tool: 'edit_file', detail: 'search.test.mjs' };
      if(!(await checkpoint(runId, repoDir, baseRevision)))return
      await stepStart(runId, info);
      const t = Date.now();
      await sleep(stepMs);
      if (!(await checkpoint(runId, repoDir, baseRevision))) return;
      const testPath = path.join(repoDir, 'search.test.mjs');
      const before = fs.readFileSync(testPath, 'utf8');
      const after = before.replace(/\s*$/, '\n') + REGRESSION_TEST;
      fs.writeFileSync(testPath, after, 'utf8');
      const diff = gitSync(['diff', '--no-color', '--', 'search.test.mjs'], repoDir);
      const added = diff.split(/\r?\n/).filter((l) => l.startsWith('+') && !l.startsWith('+++')).length;
      stepComplete(runId, info.stepId, info, {
        durationMs: Date.now() - t,
        detail: `search.test.mjs · +${added} строк`,
        call: { tool: 'edit_file', path: 'search.test.mjs', edit: 'append regression test' },
        diff,
        summary: `Регрессионный тест: search(["Dune", "Emma"], "  Dun  ") → ["Dune"].`,
      });
    }

    // Шаг 3. Первичный прогон: ожидаемое падение
    {
      const info: StepInfo = { stepId: `stp_${++stepIndex}`, kind: 'test', verb: 'Тест воспроизвёл', object: 'ошибку', tool: 'run_tests', detail: 'первичный прогон для воспроизведения' };
      if(!(await checkpoint(runId, repoDir, baseRevision)))return
      await stepStart(runId, info);
      const t = Date.now();
      await sleep(Math.min(stepMs * 0.5, 500));
      if(!(await checkpoint(runId, repoDir, baseRevision)))return
      const result = await testWorkspace(initial,repoDir);
      beforeFix={passed:result.passed,total:result.total}
      if (getRunRow(runId)?.cancel_requested) {
        finalizeCancelled(runId, repoDir, baseRevision);
        return;
      }
      // Фиксируем операцию первичного прогона (разрешена профилем только для воспроизведения)
      const opHash = sha256(`${runId}:baseline:run_tests`);
      run(
        `INSERT OR REPLACE INTO run_operations (id, run_id, tool, operation_hash, argv_json, cwd, status, exit_code, output, started_at, finished_at, created_at)
         VALUES (?, ?, 'run_tests_baseline', ?, ?, '.', 'succeeded', ?, ?, ?, ?, ?)`,
        newId('op'),
        runId,
        opHash,
        JSON.stringify(['node', '--test', 'search.test.mjs']),
        result.exitCode,
        result.output.slice(-40_000),
        new Date(t).toISOString(),
        nowIso(),
        nowIso(),
      );
      const expectedFailure = result.exitCode !== 0 && result.failed === 1 && result.passed===2;
      stepComplete(runId, info.stepId, info, {
        durationMs: Date.now() - t,
        status: expectedFailure ? 'ok' : 'failed',
        detail: expectedFailure ? `Ожидаемое падение: ${result.passed} прошло, ${result.failed} упал` : `Неожиданный результат: код ${result.exitCode}`,
        call: { tool: 'run_tests', argv: ['node', '--test', 'search.test.mjs'], cwd: '.' },
        output: result.output,
        exitCode: result.exitCode,
        tests: { passed: result.passed, total: result.total },
        summary: expectedFailure ? 'Новый тест падает на запросе с пробелами — ошибка воспроизведена.' : undefined,
      });
      if (!expectedFailure) {
        finalizeFailed(runId, 'unexpected_test_result', 'Первичный прогон не воспроизвёл ожидаемое падение. Сценарий остановлен.', { artifacts: true, repoDir, baseRevision });
        return;
      }
      if (!(await checkpoint(runId, repoDir, baseRevision))) return;
    }

    // Шаг 4. Исправляет функцию
    {
      const info: StepInfo = { stepId: `stp_${++stepIndex}`, kind: 'edit', verb: 'Изменил', object: 'обработку запроса', tool: 'edit_file', detail: 'search.mjs' };
      if(!(await checkpoint(runId, repoDir, baseRevision)))return
      await stepStart(runId, info);
      const t = Date.now();
      await sleep(stepMs);
      if (!(await checkpoint(runId, repoDir, baseRevision))) return;
      const searchPath = path.join(repoDir, 'search.mjs');
      const expression=initial.executor==='guided'?await strategy(initial,fs.readFileSync(searchPath,'utf8')):'query.trim()'
      if (!(await checkpoint(runId, repoDir, baseRevision))) return;
      fs.writeFileSync(searchPath, FIXED_SEARCH.replace('query.trim()',expression), 'utf8');
      const diff = gitSync(['diff', '--no-color', '--', 'search.mjs'], repoDir);
      stepComplete(runId, info.stepId, info, {
        durationMs: Date.now() - t,
        detail: `search.mjs · ${expression} · ${initial.model_label}`,
        call: { tool: 'edit_file', path: 'search.mjs', edit: expression },
        diff,
        summary: `Перед поиском: ${expression}`,
      });
    }

    if (!(await checkpoint(runId, repoDir, baseRevision))) return;

    // Запрос разрешения на повторный запуск тестов
    const revision = () => `sha256:${sha256(
      fs.readFileSync(path.join(repoDir, 'search.mjs'), 'utf8') + '\n' + fs.readFileSync(path.join(repoDir, 'search.test.mjs'), 'utf8'),
    )}`;
    const workspaceRevision = revision();
    const fresh = getRunRow(runId)!;
    const approval = tx(() => {
      const a = makeApproval(runId, fresh, workspaceRevision);
      const cur = getRunRow(runId)!;
      if (cur.status !== 'awaiting_approval') {
        run("UPDATE runs SET status = 'awaiting_approval' WHERE id = ?", runId);
        appendRunEvent(runId, 'run.status', {
          status: 'awaiting_approval',
          previous: cur.status,
          label: 'Проверяет исправление',
          message: 'Ждёт разрешения запустить тесты',
        });
      }
      const already = get<{ c: number }>("SELECT COUNT(*) AS c FROM run_events WHERE run_id = ? AND type = 'approval.requested' AND json_extract(payload_json, '$.approvalId') = ?", runId, a.id)!.c;
      if (!already) {
        appendRunEvent(runId, 'approval.requested', {
          approvalId: a.id,
          stepId: `stp_${stepIndex + 1}`,
          kind: 'approval',
          tool: a.tool,
          argv: ['node', '--test', 'search.test.mjs'],
          cwd: '.',
          workspaceRevision,
          command: 'node --test search.test.mjs',
          reason: JSON.parse(a.payload_json).reason,
          consequences: JSON.parse(a.payload_json).consequences,
          expiresAt: a.expires_at,
          verb: 'Ждёт разрешения',
          object: 'запустить тесты',
          detail: 'node --test search.test.mjs',
        });
        createNotification(fresh.account_id, 'approval', 'Нужно разрешение', `reading-list: запустить тесты после исправления (${formatMicrosUsd(fresh.budget_micros)})`, { runId, approvalId: a.id });
      }
      return a;
    });

    // Ожидание решения
    let decided: ApprovalRow | null = null;
    while (!decided) {
      onHeartbeat();
      await sleep(90);
      const cur = getRunRow(runId);
      if (!cur || isTerminalStatus(cur.status)) return;
      if (cur.cancel_requested) {
        finalizeCancelled(runId, repoDir, baseRevision);
        return;
      }
      const a = get<ApprovalRow>('SELECT * FROM approvals WHERE id = ?', approval.id)!;
      const limits = parseJson<{ timeLimitMinutes: number }>(cur.limits_json, { timeLimitMinutes: 20 });
      if (liveElapsedMs(cur) >= limits.timeLimitMinutes * 60_000) {
        finalizeLimit(runId, 'time_limit', `Достигнут лимит времени ${limits.timeLimitMinutes} мин, пока запрос ждал решения.`, repoDir, baseRevision);
        return;
      }
      if (a.status === 'pending' && a.expires_at <= nowIso()) {
        run("UPDATE approvals SET status = 'expired', resolution_note = ?, decided_at = ? WHERE id = ? AND status = 'pending'", 'Срок действия запроса истёк', nowIso(), a.id);
        appendRunEvent(runId, 'approval.resolved', { approvalId: a.id, status: 'expired', note: 'Срок действия запроса истёк — тесты не запускались' });
        finalizeFailed(runId, 'approval_expired', 'Разрешение не получено до истечения срока. Повторный запуск тестов не выполнялся.', { artifacts: true, repoDir, baseRevision });
        return;
      }
      if (a.status === 'allowed' || a.status === 'denied' || a.status === 'expired' || a.status === 'stale') {
        decided = a;
      }
    }

    // Сохраняем diff и патч в любом исходе (кроме отмены/ошибки выше)
    const diff = gitSync(['diff', '--no-color', '--no-ext-diff', baseRevision, '--'], repoDir);
    const numstat = gitSync(['diff', '--numstat', baseRevision, '--'], repoDir);
    const changedFiles = parseNumstat(numstat);
    const artifactIds: RunResult['artifactIds'] = {
      diff: saveArtifact(runId, 'diff', 'changes.diff', diff),
      patch: saveArtifact(runId, 'patch', `${DEMO.projectName}.patch`, diff),
    };

    if (decided.status === 'denied' || decided.status === 'expired' || decided.status === 'stale') {
      // Отказ: повторный прогон не выполнялся; проверяем только применимость патча к чистой копии (без запуска тестов).
      const verifyDir = path.join(workRoot, 'clean-verify');
      let applyOk = false;
      try {
        cloneFixture(verifyDir, baseRevision);
        const patchFile = path.join(workRoot, 'verify.patch');
        fs.writeFileSync(patchFile, diff, 'utf8');
        gitSync(['apply', '--check', patchFile], verifyDir);
        gitSync(['apply', patchFile], verifyDir);
        applyOk = true;
      } catch {
        applyOk = false;
      } finally {
        fs.rmSync(verifyDir, { recursive: true, force: true });
      }
      const now = nowIso();
      const curRow = getRunRow(runId)!;
      const elapsedMs = liveElapsedMs(curRow);
      const cost = settleCompute(curRow, elapsedMs, '', 'тестовый тариф');
      const denied = decided.status === 'denied';
      const denialNotice = decided.status==='stale'?'Действие изменилось. Запустите задачу заново и подтвердите новый запрос. Тесты не выполнялись.':denied
        ? 'Повторный запуск тестов отклонён пользователем. Изменения сохранены в diff и патче, но не проверены повторным прогоном.'
        : 'Срок разрешения истёк. Повторный запуск тестов не выполнялся; изменения сохранены в diff и патче.';
      const result: RunResult = {
        outcome: decided.status==='stale'?'operation_changed':denied ? 'verification_declined' : 'approval_expired',
        summary: denialNotice,
        tests: { before:beforeFix, after: null, rerunSkipped: true, addedTest: DEMO.regressionTestName },
        changedFiles,
        artifactIds,
        verification: {
          applyCheck: applyOk,
          applied: applyOk,
          testsPassed: 0,
          testsTotal: 0,
          verifiedAt: now,
          cleanCopy: true,
          ...( { testsSkipped: true } as Record<string, unknown>),
        },
        denialNotice,
        unresolved: denied
          ? ['Повторный прогон тестов не состоялся по решению пользователя']
          : ['Разрешение истекло — тесты после исправления не запускались'],
      };
      const report = JSON.stringify(
        { outcome: result.outcome, before: result.tests.before, after: null, rerunSkipped: true, applyCheck: applyOk, denialNotice, generatedAt: now },
        null,
        2,
      );
      artifactIds.report = saveArtifact(runId, 'test_report', 'test-report.json', report);
      run(
        `UPDATE runs SET status = 'succeeded', outcome = ?, finished_at = ?, active_since = NULL, elapsed_ms = ?,
           reserved_micros = 0, cost_compute_micros = ?, cost_total_micros = ?, error = NULL, result_json = ?, pause_requested = 0
         WHERE id = ?`,
        result.outcome,
        now,
        elapsedMs,
        cost.computeMicros,
        cost.totalMicros,
        JSON.stringify(result),
        runId,
      );
      appendRunEvent(runId, 'run.completed', {
        outcome: result.outcome,
        summary: denialNotice,
        tests: result.tests,
        changedFiles,
        costs: baseCostData(curRow, cost.computeMicros, cost.totalMicros, elapsedMs),
        artifactIds,
        verification: result.verification,
        denialNotice,
        unresolved: result.unresolved,
      });
      appendRunEvent(runId, 'run.status', { status: 'succeeded', previous: 'awaiting_approval', label: 'Завершена', message: 'Повторный прогон не выполнялся' });
      createNotification(curRow.account_id, 'run_completed', 'Задача завершена', `reading-list: повторный прогон не выполнялся, diff сохранён.`, { runId });
      return;
    }

    // Разрешено один раз: выполняем операцию ровно один раз (идемпотентно по operation_hash)
    if (revision()!==workspaceRevision) {
      finalizeFailed(runId,'operation_changed','Файлы изменились. Запустите задачу заново для нового запроса.');
      return;
    }
    const operationHash = decided.operation_hash;
    const existingOp = get<{ id: string; status: string; exit_code: number | null; output: string | null }>(
      'SELECT * FROM run_operations WHERE run_id = ? AND operation_hash = ?',
      runId,
      operationHash,
    );
    if (existingOp && existingOp.status === 'started') {
      finalizeInterruptedUncertain(runId);
      return;
    }
    let testResult: TestResult | null = null;
    if (existingOp && existingOp.status === 'succeeded' && existingOp.exit_code !== null) {
      testResult = {
        exitCode: existingOp.exit_code,
        output: existingOp.output ?? '',
        durationMs: 0,
        ...parseTestCounts(existingOp.output ?? ''),
      };
    } else {
      const opId = newId('op');
      const startedAt = nowIso();
      // Уникальный индекс (run_id, operation_hash) гарантирует один запуск даже при гонке.
      const inserted = run(
        `INSERT OR IGNORE INTO run_operations (id, run_id, tool, operation_hash, argv_json, cwd, status, started_at, created_at)
         VALUES (?, ?, 'run_tests', ?, ?, '.', 'started', ?, ?)`,
        opId,
        runId,
        operationHash,
        JSON.stringify(['node', '--test', 'search.test.mjs']),
        startedAt,
        startedAt,
      );
      if (inserted.changes === 0) {
        finalizeInterruptedUncertain(runId);
        return;
      }
      const info: StepInfo = {
        stepId: `stp_${++stepIndex}`,
        kind: 'test',
        verb: 'Проверил',
        object: 'исправление',
        tool: 'run_tests',
        detail: 'повторный прогон после разрешения',
      };
      await stepStart(runId, info);
      const t = Date.now();
      await sleep(Math.min(stepMs * 0.5, 500));
      if(revision()!==workspaceRevision)throw Error('Содержимое рабочей копии изменилось. Требуется новый запуск.')
      if (!(await checkpoint(runId, repoDir, baseRevision))) return;
      testResult = await testWorkspace(initial,repoDir);
      if (getRunRow(runId)?.cancel_requested) {
        run("UPDATE run_operations SET status = 'unknown', output = ?, finished_at = ? WHERE id = ? AND status = 'started'", testResult.output.slice(-80_000), nowIso(), opId);
        finalizeCancelled(runId, repoDir, baseRevision);
        return;
      }
      run(
        `UPDATE run_operations SET status = 'succeeded', exit_code = ?, output = ?, finished_at = ? WHERE id = ? AND status = 'started'`,
        testResult.exitCode,
        testResult.output.slice(-80_000),
        nowIso(),
        opId,
      );
      stepComplete(runId, info.stepId, info, {
        durationMs: Math.max(testResult.durationMs, Date.now() - t),
        status: testResult.exitCode === 0 && testResult.failed === 0 && testResult.passed===3 ? 'ok' : 'failed',
        detail: testResult.exitCode === 0 ? `${testResult.passed} из ${testResult.total} тестов прошли` : `${testResult.passed} прошло, ${testResult.failed} упало`,
        call: { tool: 'run_tests', argv: ['node', '--test', 'search.test.mjs'], cwd: '.' },
        output: testResult.output,
        exitCode: testResult.exitCode,
        tests: { passed: testResult.passed, total: testResult.total },
        summary: testResult.exitCode === 0 ? 'Все тесты, включая регрессионный, проходят.' : 'Тесты после исправления не прошли.',
      });
    }

    if (!testResult || testResult.exitCode !== 0 || testResult.failed > 0||testResult.passed!==3) {
      // Фиксируем неуспех с сохранённым diff
      const now = nowIso();
      const curRow = getRunRow(runId)!;
      const elapsedMs = liveElapsedMs(curRow);
      const cost = settleCompute(curRow, elapsedMs, '', 'тестовый тариф');
      const result: RunResult = {
        outcome: 'tests_failed',
        summary: 'Повторный прогон тестов не прошёл. Изменения не рекомендуются к применению.',
        tests: { before:beforeFix, after: testResult ? { passed: testResult.passed, total: testResult.total } : null, addedTest: DEMO.regressionTestName },
        changedFiles,
        artifactIds,
        verification:null,
        unresolved: ['Тесты после исправления не прошли'],
      };
      artifactIds.report = saveArtifact(runId, 'test_report', 'test-report.json', JSON.stringify({ outcome: result.outcome, output: testResult?.output ?? '' }, null, 2));
      run(
        `UPDATE runs SET status = 'failed', outcome = 'tests_failed', finished_at = ?, active_since = NULL, elapsed_ms = ?,
           reserved_micros = 0, cost_compute_micros = ?, cost_total_micros = ?, error = ?, result_json = ? WHERE id = ?`,
        now,
        elapsedMs,
        cost.computeMicros,
        cost.totalMicros,
        'Тесты после исправления не прошли',
        JSON.stringify(result),
        runId,
      );
      appendRunEvent(runId, 'run.failed', { outcome: 'tests_failed', message: result.summary, elapsedMs, costs: baseCostData(curRow, cost.computeMicros, cost.totalMicros, elapsedMs), artifactIds });
      appendRunEvent(runId, 'run.status', { status: 'failed', previous: curRow.status, label: 'Ошибка', message: result.summary });
      createNotification(curRow.account_id, 'run_failed', 'Тесты не прошли', 'reading-list: повторный прогон тестов не прошёл.', { runId });
      return;
    }

    // Проверка патча в чистой копии: git apply --check → apply → тесты
    const verifyDir = path.join(workRoot, 'clean-verify');
    let applyCheck = false;
    let applied = false;
    let verifyPassed = 0;
    let verifyTotal = 0;
    let verifyOutput = '';
    try {
      cloneFixture(verifyDir, baseRevision);
      const patchFile = path.join(workRoot, 'verify.patch');
      fs.writeFileSync(patchFile, diff, 'utf8');
      gitSync(['apply', '--check', patchFile], verifyDir);
      applyCheck = true;
      gitSync(['apply', patchFile], verifyDir);
      applied = true;
      const verified = await runNodeTests(verifyDir, runId, config.stepTimeoutMs);
      verifyPassed = verified.passed;
      verifyTotal = verified.total;
      verifyOutput = verified.output;
      if (verified.exitCode !== 0 || verified.failed > 0||verified.passed!==3) {
        throw new Error('Тесты в чистой копии после применения патча не прошли');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Проверка патча в чистой копии не удалась';
      finalizeFailed(runId, 'verification_failed', `Патч не подтверждён в чистой копии: ${message}`, { artifacts: true, repoDir, baseRevision });
      return;
    } finally {
      fs.rmSync(verifyDir, { recursive: true, force: true });
    }

    const now = nowIso();
    const curRow = getRunRow(runId)!;
    const elapsedMs = liveElapsedMs(curRow);
    const cost = settleCompute(curRow, elapsedMs, '', 'тестовый тариф');
    const verifiedAt = now;
    const result: RunResult = {
      outcome: 'tests_passed',
      summary: 'Ошибка исправлена: пробелы по краям запроса игнорируются. Патч проверен в чистой копии.',
      tests: {
        before:beforeFix,
        after: { passed: testResult.passed, total: testResult.total },
        addedTest: DEMO.regressionTestName,
      },
      changedFiles,
      artifactIds,
      verification: {
        applyCheck,
        applied,
        testsPassed: verifyPassed,
        testsTotal: verifyTotal,
        verifiedAt,
        cleanCopy: true,
      },
      unresolved: [],
    };
    const report = JSON.stringify(
      {
        outcome: 'tests_passed',
        initialRun: {...beforeFix,failed:beforeFix.total-beforeFix.passed},
        finalRun: testResult,
        cleanCopyVerification: { applyCheck, applied, passed: verifyPassed, failed: verifyTotal - verifyPassed, total: verifyTotal, output: verifyOutput },
        changedFiles,
        generatedAt: now,
      },
      null,
      2,
    );
    result.artifactIds.report = saveArtifact(runId, 'test_report', 'test-report.json', report);
    const updated = run(
      `UPDATE runs SET status = 'succeeded', outcome = 'tests_passed', finished_at = ?, active_since = NULL, elapsed_ms = ?,
         reserved_micros = 0, cost_compute_micros = ?, cost_total_micros = ?, error = NULL, result_json = ?, pause_requested = 0
       WHERE id = ? AND status NOT IN ('succeeded', 'failed', 'cancelled', 'limit_reached')`,
      now,
      elapsedMs,
      cost.computeMicros,
      cost.totalMicros,
      JSON.stringify(result),
      runId,
    );
    if (updated.changes === 0) return;
    appendRunEvent(runId, 'run.completed', {
      outcome: result.outcome,
      summary: result.summary,
      tests: result.tests,
      changedFiles,
      costs: baseCostData(curRow, cost.computeMicros, cost.totalMicros, elapsedMs),
      artifactIds: result.artifactIds,
      verification: result.verification,
      unresolved: [],
    });
    appendRunEvent(runId, 'run.status', { status: 'succeeded', previous: 'awaiting_approval', label: 'Завершена', message: 'Проверки подтверждены' });
    createNotification(
      curRow.account_id,
      'run_completed',
      'Задача завершена',
      `reading-list: ${verifyPassed} из ${verifyTotal} тестов, патч проверен в чистой копии.`,
      { runId },
    );
  } catch (err) {
    if(getRunRow(runId)?.cancel_requested){finalizeCancelled(runId,repoDir,baseRevision);return}
    const message = err instanceof Error ? redactSecrets(err.message) : 'Неизвестная ошибка исполнителя';
    finalizeFailed(runId, 'executor_error', `Исполнитель остановлен: ${message}`, {
      artifacts: !!baseRevision && fs.existsSync(repoDir),
      repoDir,
      baseRevision,
    });
  }
}
