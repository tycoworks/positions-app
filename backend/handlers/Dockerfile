# The handlers' image. Build it from the repo root, since it copies backend/enums.ts.
FROM node:24-alpine AS bundle
WORKDIR /app/backend/handlers
COPY backend/handlers/package.json backend/handlers/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY backend/enums.ts /app/backend/
COPY backend/handlers/*.ts ./
RUN npm run bundle

FROM node:24-alpine
# Node as the container's first process ignores the stop signal, so dumb-init runs it, as in Restate's
# own example
RUN apk add --no-cache dumb-init
COPY --from=bundle /app/backend/handlers/dist/server.js /app/server.js
USER node
CMD ["dumb-init", "node", "/app/server.js"]
