# The schema Job's image, with psql and bash from Materialize's image. The files are in the image, not
# mounted, so a change to one makes a new image, and Tilt runs the Job again.
FROM materialize/materialized:v26.49.0
COPY load.sh postgres.sql materialize.sql views.sql /schema/
ENTRYPOINT ["/schema/load.sh"]
