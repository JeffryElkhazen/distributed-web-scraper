# Phase 2, Task 2.1 — Swappable Model Provider (`packages/llm`), Prompt Loader, Content-Hash Cache & Cost Ledger

## Goal

Isolate all LLM and embedding calls behind one uniform, swappable `ModelProvider` interface (`@scraper/llm`), load versioned prompt templates from `prompts/`, deduplicate repeated work with SHA-256 content-hash caching, and track tokens, latency, and USD/hosted-equivalent costs across every operation.

---

## Files Created & Modified

| Package / Path     | File                                                                                     | Purpose                                                                                                                            |
| :----------------- | :--------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| **`packages/llm`** | `package.json`, `tsconfig.json`                                                          | New `@scraper/llm` workspace package compiled in strict ESM TypeScript                                                             |
| **`packages/llm`** | `src/types.ts`                                                                           | Core contracts (`ModelProvider`, `EmbedResult`, `ChatTextResult`, `ChatJsonResult`, `ModelProviderError`, `ModelInvalidJsonError`) |
| **`packages/llm`** | `src/json-parser.ts`                                                                     | Extracts JSON from raw or markdown-fenced LLM outputs and validates against Zod schemas                                            |
| **`packages/llm`** | `src/cost.ts`                                                                            | Token estimator, `$0` vs. OpenAI pricing math, hosted-equivalent cost calculator, and `InMemoryUsageLedger`                        |
| **`packages/llm`** | `src/prompt-loader.ts`                                                                   | Parses `<!-- version: X -->` headers, renders `{{var}}` placeholders, and prevents path traversal                                  |
| **`packages/llm`** | `src/cache.ts`                                                                           | Computes deterministic `computeModelCacheKey()` and implements `createCachedModelProvider` decorator                               |
| **`packages/llm`** | `src/providers/http-helper.ts`, `ollama-provider.ts`, `openai-provider.ts`, `factory.ts` | Swappable Ollama (`/api/embed`, `/api/chat`) and OpenAI-compatible (`/embeddings`, `/chat/completions`) adapters                   |
| **`packages/llm`** | `tests/*.test.ts`                                                                        | 21 unit tests covering JSON parsing, cost math, prompt rendering, cache hits/busting, and mocked HTTP providers                    |
| **`prompts/`**     | `README.md`, `health-check.md`                                                           | Versioned repository prompt templates                                                                                              |
| **Repo & CI**      | `package.json`, `.github/workflows/ci.yml`                                               | Builds `@scraper/llm` right after `@scraper/shared`                                                                                |

---

## Architecture: Decorator Pattern Around `ModelProvider`

```mermaid
flowchart LR
    Caller["Worker / RAG / KG / API"] --> Cache["createCachedModelProvider (SHA-256 Cache + UsageLedger)"]
    Cache -->|Cache Hit| Store["ModelCacheStore (InMemory / PostgreSQL in Task 2.3)"]
    Cache -->|Cache Miss| Factory["createModelProvider(env)"]
    Factory -->|LLM_PROVIDER=ollama| Ollama["Ollama (/api/embed, /api/chat)"]
    Factory -->|LLM_PROVIDER=openai| OpenAI["OpenAI-Compatible (/embeddings, /chat/completions)"]
```

---

## How It Works & Why Each Decision Was Made

### 1. Why Put All Calls Behind One `ModelProvider` Interface?

- **How:** Both `createOllamaProvider` and `createOpenAiProvider` return a frozen object implementing `{ embed, chatText, chatJson }`. Callers never touch provider-specific URLs or JSON shapes.
- **Why:** Swapping from local `qwen2.5:7b` + `nomic-embed-text` to `gpt-4o-mini` + `text-embedding-3-small` is a single environment variable change (`LLM_PROVIDER=openai`), satisfying the Phase 2 requirement to keep model calls swappable behind one interface.

### 2. Why Cache via a Decorator (`createCachedModelProvider`) Instead of Inside Each Provider?

- **How:** `createCachedModelProvider` wraps any `ModelProvider` and computes a 64-character SHA-256 cache key over `[provider, model, operation, promptVersion, contentHash]`.
- **Why:**
  - Zero code duplication across `ollama` and `openai`.
  - **Automatic cache busting:** Changing a model name or bumping `<!-- version: 1.1 -->` in a prompt template produces a new cache key automatically without clearing the database.
  - Unchanged chunks are never embedded or extracted twice, even across re-crawls or worker restarts once backed by PostgreSQL in Task 2.3.

### 3. Why Enforce Zod Validation & Retryable Error Classification (`ModelInvalidJsonError`)?

- **How:** `chatJson` enables structured JSON mode (`format: 'json'` on Ollama, `response_format: { type: 'json_object' }` on OpenAI), strips accidental ` ```json ` fences with `extractJsonPayload`, and runs `schema.safeParse()`. Failures throw `ModelInvalidJsonError` (`retryable: true`).
- **Why:** Local 7B models occasionally wrap JSON in markdown fences or drop a field. Making `ModelInvalidJsonError` retryable lets BullMQ automatically retry transient glitches while still rejecting persistently invalid output to the DLQ.

### 4. Reporting Cost Honestly for Local Models ($0 Actual vs. Hosted Equivalent)

- **How:** `computeCostUsd` returns `0` for `ollama`, while `computeHostedEquivalentCostUsd` computes what the same token volume would cost on `gpt-4o-mini` / `text-embedding-3-small`.
- **Why:** Gives exact `$0.00` operational cost reporting for local Ollama runs alongside a quantitative estimate of the cloud spend saved—directly usable in the Phase 2 Report.

---

## Verification Results

- `npm run build`, `npm run typecheck`, `npm run lint`, and `npm run format:check` all passed
- `npm run test:coverage` passed across all 26 test files (126 tests total, including 21 new `@scraper/llm` tests) with 80%+ global coverage

---

## Try It Yourself

```bash
# Run only the new @scraper/llm unit tests
npx vitest run packages/llm/tests

# Typecheck just @scraper/llm
npm run typecheck --workspace=@scraper/llm
```
