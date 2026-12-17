// The app as Radius sees it: what it needs, with each environment deciding how it's made. So far,
// Postgres, and a container that connects to it to show what Radius hands over.
extension radius

@description('The environment to deploy into, which rad passes in')
param environment string

@description('The password of Postgres\'s app user, which up.sh keeps in the record Secret')
@secure()
param password string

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

// Prints what the connection gives it, then waits until Postgres answers at that address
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
          'env | grep ^CONNECTION_; until pg_isready -h "$CONNECTION_POSTGRES_HOST" -p "$CONNECTION_POSTGRES_PORT"; do sleep 2; done; sleep infinity'
        ]
      }
    }
    connections: {
      postgres: {
        source: postgres.id
      }
    }
  }
}
