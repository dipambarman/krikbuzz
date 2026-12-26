import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Load root .env when running from server/ or workspace root
dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

export type LlmProvider = 'auto' | 'gemini' | 'groq' | 'none';
export type ModerationFailMode = 'strict_keyword' | 'fail_closed';

export const env = {
  port: Number(process.env.PORT ?? 4000),
  nodeEnv: process.env.NODE_ENV ?? 'development',
  corsOrigin: process.env.CORS_ORIGIN ?? '*',
  databaseUrl:
    process.env.DATABASE_URL ??
    'postgresql://krikbuzz:krikbuzz_dev_password@localhost:5432/krikbuzz',
  pgSsl: process.env.PG_SSL === 'true',
  jwtSecret: process.env.JWT_SECRET ?? 'dev-only-change-me-in-production',
  adminEmail: process.env.ADMIN_EMAIL ?? 'admin@krikbuzz.live',
  adminPassword: process.env.ADMIN_PASSWORD ?? 'AdminPass123!',
  adminName: process.env.ADMIN_NAME ?? 'Match Admin',
  simulatorIntervalMs: Math.max(500, Number(process.env.SIMULATOR_INTERVAL_MS ?? 2500)),
  enableSimulator: process.env.ENABLE_SIMULATOR !== 'false',
  demoRetentionBalls: Math.max(200, Number(process.env.DEMO_RETENTION_BALLS ?? 2000)),
  llmProvider: (process.env.LLM_PROVIDER ?? 'auto') as LlmProvider,
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-flash-lite-latest',
  groqApiKey: process.env.GROQ_API_KEY ?? '',
  groqModel: process.env.GROQ_MODEL ?? 'openai/gpt-oss-20b',
  llmTimeoutMs: Math.max(500, Number(process.env.LLM_TIMEOUT_MS ?? 2500)),
  redisUrl: process.env.REDIS_URL ?? '',
  moderationFailMode: (process.env.MODERATION_FAIL_MODE ?? 'strict_keyword') as ModerationFailMode,
};
