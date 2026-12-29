# Two pools, because a tenant must never become a manager, whatever their token says.
locals {
  realms = toset(["tenants", "staff"])
}

resource "aws_cognito_user_pool" "realm" {
  for_each = local.realms

  name                     = "${var.name}-${each.key}"
  user_pool_tier           = "ESSENTIALS"
  mfa_configuration        = "OPTIONAL"
  auto_verified_attributes = []

  # The office creates the accounts. Nobody can sign up.
  admin_create_user_config {
    allow_admin_create_user_only = true
  }

  username_configuration {
    case_sensitive = false
  }

  password_policy {
    minimum_length                   = 12
    require_lowercase                = true
    require_numbers                  = true
    require_symbols                  = false
    require_uppercase                = true
    temporary_password_validity_days = 3
  }

  software_token_mfa_configuration {
    enabled = true
  }

  # Accounts have no address yet, so nobody but the office can reset a password.
  account_recovery_setting {
    recovery_mechanism {
      name     = "admin_only"
      priority = 1
    }
  }
}

# The name in the address of the sign-in page is unique in the whole region, like the id of the pool.
resource "aws_cognito_user_pool_domain" "realm" {
  for_each = local.realms

  domain       = "${var.name}-${replace(lower(aws_cognito_user_pool.realm[each.key].id), "/[^a-z0-9]/", "")}"
  user_pool_id = aws_cognito_user_pool.realm[each.key].id
}

resource "aws_cognito_user_pool_client" "app" {
  for_each = local.realms

  name                                 = "app"
  user_pool_id                         = aws_cognito_user_pool.realm[each.key].id
  generate_secret                      = true
  supported_identity_providers         = ["COGNITO"]
  allowed_oauth_flows_user_pool_client = true
  allowed_oauth_flows                  = ["code"]
  allowed_oauth_scopes                 = ["openid", "profile", "email"]
  callback_urls                        = [for url in var.app_urls : "${url}/api/auth/callback/${each.key}"]
  explicit_auth_flows                  = ["ALLOW_REFRESH_TOKEN_AUTH", "ALLOW_USER_SRP_AUTH"]
  prevent_user_existence_errors        = "ENABLED"

  # The app reads the tokens once, at the sign-in, and has a session of its own after that.
  id_token_validity      = 5
  access_token_validity  = 5
  refresh_token_validity = 1

  token_validity_units {
    id_token      = "minutes"
    access_token  = "minutes"
    refresh_token = "hours"
  }
}

# The app reads the role of staff from the claim cognito:groups.
resource "aws_cognito_user_group" "role" {
  for_each = toset(["manager", "vendor"])

  name         = each.key
  user_pool_id = aws_cognito_user_pool.realm["staff"].id
}
