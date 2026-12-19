# The gateway's image. Radius's containers can't mount a file from the repo, so its files are in the
# image.
FROM ghcr.io/graphql-hive/gateway:2.15.8
COPY supergraph.graphql gateway.config.ts ./
CMD ["supergraph", "supergraph.graphql"]
