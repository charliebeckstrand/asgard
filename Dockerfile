# Keep the major in step with .nvmrc. Renovate updates both in one pull request.
FROM node:26.14.0-alpine AS base

# The pnpm in package.json's packageManager. Node 25 and later ship without
# Corepack, so npm installs it.
COPY package.json /tmp/package.json
RUN npm install -g "pnpm@$(node -p 'require("/tmp/package.json").packageManager.split("@")[1]')"

# The install steps below skip lifecycle scripts, since the image has no git for
# lefthook's `prepare`. Without this, `pnpm run` checks the install first and,
# when it judges it stale, installs again with scripts, which fails the build.
ENV pnpm_config_verify_deps_before_run=false

# Extract just the package.json files from services/ and packages/ for dependency installation.
# This layer is cached independently so code changes don't re-trigger pnpm install.
FROM base AS manifests
WORKDIR /app
COPY services/ ./services/
COPY packages/ ./packages/
RUN find services packages -mindepth 2 -maxdepth 2 -name 'package.json' -exec sh -c \
    'for f; do mkdir -p "/tmp/manifests/$(dirname "$f")" && cp "$f" "/tmp/manifests/$f"; done' _ {} +

# --- Build stage ---
FROM base AS build
ARG SERVICE
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY --from=manifests /tmp/manifests/services/ ./services/
COPY --from=manifests /tmp/manifests/packages/ ./packages/
RUN pnpm install --frozen-lockfile --ignore-scripts --filter ${SERVICE}...
COPY tsup.config.ts tsconfig.base.json ./
COPY services/ ./services/
COPY packages/ ./packages/
RUN pnpm --filter ${SERVICE}... build

# --- Production stage ---
FROM base AS production
ARG SERVICE
WORKDIR /app
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY --from=manifests /tmp/manifests/services/ ./services/
COPY --from=manifests /tmp/manifests/packages/ ./packages/
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter ${SERVICE}...
COPY --from=build /app/services/ ./services/
COPY --from=build /app/packages/ ./packages/

ENV NODE_ENV=production
ENV PORT=8000
ENV SERVICE=${SERVICE}
EXPOSE 8000

# The node image's unprivileged user. The app only reads its files, so root can keep
# owning them.
USER node

CMD node services/${SERVICE}/dist/index.js
