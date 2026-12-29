# syntax=docker/dockerfile:1
# The Bhorsha API as an image. It is built in stages, so the last one holds only what the API needs to run.
#
#   docker compose --profile app up -d --build     web app, API and database together (docker-compose.yml)
#   docker build -t bhorsha-api .                  only this image
#
# Settings come from the environment of the container. No .env is in the image (see .dockerignore).

FROM node:22-alpine AS base
WORKDIR /app
# The same pnpm as in render.yaml and in CI.
RUN npm install --global pnpm@12.16.1
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

# All packages, to compile the code.
FROM base AS build
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --frozen-lockfile --store-dir /var/cache/pnpm
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build

# Only the packages that the running API uses.
FROM base AS packages
RUN --mount=type=cache,id=pnpm,target=/var/cache/pnpm \
    pnpm install --frozen-lockfile --prod --store-dir /var/cache/pnpm

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=3000
COPY --from=packages /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
# Not root: a fault in the API must not own the container.
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=90s --start-interval=2s \
  CMD wget -qO /dev/null "http://127.0.0.1:$PORT/api/v1" || exit 1
# New migrations first, then the API, as on Render. With `exec` the API itself gets the stop signal,
# and saves the request logs that are still in memory.
CMD ["sh", "-c", "node_modules/.bin/typeorm migration:run -d dist/database/data-source.js && exec node dist/main"]
