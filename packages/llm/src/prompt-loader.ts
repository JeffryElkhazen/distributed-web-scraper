import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface PromptTemplate {
  readonly name: string;
  readonly version: string;
  readonly body: string;
  readonly variables: readonly string[];
}

const currentDir = dirname(fileURLToPath(import.meta.url));
const defaultPromptsDir = resolve(currentDir, '..', '..', '..', 'prompts');
const SAFE_TEMPLATE_NAME = /^[a-z0-9][a-z0-9_-]*$/i;

/**
 * Parses a markdown prompt template, extracting `<!-- version: X -->` and `{{var}}` placeholders.
 */
export function parsePromptTemplate(name: string, rawContent: string): PromptTemplate {
  const versionMatch = /^\s*<!--\s*version:\s*([^\s>]+)\s*-->\s*\r?\n?/i.exec(rawContent);
  const version = versionMatch?.[1]?.trim() || '1.0';
  const body = versionMatch ? rawContent.slice(versionMatch[0].length) : rawContent;

  const variableSet = new Set<string>();
  const varRegex = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
  let match: RegExpExecArray | null = varRegex.exec(body);
  while (match !== null) {
    if (match[1]) {
      variableSet.add(match[1]);
    }
    match = varRegex.exec(body);
  }

  return Object.freeze({
    name,
    version,
    body,
    variables: Object.freeze(Array.from(variableSet)),
  });
}

/**
 * Renders a PromptTemplate with supplied variable values without mutating inputs.
 */
export function renderPrompt(
  template: PromptTemplate,
  variables: Readonly<Record<string, string>>,
): string {
  for (const requiredVar of template.variables) {
    if (variables[requiredVar] === undefined) {
      throw new Error(
        `Missing required variable "${requiredVar}" for prompt template "${template.name}"`,
      );
    }
  }

  return template.body.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, key: string) => {
    return variables[key] ?? '';
  });
}

/**
 * Loads and parses `<name>.md` from the repository `prompts/` directory.
 */
export async function loadPromptTemplate(
  name: string,
  promptsDir: string = defaultPromptsDir,
): Promise<PromptTemplate> {
  if (!SAFE_TEMPLATE_NAME.test(name)) {
    throw new Error(`Invalid prompt template name "${name}"`);
  }

  const filePath = join(promptsDir, `${name}.md`);
  const raw = await readFile(filePath, 'utf8');
  return parsePromptTemplate(name, raw);
}
