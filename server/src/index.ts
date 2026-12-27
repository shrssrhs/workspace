import { buildApp } from './app.ts';
import { config } from './config.ts';
import { closeDb, openDb } from './db.ts';
import { ensureFixtureRepo } from './fixture.ts';

async function main() {
  openDb();
  const fixture = ensureFixtureRepo();
  const app = await buildApp({ startWorker: true });
  await app.listen({ port: config.port, host: config.host });
  console.log(`workspace API: ${config.publicUrl} (порт ${config.port})`);
  console.log(`учебный проект reading-list: ${fixture.baseRevision.slice(0, 12)} · ${fixture.dir}`);
  console.log(`данные: ${config.dataDir}`);

  const shutdown = async (signal: string) => {
    console.log(`\n${signal}: останавливаем сервер…`);
    try {
      await app.close();
    } finally {
      closeDb();
      process.exit(0);
    }
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error('Не удалось запустить сервер:', err);
  process.exit(1);
});
