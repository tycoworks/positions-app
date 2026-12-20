#!/usr/bin/env bash
# The platform under the app: the operators, Radius, the passwords, the recipes, our own types, and the
# environment. Each step leaves what's done already as it is.
set -euo pipefail
cd "$(dirname "$0")"
: "${CLUSTER:?}" "${ENVIRONMENT:?}" "${NAMESPACE:?}"

CNPG_CHART=0.30.0   # CloudNativePG 1.31.0
RESTATE_OPERATOR_CHART=3.4.1
RADIUS=0.63.0
WAIT=300s   # the first run pulls each image
ENVOY_NODE_PORT=30080

k() { kubectl --context "kind-$CLUSTER" "$@"; }

# CloudNativePG runs Postgres, and Restate's operator runs Restate and the handlers.
helm --kube-context "kind-$CLUSTER" upgrade --install cnpg cloudnative-pg --repo https://cloudnative-pg.github.io/charts \
  --version "$CNPG_CHART" --namespace cnpg-system --create-namespace --wait --timeout "$WAIT" >/dev/null
helm --kube-context "kind-$CLUSTER" upgrade --install restate-operator oci://ghcr.io/restatedev/restate-operator-helm \
  --version "$RESTATE_OPERATOR_CHART" --namespace restate-operator --create-namespace --wait --timeout "$WAIT" >/dev/null

# Radius, at the version of the rad command, so that has to be the version the app was tested with.
# Envoy, its front door, takes a node port, since Kind has no load balancer.
[[ $(rad version --cli | awk 'NR == 2 { print $1 }') == "$RADIUS" ]] || { echo "platform.sh needs rad $RADIUS" >&2; exit 1; }
rad install kubernetes --kubecontext "kind-$CLUSTER" \
  --contour-set envoy.service.type=NodePort --contour-set "envoy.service.nodePorts.http=$ENVOY_NODE_PORT"

# rad's workspace for this cluster, then the group that holds the environment and the app
rad workspace create kubernetes "$CLUSTER" --context "kind-$CLUSTER" --force >/dev/null
rad group create "$CLUSTER" >/dev/null
rad group switch "$CLUSTER" >/dev/null

# The passwords of Postgres's two logins, the app's and Materialize's, made at random, so neither is in
# the repo
password() {
  if ! k get secret "$1" >/dev/null 2>&1; then
    k create secret generic "$1" --from-literal=password="$(openssl rand -hex 16)"
  fi
}
password record
password source

# The recipes, in one archive for the recipes Service, so a recipe can use a module beside it. gzip -n
# leaves out the time, so the same files give the same archive, and Mac metadata is left out, since
# Terraform would read ._main.tf as code.
packed=$(mktemp -d)
COPYFILE_DISABLE=1 tar -cf - --no-mac-metadata -C recipes . | gzip -n > "$packed/recipes.tgz"
k create configmap recipes --from-file="$packed" --dry-run=client -o yaml | k apply -f -
rm -r "$packed"
k apply -f recipes.yaml
# A new pod, since a running one sees a changed ConfigMap only after a minute or so. It costs a few
# seconds a run.
k rollout restart deployment/recipes >/dev/null
k rollout status deployment/recipes --timeout="$WAIT"

# Radius doesn't make the namespace
k create namespace "$NAMESPACE" --dry-run=client -o yaml | k apply -f -
# Our own types, for what Radius has none of, each with a Bicep extension to check the app against
for type in types/*.yaml; do
  rad resource-type create --from-file "$type" >/dev/null
  out=$(rad bicep publish-extension --from-file "$type" --target "${type%.yaml}.tgz" --force 2>&1) || { echo "$out" >&2; exit 1; }
done
rad deploy environment.bicep -p name="$ENVIRONMENT" -p namespace="$NAMESPACE"
