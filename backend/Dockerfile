# The handlers' image. Build it from the repo root, since it copies model/enums.ts.
FROM node:24-alpine AS bundle
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY model/enums.ts /app/model/
COPY backend/*.ts ./
RUN npm run bundle

# Applies the migrations Postgres hasn't had yet, then exits
FROM bundle AS postgres-schema
COPY model/tables /app/model/tables
USER node
CMD ["node_modules/.bin/drizzle-kit", "migrate"]

FROM node:24-alpine
# Node as the container's first process ignores the stop signal, so dumb-init runs it, as in Restate's
# own example
RUN apk add --no-cache dumb-init
COPY --from=bundle /app/backend/dist/server.js /app/server.js
USER node
CMD ["dumb-init", "node", "/app/server.js"]
