#!/usr/bin/env bash
# The operators that run the demo's Postgres and Restate. Each step leaves what's done already as it is.
set -euo pipefail
: "${CLUSTER:?}"

CNPG_CHART=0.30.0   # CloudNativePG 1.31.0
RESTATE_OPERATOR_CHART=3.4.1
WAIT=300s   # the first run pulls each image

helm --kube-context "kind-$CLUSTER" upgrade --install cnpg cloudnative-pg --repo https://cloudnative-pg.github.io/charts \
  --version "$CNPG_CHART" --namespace cnpg-system --create-namespace --wait --timeout "$WAIT" >/dev/null
helm --kube-context "kind-$CLUSTER" upgrade --install restate-operator oci://ghcr.io/restatedev/restate-operator-helm \
  --version "$RESTATE_OPERATOR_CHART" --namespace restate-operator --create-namespace --wait --timeout "$WAIT" >/dev/null
