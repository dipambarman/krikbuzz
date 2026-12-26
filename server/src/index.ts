import http from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { initSchema, pool } from './db/pool.js';
import { seedDatabase } from './db/seed.js';
import { matchCache } from './services/matchCache.js';
import { startDemoSimulator, stopDemoSimulator } from './services/simulator.js';
import { wsHub } from './services/wsHub.js';

async function bootstrap(): Promise<void> {
  await initSchema();
  await seedDatabase();
  await matchCache.warmAllMatches();

  const app = createApp();
  const server = http.createServer(app);
  wsHub.attach(server);

  server.listen(env.port, '0.0.0.0', 1024, () => {
    console.log(`Krikbuzz Live server listening on http://localhost:${env.port}`);
    startDemoSimulator();
  });

  const shutdown = async () => {
    stopDemoSimulator();
    wsHub.close();
    server.close();
    await pool.end();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
