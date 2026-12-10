import { getEnv } from '../config/env.js';
import { runMigrations } from './migrator.js';

async function main(): Promise<void> {
  const env = getEnv();
  console.log('Running database migrations...');
  await runMigrations(
    env.DATABASE_MIGRATOR_URL,
    env.APP_DB_USER,
    env.APP_DB_PASSWORD
  );
  console.log('Database migrations completed successfully.');
}

main().catch((err: unknown) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
