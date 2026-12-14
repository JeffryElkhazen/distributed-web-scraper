# Prompt Templates

Versioned prompt templates stored in Git so prompt changes automatically invalidate cached LLM responses (`computeModelCacheKey` includes `promptVersion`).

## Format Convention

Every `.md` template starts with an optional version comment (defaulting to `1.0` if omitted) and uses `{{variable}}` placeholders:

```markdown
<!-- version: 1.0 -->

You are a helpful assistant.
Question: {{question}}
```

- `loadPromptTemplate(name)` loads `prompts/<name>.md`, parses `version`, and verifies all `{{variable}}` placeholders are supplied at render time.
- Updating `<!-- version: ... -->` busts the content-hash cache for future runs without changing code.
