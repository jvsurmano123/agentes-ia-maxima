FROM node:22-slim AS base
RUN corepack enable && corepack prepare pnpm@10.34.9 --activate
WORKDIR /app

COPY package.json pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/governance-db/package.json packages/governance-db/
COPY packages/deterministic-tools/package.json packages/deterministic-tools/
COPY packages/tool-registry/package.json packages/tool-registry/
COPY packages/channel-whatsapp/package.json packages/channel-whatsapp/
COPY packages/sop-engine/package.json packages/sop-engine/
COPY packages/evals/package.json packages/evals/
COPY packages/pdf-reports/package.json packages/pdf-reports/
COPY apps/mastra-server/package.json apps/mastra-server/
COPY apps/admin-web/package.json apps/admin-web/

RUN pnpm install --frozen-lockfile=false

COPY . .

EXPOSE 4111
CMD ["pnpm", "--filter", "@maxima/mastra-server", "dev"]
