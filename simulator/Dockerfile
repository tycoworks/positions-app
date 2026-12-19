# The simulator's image, with psql and bash from Materialize's image. Radius's containers can't mount
# a file from the repo, so data.sh is in the image.
FROM materialize/materialized:v26.49.0
COPY data.sh /data.sh
ENTRYPOINT ["/data.sh", "prices"]
