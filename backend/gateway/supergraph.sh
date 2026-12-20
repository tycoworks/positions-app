#!/usr/bin/env bash
# Writes supergraph.graphql, the gateway's one schema, from what tycostream and Restate serve
# now. Run it after changing a table's handlers or the views tycostream serves, and commit the file
# with the change. It reaches both through kubectl port-forward, since Restate's operator lets only
# itself reach Restate's admin port inside the cluster.
set -euo pipefail
cd "$(dirname "$0")"
: "${CLUSTER:?}" "${NAMESPACE:?}"

RESTATE_ADMIN_PORT=9070   # Restate's own
LOCAL_VIEWS=14000
LOCAL_ADMIN=19070
LOCAL_INGRESS=18080

k() { kubectl --context "kind-$CLUSTER" "$@"; }
# One of the gateway's environment variables
gateway() { k --namespace "$NAMESPACE" get deployment gateway -o jsonpath="{.spec.template.spec.containers[0].env[?(@.name=='$1')].value}"; }

# tycostream's Service, port, and path, from http://<service>.<namespace>:<port>/<path>
views=$(gateway VIEWS_URL)
address=${views#http://}
views_path=/${address#*/}
address=${address%%/*}
views_service=${address%%[.:]*}
views_port=${address##*:}
# Restate's Service, namespace, and ingress port, from http://<service>.<namespace>:<port>
restate=$(gateway TRADES_MUTATIONS_URL)
restate=${restate#http://}
restate_service=${restate%%.*}
restate_namespace=${restate#*.}
restate_namespace=${restate_namespace%%:*}
restate_port=${restate##*:}

# kubectl itself in the background, not k, so the trap stops kubectl and not just a subshell
kubectl --context "kind-$CLUSTER" --namespace "$NAMESPACE" port-forward "service/$views_service" \
  "$LOCAL_VIEWS:$views_port" >/dev/null 2>&1 &
kubectl --context "kind-$CLUSTER" --namespace "$restate_namespace" port-forward "service/$restate_service" \
  "$LOCAL_ADMIN:$RESTATE_ADMIN_PORT" "$LOCAL_INGRESS:$restate_port" >/dev/null 2>&1 &
trap 'kill $(jobs -p) 2>/dev/null' EXIT

# Each forward answers a moment after it starts
for port in "$LOCAL_VIEWS" "$LOCAL_ADMIN" "$LOCAL_INGRESS"; do
  for _ in $(seq 20); do curl -s -o /dev/null "http://localhost:$port" && break; sleep 0.5; done
done

# So npx runs the pinned mesh-compose
npm ci --no-audit --no-fund --silent
TYCOSTREAM_URL="http://localhost:$LOCAL_VIEWS$views_path" \
  RESTATE_ADMIN_URL="http://localhost:$LOCAL_ADMIN" \
  RESTATE_INGRESS_URL="http://localhost:$LOCAL_INGRESS" \
  npx mesh-compose -o supergraph.graphql
