# The image for Materialize's schema: dbt, which makes the source and views in models, then exits.
# Build it from this folder.
FROM python:3.12-slim
RUN pip install --no-cache-dir dbt-materialize==1.9.14 && useradd --create-home dbt
# dbt writes its logs and compiled SQL beside the project, so the project is in its user's home
USER dbt
WORKDIR /home/dbt
COPY --chown=dbt . .
# Plain text in the pod's logs
ENV DBT_USE_COLORS=false
CMD ["dbt", "run", "--profiles-dir", "."]
