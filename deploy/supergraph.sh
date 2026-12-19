#!/usr/bin/env bash
# Writes gateway/supergraph.graphql, the gateway's one schema, from what tycostream and Restate serve
# now. Run it after changing a table's handlers or the views tycostream serves, and commit the file
# with the change. It reaches both through kubectl port-forward, since Restate's operator lets only
# itself reach Restate's admin port inside the cluster. Tilt's supergraph button runs it, with the
# names in the Tiltfile, and then rebuilds the gateway, since the file changed.
set -euo pipefail
cd "$(dirname "$0")/../gateway"
: "${CLUSTER:?}" "${NAMESPACE:?}"

RESTATE_ADMIN_PORT=9070   # Restate's own
# The ports on this machine the forwards take
LOCAL_VIEWS=14000
LOCAL_ADMIN=19070
LOCAL_INGRESS=18080

k() { kubectl --context "kind-$CLUSTER" "$@"; }
# A value app.bicep gives the gateway
gateway() { k --namespace "$NAMESPACE" get deployment gateway -o jsonpath="{.spec.template.spec.containers[0].env[?(@.name=='$1')].value}"; }

# tycostream's Service, port, and path, from http://<service>:<port>/<path>
views=$(gateway VIEWS_URL)
address=${views#http://}
views_path=/${address#*/}
address=${address%%/*}
views_service=${address%%:*}
views_port=${address##*:}
# Restate's Service and namespace, from <service>.<namespace>.svc.cluster.local
restate_host=$(gateway CONNECTION_RESTATE_HOST)
restate_service=${restate_host%%.*}
restate_namespace=${restate_host#*.}
restate_namespace=${restate_namespace%%.*}
restate_port=$(gateway CONNECTION_RESTATE_PORT)

k --namespace "$NAMESPACE" port-forward "service/$views_service" "$LOCAL_VIEWS:$views_port" >/dev/null &
k --namespace "$restate_namespace" port-forward "service/$restate_service" \
  "$LOCAL_ADMIN:$RESTATE_ADMIN_PORT" "$LOCAL_INGRESS:$restate_port" >/dev/null &
trap 'kill $(jobs -p) 2>/dev/null' EXIT

# Each forward answers a moment after it starts
for port in "$LOCAL_VIEWS" "$LOCAL_ADMIN" "$LOCAL_INGRESS"; do
  for _ in $(seq 20); do curl -s -o /dev/null "http://localhost:$port" && break; sleep 0.5; done
done

# mesh-compose at the version package-lock.json pins
npm ci --no-audit --no-fund --silent
TYCOSTREAM_URL="http://localhost:$LOCAL_VIEWS$views_path" \
  RESTATE_ADMIN_URL="http://localhost:$LOCAL_ADMIN" \
  RESTATE_INGRESS_URL="http://localhost:$LOCAL_INGRESS" \
  npx mesh-compose -o supergraph.graphql
