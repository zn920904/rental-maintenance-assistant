output "region" {
  value = var.region
}

output "photo_bucket" {
  value = aws_s3_bucket.photos.id
}

output "pools" {
  value = { for realm in local.realms : realm => aws_cognito_user_pool.realm[realm].id }
}

output "issuers" {
  value = { for realm in local.realms : realm => "https://cognito-idp.${var.region}.amazonaws.com/${aws_cognito_user_pool.realm[realm].id}" }
}

output "client_ids" {
  value = { for realm in local.realms : realm => aws_cognito_user_pool_client.app[realm].id }
}

output "client_secrets" {
  value     = { for realm in local.realms : realm => aws_cognito_user_pool_client.app[realm].client_secret }
  sensitive = true
}

output "repository_url" {
  value = aws_ecr_repository.app.repository_url
}
