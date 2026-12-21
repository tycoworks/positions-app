# Hasura's Community Edition with the API's metadata, which it applies when it starts. The metadata is
# in the image, not mounted, so a change to it makes a new image, and Tilt restarts Hasura.
FROM hasura/graphql-engine:v2.51.10-ce.cli-migrations-v3
COPY metadata /hasura-metadata
