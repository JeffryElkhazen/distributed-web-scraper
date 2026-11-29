FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY packages/scraper/package.json packages/scraper/tsconfig.json ./packages/scraper/
COPY packages/queue/package.json packages/queue/tsconfig.json ./packages/queue/
COPY apps/autoscaler/package.json apps/autoscaler/tsconfig.json ./apps/autoscaler/

RUN npm ci --workspace=@scraper/shared --workspace=@scraper/scraper --workspace=@scraper/queue --workspace=@scraper/autoscaler --include-workspace-root

COPY packages/shared/src ./packages/shared/src
COPY packages/scraper/src ./packages/scraper/src
COPY packages/queue/src ./packages/queue/src
COPY apps/autoscaler/src ./apps/autoscaler/src

RUN npm run build --workspace=@scraper/shared \
  && npm run build --workspace=@scraper/scraper \
  && npm run build --workspace=@scraper/queue \
  && npm run build --workspace=@scraper/autoscaler

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY packages/scraper/package.json ./packages/scraper/
COPY packages/queue/package.json ./packages/queue/
COPY apps/autoscaler/package.json ./apps/autoscaler/

RUN npm ci --omit=dev --workspace=@scraper/shared --workspace=@scraper/scraper --workspace=@scraper/queue --workspace=@scraper/autoscaler

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/packages/scraper/dist ./packages/scraper/dist
COPY --from=builder /app/packages/queue/dist ./packages/queue/dist
COPY --from=builder /app/apps/autoscaler/dist ./apps/autoscaler/dist

CMD ["node", "apps/autoscaler/dist/index.js"]
