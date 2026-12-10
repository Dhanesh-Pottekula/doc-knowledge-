import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: process.env.ENV_FILE ?? '.env' });

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),

  DATABASE_MIGRATOR_URL: z.string().min(1),
  DATABASE_APP_URL: z.string().min(1),
  APP_DB_USER: z.string().default('app_user'),
  APP_DB_PASSWORD: z.string().default('app_user_dev_password'),

  JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters'),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => v === 'true'),

  STORAGE_ROOT: z.string().default('./storage'),
  MAX_UPLOAD_MB: z.coerce.number().int().positive().default(25),

  ML_SIDECAR_URL: z.string().url().default('http://ml-sidecar:8001'),
  EMBEDDING_DIM: z.coerce.number().int().positive().default(384),
  RERANK_HARD_FLOOR: z.coerce.number().min(0).max(1).default(0.15),

  GROQ_API_KEY: z.string().min(1, 'GROQ_API_KEY is required'),
  GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  GROQ_TIMEOUT_MS: z.coerce.number().int().positive().default(30000),
  GROQ_CHAT_MODEL: z.string().default('openai/gpt-oss-20b'),
  GROQ_HELPER_MODEL: z.string().default('qwen/qwen3.8-27b'),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const formatted = parsed.error.issues
      .map((i) => `${i.path.join('.')}: ${i.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}
