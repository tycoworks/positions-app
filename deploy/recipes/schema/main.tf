# Radius's recipe for a database's schema on Kubernetes, Postgres's or Materialize's: a Job that runs
# the image once, and Radius waits until it's done. Radius has no type for a container that runs once,
# so the recipe makes the Job itself. The image gets each connection's values and secrets as environment variables,
# by the rule of Radius's containers recipe.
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
  name        = var.context.resource.name
  namespace   = var.context.runtime.kubernetes.namespace
  image       = var.context.resource.properties.image
  # Radius gives no connections when it deletes the resource, as its containers recipe allows for
  connections = try(var.context.resource.connections, {})

  # As Radius's containers recipe does: each connection's scalar values, at its top level and in its
  # properties, as CONNECTION_<NAME>_<PROPERTY>. Radius leaves out a value its type marks sensitive,
  # such as Postgres's password.
  secrets_type = "Radius.Security/secrets"
  left_out     = ["recipe", "secrets", "status", "provisioningState", "properties", "secretName"]
  env = flatten([
    for connection_name, connection in local.connections : [
      for property, value in merge(connection, connection.properties) : {
        name  = upper("CONNECTION_${connection_name}_${property}")
        value = tostring(value)
      }
      if !contains(local.left_out, property) && value != null && can(tostring(value))
    ] if connection.type != local.secrets_type
  ])
  # And each key of a secret it connects to, from the Kubernetes Secret named after it
  secret_env = flatten([
    for connection_name, connection in local.connections : [
      for key, _ in connection.properties.data : {
        name   = upper("CONNECTION_${connection_name}_${key}")
        secret = connection.name
        key    = key
      }
    ] if connection.type == local.secrets_type
  ])
}

# A Job can't be changed once it's made, so a new image replaces it
resource "kubernetes_job_v1" "schema" {
  metadata {
    name      = local.name
    namespace = local.namespace
  }

  spec {
    backoff_limit = 3

    template {
      metadata {}
      spec {
        restart_policy = "Never"

        container {
          name  = local.name
          image = local.image

          dynamic "env" {
            for_each = local.env
            content {
              name  = env.value.name
              value = env.value.value
            }
          }

          dynamic "env" {
            for_each = local.secret_env
            content {
              name = env.value.name
              value_from {
                secret_key_ref {
                  name = env.value.secret
                  key  = env.value.key
                }
              }
            }
          }
        }
      }
    }
  }

  wait_for_completion = true

  timeouts {
    create = "10m"
    update = "10m"
  }
}

output "result" {
  value = {
    values = {}
    resources = [
      "/planes/kubernetes/local/namespaces/${local.namespace}/providers/batch/Job/${local.name}"
    ]
  }
}
