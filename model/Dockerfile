# tycostream's image, for Radius: tycostream with schema.yaml, the views it serves as GraphQL. Radius's
# containers can't mount a file from the repo, so it's in the image. Build it from this folder.
FROM ghcr.io/tycoworks/tycostream:v0.6.1
COPY schema.yaml /app/schema.yaml
ENV SCHEMA_PATH=/app/schema.yaml
