# The simulator's image, for Radius: data.sh, which writes a price for each symbol every half second,
# with psql and bash from Materialize's image, as Compose runs it. Radius's containers can't mount a
# file from the repo, so it's in the image. Build it from this folder.
FROM materialize/materialized:v26.49.0
COPY data.sh /data.sh
ENTRYPOINT ["/data.sh", "prices"]
