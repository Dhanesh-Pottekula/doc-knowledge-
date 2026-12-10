import { Pool } from 'pg';
import { getEnv } from './config/env.js';
import { createContainer } from './config/container.js';
import { createExpressApp } from './api/app.js';

async function waitForSidecar(url: string, attempts = 5): Promise<void> {
  for (let i = 1; i <= attempts; i++) {
    try {
      const res = await fetch(`${url}/health`, {
        signal: AbortSignal.timeout(3000),
      });
      if (res.ok) return;
    } catch {
      // retry
    }
    if (i < attempts) {
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
  console.warn(`Warning: ml-sidecar at ${url} did not respond during startup check`);
}

async function main(): Promise<void> {
  const env = getEnv();
  const container = createContainer(env);

  // 1. Verify PostgreSQL RLS, app_user (NOBYPASSRLS), and pgvector >= 0.8.0
  await container.txManager.verifyRuntimeSecurity();
  console.log('RLS + pgvector 0.8+ verified');

  // 2. Fail any orphaned in-progress jobs left from a prior crash (uses migrator pool to cross tenants)
  const migratorPool = new Pool({ connectionString: env.DATABASE_MIGRATOR_URL });
  try {
    const failedCount = await container.versionRepo.failOrphanedJobsOnBoot(migratorPool);
    if (failedCount > 0) {
      console.log(`Recovered ${failedCount} orphaned ingestion job(s) as failed`);
    }
  } finally {
    await migratorPool.end();
  }

  // 3. Wait briefly for ml-sidecar warm-up
  await waitForSidecar(env.ML_SIDECAR_URL, 5);

  const app = createExpressApp(container);
  const server = app.listen(env.PORT, () => {
    console.log(`ViralLens backend listening on :${env.PORT}`);
  });

  const shutdown = async (sig: string) => {
    console.log(`Received ${sig}, shutting down gracefully...`);
    server.close(async () => {
      await container.pool.end();
      process.exit(0);
    });
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error('Fatal boot error:', err);
  process.exit(1);
});
