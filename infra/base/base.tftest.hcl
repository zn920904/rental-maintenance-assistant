# Runs without an AWS account: every answer of AWS is made up.
mock_provider "aws" {
  # The provider checks the form of this id, and an invented one would be refused.
  mock_resource "aws_cognito_user_pool" {
    defaults = {
      id = "us-east-2_Example12"
    }
  }
}

run "sign_in" {
  assert {
    condition     = alltrue([for pool in aws_cognito_user_pool.realm : pool.admin_create_user_config[0].allow_admin_create_user_only])
    error_message = "Somebody could create their own account."
  }

  assert {
    condition     = aws_cognito_user_pool_client.app["staff"].callback_urls == toset(["http://localhost:3001/api/auth/callback/staff"])
    error_message = "Staff would not come back to the app."
  }

  assert {
    condition     = alltrue([for client in aws_cognito_user_pool_client.app : client.allowed_oauth_flows == toset(["code"])])
    error_message = "Tokens could end up in the address bar."
  }
}

run "photos" {
  assert {
    condition = alltrue([
      aws_s3_bucket_public_access_block.photos.block_public_acls,
      aws_s3_bucket_public_access_block.photos.block_public_policy,
      aws_s3_bucket_public_access_block.photos.ignore_public_acls,
      aws_s3_bucket_public_access_block.photos.restrict_public_buckets,
    ])
    error_message = "Photos of homes could become public."
  }
}

run "address_without_encryption" {
  command = plan

  variables {
    app_urls = ["http://rental.example"]
  }

  expect_failures = [var.app_urls]
}
