import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { config } from './config.ts';
import { get, parseJson } from './db.ts';
import { ApiError } from './errors.ts';
import { newId, nowIso } from './ids.ts';
import { cloneFixture, gitEnv } from './fixture.ts';
import { runNodeTests } from './executor-demo.ts';
import { recordAudit, type RunRow } from './runs.ts';
import { DEMO } from '../../shared/demo.ts';

function git(args: string[], cwd: string): string {
  const res = spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 20_000,
    env: gitEnv,
  });
  if (res.status !== 0) {
    throw new Error((res.stderr || res.stdout || 'git error').trim().slice(0, 500));
  }
  return String(res.stdout ?? '');
}

export interface ApplyResult {
  copyName: string;
  relativePath: string;
  applyCheck: boolean;
  applied: boolean;
  testsPassed: number;
  testsTotal: number;
  testsOk: boolean;
  note: string;
}

/**
 * Применяет сохранённый патч к НОВОЙ чистой копии в DATA_DIR/applied/<runId>-<suffix>.
 * Исходная ветка, фикстура и чужие изменения никогда не перезаписываются.
 */
export async function applyRunPatchToNewCopy(row: RunRow): Promise<ApplyResult> {
  if(row.outcome!=='tests_passed')throw new ApiError(409,'verification_required','Для автоматической проверки копии нужен успешный прогон с разрешением. Патч можно скачать отдельно.')
  const artifact = get<{ content: string }>(
    "SELECT content FROM artifacts WHERE run_id = ? AND kind = 'patch' ORDER BY created_at DESC LIMIT 1",
    row.id,
  );
  if (!artifact || !artifact.content.trim()) {
    throw new ApiError(409, 'no_patch', 'У задачи нет сохранённого патча для применения.');
  }
  if (!row.base_revision) {
    throw new ApiError(409, 'no_base', 'Неизвестна базовая ревизия задачи.');
  }
  const copyName = `${DEMO.projectName}-${row.id.replace(/[^a-zA-Z0-9_-]/g, '')}-${newId('c').slice(2, 6)}`;
  const target = path.join(config.appliedDir, copyName);
  fs.mkdirSync(config.appliedDir, { recursive: true });
  cloneFixture(target, row.base_revision);
  const patchFile = path.join(config.appliedDir, `${copyName}.patch`);
  fs.writeFileSync(patchFile, artifact.content, 'utf8');
  let applyCheck = false;
  let applied = false;
  try {
    git(['apply', '--check', patchFile], target);
    applyCheck = true;
    git(['apply', patchFile], target);
    applied = true;
  } catch (err) {
    // Конфликт: исходная копия не тронута, патч остаётся доступным для скачивания.
    fs.rmSync(target, { recursive: true, force: true });
    const detail = err instanceof Error ? err.message : 'конфликт при применении';
    recordAudit(row.account_id, 'user', 'run.apply_failed', 'run', row.id, { reason: detail });
    throw new ApiError(409, 'patch_conflict', `Патч не применился к чистой копии: ${detail}. Исходные файлы не изменены, патч доступен для скачивания.`);
  } finally {
    fs.rmSync(patchFile, { force: true });
  }
  const test = await runNodeTests(target, row.id, config.stepTimeoutMs);
  const testsOk = test.exitCode === 0 && test.failed === 0 && test.passed === DEMO.finalTests;
  fs.writeFileSync(
    path.join(target, '.workspace-apply.json'),
    JSON.stringify(
      {
        runId: row.id,
        baseRevision: row.base_revision,
        appliedAt: nowIso(),
        tests: { passed: test.passed, total: test.total, exitCode: test.exitCode },
        note: 'Отдельная копия. Исходный репозиторий и ветка не изменялись.',
      },
      null,
      2,
    ),
    'utf8',
  );
  recordAudit(row.account_id, 'user', 'run.applied_to_copy', 'run', row.id, { copyName, testsOk, testsPassed: test.passed, testsTotal: test.total });
  return {
    copyName,
    relativePath: path.relative(config.rootDir, target),
    applyCheck,
    applied,
    testsPassed: test.passed,
    testsTotal: test.total,
    testsOk,
    note: testsOk
      ? 'Патч применён к новой чистой копии, тесты прошли. Исходный репозиторий не изменялся.'
      : 'Патч применён к новой копии, но тесты не прошли. Исходный репозиторий не изменялся.',
  };
}
