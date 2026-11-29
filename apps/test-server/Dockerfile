FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json ./packages/shared/
COPY apps/test-server/package.json apps/test-server/tsconfig.json ./apps/test-server/

RUN npm ci --workspace=@scraper/shared --workspace=@scraper/test-server --include-workspace-root

COPY packages/shared/src ./packages/shared/src
COPY apps/test-server/src ./apps/test-server/src

RUN npm run build --workspace=@scraper/shared && npm run build --workspace=@scraper/test-server

FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production

COPY package.json package-lock.json ./
COPY packages/shared/package.json ./packages/shared/
COPY apps/test-server/package.json ./apps/test-server/

RUN npm ci --omit=dev --workspace=@scraper/shared --workspace=@scraper/test-server

COPY --from=builder /app/packages/shared/dist ./packages/shared/dist
COPY --from=builder /app/apps/test-server/dist ./apps/test-server/dist

EXPOSE 4000
CMD ["node", "apps/test-server/dist/index.js"]
