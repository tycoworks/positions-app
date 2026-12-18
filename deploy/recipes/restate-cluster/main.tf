# Radius's recipe for a Restate cluster on Kubernetes: a RestateCluster for Restate's operator, which
# runs it in a namespace of its own, named after it. Its name starts with the app's namespace, since a
# RestateCluster belongs to the whole Kubernetes cluster. The operator lets in calls only from the
# app's namespace, since Radius's connections don't say which pods call it.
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
  namespace = var.context.runtime.kubernetes.namespace
  name      = "${local.namespace}-${var.context.resource.name}"
  image     = "docker.restate.dev/restatedev/restate:1.8.1"
  storage   = 2147483648   # 2 GiB
  port      = 8080         # for calls
}

resource "kubernetes_manifest" "cluster" {
  manifest = {
    apiVersion = "restate.dev/v1"
    kind       = "RestateCluster"
    metadata   = { name = local.name }
    spec = {
      compute = { image = local.image }
      storage = { storageRequestBytes = local.storage }
      # The operator starts the cluster once its one node is running, so the node mustn't start it too
      cluster = { autoProvision = true }
      config  = "auto-provision = false"
      security = {
        networkPeers = {
          ingress = [
            { namespaceSelector = { matchLabels = { "kubernetes.io/metadata.name" = local.namespace } } }
          ]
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
      cluster = local.name
      host    = "restate.${local.name}.svc.cluster.local"
      port    = local.port
    }
    resources = [
      "/planes/kubernetes/local/providers/restate.dev/RestateCluster/${local.name}"
    ]
  }
}
