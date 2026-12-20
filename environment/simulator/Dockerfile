# The simulator's image, with psql and bash from Materialize's image. data.sh is in the image, not
# mounted, so a change to it rolls out a new pod.
FROM materialize/materialized:v26.49.0
COPY data.sh /data.sh
ENTRYPOINT ["/data.sh", "prices"]
