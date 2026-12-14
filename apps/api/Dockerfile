# syntax=docker/dockerfile:1
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY packages/llm/package.json packages/llm/tsconfig.json ./packages/llm/
COPY packages/rag/package.json packages/rag/tsconfig.json ./packages/rag/
COPY packages/db/package.json packages/db/tsconfig.json ./packages/db/
COPY packages/scraper/package.json packages/scraper/tsconfig.json ./packages/scraper/
COPY packages/queue/package.json packages/queue/tsconfig.json ./packages/queue/
COPY apps/api/package.json apps/api/tsconfig.json ./apps/api/

RUN --mount=type=cache,target=/root/.npm \
  npm ci --no-audit --no-fund --workspace=@scraper/shared --workspace=@scraper/llm --workspace=@scraper/rag --workspace=@scraper/db --workspace=@scraper/scraper --workspace=@scraper/queue --workspace=@scraper/api --include-workspace-root

COPY packages/shared/src ./packages/shared/src
COPY packages/llm/src ./packages/llm/src
COPY packages/rag/src ./packages/rag/src
COPY packages/db/src ./packages/db/src
COPY packages/db/migrations ./packages/db/migrations
COPY packages/scraper/src ./packages/scraper/src
COPY packages/queue/src ./packages/queue/src
COPY apps/api/src ./apps/api/src

RUN npm run build --workspace=@scraper/shared \
  && npm run build --workspace=@scraper/llm \
  && npm run build --workspace=@scraper/rag \
  && npm run build --workspace=@scraper/db \
  && npm run build --workspace=@scraper/scraper \
  && npm run build --workspace=@scraper/queue \
  && npm run build --workspace=@scraper/api

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/llm/package.json ./packages/llm/
COPY packages/rag/package.json ./packages/rag/
COPY packages/db/package.json ./packages/db/
COPY packages/scraper/package.json ./packages/scraper/
COPY packages/queue/package.json ./packages/queue/
COPY apps/api/package.json ./apps/api/

RUN --mount=type=cache,target=/root/.npm \
  npm ci --omit=dev --no-audit --no-fund --workspace=@scraper/shared --workspace=@scraper/llm --workspace=@scraper/rag --workspace=@scraper/db --workspace=@scraper/scraper --workspace=@scraper/queue --workspace=@scraper/api

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/llm/dist ./packages/llm/dist
COPY --from=builder /app/packages/rag/dist ./packages/rag/dist
COPY --from=builder /app/packages/db/dist ./packages/db/dist
COPY --from=builder /app/packages/db/migrations ./packages/db/migrations
COPY --from=builder /app/packages/scraper/dist ./packages/scraper/dist
COPY --from=builder /app/packages/queue/dist ./packages/queue/dist
COPY --from=builder /app/apps/api/dist ./apps/api/dist
COPY prompts ./prompts

EXPOSE 3000
CMD ["node", "apps/api/dist/index.js"]
