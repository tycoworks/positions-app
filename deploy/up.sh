#!/usr/bin/env bash
# Creates the local Kubernetes cluster and deploys the stack to it, skipping each step that's done
# already, then prints the address the page calls. To remove it all:
#
#   kind delete cluster --name positions-app
set -euo pipefail
cd "$(dirname "$0")"

CLUSTER=positions-app
CNPG_CHART=0.30.0   # CloudNativePG 1.31.0
RESTATE_OPERATOR_CHART=3.4.1
WAIT=300s   # the first run pulls each image
GATEWAY=http://localhost:4000   # where the page calls the gateway, through the port kind.yaml maps
ENVOY_NODE_PORT=30080   # kind.yaml maps it to the Mac's port 8000
ENVIRONMENT=local   # the Radius environment, for the app on this cluster
NAMESPACE=positions-app   # where Radius puts the app's resources

k() { kubectl --context "kind-$CLUSTER" "$@"; }

if kind get clusters | grep -qx "$CLUSTER"; then
  echo "cluster already created"
else
  kind create cluster --config kind.yaml
fi

# The operators, from their Helm charts. CloudNativePG runs Postgres, and Restate's runs Restate and
# the handlers.
helm --kube-context "kind-$CLUSTER" upgrade --install cnpg cloudnative-pg --repo https://cloudnative-pg.github.io/charts \
  --version "$CNPG_CHART" --namespace cnpg-system --create-namespace --wait --timeout "$WAIT" >/dev/null
helm --kube-context "kind-$CLUSTER" upgrade --install restate-operator oci://ghcr.io/restatedev/restate-operator-helm \
  --version "$RESTATE_OPERATOR_CHART" --namespace restate-operator --create-namespace --wait --timeout "$WAIT" >/dev/null

# Radius, at the version of the rad command, with Contour as its front door. Contour tells Envoy where
# each path goes, and Envoy takes the node port kind.yaml maps, since Kind has no load balancer.
rad install kubernetes --kubecontext "kind-$CLUSTER" \
  --contour-set envoy.service.type=NodePort --contour-set "envoy.service.nodePorts.http=$ENVOY_NODE_PORT"

# rad's workspace for this cluster, which rad keeps in ~/.rad/config.yaml, then the group that holds
# the environment and the app, which needs the workspace first
rad workspace create kubernetes "$CLUSTER" --context "kind-$CLUSTER" --force >/dev/null
rad group create "$CLUSTER" >/dev/null
rad group switch "$CLUSTER" >/dev/null

# Where Materialize and Postgres are, for every part that connects to them. Postgres's logins, the
# app's and Materialize's, are made once, here, with random passwords, so none is written in the repo.
k apply -f connections.yaml
login() {
  if ! k get secret "$1" >/dev/null 2>&1; then
    k create secret generic "$1" --type=kubernetes.io/basic-auth \
      --from-literal=username="$2" --from-literal=password="$(openssl rand -hex 16)"
  fi
}
login record app
login source materialize

# The files setup, the simulator, tycostream, and the gateway read, from the repo
k create configmap model --from-file=../model/views.sql \
  --from-file=../model/schema.yaml --dry-run=client -o yaml | k apply -f -
k create configmap tables --from-file=../model/tables/ --dry-run=client -o yaml | k apply -f -
k create configmap supergraph --from-file=../gateway/supergraph.graphql --dry-run=client -o yaml | k apply -f -
k create configmap data-sh --from-file=../simulator/data.sh --dry-run=client -o yaml | k apply -f -

k apply -f postgres.yaml -f materialized.yaml -f restate.yaml
k wait --for=condition=Ready clusters.postgresql.cnpg.io/postgres --timeout="$WAIT"
k wait --for=jsonpath='{.status.applied}'=true databaseroles.postgresql.cnpg.io/materialize --timeout="$WAIT"
k rollout status statefulset/materialized --timeout="$WAIT"
k wait --for=condition=Ready restatecluster/restate --timeout="$WAIT"

# A Job can't be changed once it's made, so setup is made again each time, and skips what's done
k delete job setup --ignore-not-found >/dev/null
k apply -f setup.yaml
k wait --for=condition=complete job/setup --timeout="$WAIT" || { k logs job/setup >&2; exit 1; }

