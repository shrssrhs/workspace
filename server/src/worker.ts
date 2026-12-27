import { config } from './config.ts';
import { all, get, run, tx } from './db.ts';
import { newId, nowIso, randomToken } from './ids.ts';
import { finalizeInterruptedUncertain, executeDemoRun } from './executor-demo.ts';
import { appendRunEvent, getRunRow, isTerminalStatus } from './runs.ts';

interface JobRow {
  id: string;
  kind: string;
  run_id: string | null;
  payload_json: string;
  status: string;
  attempts: number;
  available_at: string;
  leased_by: string | null;
  lease_expires_at: string | null;
  created_at: string;
  updated_at: string;
}

interface ActiveJob {
  jobId: string;
  runId: string;
  heartbeat: NodeJS.Timeout;
}

/**
 * Встроенный worker с очередью на таблице jobs и арендой задания.
 * Может работать в том же процессе, что и API (по умолчанию), или отдельно.
 */
export class Worker {
  readonly id = `wrk_${process.pid}_${randomToken(4)}`;
  private timer: NodeJS.Timeout | null = null;
  private active = new Map<string, ActiveJob>();
  private stopped = false;
  private ticking = false;

  start(): void {
    if (this.timer) return;
    this.recoverExpiredJobs();
    this.timer = setInterval(() => this.tick(), 200);
    this.timer.unref?.();
    this.tick();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // Даём активным заданиям завершиться; их аренда истечёт, если процесс будет убит.
    const pending = [...this.active.values()];
    for (const a of pending) clearInterval(a.heartbeat);
  }

  activeCount(): number {
    return this.active.size;
  }

  private recoverExpiredJobs(): void {
    const expired = all<JobRow>(
      "SELECT * FROM jobs WHERE kind = 'run.execute' AND status = 'leased' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?",
      nowIso(),
    );
    for (const job of expired) {
      if (!job.run_id) continue;
      this.recoverRunJob(job, 'lease_expired');
    }
  }

  private recoverRunJob(job: JobRow, why: string): void {
    const runRow = getRunRow(job.run_id!);
    if (!runRow || isTerminalStatus(runRow.status)) {
      run("UPDATE jobs SET status = 'done', lease_expires_at = NULL, updated_at = ? WHERE id = ?", nowIso(), job.id);
      return;
    }
    // Если операция уже началась (статус started), результат неизвестен: не повторяем опасное действие.
    const started = get<{ id: string; tool: string }>(
      "SELECT id, tool FROM run_operations WHERE run_id = ? AND status = 'started' LIMIT 1",
      runRow.id,
    );
    if (started||runRow.executor==='guided'||runRow.machine_kind!=='demo'||runRow.cancel_requested||get("SELECT id FROM approvals WHERE run_id=? AND status!='pending'",runRow.id)) {
      tx(() => {
        if(started)run("UPDATE run_operations SET status = 'unknown', finished_at = ? WHERE id = ? AND status = 'started'", nowIso(), started.id);
        finalizeInterruptedUncertain(runRow.id);
        run("UPDATE jobs SET status = 'failed', lease_expires_at = NULL, leased_by = NULL, updated_at = ? WHERE id = ?", nowIso(), job.id);
      });
      return;
    }
    // Безопасный перезапуск: сбрасываем рабочие артефакты запуска и возвращаем задание в очередь.
    tx(() => {
      run('DELETE FROM approvals WHERE run_id = ?', runRow.id);
      run('DELETE FROM artifacts WHERE run_id = ?', runRow.id);
      run('DELETE FROM run_operations WHERE run_id = ?', runRow.id);
      run('DELETE FROM run_events WHERE run_id = ?', runRow.id);
      run("UPDATE workspaces SET dirty = 1 WHERE id = ?", runRow.workspace_id);
      run(
        `UPDATE runs SET status = 'queued', outcome = NULL, error = NULL, result_json = NULL, workspace_id = NULL, base_revision = NULL,
           cost_model_micros = 0, cost_compute_micros = 0, cost_storage_micros = 0, cost_total_micros = 0,
           elapsed_ms = 0, active_since = NULL, started_at = NULL, finished_at = NULL, cancel_requested = 0, pause_requested = 0
         WHERE id = ?`,
        runRow.id,
      );
      run(
        "UPDATE jobs SET status = 'queued', attempts = 0, leased_by = NULL, lease_expires_at = NULL, available_at = ?, updated_at = ? WHERE id = ?",
        nowIso(),
        nowIso(),
        job.id,
      );
      run("UPDATE jobs SET status = 'done', updated_at = ? WHERE run_id = ? AND id != ? AND status IN ('queued','leased')", nowIso(), runRow.id, job.id);
      appendRunEvent(runRow.id, 'run.status', {
        status: 'queued',
        previous: runRow.status,
        label: 'В очереди',
        message: `Восстановлено после перезапуска исполнителя (${why})`,
      });
    });
  }

