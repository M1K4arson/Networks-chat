import { createChatServer } from './app';
import { loadConfig } from './config';
import { createLogger } from './logger';
import { createPgPool, MemoryStore, PgStore, type MessageStore } from './store';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger(config);

  let store: MessageStore;
  if (config.DATABASE_URL) {
    store = new PgStore(createPgPool(config.DATABASE_URL));
  } else {
    logger.warn('DATABASE_URL is not set: using the in-memory store, messages vanish on restart');
    store = new MemoryStore();
  }
  await store.init();

  const server = createChatServer({ config, logger, store });
  const port = await server.listen(config.PORT);
  logger.info({ port, env: config.NODE_ENV }, 'server listening');

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down');
    await server.close();
    await store.close();
    process.exit(0);
  };
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.once(signal, () => void shutdown(signal));
  }
}

main().catch((err: unknown) => {
  console.error('Fatal error during startup:', err);
  process.exit(1);
});
