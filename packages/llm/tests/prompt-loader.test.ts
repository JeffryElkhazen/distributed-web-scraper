import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadPromptTemplate, parsePromptTemplate, renderPrompt } from '../src/index.js';

describe('prompt-loader', () => {
  it('parses version comment and deduplicated template variables', () => {
    const tpl = parsePromptTemplate(
      'rag-answer',
      '<!-- version: 1.2 -->\nQuestion: {{question}}\nContext: {{context}}\nRepeat: {{question}}',
    );

    expect(Object.isFrozen(tpl)).toBe(true);
    expect(tpl.name).toBe('rag-answer');
    expect(tpl.version).toBe('1.2');
    expect(tpl.variables).toEqual(['question', 'context']);
    expect(tpl.body).toBe('Question: {{question}}\nContext: {{context}}\nRepeat: {{question}}');
  });

  it('defaults version to 1.0 when header comment is omitted', () => {
    const tpl = parsePromptTemplate('simple', 'Hello {{user}}!');
    expect(tpl.version).toBe('1.0');
    expect(tpl.variables).toEqual(['user']);
  });

  it('renders placeholders cleanly without mutating inputs and rejects missing variables', () => {
    const tpl = parsePromptTemplate('demo', 'A={{alpha}}, B={{beta}}, A2={{alpha}}');
    const vars = { alpha: 'one', beta: 'two' };

    const rendered = renderPrompt(tpl, vars);
    expect(rendered).toBe('A=one, B=two, A2=one');
    expect(vars).toEqual({ alpha: 'one', beta: 'two' });

    expect(() => renderPrompt(tpl, { alpha: 'one' })).toThrow(/beta/);
  });

  it('loads prompts/health-check.md from repo root and guards against missing or unsafe names', async () => {
    const template = await loadPromptTemplate('health-check');
    expect(template.name).toBe('health-check');
    expect(template.version).toBe('1.0');
    expect(template.variables).toEqual(['service']);
    expect(renderPrompt(template, { service: 'api' })).toContain('service "api"');

    await expect(loadPromptTemplate('../package.json')).rejects.toThrow(/Invalid prompt template/);
    await expect(loadPromptTemplate('non-existent-template')).rejects.toThrow();

    const tempDir = await mkdtemp(join(tmpdir(), 'scraper-prompts-'));
    try {
      await writeFile(
        join(tempDir, 'custom.md'),
        '<!-- version: 2.5 -->\nExtract for {{site}}.',
        'utf8',
      );
      const custom = await loadPromptTemplate('custom', tempDir);
      expect(custom.version).toBe('2.5');
      expect(renderPrompt(custom, { site: 'librivox' })).toBe('Extract for librivox.');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
