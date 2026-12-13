import { z } from 'zod';

const emptyToUndefined = (value: string | undefined) => value?.trim() || undefined;

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  /** Postgres connection string. When unset the server falls back to an in-memory store. */
  DATABASE_URL: z.string().optional().transform(emptyToUndefined),
  /** Comma separated list of allowed origins for CORS / WebSocket handshakes. */
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Directory with the built client. When set, the server also serves the web app. */
  CLIENT_DIST: z.string().optional().transform(emptyToUndefined),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${details}`);
  }
  return parsed.data;
}
