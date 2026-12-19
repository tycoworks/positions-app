// The app as Radius sees it: what it needs, with each environment deciding how it's made. Postgres
// and Materialize, each with its schema, Restate with the handlers, the simulator, tycostream, and
// the gateway at /graphql.
extension radius
extension postgreSqlSchemas
extension materializeDatabases
extension materializeSchemas
extension restateClusters
extension restateDeployments

@description('The environment to deploy into, which rad passes in')
param environment string

@description('The password of Postgres\'s app user, which platform.sh keeps in the record Secret')
@secure()
param password string

@description('Materialize\'s password on Postgres, which platform.sh keeps in the source Secret')
@secure()
param sourcePassword string

@description('The handlers\' image, which Tilt builds')
param backendImage string

@description('The image that applies the migrations for Postgres\'s schema, which Tilt builds')
param postgresSchemaImage string

@description('The image that makes Materialize\'s source and views with dbt, which Tilt builds')
param materializeSchemaImage string

@description('The simulator\'s image, which Tilt builds')
param simulatorImage string

@description('tycostream\'s image, with the views it serves, which Tilt builds')
param tycostreamImage string

@description('The gateway\'s image, with its schema, which Tilt builds')
param gatewayImage string

resource app 'Radius.Core/applications@2025-08-01-preview' = {
  name: 'positions-app'
  properties: {
    environment: environment
  }
}

resource postgres 'Radius.Data/postgreSqlDatabases@2025-08-01-preview' = {
  name: 'postgres'
  properties: {
    environment: environment
    application: app.id
    database: database
    username: appUser
    password: password
    // Materialize's login, which can read every table and its changes, and change nothing. Radius
    // runs initSql once, when it creates the database. It's built from the secure sourcePassword,
    // which Bicep can't follow through join().
    #disable-next-line use-secure-value-for-secure-inputs
    initSql: join([
      'CREATE ROLE ${sourceUser} LOGIN REPLICATION PASSWORD \'${sourcePassword}\';'
      'GRANT CONNECT ON DATABASE ${database} TO ${sourceUser};'
      'GRANT pg_read_all_data TO ${sourceUser};'
    ], '\n')
  }
}

var database = 'app'
var appUser = 'app'
var sourceUser = 'materialize'

// The same login, for Materialize to log in with
resource sourceLogin 'Radius.Security/secrets@2025-08-01-preview' = {
  name: 'source-login'
  properties: {
    environment: environment
    application: app.id
    data: {
      username: {
        // A username isn't secret
        #disable-next-line use-secure-value-for-secure-inputs
        value: sourceUser
      }
      password: {
        value: sourcePassword
      }
    }
  }
}

// Postgres's connection leaves out the password, so the handlers take it from here, as Radius's docs
// say to
resource postgresLogin 'Radius.Security/secrets@2025-08-01-preview' = {
  name: 'postgres-login'
  properties: {
    environment: environment
    application: app.id
    data: {
      password: {
        value: password
      }
    }
  }
}

// Postgres's schema, from the migrations in model/tables. The image applies the ones Postgres hasn't
// had yet.
resource postgresSchema 'Tycoworks.Data/postgreSqlSchemas@2026-12-17-preview' = {
  name: 'postgres-schema'
  properties: {
    environment: environment
    application: app.id
    image: postgresSchemaImage
    connections: {
      postgres: {
        source: postgres.id
      }
      postgres_login: {
        source: postgresLogin.id
      }
    }
  }
}

// The handlers read straight after a write, which needs real-time recency. A tick shorter than
// Materialize's default shows each change sooner.
resource materialize 'Tycoworks.Data/materializeDatabases@2026-12-17-preview' = {
  name: 'materialize'
  properties: {
    environment: environment
    application: app.id
    serverSettings: {
      allow_real_time_recency: 'true'
      default_timestamp_interval: '250ms'
    }
    connections: {
      postgres: {
        source: postgres.id
      }
      source_login: {
        source: sourceLogin.id
      }
    }
  }
}

// Materialize's source and views, from the dbt project in model/views. The source reads the
// publication Postgres's schema makes, so it waits for that.
resource materializeSchema 'Tycoworks.Data/materializeSchemas@2026-12-17-preview' = {
  name: 'materialize-schema'
  properties: {
    environment: environment
    application: app.id
    image: materializeSchemaImage
    connections: {
      materialize: {
        source: materialize.id
      }
    }
  }
  dependsOn: [
    postgresSchema
  ]
}

