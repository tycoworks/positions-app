#!/usr/bin/env bash
# Creates the local Kubernetes cluster and deploys the stack to it, skipping each step that's done
# already, then prints the address the page calls. To remove it all:
#
#   kind delete cluster --name positions-app && docker rm -f cloud-provider-kind
set -euo pipefail
cd "$(dirname "$0")"

CLUSTER=positions-app
CLOUD_PROVIDER_IMAGE=registry.k8s.io/cloud-provider-kind/cloud-controller-manager:v0.12.0
CNPG_CHART=0.30.0   # CloudNativePG 1.31.0
WAIT=300s   # the first run pulls each image

k() { kubectl --context "kind-$CLUSTER" "$@"; }

# The Docker network kind puts the cluster on. Kind would create it with IPv6 as well, and colima
# would then forward a load balancer's port to its IPv6 address, where Envoy doesn't listen. Created
# here first, IPv4 only, kind uses it as it is.
if ! docker network inspect kind >/dev/null 2>&1; then
  docker network create kind >/dev/null
fi

if kind get clusters | grep -qx "$CLUSTER"; then
  echo "cluster already created"
else
  kind create cluster --config kind.yaml
fi

# Gives the cluster what a cloud would: load balancers, and Gateway API routes, each served by an
# Envoy container. It runs beside the cluster, as a container on kind's network.
# --enable-lb-port-mapping publishes each one's port on this machine, which can't reach kind's network.
if [ -z "$(docker ps -q --filter 'name=^cloud-provider-kind$')" ]; then
  docker rm -f cloud-provider-kind >/dev/null 2>&1 || true
  docker run -d --name cloud-provider-kind --restart unless-stopped --network kind \
    -v /var/run/docker.sock:/var/run/docker.sock "$CLOUD_PROVIDER_IMAGE" --enable-lb-port-mapping >/dev/null
fi
until k get gatewayclass cloud-provider-kind >/dev/null 2>&1; do sleep 1; done

# The operators, from their Helm charts. CloudNativePG runs Postgres.
helm --kube-context "kind-$CLUSTER" upgrade --install cnpg cloudnative-pg --repo https://cloudnative-pg.github.io/charts \
  --version "$CNPG_CHART" --namespace cnpg-system --create-namespace --wait --timeout "$WAIT" >/dev/null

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

# The files setup and the simulator run, from the repo
k create configmap model --from-file=../model/tables.sql --from-file=../model/views.sql --dry-run=client -o yaml | k apply -f -
k create configmap data-sh --from-file=../data.sh --dry-run=client -o yaml | k apply -f -

k apply -f postgres.yaml -f materialized.yaml
k wait --for=condition=Ready clusters.postgresql.cnpg.io/postgres --timeout="$WAIT"
k wait --for=jsonpath='{.status.applied}'=true databaseroles.postgresql.cnpg.io/materialize --timeout="$WAIT"
k rollout status statefulset/materialized --timeout="$WAIT"

# A Job can't be changed once it's made, so setup is made again each time, and skips what's done
k delete job setup --ignore-not-found >/dev/null
k apply -f setup.yaml
k wait --for=condition=complete job/setup --timeout="$WAIT" || { k logs job/setup >&2; exit 1; }

k apply -f simulator.yaml
k rollout status deployment/simulator --timeout="$WAIT"

k apply -f gateway.yaml -f stand-in.yaml
k wait --for=condition=Programmed gateway/positions-app --timeout="$WAIT"
k rollout status deployment/stand-in --timeout="$WAIT"

# The gateway's Envoy container, and the port its listener is published on here
envoy=$(docker ps -q --filter "label=io.x-k8s.cloud-provider-kind.gateway.name=$CLUSTER/default/positions-app")
port=$(docker port "$envoy" 80/tcp | head -1 | sed 's/.*://')
url="http://localhost:$port/graphql"

# Colima forwards the port to this machine a moment after Docker publishes it
for _ in $(seq 30); do curl -s -o /dev/null "$url" && break; sleep 1; done
curl -s -o /dev/null "$url" || { echo "nothing answers at $url" >&2; exit 1; }
echo "The page calls $url"
