locals {
  # verify-full: encrypted, and only to a server that Amazon signed for this name
  secret_values = {
    DATABASE_URL          = "postgres://rental:${var.secrets.database_password}@${aws_db_instance.main.address}:5432/rental?sslmode=verify-full&sslrootcert=/app/rds-ca.pem"
    AUTH_SECRET           = var.secrets.auth_secret
    ANTHROPIC_API_KEY     = var.secrets.anthropic_api_key
    TENANTS_CLIENT_SECRET = var.secrets.tenants_client
    STAFF_CLIENT_SECRET   = var.secrets.staff_client
  }
  secret_names = toset(["DATABASE_URL", "AUTH_SECRET", "ANTHROPIC_API_KEY", "TENANTS_CLIENT_SECRET", "STAFF_CLIENT_SECRET"])
}

resource "aws_ssm_parameter" "secret" {
  for_each = local.secret_names

  name             = "/${var.name}/${each.key}"
  type             = "SecureString"
  value_wo         = local.secret_values[each.key]
  value_wo_version = var.secrets_version
}
