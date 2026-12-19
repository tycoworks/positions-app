#!/usr/bin/env bash
# Deploys app.bicep through Radius, with the images Tilt built, then prints what Radius made that runs
# pods, for Tilt to follow their status and logs. Tilt runs it, with the names in the Tiltfile, and
# passes each image as TILT_IMAGE_0 to TILT_IMAGE_5, in the order the Tiltfile lists them.
set -euo pipefail
cd "$(dirname "$0")"
: "${CLUSTER:?}" "${ENVIRONMENT:?}" "${NAMESPACE:?}"

k() { kubectl --context "kind-$CLUSTER" "$@"; }
password() { k get secret "$1" -o jsonpath='{.data.password}' | base64 -d; }

# Tilt reads what this prints as the objects deployed, so rad's own output goes to the log
rad deploy app.bicep --environment "$ENVIRONMENT" \
  -p password="$(password record)" -p sourcePassword="$(password source)" \
  -p backendImage="$TILT_IMAGE_0" -p postgresSchemaImage="$TILT_IMAGE_1" \
  -p materializeSchemaImage="$TILT_IMAGE_2" -p simulatorImage="$TILT_IMAGE_3" \
  -p tycostreamImage="$TILT_IMAGE_4" -p gatewayImage="$TILT_IMAGE_5" >&2

# The containers' Deployments, the schemas' Jobs, and Materialize's StatefulSet, then what the
# operators run: Postgres's Cluster, the handlers' RestateDeployment, and Restate's RestateCluster,
# which isn't in a namespace
k get deployments,jobs,statefulsets,clusters.postgresql.cnpg.io,restatedeployments,restateclusters \
  --namespace "$NAMESPACE" -o yaml
