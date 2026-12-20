# Radius's recipe for a Materialize database on Kubernetes: Materialize's Emulator, one container
# that runs all of it, with its data on a volume, so a pod that's started again keeps it.
# Materialize's docs say the Emulator is for testing and evaluation, not production, and its operator
# needs a license key.
#
# Then, through Materialize's own Terraform provider, it sets the resource's serverSettings, and
# makes a connection to the Postgres the resource connects to, which logs in with the connected
# secret. Through that connection, a source reads the resource's publication, with a table for each
# of the resource's tables.
terraform {
  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = ">= 2.37.1"
    }
    materialize = {
      source  = "MaterializeInc/materialize"
      version = ">= 0.11.16"
    }
  }
}

variable "context" {
  description = "The resource Radius is making, and the environment it goes in"
  type        = any
}

locals {
  name      = var.context.resource.name
  namespace = var.context.runtime.kubernetes.namespace
  labels    = { app = local.name }
  image     = "materialize/materialized:v26.49.0"
  database  = "materialize"
  username  = "materialize"
  # SQL for apps, the system port for settings only mz_system can change, and the console
  ports = { sql = 6875, system = 6877, console = 6874 }
  host  = "${local.name}.${local.namespace}.svc.cluster.local"

  settings = try(var.context.resource.properties.serverSettings, {})

  # The Postgres it reads from, and the secret it logs in with. Radius gives no connections when it
  # deletes the resource.
  connections   = try(var.context.resource.connections, {})
  postgres_name = one([
    for name, connection in local.connections : name
    if connection.type == "Radius.Data/postgreSqlDatabases"
  ])
  postgres = try(local.connections[local.postgres_name].properties, null)
  login_secret = one([
    for connection in local.connections : connection.name
    if connection.type == "Radius.Security/secrets"
  ])
  reads         = local.postgres != null && local.login_secret != null ? 1 : 0

  publication = try(var.context.resource.properties.publication, null)
  # Each table's upstream schema, by the table's name
  tables = {
    for table in try(var.context.resource.properties.tables, []) :
    split(".", table)[1] => split(".", table)[0]
  }
  source = local.reads == 1 && local.publication != null ? 1 : 0
}

# The Emulator asks neither login for a password. The provider connects only when it first runs SQL,
# after the pod is ready.
provider "materialize" {
  host     = local.host
  port     = local.ports.sql
  username = local.username
  database = local.database
  password = ""
  sslmode  = "disable"
}

provider "materialize" {
  alias    = "system"
  host     = local.host
  port     = local.ports.system
  username = "mz_system"
  database = local.database
  password = ""
  sslmode  = "disable"
}

# Radius waits until the pod is ready, which is when Materialize answers SQL
resource "kubernetes_stateful_set" "materialize" {
  metadata {
    name      = local.name
    namespace = local.namespace
    labels    = local.labels
  }

  spec {
    service_name = local.name
    replicas     = 1

    selector {
      match_labels = local.labels
    }

    template {
      metadata {
        labels = local.labels
      }

      spec {
        container {
          name  = "materialized"
          image = local.image

          dynamic "port" {
            for_each = local.ports
            content {
              name           = port.key
              container_port = port.value
            }
          }

          readiness_probe {
            exec {
              command = ["psql", "-h", "localhost", "-p", tostring(local.ports.sql), "-U", local.username, local.database, "-c", "SELECT 1"]
            }
            period_seconds  = 2
            timeout_seconds = 5
          }

          volume_mount {
            name       = "data"
            mount_path = "/mzdata"
          }
        }
      }
    }

    volume_claim_template {
      metadata {
        name = "data"
      }
      spec {
        access_modes = ["ReadWriteOnce"]
        resources {
          requests = {
            storage = "5Gi"
          }
        }
      }
    }
  }

  timeouts {
    create = "10m"
  }
}

resource "kubernetes_service" "materialize" {
  metadata {
    name      = local.name
    namespace = local.namespace
  }

  spec {
    selector = local.labels

    dynamic "port" {
      for_each = local.ports
      content {
        name = port.key
        port = port.value
      }
    }
  }
}

resource "materialize_system_parameter" "settings" {
  provider   = materialize.system
  for_each   = local.settings
  name       = each.key
  value      = each.value
  depends_on = [kubernetes_stateful_set.materialize, kubernetes_service.materialize]
}

# The login, from the Kubernetes Secret Radius makes for the secret resource
data "kubernetes_secret_v1" "login" {
  count = local.reads
  metadata {
    name      = local.login_secret
    namespace = local.namespace
  }
}

resource "materialize_secret" "postgres_password" {
  count      = local.reads
  name       = "${local.postgres_name}_password"
  value      = data.kubernetes_secret_v1.login[0].data["password"]
  depends_on = [kubernetes_stateful_set.materialize, kubernetes_service.materialize]
}

resource "materialize_connection_postgres" "postgres" {
  count    = local.reads
  name     = local.postgres_name
  host     = local.postgres.host
  port     = local.postgres.port
  database = local.postgres.database
  user {
    text = data.kubernetes_secret_v1.login[0].data["username"]
  }
  password {
    name = materialize_secret.postgres_password[0].name
  }
  ssl_mode = "disable"
  validate = true
}

# The publication's one replication slot. Made without tables, it leaves each table to a resource of
# its own, so adding or dropping one leaves the rest as they are.
resource "materialize_source_postgres" "source" {
  count       = local.source
  name        = local.publication
  publication = local.publication
  postgres_connection {
    name = materialize_connection_postgres.postgres[0].name
  }
}

# A snapshot of the table, then its changes. The provider reads the upstream schema back, so leaving
# it out would replace the table on every run.
resource "materialize_source_table_postgres" "table" {
  for_each             = local.source == 1 ? local.tables : {}
  name                 = each.key
  upstream_name        = each.key
  upstream_schema_name = each.value
  source {
    name = materialize_source_postgres.source[0].name
  }
}

output "result" {
  value = {
    values = {
      host     = local.host
      port     = local.ports.sql
      database = local.database
      username = local.username
    }
    resources = [
      "/planes/kubernetes/local/namespaces/${local.namespace}/providers/apps/StatefulSet/${local.name}",
      "/planes/kubernetes/local/namespaces/${local.namespace}/providers/core/Service/${local.name}",
    ]
  }
}