resource restate 'Tycoworks.Compute/restateClusters@2026-12-17-preview' = {
  name: 'restate'
  properties: {
    environment: environment
    application: app.id
  }
}

// The handlers, from backend/server.ts
resource backend 'Tycoworks.Compute/restateDeployments@2026-12-17-preview' = {
  name: 'backend'
  properties: {
    environment: environment
    application: app.id
    image: backendImage
    connections: {
      restate: {
        source: restate.id
      }
      postgres: {
        source: postgres.id
      }
      postgres_login: {
        source: postgresLogin.id
      }
      materialize: {
        source: materialize.id
      }
    }
  }
}

// Simulated prices, written to Postgres (data.sh prices), in place of a price feed. It starts from
// the latest prices in Materialize's views, so it waits for them.
resource simulator 'Radius.Compute/containers@2025-08-01-preview' = {
  name: 'simulator'
  properties: {
    environment: environment
    application: app.id
    containers: {
      simulator: {
        image: simulatorImage
      }
    }
    connections: {
      postgres: {
        source: postgres.id
      }
      postgres_login: {
        source: postgresLogin.id
      }
      materialize: {
        source: materialize.id
      }
    }
  }
  dependsOn: [
    materializeSchema
  ]
}

// Serves the views in model/schema.yaml as GraphQL, to the gateway: queries, and subscriptions over
// SSE. It reads where Materialize is under its own names.
resource tycostream 'Radius.Compute/containers@2025-08-01-preview' = {
  name: 'tycostream'
  properties: {
    environment: environment
    application: app.id
    containers: {
      tycostream: {
        image: tycostreamImage
        ports: {
          graphql: {
            containerPort: graphqlPort
          }
        }
        env: {
          DATABASE_HOST: {
            value: materialize.properties.host
          }
          DATABASE_PORT: {
            value: string(materialize.properties.port)
          }
          DATABASE_USER: {
            value: materialize.properties.username
          }
          DATABASE_NAME: {
            value: materialize.properties.database
          }
          GRAPHQL_PORT: {
            value: string(graphqlPort)
          }
        }
        // tycostream has no health endpoint, so this asks it for a GraphQL answer
        readinessProbe: {
          exec: {
            command: [
              'node'
              '-e'
              'fetch("http://localhost:${graphqlPort}/graphql", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({query: "{ __typename }"})}).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))'
            ]
          }
          periodSeconds: 2
          timeoutSeconds: 5
        }
      }
    }
    connections: {
      materialize: {
        source: materialize.id
      }
    }
  }
  dependsOn: [
    materializeSchema
  ]
}

// Where tycostream and Hive Gateway listen
var graphqlPort = 4000

// Hive Gateway, which serves one GraphQL endpoint for the page: reads go to tycostream, and writes to
// Restate. Radius's containers recipe names each container's Service <resource>-<container>, and
// gives what connects to a container no address, so the gateway's are written out here.
resource gateway 'Radius.Compute/containers@2025-08-01-preview' = {
  name: 'gateway'
  properties: {
    environment: environment
    application: app.id
    containers: {
      gateway: {
        image: gatewayImage
        ports: {
          graphql: {
            containerPort: graphqlPort
          }
        }
        env: {
          VIEWS_URL: {
            value: 'http://${tycostream.name}-tycostream:${graphqlPort}/graphql'
          }
          TRADES_MUTATIONS_URL: {
            value: 'http://${restate.properties.host}:${restate.properties.port}'
          }
        }
        readinessProbe: {
          httpGet: {
            path: '/readiness'
            port: graphqlPort
          }
          periodSeconds: 2
        }
      }
    }
    connections: {
      tycostream: {
        source: tycostream.id
      }
      restate: {
        source: restate.id
      }
    }
  }
}

// The page's way in: /graphql, through Radius's front door, to the gateway
resource graphql 'Radius.Compute/routes@2025-08-01-preview' = {
  name: 'graphql'
  properties: {
    environment: environment
    application: app.id
    kind: 'HTTP'
    rules: [
      {
        matches: [
          {
            httpPath: '/graphql'
          }
        ]
        destinationContainer: {
          resourceId: gateway.id
          containerName: 'gateway'
          containerPort: graphqlPort
        }
      }
    ]
  }
}
