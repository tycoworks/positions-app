# Radius's recipe for a Materialize database on Kubernetes: Materialize's Emulator, one container
# that runs all of it, keeping its catalog, its own metadata store, and its data under /mzdata.
# That's on a volume, so a pod that's started again keeps the source and views. Materialize's docs
# say the Emulator is for testing and evaluation, not production, and its operator needs a license
# key.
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
  labels    = { app = local.name }
  image     = "materialize/materialized:v26.49.0"
  database  = "materialize"
  username  = "materialize"
  # SQL for apps, the system port for settings only mz_system can change, and the console
  ports = { sql = 6875, system = 6877, console = 6874 }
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

output "result" {
  value = {
    values = {
      host     = "${local.name}.${local.namespace}.svc.cluster.local"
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
