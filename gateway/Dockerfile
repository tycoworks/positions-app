# The gateway's image, for Radius, with --target serve: Hive Gateway with supergraph.graphql, and
# gateway.config.ts, which takes each subgraph's address from the environment. Radius's containers
# can't mount a file from the repo, so they're in the image.
FROM ghcr.io/graphql-hive/gateway:2.15.8 AS serve
COPY supergraph.graphql gateway.config.ts ./
CMD ["supergraph", "supergraph.graphql"]

# The schema step, which Compose builds: reads mesh.config.ts, fetches tycostream's schema and
# Restate's OpenAPI document, and writes gateway/supergraph.graphql for the gateway. Its packages are
# the ones pinned in package-lock.json.
FROM node:26-slim
WORKDIR /compose
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
ENTRYPOINT ["npx", "mesh-compose"]
