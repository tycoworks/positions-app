# tycostream's image, with the schema of the views it serves. The schema is in the image, not mounted,
# so a change to it rolls out a new pod.
FROM ghcr.io/tycoworks/tycostream:v0.6.1
COPY schema.yaml /app/schema.yaml
ENV SCHEMA_PATH=/app/schema.yaml