k apply -f simulator.yaml
k rollout status deployment/simulator --timeout="$WAIT"

# Builds an image, named by the first argument, with docker build's arguments after it, and loads it
# into the cluster. It's tagged with its ID, so a change to the code is a change to the pods. Without
# provenance, which records when it was built, the same code gives the same ID. Prints the image's
# name.
build() {
  local name=$1 id image
  shift
  id=$(docker build -q --provenance=false "$@")
  image="$name:$(echo "${id#sha256:}" | cut -c1-12)"
  docker tag "$id" "$image"
  kind load docker-image "$image" --name "$CLUSTER" >&2
  echo "$image"
}

# The handlers' image
image=$(build positions-app-backend -f ../backend/Dockerfile ..)
sed "s|image: positions-app-backend$|image: $image|" backend.yaml | k apply -f -
k wait --for=condition=Ready restatedeployment/backend --timeout="$WAIT"

k apply -f tycostream.yaml -f gateway.yaml
k rollout status deployment/tycostream --timeout="$WAIT"
k rollout status deployment/gateway --timeout="$WAIT"

# The recipes, packed for the recipes Service. gzip -n leaves out the time, so the same files give
# the same archive, and Mac metadata is left out, since Terraform would read ._main.tf as code.
packed=$(mktemp -d)
for recipe in recipes/*/; do
  COPYFILE_DISABLE=1 tar -cf - --no-mac-metadata -C "$recipe" . | gzip -n > "$packed/$(basename "$recipe").tgz"
done
k create configmap recipes --from-file="$packed" --dry-run=client -o yaml | k apply -f -
rm -r "$packed"
k apply -f recipes.yaml
# A new pod, since a running one sees a changed ConfigMap only after a minute or so. It costs a few
# seconds a run.
k rollout restart deployment/recipes >/dev/null
k rollout status deployment/recipes --timeout="$WAIT"

# Through Radius, so far alongside the rest: the platform's side, then the app, with Postgres's app
# user as today's
k create namespace "$NAMESPACE" --dry-run=client -o yaml | k apply -f -
# Our own types, for what Radius has none of. Radius learns each from its file, and Bicep checks the
# app against the extension made from it, which bicepconfig.json points at.
for type in types/*.yaml; do
  rad resource-type create --from-file "$type" >/dev/null
  out=$(rad bicep publish-extension --from-file "$type" --target "${type%.yaml}.tgz" --force 2>&1) || { echo "$out" >&2; exit 1; }
done
rad deploy environment.bicep -p name="$ENVIRONMENT" -p namespace="$NAMESPACE"
# The images that make Postgres's schema and Materialize's, then the simulator's, tycostream's, and
# the gateway's
postgres_schema_image=$(build positions-app-postgres-schema --target postgres-schema \
  -f ../backend/Dockerfile ..)
materialize_schema_image=$(build positions-app-materialize-schema ../model/views)
simulator_image=$(build positions-app-simulator ../simulator)
tycostream_image=$(build positions-app-tycostream ../model)
gateway_image=$(build positions-app-gateway --target serve ../gateway)
rad deploy app.bicep --environment "$ENVIRONMENT" \
  -p password="$(k get secret record -o jsonpath='{.data.password}' | base64 -d)" \
  -p sourcePassword="$(k get secret source -o jsonpath='{.data.password}' | base64 -d)" \
  -p backendImage="$image" -p postgresSchemaImage="$postgres_schema_image" \
  -p materializeSchemaImage="$materialize_schema_image" -p simulatorImage="$simulator_image" \
  -p tycostreamImage="$tycostream_image" -p gatewayImage="$gateway_image"

# Colima forwards the port to this machine a moment after the cluster starts
for _ in $(seq 30); do curl -sf -o /dev/null "$GATEWAY/readiness" && break; sleep 1; done
curl -sf -o /dev/null "$GATEWAY/readiness" || { echo "nothing answers at $GATEWAY" >&2; exit 1; }
echo "The page calls $GATEWAY/graphql"
