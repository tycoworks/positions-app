# The local dev loop. tilt up starts the demo environment and the app, then reloads what each saved
# file changes.

CLUSTER = 'positions-app'
if k8s_context() != 'kind-' + CLUSTER:
    fail('Tilt deploys only to kind-%s, which ctlptl apply -f environment/cluster.yaml makes' % CLUSTER)

# The names the scripts share
names = {'CLUSTER': CLUSTER, 'NAMESPACE': 'positions-app'}

# The environment: what a firm would already run

# The operators, whose kinds the systems use
local_resource('platform', cmd='environment/platform.sh', env=names, deps=['environment/platform.sh'])

# Postgres, Materialize, and Restate
k8s_yaml(['environment/namespace.yaml', 'environment/postgres.yaml', 'environment/materialize.yaml',
          'environment/restate.yaml'])
k8s_kind('Cluster', api_version='postgresql.cnpg.io/v1', pod_readiness='wait')
# Restate's pods are in a namespace of their own, where Tilt doesn't follow them
k8s_kind('RestateCluster', api_version='restate.dev/v1', pod_readiness='ignore')
# Each system on localhost, for the tests
k8s_resource('postgres', resource_deps=['platform'], port_forwards=5432)
k8s_resource('materialize', port_forwards=6875)
k8s_resource('restate', resource_deps=['platform'])
# Tilt can't forward to pods it doesn't follow, so kubectl does, again each time Restate restarts
local_resource(
    'restate-ports',
    serve_cmd='while true; do kubectl --context kind-%s -n restate port-forward svc/restate 8080 9070; sleep 1; done' % CLUSTER,
    resource_deps=['restate'],
)

# The schema, loaded by a Job. A change to one of its files makes a new image, so Tilt replaces the Job,
# and the demo's data starts again.
docker_build('positions-app-schema', 'environment/schema', only=['load.sh', 'postgres.sql', 'materialize.sql', 'views.sql'])
k8s_yaml('environment/schema/schema.yaml')
k8s_resource('schema', resource_deps=['postgres', 'materialize'])

# The simulated price feed
docker_build('positions-app-simulator', 'environment/simulator', only=['data.sh'])
k8s_yaml('environment/simulator/simulator.yaml')
k8s_resource('simulator', resource_deps=['schema'])

# The page, on localhost's port 5173
local_resource('page-packages', cmd='npm ci', dir='frontend', deps=['frontend/package-lock.json'])
local_resource('page', serve_cmd='npm run dev', serve_dir='frontend',
               resource_deps=['page-packages'], links=['http://localhost:5173'])

# The backend

# The handlers, after the schema they read and write
docker_build('positions-app-handlers', '.', dockerfile='backend/handlers/Dockerfile',
             only=['backend/handlers', 'backend/enums.ts'],
             ignore=['backend/handlers/node_modules', 'backend/handlers/dist'])
k8s_yaml('backend/handlers/handlers.yaml')
k8s_kind('RestateDeployment', api_version='restate.dev/v1beta1',
         image_json_path='{.spec.template.spec.containers[*].image}', pod_readiness='wait')
k8s_resource('handlers', resource_deps=['schema', 'restate'])

# The views, served by tycostream, after the schema it reads
docker_build('positions-app-views', 'backend/views', only=['schema.yaml'])
k8s_yaml('backend/views/views.yaml')
k8s_resource('views', resource_deps=['schema'])

# The gateway, after what it joins
docker_build('positions-app-gateway', 'backend/gateway', only=['supergraph.graphql', 'gateway.config.ts'])
k8s_yaml('backend/gateway/gateway.yaml')
k8s_resource('gateway', resource_deps=['views', 'handlers'])
