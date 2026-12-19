# The local dev loop. tilt up deploys the platform and the app, then rebuilds and redeploys what each
# saved file changes.

CLUSTER = 'positions-app'
if k8s_context() != 'kind-' + CLUSTER:
    fail('Tilt deploys only to kind-%s, which ctlptl apply -f deploy/cluster.yaml makes' % CLUSTER)

# Radius's first deploy of the app takes longer than Tilt waits by default
update_settings(k8s_upsert_timeout_secs=900)

# The names the scripts share
names = {'CLUSTER': CLUSTER, 'ENVIRONMENT': 'local', 'NAMESPACE': 'positions-app'}

# Radius runs the recipes when it deploys the app, so a recipe change shows in the app's next deploy.
local_resource(
    'platform',
    cmd='deploy/platform.sh',
    env=names,
    deps=['deploy/platform.sh', 'deploy/recipes', 'deploy/recipes.yaml', 'deploy/types', 'deploy/environment.bicep'],
    ignore=['deploy/types/*.tgz'],
)

# The handlers use model/enums.ts, so their images build from the repo root.
handlers = ['backend', 'model/enums.ts']
docker_build('positions-app-backend', '.', dockerfile='backend/Dockerfile', only=handlers,
             ignore=['backend/node_modules', 'backend/dist'])
docker_build('positions-app-postgres-schema', '.', dockerfile='backend/Dockerfile', target='postgres-schema',
             only=handlers + ['model/tables'], ignore=['backend/node_modules', 'backend/dist'])
docker_build('positions-app-materialize-schema', 'model/views')
docker_build('positions-app-simulator', 'simulator')
docker_build('positions-app-tycostream', 'model', only=['schema.yaml'])
docker_build('positions-app-gateway', 'gateway', only=['supergraph.graphql', 'gateway.config.ts'])

# Tilt numbers image_deps, so their order matters
k8s_custom_deploy(
    'app',
    apply_cmd='deploy/app.sh',
    apply_env=names,
    # Tilt runs this on tilt down, and also before each redeploy you start from its page, so it deletes
    # nothing: rad app delete would delete Postgres's data too
    delete_cmd=['echo', 'The app stays. ctlptl delete -f deploy/cluster.yaml removes it all.'],
    deps=['deploy/app.sh', 'deploy/app.bicep'],
    image_deps=['positions-app-backend', 'positions-app-postgres-schema', 'positions-app-materialize-schema',
                'positions-app-simulator', 'positions-app-tycostream', 'positions-app-gateway'],
)
k8s_resource('app', resource_deps=['platform'])

# A button, for after a change to a table's handlers or to the views tycostream serves
local_resource(
    'supergraph',
    cmd='deploy/supergraph.sh',
    env=names,
    auto_init=False,
    trigger_mode=TRIGGER_MODE_MANUAL,
    resource_deps=['app'],
)
