# Radius's recipe for handlers on Kubernetes: a RestateDeployment for Restate's operator, which runs
# them, and registers them with the Restate cluster they connect to. The handlers get each
# connection's values and secrets as environment variables, by the rule of Radius's containers recipe.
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
  labels      = { app = local.name }
  port        = 9080   # where Restate's operator looks for handlers
  # Radius gives no connections when it deletes the resource, as its containers recipe allows for
  connections = try(var.context.resource.connections, {})

  # The Restate cluster among the connections, which the handlers register with
  clusters = [for connection in local.connections : connection.properties.cluster if connection.type == "Tycoworks.Compute/restateClusters"]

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
  # And each key of a secret they connect to, from the Kubernetes Secret named after it
  secret_env = flatten([
    for connection_name, connection in local.connections : [
      for key, _ in connection.properties.data : {
        name      = upper("CONNECTION_${connection_name}_${key}")
        valueFrom = { secretKeyRef = { name = connection.name, key = key } }
      }
    ] if connection.type == local.secrets_type
  ])
}

resource "kubernetes_manifest" "deployment" {
  manifest = {
    apiVersion = "restate.dev/v1beta1"
    kind       = "RestateDeployment"
    metadata   = { name = local.name, namespace = local.namespace }
    spec = {
      restate  = { register = { cluster = one(local.clusters) } }
      selector = { matchLabels = local.labels }
      template = {
        metadata = { labels = local.labels }
        spec = {
          containers = [{
            name  = local.name
            image = local.image
            ports = [{ name = "restate", containerPort = local.port }]
            env   = concat(local.env, local.secret_env)
          }]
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

  lifecycle {
    precondition {
      condition     = length(local.clusters) == 1
      error_message = "The handlers need a connection to one restateClusters"
    }
  }
}

output "result" {
  value = {
    values = {}
    resources = [
      "/planes/kubernetes/local/namespaces/${local.namespace}/providers/restate.dev/RestateDeployment/${local.name}"
    ]
  }
}
