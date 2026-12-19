# Radius's recipe for a database's schema on Kubernetes: a Job that runs the image once. Radius has no
# type for a container that runs once, so the recipe makes the Job itself. The image gets each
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
  name      = var.context.resource.name
  namespace = var.context.runtime.kubernetes.namespace
  image     = var.context.resource.properties.image
}

module "connections" {
  source = "../connections"
  # Radius gives no connections when it deletes the resource, as its containers recipe allows for
  connections = try(var.context.resource.connections, {})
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
            for_each = module.connections.env
            content {
              name  = env.value.name
              value = try(env.value.value, null)
              dynamic "value_from" {
                for_each = try([env.value.valueFrom.secretKeyRef], [])
                content {
                  secret_key_ref {
                    name = value_from.value.name
                    key  = value_from.value.key
                  }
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
