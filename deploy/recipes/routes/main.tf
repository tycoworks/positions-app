# Radius's recipe for a route on Kubernetes: an HTTPRoute on the Gateway that Radius installs with
# Contour. It's resource-types-contrib's routes recipe (Apache-2.0, at the commit environment.bicep
# names), for HTTP only, with no timeout on a request. A subscription is one response that stays open,
# and without this Envoy closes each response after 15 s, so the page reconnects and draws every row
# again. Radius's routes type has no setting for it (radius-project/roadmap#60).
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
  # Contrib's name for the route, from the resource's id
  name  = "routes-${substr(sha256(var.context.resource.id), 0, 13)}"
  kind  = try(var.context.resource.properties.kind, "HTTP")
  rules = var.context.resource.properties.rules
}

resource "kubernetes_manifest" "route" {
  manifest = {
    apiVersion = "gateway.networking.k8s.io/v1"
    kind       = "HTTPRoute"
    metadata   = { name = local.name, namespace = local.namespace }
    spec = {
      parentRefs = [{ name = "radius", namespace = "radius-system" }]
      rules = [
        for rule in local.rules : {
          matches = [{ path = { type = "PathPrefix", value = try(rule.matches[0].httpPath, "/") } }]
          # The Service that Radius's containers recipe makes for a container, named <resource>-<container>
          backendRefs = [{
            name = lower("${basename(rule.destinationContainer.resourceId)}-${rule.destinationContainer.containerName}")
            port = rule.destinationContainer.containerPort
          }]
          # Gateway API turns a timeout of 0s off
          timeouts = { request = "0s" }
        }
      ]
    }
  }

  lifecycle {
    precondition {
      condition     = local.kind == "HTTP"
      error_message = "This recipe makes HTTP routes only, and ${var.context.resource.name} is ${local.kind}"
    }
  }
}

output "result" {
  value = {
    resources = ["/planes/kubernetes/local/namespaces/${local.namespace}/providers/gateway.networking.k8s.io/HTTPRoute/${local.name}"]
  }
}
