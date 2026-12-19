# tycostream's image, with the schema of the views it serves. Radius's containers can't mount a file
# from the repo, so the schema is in the image.
FROM ghcr.io/tycoworks/tycostream:v0.6.1
COPY schema.yaml /app/schema.yaml
ENV SCHEMA_PATH=/app/schema.yaml
