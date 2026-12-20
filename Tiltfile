# The local dev loop. tilt up starts the demo environment and the app, then reloads what each saved
# file changes.

CLUSTER = 'positions-app'
if k8s_context() != 'kind-' + CLUSTER:
    fail('Tilt deploys only to kind-%s, which ctlptl apply -f deploy/cluster.yaml makes' % CLUSTER)

# The names the scripts share
names = {'CLUSTER': CLUSTER, 'NAMESPACE': 'positions-app'}

# The operators, whose kinds the systems use
local_resource('platform', cmd='deploy/platform.sh', env=names, deps=['deploy/platform.sh'])

# The systems a firm would already run: Postgres, Materialize, and Restate
k8s_yaml(['deploy/systems/namespace.yaml', 'deploy/systems/postgres.yaml', 'deploy/systems/materialize.yaml',
          'deploy/systems/restate.yaml'])
k8s_kind('Cluster', api_version='postgresql.cnpg.io/v1', pod_readiness='wait')
# Restate's pods are in a namespace of their own, where Tilt doesn't follow them
k8s_kind('RestateCluster', api_version='restate.dev/v1', pod_readiness='ignore')
k8s_resource('postgres', resource_deps=['platform'])
k8s_resource('restate', resource_deps=['platform'])

# The schema, loaded again whenever either file changes
local_resource(
    'schema',
    cmd='deploy/schema.sh',
    env=names,
    deps=['deploy/schema.sh', 'model/postgres.sql', 'model/materialize.sql'],
    resource_deps=['postgres', 'materialize'],
)

# The app's handlers and the simulator, after the schema they read and write
docker_build('positions-app-backend', '.', dockerfile='backend/Dockerfile', only=['backend', 'model/enums.ts'],
             ignore=['backend/node_modules', 'backend/dist'])
docker_build('positions-app-simulator', 'simulator')
k8s_yaml(['deploy/app/backend.yaml', 'deploy/app/simulator.yaml'])
k8s_kind('RestateDeployment', api_version='restate.dev/v1beta1',
         image_json_path='{.spec.template.spec.containers[*].image}', pod_readiness='wait')
k8s_resource('backend', resource_deps=['schema', 'restate'])
k8s_resource('simulator', resource_deps=['schema'])
