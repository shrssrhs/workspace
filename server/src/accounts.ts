import { config, planById } from './config.ts';
import { get, run, tx } from './db.ts';
import { newId, nowIso } from './ids.ts';
import { hashPassword } from './security.ts';
import { DEMO } from '../../shared/demo.ts';
import type { AccountDTO, Locale } from '../../shared/types.ts';

export interface AccountRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  plan: string;
  locale: Locale;
  balance_micros: number;
  spend_limit_micros: number;
  is_local: number;
  notify_email: number;
  notify_push: number;
  created_at: string;
}

export function accountToDTO(row: AccountRow): AccountDTO {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    plan: planById(row.plan).id,
    locale: row.locale === 'en' ? 'en' : 'ru',
    balanceMicros: row.balance_micros,
    spendLimitMicros: row.spend_limit_micros,
    isLocal: !!row.is_local,
    notifyEmail: !!row.notify_email,
    notifyPush: !!row.notify_push,
    createdAt: row.created_at,
  };
}

export function getAccountRow(id: string): AccountRow | undefined {
  return get<AccountRow>('SELECT * FROM accounts WHERE id = ?', id);
}

/** Начальные данные нового аккаунта: план Free, демо-баланс (тестовые деньги), проект-фикстура. */
export function seedAccount(accountId: string, opts: { local: boolean }): void {
  tx(() => {
    const now = nowIso();
    const account = getAccountRow(accountId);
    if (!account) throw new Error('Аккаунт не найден');

    run(
      `INSERT INTO subscriptions (id, account_id, plan, status, provider, current_period_end, created_at, updated_at)
       VALUES (?, ?, 'free', 'active', 'test', NULL, ?, ?)`,
      newId('sub'),
      accountId,
      now,
      now,
    );

    if (config.demoGrantMicros > 0) {
      const balance = config.demoGrantMicros;
      run('UPDATE accounts SET balance_micros = ? WHERE id = ?', balance, accountId);
      run(
        `INSERT INTO ledger_entries (id, account_id, kind, amount_micros, balance_after_micros, description, reference_id, created_at)
         VALUES (?, ?, 'grant', ?, ?, ?, NULL, ?)`,
        newId('led'),
        accountId,
        balance,
        balance,
        opts.local ? 'Демо-баланс локального аккаунта (тестовые деньги)' : 'Стартовый демо-баланс (тестовые деньги)',
        now,
      );
    }

    run(
      `INSERT INTO projects (id, account_id, name, description, kind, fixture_path, language, default_branch, created_at)
       VALUES (?, ?, ?, ?, 'fixture', ?, 'javascript', 'main', ?)`,
      newId('prj'),
      accountId,
      DEMO.projectName,
      'Учебный проект: поиск по названию книги. Node.js, встроенный node:test.',
      `fixtures/${DEMO.projectName}`,
      now,
    );

    run(
      `INSERT INTO agent_profiles (id, account_id, name, kind, adapter, instructions, preferred_model_id, permissions_json, created_at, updated_at)
       VALUES (?, ?, ?, 'builtin', 'demo-reader-v1', ?, ?, ?, ?, ?)`,
      newId('agt'),
      accountId,
      'Встроенный демо-исполнитель',
      'Детерминированный учебный сценарий. Не является языковой моделью и не вызывает внешние API.',
      'builtin:demo-reader',
      JSON.stringify({ readFiles: true, writeFiles: true, runTestsRequiresApproval: true, network: false, shell: false }),
      now,
      now,
    );
  });
}

export function createAccount(input: {
  email: string;
  name: string;
  password: string;
  locale?: Locale;
  local?: boolean;
}): AccountRow {
  const email = input.email.trim().toLowerCase();
  const existing = get<AccountRow>('SELECT * FROM accounts WHERE email = ?', email);
  if (existing) throw Object.assign(new Error('Аккаунт с такой почтой уже существует'), { statusCode: 409, code: 'email_taken' });
  const id = newId('acc');
  const now = nowIso();
  run(
    `INSERT INTO accounts (id, email, name, password_hash, plan, locale, balance_micros, spend_limit_micros, is_local, created_at)
     VALUES (?, ?, ?, ?, 'free', ?, 0, ?, ?, ?)`,
    id,
    email,
    input.name.trim() || (input.local ? 'Локальный пользователь' : 'Пользователь'),
    hashPassword(input.password),
    input.locale ?? 'ru',
    config.defaultSpendLimitMicros,
    input.local ? 1 : 0,
    now,
  );
  seedAccount(id, { local: !!input.local });
  return getAccountRow(id)!;
}

export function ensureLocalAccount(): AccountRow {
  const existing = get<AccountRow>('SELECT * FROM accounts WHERE is_local = 1 ORDER BY created_at LIMIT 1');
  if (existing) return existing;
  return createAccount({
    email: 'local@workspace.local',
    name: 'Локальный пользователь',
    password: newId('local-password'), // вход по паролю для локального аккаунта не используется
    local: true,
  });
}

export function accountExists(email: string): boolean {
  return !!get('SELECT id FROM accounts WHERE email = ?', email.trim().toLowerCase());
}

export function getProjectForAccount(accountId: string, projectId: string) {
  return get<{ id: string; name: string; description: string | null }>(
    'SELECT id, name, description FROM projects WHERE id = ? AND account_id = ?',
    projectId,
    accountId,
  );
}

export function defaultProjectForAccount(accountId: string) {
  return get<{ id: string; name: string; description: string | null; fixture_path: string | null }>(
    'SELECT id, name, description, fixture_path FROM projects WHERE account_id = ? ORDER BY created_at LIMIT 1',
    accountId,
  );
}
