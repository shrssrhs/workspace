import { closeDb, migrate, openDb } from './db.ts';
import { config } from './config.ts';

const db = openDb();
const applied = migrate(db);
console.log(
  applied.length
    ? `Применены миграции: ${applied.join(', ')}`
    : 'Схема уже актуальна.',
);
console.log(`База данных: ${config.dbFile}`);
closeDb();
