# The local dev loop. tilt up deploys the app beside test-environment, which must already be running,
# then reloads what each saved file changes.

CLUSTER = 'test-environment'
if k8s_context() != 'kind-' + CLUSTER:
    fail('Tilt deploys only to kind-%s, where test-environment runs' % CLUSTER)

# The app's namespace, and what it needs from the environment
k8s_yaml('backend/environment.yaml')

# The page, on localhost's port 5173
local_resource('page-packages', cmd='npm ci', dir='frontend', deps=['frontend/package-lock.json'])
local_resource('page', serve_cmd='npm run dev', serve_dir='frontend',
               resource_deps=['page-packages'], links=['http://localhost:5173'])

# The backend

# The handlers, which Restate's operator registers with Restate
docker_build('positions-app-handlers', '.', dockerfile='backend/handlers/Dockerfile',
             only=['backend/handlers', 'backend/enums.ts'],
             ignore=['backend/handlers/node_modules', 'backend/handlers/dist'])
k8s_yaml('backend/handlers/handlers.yaml')
k8s_kind('RestateDeployment', api_version='restate.dev/v1beta1',
         image_json_path='{.spec.template.spec.containers[*].image}', pod_readiness='wait')

# The views, served by tycostream on localhost's port 4000
docker_build('positions-app-views', 'backend/views', only=['schema.yaml'])
k8s_yaml('backend/views/views.yaml')
k8s_resource('views', port_forwards=4000)
