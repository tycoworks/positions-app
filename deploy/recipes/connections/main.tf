# Each connection's values, and each key of a secret it connects to, as CONNECTION_<NAME>_<PROPERTY>
# environment variables, by the rule of Radius's containers recipe. Radius leaves out a value its type
# marks sensitive, such as Postgres's password.
variable "connections" {
  description = "The resource's connections"
  type        = any
}

locals {
  secrets_type = "Radius.Security/secrets"
  # Radius's own fields, not the connected resource's values
  left_out = ["recipe", "secrets", "status", "provisioningState", "properties", "secretName"]
}

output "env" {
  description = "A container's env, with each secret key read from the Kubernetes Secret named after the secret"
  value = concat(
    flatten([
      for name, connection in var.connections : [
        for property, value in merge(connection, connection.properties) : {
          name  = upper("CONNECTION_${name}_${property}")
          value = tostring(value)
        }
        if !contains(local.left_out, property) && value != null && can(tostring(value))
      ] if connection.type != local.secrets_type
    ]),
    flatten([
      for name, connection in var.connections : [
        for key, _ in connection.properties.data : {
          name      = upper("CONNECTION_${name}_${key}")
          valueFrom = { secretKeyRef = { name = connection.name, key = key } }
        }
      ] if connection.type == local.secrets_type
    ]),
  )
}
