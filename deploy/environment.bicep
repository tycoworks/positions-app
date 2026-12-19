// The platform's side of Radius on Kind: which recipe makes each kind of resource the app asks for,
// and the environment that uses them.
extension radius

@description('The environment\'s name')
param name string

@description('The namespace the app\'s resources go in')
param namespace string

@description('Our own recipes, in one archive')
param recipes string = 'http://recipes.default.svc.cluster.local/recipes.tgz'

// Radius's own recipes, at the commit of resource-types-contrib that its Terraform pack for
// Kubernetes uses
var contrib = 'git::https://github.com/radius-project/resource-types-contrib.git'
var contribCommit = '14a0f2370eb153e6de73a4505929d1a25a8ecdfc'

resource pack 'Radius.Core/recipePacks@2025-08-01-preview' = {
  name: 'kubernetes'
  properties: {
    recipes: {
      'Radius.Security/secrets': {
        kind: 'terraform'
        source: '${contrib}//Security/secrets/recipes/kubernetes/terraform?ref=${contribCommit}'
      }
      'Radius.Compute/containers': {
        kind: 'terraform'
        source: '${contrib}//Compute/containers/recipes/kubernetes/terraform?ref=${contribCommit}'
      }
      'Radius.Compute/routes': {
        kind: 'terraform'
        source: '${recipes}//routes'
        // A subscription is one response that stays open, which a request timeout would end
        parameters: {
          request_timeout: '0s'
        }
      }
      'Radius.Data/postgreSqlDatabases': {
        kind: 'terraform'
        source: '${recipes}//postgres'
      }
      'Tycoworks.Data/schemas': {
        kind: 'terraform'
        source: '${recipes}//schema'
      }
      'Tycoworks.Data/materializeDatabases': {
        kind: 'terraform'
        source: '${recipes}//materialize'
      }
      'Tycoworks.Compute/restateClusters': {
        kind: 'terraform'
        source: '${recipes}//restate-cluster'
      }
      'Tycoworks.Compute/restateDeployments': {
        kind: 'terraform'
        source: '${recipes}//restate-deployment'
      }
    }
  }
}

resource environment 'Radius.Core/environments@2025-08-01-preview' = {
  name: name
  properties: {
    recipePacks: [
      pack.id
    ]
    providers: {
      kubernetes: {
        namespace: namespace
      }
    }
  }
}
