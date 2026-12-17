# Radius's recipe for a Postgres database on Kubernetes: a CloudNativePG cluster, run by the operator
# up.sh installs. Radius passes in the resource it's making as var.context, and hands the address in
# the result to each container that connects to it.
#
# So far it uses the database, username, and password on the resource, and not its size, tls,
# extensions, serverSettings, or initSql.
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
  port       = 5432
  image      = "ghcr.io/cloudnative-pg/postgresql:19.0-202612140810-system-trixie"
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
        initdb = {
          database = local.database
          owner    = local.properties.username
          secret = {
            name = kubernetes_secret.owner.metadata[0].name
          }
        }
      }
    }
  }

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
    resources = [
      "/planes/kubernetes/local/namespaces/${local.namespace}/providers/postgresql.cnpg.io/Cluster/${local.name}",
      "/planes/kubernetes/local/namespaces/${local.namespace}/providers/core/Secret/${kubernetes_secret.owner.metadata[0].name}",
    ]
  }
}
