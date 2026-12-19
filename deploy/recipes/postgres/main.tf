# Radius's recipe for a Postgres database on Kubernetes: a CloudNativePG cluster, run by the operator
# platform.sh installs. Radius passes in the resource it's making as var.context, and hands the address in
# the result to each container that connects to it.
#
# So far it uses the database, username, password, and initSql on the resource, and not its size,
# tls, extensions, or serverSettings. The operator runs initSql once, when it creates the database,
# as Radius's own recipe does.
terraform {
  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = ">= 2.37.1"
    }
  }
}

variable "context" {
  description = "The resource Radius is making, and the environment it goes in"
  type        = any
}

locals {
  name       = var.context.resource.name
  namespace  = var.context.runtime.kubernetes.namespace
  properties = var.context.resource.properties
  database   = try(local.properties.database, "postgres_db")
  init_sql   = try(local.properties.initSql, "")
  port       = 5432
  image      = "ghcr.io/cloudnative-pg/postgresql:19.0-202612140810-system-trixie"

  # The operator runs the SQL in this Secret as its superuser, in the app's database, if there's any
  init_secret = "${local.name}-init"
  init_key    = "init.sql"
  init_refs = {
    for key, refs in {
      postInitApplicationSQLRefs = {
        secretRefs = [{ name = local.init_secret, key = local.init_key }]
      }
    } : key => refs if local.init_sql != ""
  }
  secrets = "/planes/kubernetes/local/namespaces/${local.namespace}/providers/core/Secret"
}

# initSql, kept in a Secret, since it can hold a password
resource "kubernetes_secret" "init" {
  count = local.init_sql != "" ? 1 : 0
  metadata {
    name      = local.init_secret
    namespace = local.namespace
  }
  data = {
    (local.init_key) = local.init_sql
  }
}

# The owner's login, from the resource, in the form the operator reads
resource "kubernetes_secret" "owner" {
  metadata {
    name      = "${local.name}-owner"
    namespace = local.namespace
  }
  type = "kubernetes.io/basic-auth"
  data = {
    username = local.properties.username
    password = local.properties.password
  }
}

# One instance, with its data on a volume, which the operator starts again where it was. Radius
# waits until the operator reports it ready.
resource "kubernetes_manifest" "cluster" {
  manifest = {
    apiVersion = "postgresql.cnpg.io/v1"
    kind       = "Cluster"
    metadata = {
      name      = local.name
      namespace = local.namespace
    }
    spec = {
      instances = 1
      imageName = local.image
      storage = {
        size = "1Gi"
      }
      bootstrap = {
        initdb = merge({
          database = local.database
          owner    = local.properties.username
          secret = {
            name = kubernetes_secret.owner.metadata[0].name
          }
        }, local.init_refs)
      }
    }
  }

  depends_on = [kubernetes_secret.init]

  wait {
    condition {
      type   = "Ready"
      status = "True"
    }
  }

  timeouts {
    create = "10m"
  }
}

output "result" {
  value = {
    values = {
      host     = "${local.name}-rw.${local.namespace}.svc.cluster.local"
      port     = local.port
      database = local.database
    }
    resources = concat([
      "/planes/kubernetes/local/namespaces/${local.namespace}/providers/postgresql.cnpg.io/Cluster/${local.name}",
      "${local.secrets}/${kubernetes_secret.owner.metadata[0].name}",
    ], [for secret in kubernetes_secret.init : "${local.secrets}/${secret.metadata[0].name}"])
  }
}
