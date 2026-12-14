import { z } from 'zod';

const portSchema = z.coerce.number().int().min(1).max(65535);

const httpOrHttpsUrlSchema = (name: string) =>
  z
    .string()
    .url(`${name} must be a valid URL`)
    .refine((v) => v.startsWith('http://') || v.startsWith('https://'), {
      message: `${name} must start with http:// or https://`,
    });

const optionalNonEmptyStringSchema = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    DATABASE_URL: z
      .string()
      .url('DATABASE_URL must be a valid PostgreSQL connection URL')
      .refine((v) => v.startsWith('postgres://') || v.startsWith('postgresql://'), {
        message: 'DATABASE_URL must start with postgres:// or postgresql://',
      }),
    REDIS_URL: z
      .string()
      .url('REDIS_URL must be a valid Redis connection URL')
      .refine((v) => v.startsWith('redis://') || v.startsWith('rediss://'), {
        message: 'REDIS_URL must start with redis:// or rediss://',
      }),
    API_PORT: portSchema.default(3000),
    TEST_SERVER_PORT: portSchema.default(4000),
    JWT_SECRET: z.string().min(16, 'JWT_SECRET must be at least 16 characters long'),
    ADMIN_EMAIL: z.string().email().default('admin@example.com'),
    ADMIN_PASSWORD: z.string().min(8).default('change_me_admin_password'),
    VIEWER_EMAIL: z.string().email().default('viewer@example.com'),
    VIEWER_PASSWORD: z.string().min(8).default('change_me_viewer_password'),
    CRAWLER_USER_AGENT: z
      .string()
      .min(5, 'CRAWLER_USER_AGENT must be descriptive')
      .default('DistributedScraperBot/1.0 (+mailto:jeffry_elkhazen@hotmail.com)'),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(64).default(4),
    JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(4),
    REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(15000),
    DEFAULT_RATE_LIMIT_RPS: z.coerce.number().positive().max(100).default(1),
    AUTOSCALE_MIN_WORKERS: z.coerce.number().int().min(1).max(32).default(1),
    AUTOSCALE_MAX_WORKERS: z.coerce.number().int().min(1).max(32).default(6),
    AUTOSCALE_QUEUE_HIGH_WATERMARK: z.coerce.number().int().min(1).default(50),
    AUTOSCALE_QUEUE_LOW_WATERMARK: z.coerce.number().int().min(0).default(5),
    AUTOSCALE_COOLDOWN_MS: z.coerce.number().int().min(1000).default(30000),
    LLM_PROVIDER: z.enum(['ollama', 'openai']).default('ollama'),
    OLLAMA_BASE_URL: httpOrHttpsUrlSchema('OLLAMA_BASE_URL').default('http://localhost:11434'),
    LLM_MODEL: z.string().trim().min(1).default('qwen2.5:7b'),
    EMBEDDING_MODEL: z.string().trim().min(1).default('nomic-embed-text'),
    EMBEDDING_DIMENSIONS: z.coerce.number().int().min(64).max(4096).default(768),
    LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(600000).default(120000),
    CHUNK_PROFILE: z.enum(['compact', 'broad']).default('compact'),
    OPENAI_BASE_URL: httpOrHttpsUrlSchema('OPENAI_BASE_URL').default('https://api.openai.com/v1'),
    OPENAI_API_KEY: optionalNonEmptyStringSchema,
  })
  .superRefine((data, ctx) => {
    if (data.AUTOSCALE_MIN_WORKERS > data.AUTOSCALE_MAX_WORKERS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['AUTOSCALE_MIN_WORKERS'],
        message: 'AUTOSCALE_MIN_WORKERS cannot be greater than AUTOSCALE_MAX_WORKERS',
      });
    }
    if (data.LLM_PROVIDER === 'openai' && !data.OPENAI_API_KEY) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['OPENAI_API_KEY'],
        message: 'OPENAI_API_KEY is required when LLM_PROVIDER is openai',
      });
    }
  });

export type AppEnv = Readonly<z.infer<typeof envSchema>>;

export function parseEnv(rawEnv: Record<string, string | undefined>): AppEnv {
  const result = envSchema.safeParse({ ...rawEnv });

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  return Object.freeze({ ...result.data });
}
