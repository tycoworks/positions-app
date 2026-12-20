# The gateway's image. Its files are in the image, not mounted, so a change to them rolls out a new
# pod.
FROM ghcr.io/graphql-hive/gateway:2.15.8
COPY supergraph.graphql gateway.config.ts ./
CMD ["supergraph", "supergraph.graphql"]
