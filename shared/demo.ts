export const DEMO = {
  projectName: 'reading-list',
  projectTitle: 'reading-list',
  title: 'Исправь поиск по названию',
  instruction:
    'Исправь поиск по названию, чтобы пробелы в начале и конце запроса игнорировались. Добавь регрессионный тест',
  testCommand: 'node --test search.test.mjs',
  files: ['search.mjs', 'search.test.mjs'],
  initialTests: 2,
  finalTests: 3,
  regressionTestName: 'ignores leading and trailing whitespace in the query',
} as const;

export const DEMO_MODEL_ID = 'builtin:demo-reader';
export const DEMO_MACHINE_ID = 'stand:demo-linux';
export const DEMO_STAND_RATE_PER_MINUTE_MICROS = 40_000; // $0.04 / мин — тестовый тариф демо-стенда
export const DEMO_STORAGE_RATE_PER_MINUTE_MICROS = 0;

export const STATUS_LABELS: Record<string, { ru: string; en: string }> = {
  queued: { ru: 'В очереди', en: 'Queued' },
  preparing: { ru: 'Готовит окружение', en: 'Preparing' },
  running: { ru: 'Выполняется', en: 'Running' },
  awaiting_approval: { ru: 'Нужно разрешение', en: 'Approval needed' },
  pausing: { ru: 'Пауза после шага', en: 'Pausing after step' },
  paused: { ru: 'На паузе', en: 'Paused' },
  cancelling: { ru: 'Останавливается', en: 'Cancelling' },
  cancelled: { ru: 'Отменена', en: 'Cancelled' },
  succeeded: { ru: 'Завершена', en: 'Completed' },
  failed: { ru: 'Ошибка', en: 'Failed' },
  limit_reached: { ru: 'Достигнут лимит', en: 'Limit reached' },
};
