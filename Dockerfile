# syntax=docker/dockerfile:1
# No BuildKit cache mounts: Railway's builder rejects cache ids without its service prefix.

FROM node:24-trixie-slim@sha256:a6155384446670e9719bdc4fd0ebe4d4b29fb32a8d6aa523da3547a6cfbcf22c AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS prod-deps
RUN pnpm install --frozen-lockfile --prod

FROM base AS build
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src/ src/
RUN pnpm build

FROM node:24-trixie-slim@sha256:a6155384446670e9719bdc4fd0ebe4d4b29fb32a8d6aa523da3547a6cfbcf22c
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=build /app/dist dist
COPY drizzle/ drizzle/
USER node
EXPOSE 8080
# Slim has no curl or wget: the probe is Node's fetch.
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=3 \
    CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT ?? 8080}/api/health`).then((response) => process.exit(response.ok ? 0 : 1), () => process.exit(1))"]
# Railway ignores railway.json for this service (no pre-deploy), so the container migrates before serving.
CMD ["sh", "-c", "node dist/migrate.js && exec node dist/server.js"]
