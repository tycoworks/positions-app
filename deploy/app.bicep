// The app as Radius sees it: what it needs, with each environment deciding how it's made. So far,
// Postgres and its schema, Materialize, Restate with the handlers, and a container that connects to
// both databases to show what Radius hands over.
extension radius
extension postgreSqlSchemas
extension materializeDatabases
extension restateClusters
extension restateDeployments

@description('The environment to deploy into, which rad passes in')
param environment string

@description('The password of Postgres\'s app user, which up.sh keeps in the record Secret')
@secure()
param password string

@description('The handlers\' image, which up.sh builds')
param backendImage string

@description('The image that applies the migrations for Postgres\'s schema, which up.sh builds')
param postgresSchemaImage string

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
    database: 'app'
    username: 'app'
    password: password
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

resource materialize 'Tycoworks.Data/materializeDatabases@2026-12-17-preview' = {
  name: 'materialize'
  properties: {
    environment: environment
    application: app.id
  }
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

// Prints what the connections give it, then waits until Postgres and Materialize answer there
resource check 'Radius.Compute/containers@2025-08-01-preview' = {
  name: 'check'
  properties: {
    environment: environment
    application: app.id
    containers: {
      check: {
        image: 'ghcr.io/cloudnative-pg/postgresql:19.0-202612140810-system-trixie'
        command: [
          'sh'
          '-c'
        ]
        args: [
          'env | grep ^CONNECTION_ | sort; until pg_isready -h "$CONNECTION_POSTGRES_HOST" -p "$CONNECTION_POSTGRES_PORT"; do sleep 2; done; psql -h "$CONNECTION_MATERIALIZE_HOST" -p "$CONNECTION_MATERIALIZE_PORT" -U "$CONNECTION_MATERIALIZE_USERNAME" "$CONNECTION_MATERIALIZE_DATABASE" -Atc "SELECT mz_version()"; sleep infinity'
        ]
      }
    }
    connections: {
      postgres: {
        source: postgres.id
      }
      materialize: {
        source: materialize.id
      }
    }
  }
}
