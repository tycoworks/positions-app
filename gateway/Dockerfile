# The schema step: reads mesh.config.ts, fetches tycostream's schema and Restate's OpenAPI document,
# and writes gateway/supergraph.graphql for the gateway. Its packages are the ones pinned in
# package-lock.json.
FROM node:26-slim
WORKDIR /compose
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
ENTRYPOINT ["npx", "mesh-compose"]