  private tick(): void {
    if (this.stopped || this.ticking) return;
    this.ticking = true;
    try {
      // Ограничиваем число параллельно обрабатываемых заданий в одном процессе
      while (this.active.size < 32 && !this.stopped) {
        const leased = this.leaseNext();
        if (!leased) break;
        this.launch(leased.job, leased.isRecovery);
      }
    } catch (err) {
      console.error('[worker] tick error:', err instanceof Error ? err.message : err);
    } finally {
      this.ticking = false;
    }
  }

  private leaseNext(): { job: JobRow; isRecovery: boolean } | null {
    return tx(() => {
      const now = nowIso();
      const job = get<JobRow>(
        `SELECT * FROM jobs
         WHERE kind = 'run.execute' AND (
           (status = 'queued' AND available_at <= ?) OR
           (status = 'leased' AND lease_expires_at IS NOT NULL AND lease_expires_at < ?)
         )
         ORDER BY created_at ASC LIMIT 1`,
        now,
        now,
      );
      if (!job) return null;
      if (this.active.has(job.id)) return null;
      run(
        `UPDATE jobs SET status = 'leased', leased_by = ?, lease_expires_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?`,
        this.id,
        new Date(Date.now() + config.workerLeaseMs).toISOString(),
        now,
        job.id,
      );
      const updated = get<JobRow>('SELECT * FROM jobs WHERE id = ?', job.id)!;
      // recovery — только если задание уже было арендовано другим/упавшим воркером
      return { job: updated, isRecovery: job.status === 'leased' };
    });
  }

  private launch(job: JobRow, isRecovery: boolean): void {
    const runId = job.run_id!;
    const runRow = getRunRow(runId);
    if (!runRow || isTerminalStatus(runRow.status)) {
      run("UPDATE jobs SET status = 'done', lease_expires_at = NULL, updated_at = ? WHERE id = ?", nowIso(), job.id);
      return;
    }
    if (isRecovery || runRow.status !== 'queued') {
      this.recoverRunJob(job, 'worker_restart');
      // После восстановления задание снова в очереди и будет взято следующим тиком.
      return;
    }
    const heartbeat = setInterval(() => {
      try {
        run(
          "UPDATE jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND status = 'leased'",
          new Date(Date.now() + config.workerLeaseMs).toISOString(),
          nowIso(),
          job.id,
        );
      } catch (err) {
        console.error('[worker] heartbeat error:', err instanceof Error ? err.message : err);
      }
    }, Math.max(1000, Math.floor(config.workerLeaseMs / 3)));
    heartbeat.unref?.();
    this.active.set(job.id, { jobId: job.id, runId, heartbeat });
    void this.process(job, runId);
  }

  private async process(job: JobRow, runId: string): Promise<void> {
    try {
      await executeDemoRun(runId, () => {
        try {
          run(
            "UPDATE jobs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND status = 'leased'",
            new Date(Date.now() + config.workerLeaseMs).toISOString(),
            nowIso(),
            job.id,
          );
        } catch {
          // ignore
        }
      });
    } catch (err) {
      console.error('[worker] run failed unexpectedly:', err instanceof Error ? err.message : err);
    } finally {
      const active = this.active.get(job.id);
      if (active) clearInterval(active.heartbeat);
      this.active.delete(job.id);
      try {
        const status = get<{ status: string }>('SELECT status FROM jobs WHERE id = ?', job.id)?.status;
        if (status !== 'failed') {
          run("UPDATE jobs SET status = 'done', lease_expires_at = NULL, updated_at = ? WHERE id = ?", nowIso(), job.id);
        }
      } catch {
        // база может быть уже закрыта при остановке
      }
    }
  }
}

export function createWorker(): Worker {
  return new Worker();
}

export { newId };
