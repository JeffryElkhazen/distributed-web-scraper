import { describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';

const validBaseEnv: Record<string, string | undefined> = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://scraper:secret@localhost:5432/scraper',
  REDIS_URL: 'redis://localhost:6379',
  JWT_SECRET: 'super_secure_jwt_secret_for_testing_1234',
  CRAWLER_USER_AGENT: 'DistributedScraperBot/1.0 (+mailto:student@example.com)',
};

describe('parseEnv', () => {
  it('parses valid environment variables, applies defaults, and returns a frozen config', () => {
    const input = { ...validBaseEnv };
    const config = parseEnv(input);

    expect(config.NODE_ENV).toBe('test');
    expect(config.API_PORT).toBe(3000);
    expect(config.TEST_SERVER_PORT).toBe(4000);
    expect(config.WORKER_CONCURRENCY).toBe(4);
    expect(config.JOB_MAX_ATTEMPTS).toBe(4);
    expect(config.REQUEST_TIMEOUT_MS).toBe(15000);
    expect(config.DEFAULT_RATE_LIMIT_RPS).toBe(1);
    expect(config.AUTOSCALE_MIN_WORKERS).toBe(1);
    expect(config.AUTOSCALE_MAX_WORKERS).toBe(6);
    expect(config.LLM_PROVIDER).toBe('ollama');
    expect(config.OLLAMA_BASE_URL).toBe('http://localhost:11434');
    expect(config.LLM_MODEL).toBe('qwen2.5:7b');
    expect(config.EMBEDDING_MODEL).toBe('nomic-embed-text');
    expect(config.EMBEDDING_DIMENSIONS).toBe(768);
    expect(config.LLM_TIMEOUT_MS).toBe(120000);
    expect(config.CHUNK_PROFILE).toBe('compact');
    expect(config.OPENAI_BASE_URL).toBe('https://api.openai.com/v1');
    expect(config.OPENAI_API_KEY).toBeUndefined();
    expect(Object.isFrozen(config)).toBe(true);
    expect(input).toEqual(validBaseEnv);
  });

  it('treats blank OPENAI_API_KEY as undefined when using ollama', () => {
    const config = parseEnv({
      ...validBaseEnv,
      OPENAI_API_KEY: '   ',
    });

    expect(config.LLM_PROVIDER).toBe('ollama');
    expect(config.OPENAI_API_KEY).toBeUndefined();
  });

  it('coerces custom numeric values from string env vars', () => {
    const config = parseEnv({
      ...validBaseEnv,
      API_PORT: '3100',
      WORKER_CONCURRENCY: '8',
      JOB_MAX_ATTEMPTS: '5',
      REQUEST_TIMEOUT_MS: '20000',
      DEFAULT_RATE_LIMIT_RPS: '2.5',
      AUTOSCALE_MIN_WORKERS: '2',
      AUTOSCALE_MAX_WORKERS: '8',
    });

    expect(config.API_PORT).toBe(3100);
    expect(config.WORKER_CONCURRENCY).toBe(8);
    expect(config.JOB_MAX_ATTEMPTS).toBe(5);
    expect(config.REQUEST_TIMEOUT_MS).toBe(20000);
    expect(config.DEFAULT_RATE_LIMIT_RPS).toBe(2.5);
    expect(config.AUTOSCALE_MIN_WORKERS).toBe(2);
    expect(config.AUTOSCALE_MAX_WORKERS).toBe(8);
  });

  it('throws a clear error when DATABASE_URL is missing or invalid', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        DATABASE_URL: 'not-a-url',
      }),
    ).toThrow(/DATABASE_URL/);
  });

  it('throws a clear error when JWT_SECRET is too short', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        JWT_SECRET: 'short',
      }),
    ).toThrow(/JWT_SECRET/);
  });

  it('throws when API_PORT is out of valid TCP port range', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        API_PORT: '70000',
      }),
    ).toThrow(/API_PORT/);
  });

  it('throws when AUTOSCALE_MIN_WORKERS exceeds AUTOSCALE_MAX_WORKERS', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        AUTOSCALE_MIN_WORKERS: '5',
        AUTOSCALE_MAX_WORKERS: '2',
      }),
    ).toThrow(/AUTOSCALE_MIN_WORKERS/);
  });

  it('coerces Phase 2 LLM, embedding, and chunk profile configuration', () => {
    const config = parseEnv({
      ...validBaseEnv,
      LLM_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk-test-key',
      OPENAI_BASE_URL: 'https://api.example.com/v1',
      LLM_MODEL: 'gpt-4o-mini',
      EMBEDDING_MODEL: 'text-embedding-3-small',
      EMBEDDING_DIMENSIONS: '1536',
      LLM_TIMEOUT_MS: '45000',
      CHUNK_PROFILE: 'broad',
    });

    expect(config.LLM_PROVIDER).toBe('openai');
    expect(config.OPENAI_API_KEY).toBe('sk-test-key');
    expect(config.OPENAI_BASE_URL).toBe('https://api.example.com/v1');
    expect(config.LLM_MODEL).toBe('gpt-4o-mini');
    expect(config.EMBEDDING_MODEL).toBe('text-embedding-3-small');
    expect(config.EMBEDDING_DIMENSIONS).toBe(1536);
    expect(config.LLM_TIMEOUT_MS).toBe(45000);
    expect(config.CHUNK_PROFILE).toBe('broad');
  });

  it('rejects invalid LLM_PROVIDER, OLLAMA_BASE_URL, EMBEDDING_DIMENSIONS, or missing OPENAI_API_KEY', () => {
    expect(() =>
      parseEnv({
        ...validBaseEnv,
        LLM_PROVIDER: 'anthropic',
      }),
    ).toThrow(/LLM_PROVIDER/);

    expect(() =>
      parseEnv({
        ...validBaseEnv,
        OLLAMA_BASE_URL: 'ftp://localhost:11434',
      }),
    ).toThrow(/OLLAMA_BASE_URL/);

    expect(() =>
      parseEnv({
        ...validBaseEnv,
        EMBEDDING_DIMENSIONS: '0',
      }),
    ).toThrow(/EMBEDDING_DIMENSIONS/);

    expect(() =>
      parseEnv({
        ...validBaseEnv,
        LLM_PROVIDER: 'openai',
        OPENAI_API_KEY: '',
      }),
    ).toThrow(/OPENAI_API_KEY/);
  });
});
