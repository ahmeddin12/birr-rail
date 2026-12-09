# syntax=docker/dockerfile:1
# The images of a Birr Rail deployment, built from the repository root (compose.yml does it):
#   api        the API; with another command, also the worker, the migrations and the CLIs
#   dashboard  the Birr Rail Console
#   demo-shop  the demo shop
# One stage builds the whole workspace. Each image then gets only its app's build output and
# production dependencies. No secret is ever in an image: the apps read them from the
# environment when they start, and Dockerfile.dockerignore keeps every .env file out.

FROM node:24.23.0-trixie-slim AS node

FROM node AS build
# Prisma picks the migration engine to download by the OpenSSL it finds.
RUN apt-get update \
  && apt-get install --yes --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
RUN npm install --global pnpm@11.24.0
# pnpm's store lives in a build cache that outlasts each build: a rebuild, or a retry after a
# dropped connection, downloads only what it does not have yet.
ENV PNPM_CONFIG_STORE_DIR=/pnpm/store
# Five minutes a request, not one: on a slow link the largest packages (Next's compiler, Prisma)
# share it with dozens of others and would never finish in one.
ENV PNPM_CONFIG_FETCH_TIMEOUT=300000
ENV NEXT_TELEMETRY_DISABLED=1 TURBO_TELEMETRY_DISABLED=1 CHECKPOINT_DISABLE=1
# The Next apps build .next/standalone: their server and only the files it needs.
ENV BIRRRAIL_NEXT_STANDALONE=1
WORKDIR /repo
COPY . .
RUN --mount=type=cache,id=birr-rail-pnpm-store,target=/pnpm/store \
  pnpm install --frozen-lockfile
RUN pnpm build
# The API's production dependencies, workspace packages included, in a folder of its own.
RUN --mount=type=cache,id=birr-rail-pnpm-store,target=/pnpm/store \
  pnpm --filter @birr-rail/api deploy --legacy --prod /deploy/api

FROM node AS api
RUN apt-get update \
  && apt-get install --yes --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production CHECKPOINT_DISABLE=1
WORKDIR /app
COPY --from=build /deploy/api/node_modules ./node_modules
COPY --from=build /repo/apps/api/package.json /repo/apps/api/prisma.config.ts ./
COPY --from=build /repo/apps/api/prisma ./prisma
COPY --from=build /repo/apps/api/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "--enable-source-maps", "dist/main.js"]

# The Next apps: the standalone server, laid out like the monorepo, and the browser's files,
# which Next leaves out of it. HOSTNAME is the address it listens on, not Docker's host name.
FROM node AS dashboard
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3100
WORKDIR /app
COPY --from=build /repo/apps/dashboard/.next/standalone ./
COPY --from=build /repo/apps/dashboard/.next/static ./apps/dashboard/.next/static
# Next writes its cache under .next while it runs.
RUN chown node:node apps/dashboard/.next
USER node
EXPOSE 3100
CMD ["node", "apps/dashboard/server.js"]

FROM node AS demo-shop
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3200
WORKDIR /app
COPY --from=build /repo/apps/demo-shop/.next/standalone ./
COPY --from=build /repo/apps/demo-shop/.next/static ./apps/demo-shop/.next/static
RUN chown node:node apps/demo-shop/.next
USER node
EXPOSE 3200
CMD ["node", "apps/demo-shop/server.js"]
