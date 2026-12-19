# The gateway's image, for Radius: Hive Gateway with supergraph.graphql, and gateway.config.ts, which
# takes each subgraph's address from the environment. Radius's containers can't mount a file from the
# repo, so they're in the image.
FROM ghcr.io/graphql-hive/gateway:2.15.8
COPY supergraph.graphql gateway.config.ts ./
CMD ["supergraph", "supergraph.graphql"]
