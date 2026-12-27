import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.ts';
import { DEMO } from '../../shared/demo.ts';

// Git does not need provider credentials, app secrets, user hooks or external filters.
export const gitEnv = {
  PATH: process.env.PATH ?? '',
  SYSTEMROOT: process.env.SYSTEMROOT,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_KEY_0: 'core.hooksPath',
  GIT_CONFIG_VALUE_0: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'workspace fixture',
  GIT_AUTHOR_EMAIL: 'fixture@workspace.local',
  GIT_COMMITTER_NAME: 'workspace fixture',
  GIT_COMMITTER_EMAIL: 'fixture@workspace.local',
};

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim();
}

export interface FixtureInfo {
  dir: string;
  baseRevision: string;
  files: string[];
}

/**
 * Создаёт изолированный учебный git-репозиторий reading-list в DATA_DIR/fixtures.
 * Исходные файлы-шаблоны лежат в fixtures/reading-list рабочего репозитория.
 * Начальная ревизия создаётся один раз и содержит ровно два файла из ТЗ.
 */
export function ensureFixtureRepo(): FixtureInfo {
  const srcDir = path.join(config.rootDir, 'fixtures', DEMO.projectName);
  const dir = path.join(config.fixturesDir, DEMO.projectName);
  const gitDir = path.join(dir, '.git');

  if (!fs.existsSync(gitDir)) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    for (const file of DEMO.files) {
      fs.copyFileSync(path.join(srcDir, file), path.join(dir, file));
    }
    git(dir, ['init', '-q', '-b', 'main']);
    git(dir, ['config', 'user.name', 'workspace fixture']);
    git(dir, ['config', 'user.email', 'fixture@workspace.local']);
    git(dir, ['config', 'core.autocrlf', 'false']);
    git(dir, ['add', '--', ...DEMO.files]);
    git(dir, ['commit', '-q', '-m', 'Initial reading-list fixture']);
  }

  // Учебный репозиторий всегда должен быть чистым: рабочие копии создаются клонированием.
  const dirty = git(dir, ['status', '--porcelain']);
  if (dirty) {
    git(dir, ['reset', '-q', '--hard', 'HEAD']);
    git(dir, ['clean', '-q', '-fd']);
  }

  const baseRevision = git(dir, ['rev-parse', 'HEAD']);
  const tracked = git(dir, ['ls-files'])
    .split(/\r?\n/)
    .filter(Boolean);
  if (tracked.length !== 2 || !tracked.includes('search.mjs') || !tracked.includes('search.test.mjs')) {
    throw new Error(`Фикстура повреждена: ожидались 2 файла, найдено ${tracked.join(', ')}`);
  }
  return { dir, baseRevision, files: tracked };
}

/** Клонирует фикстуру в отдельную рабочую копию для запуска. */
export function cloneFixture(targetDir: string, baseRevision?: string): void {
  const fixture = ensureFixtureRepo();
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  // Явно отключаем autocrlf на время клонирования: системный Git для Windows
  // иначе переводит LF в CRLF, и патч (LF) не применяется к чистой копии.
  git(path.dirname(targetDir), [
    '-c',
    'core.autocrlf=false',
    '-c',
    'core.eol=lf',
    'clone',
    '-q',
    '--no-hardlinks',
    '-c',
    'core.autocrlf=false',
    '-c',
    'core.eol=lf',
    fixture.dir,
    targetDir,
  ]);
  git(targetDir, ['config', 'core.autocrlf', 'false']);
  git(targetDir, ['config', 'core.eol', 'lf']);
  git(targetDir, ['checkout', '-q', '-f', baseRevision ?? fixture.baseRevision]);
}
