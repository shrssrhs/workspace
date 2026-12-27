import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from './config.ts';
import { newId, sha256 } from './ids.ts';
import { get } from './db.ts';
import type { RunRow } from './runs.ts';
import { expressions, fixedSearch } from '../../shared/reading.ts';
import { runContainerTests } from './rental.ts';
interface Result {
  exitCode: number;
  output: string;
}
interface Task {
  device: string;
  runId: string;
  expression: string | null;
  digest: string;
  claimed: boolean;
  resolve: (result: Result) => void;
  reject: () => void;
}
const pending = new Map<string, Task>();
export function takeTask(device: string) {
  for (const [id, x] of pending) {
    if (x.device !== device || x.claimed) continue;
    x.claimed = true;
    return { id, expression: x.expression, digest: x.digest };
  }
  return null;
}
export function completeTask(device: string, id: string, result: Result) {
  const task = pending.get(id);
  if (!task?.claimed || task.device !== device) return false;
  pending.delete(id);
  task.resolve(result);
  return true;
}
export function disconnect(device: string) {
  for (const x of pending.values()) if (x.device === device) x.reject();
}
export async function remoteTests(row: RunRow, cwd: string) {
  const source = readFileSync(join(cwd, 'search.mjs'), 'utf8'),
    tests = readFileSync(join(cwd, 'search.test.mjs'), 'utf8');
  if (row.machine_kind === 'container') return runContainerTests(row, source, tests);
  const expression = expressions.find((e) => fixedSearch.replace('query.trim()', e) === source) ?? null;
  if (
    !get(
      "SELECT id FROM devices WHERE id=? AND account_id=? AND revoked_at IS NULL AND status='online'",
      row.machine_id,
      row.account_id,
    )
  )
    throw Error('ПК недоступен');
  const id = newId('check');
  let timer: NodeJS.Timeout, cancel: NodeJS.Timeout;
  return new Promise<Result>((resolve, reject) => {
    timer = setTimeout(
      () => reject(Error('ПК не подтвердил результат. Команда не повторялась.')),
      config.stepTimeoutMs,
    );
    cancel = setInterval(() => {
      if (
        get<{ cancel_requested: number }>('SELECT cancel_requested FROM runs WHERE id=?', row.id)?.cancel_requested
      )
        reject(Error('Остановлено'));
    }, 250);
    pending.set(id, {
      device: row.machine_id!,
      runId: row.id,
      expression,
      digest: sha256(source + '\n' + tests),
      claimed: false,
      resolve,
      reject: () => reject(Error('Доступ к ПК отозван')),
    });
  }).finally(() => {
    clearTimeout(timer);
    clearInterval(cancel);
    pending.delete(id);
  });
}
